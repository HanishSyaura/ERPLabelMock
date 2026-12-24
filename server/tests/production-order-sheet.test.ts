import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Content of the printed Production Order: the customer's form (user request 2026-12-24). */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let admin: Api;
let routineId: string, machineId: string, bomId: string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  const processIds: string[] = [];
  for (const [i, name] of ["Printing", "Diecut"].entries()) processIds.push((await admin.post("/planning/processes", { code: `P${i}`, name, sequence: i + 1 }).expect(201)).body.data.id);
  const cat = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds }).expect(201)).body.data.id;
  machineId = (await admin.post("/planning/machines", { code: "D1", name: "Flexo 1", categoryId: cat }).expect(201)).body.data.id;
  await admin.put(`/planning/machines/${machineId}/rates`, { rates: processIds.map((processId) => ({ processId, rate: 100, rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 20 })) }).expect(200);
  for (const x of [{ code: "DAY", name: "Day", startTime: "06:00", endTime: "18:00" }, { code: "NIGHT", name: "Night", startTime: "18:00", endTime: "06:00" }]) await admin.post("/planning/shifts", { ...x, weekdays: [1, 2, 3, 4, 5, 6, 7] }).expect(201);
  routineId = (await admin.post("/shopfloor/routines", { code: "R1", name: "Labels", processIds }).expect(201)).body.data.id;
  await admin.post("/materials", { code: "PPWTC250", description: "PP pearl white", uom: "ROLL" }).expect(201);
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f80" } }).png().toBuffer();
  const fileId = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  bomId = (await admin.post("/boms", { customerCode: "A012", fileId, labelDescription: "Chinese pomfret", materials: ["PPWTC250 PP pearl white"], colourCount: 4, labelHeightMm: 110, labelWidthMm: 140 }).expect(201)).body.data.id;
});

/** A released Master Card made through the quotation, as the order flow does. */
async function releasedCard() {
  const customer = await t.db.customer.findUniqueOrThrow({ where: { code: "A012" } });
  await admin.patch(`/master-data/customers/${customer.id}`, { area: "RAWANG" }).expect(200);
  const quote = (await admin.post("/sales/quotations", { customerId: customer.id, quoteDate: "2026-11-10", items: [{ bomId, form: "SHEET", uom: "PCS", prices: [{ moq: 1, unitPrice: "0.1" }] }] }).expect(201)).body.data.id;
  await admin.post(`/sales/quotations/${quote}/issue`).expect(200);
  const productId = (await admin.post(`/sales/quotations/${quote}/transfer`).expect(200)).body.data[0].productId as string;
  const card = (await admin.get(`/products/${productId}`).expect(200)).body.data.draft;
  const spec = { ...card.spec, winding: "3", processDetail: [{ seq: 1, defaultMachineIds: [machineId] }], bomDetail: card.component.lines.map((l: { sonCode: string }) => ({ sonCode: l.sonCode, manualQpa: 0.00012 })) };
  await admin.patch(`/products/${productId}/cards/${card.id}`, { spec, routineId }).expect(200);
  await admin.post(`/products/${productId}/cards/${card.id}/release`).expect(200);
  return customer;
}
const sheetOf = async (id: string) => (await admin.get(`/planning/production-job-orders/${id}/sheet`).expect(200)).body.data;

describe("Production Order sheet", () => {
  it("holds everything of the form for a draft, and the same with its job after release", async () => {
    const customer = await releasedCard();
    const so = (await admin.post("/sales/orders", { customerId: customer.id, orderDate: "2026-11-10", customerPoNo: "PO-9", lines: [{ bomId, quantity: 1300, uom: "PCS", deliveryDate: "2027-01-20" }] }).expect(201)).body.data.id;
    const pjo = (await admin.post(`/sales/orders/${so}/send`).expect(200)).body.data.productionJobOrders[0] as { id: string; pjoNo: string };
    await admin.patch(`/planning/production-job-orders/${pjo.id}`, { orderQty: 1500, orderType: "NEW", soItemRemark: "Two per tray", remarks: "*JUMP 3MM" }).expect(200);
    const draft = await sheetOf(pjo.id);
    expect(draft).toMatchObject({
      pjoNo: pjo.pjoNo, customerName: customer.name, area: "RAWANG", customerPoRef: "PO-9", soQty: "1300", soUom: "PCS", orderType: "NEW", soItemRemark: "Two per tray", remarks: "*JUMP 3MM",
      heightMm: 110, widthMm: 140, colours: "4C", winding: 3,
    });
    expect(draft.salesOrderRef).toBeTruthy();
    expect(draft.requiredDate).toMatch(/^2027-01-20/);
    // One barcode: the number the job gets at release. 1,500 x 0.00012 = 0.18 roll, rounded up to 0.2.
    const job = { woNo: pjo.pjoNo, quantity: "1500", steps: [{ seq: 1, process: "Printing", machines: ["D1"] }, { seq: 2, process: "Diecut", machines: [] }], materials: [{ materialCode: "PPWTC250", description: "PP pearl white", uom: "ROLL", required: "0.2" }] };
    expect(draft.sheets).toHaveLength(1);
    expect(draft.sheets[0]).toMatchObject(job);
    await admin.post(`/planning/production-job-orders/${pjo.id}/release`, {}).expect(200);
    const released = await sheetOf(pjo.id);
    expect(released.sheets).toHaveLength(1);
    expect(released.sheets[0]).toMatchObject({ woNo: pjo.pjoNo, quantity: "1500", materials: job.materials });
    expect(released.sheets[0].steps.map((s: { process: string }) => s.process)).toEqual(["Printing", "Diecut"]);
  });

  it("never guesses a quantity without a Master Card, and takes the PO of an order made by hand", async () => {
    const m = (await admin.get("/materials?q=PPWTC250").expect(200)).body.data[0].id;
    await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: m, quantity: 1 }] }).expect(201);
    const pjo = (await admin.post("/planning/production-job-orders", { bomId, orderQty: 100, uom: "PCS", customerRef: "PO-77" }).expect(201)).body.data;
    const s = await sheetOf(pjo.id);
    expect(s).toMatchObject({ customerPoRef: "PO-77", soQty: "100", orderType: null });
    expect(s.sheets[0]).toMatchObject({ woNo: pjo.pjoNo, steps: [], materials: [{ materialCode: "PPWTC250", required: null }] });
  });

  it("numbers an order made by hand from its sales order no., and keeps PJO-<year> without one", async () => {
    const make = async (salesOrderRef?: string) => (await admin.post("/planning/production-job-orders", { bomId, orderQty: 100, uom: "PCS", salesOrderRef }).expect(201)).body.data.pjoNo;
    expect(await make("SO2600016182")).toBe("P26-16182-01");
    expect(await make("SO2600016182")).toBe("P26-16182-02");
    // The year is the sales order's own; another sales order starts at 01, also for two at the same moment.
    expect(await make("SO2500016182")).toBe("P25-16182-01");
    expect((await Promise.all([make("SO2600016183"), make("SO2600016183")])).sort()).toEqual(["P26-16183-01", "P26-16183-02"]);
    expect(await make()).toBe("PJO-2026-00001");
  });

  it("needs the permission to see Production Job Orders", async () => {
    await t.createUser("nobody", []);
    await (await t.login("nobody")).get("/planning/production-job-orders/00000000-0000-4000-8000-000000000000/sheet").expect(403);
  });
});
