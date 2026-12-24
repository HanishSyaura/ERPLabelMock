import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Shipping label: keep in stock (demo WMS) or direct delivery (draft delivery order in demo Sales) (user request 2026-12-24). */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let admin: Api, insp: Api, sales: Api, planner: Api;
let bomId: string, print: string, machine: string, templateId: string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  await t.createUser("insp", ["QC_INSPECTOR"]);
  await t.createUser("sales", ["SALES_CS"]);
  await t.createUser("planner", ["PRODUCTION_PLANNER"]);
  insp = await t.login("insp");
  sales = await t.login("sales");
  planner = await t.login("planner");
  print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  const cat = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds: [print] }).expect(201)).body.data.id;
  machine = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: cat }).expect(201)).body.data.id;
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#00a" } }).png().toBuffer();
  const fileId = (await admin.upload("l.png", png).expect(201)).body.data.file.id;
  bomId = (await admin.post("/boms", { customerCode: "A012", fileId, labelDescription: "Mango juice front" }).expect(201)).body.data.id;
  templateId = (await admin.post("/qc/label-templates", { code: "CTN", name: "Carton", widthMm: 100, heightMm: 75, fields: ["woNo", "qty", "cartonNo"], barcode: "CODE128", barcodeField: "labelNo" }).expect(201)).body.data.id;
});

/** An OQC lot of 1000 that passed, from its own Production Job Order. */
async function lot(customerRef = "Walk-in customer") {
  const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 1000, uom: "PCS", customerRef, customerPoRef: "PO-77", requiredDate: "2026-11-30" }).expect(201)).body.data;
  await admin.post(`/planning/production-job-orders/${pjo.id}/release`).expect(200);
  const wo = (await admin.post("/planning/work-orders", { pjoId: pjo.id, quantity: 1000, processIds: [print] }).expect(201)).body.data;
  await admin.post(`/planning/work-orders/${wo.id}/release`).expect(200);
  const s = (await admin.post("/shopfloor/check-in", { machineId: machine, workOrderId: wo.id, clientTxnId: randomUUID() }).expect(201)).body.data.sessionId;
  await admin.post(`/shopfloor/sessions/${s}/check-out`, { type: "COMPLETED", totalGood: 1000, totalReject: 0, clientTxnId: randomUUID() }).expect(200);
  const q = (await insp.post("/qc/oqc", { workOrderId: wo.id, qty: 1000 }).expect(201)).body.data;
  await insp.post(`/qc/inspections/${q.id}/check-out`, { results: [] }).expect(200);
  return { id: q.id as string, inspNo: q.inspNo as string, pjoId: pjo.id as string, pjoNo: pjo.pjoNo as string };
}
/** The sales order these Production Job Orders came from. */
async function salesOrder(pjoIds: string[]) {
  const customer = await t.db.customer.update({ where: { code: "A012" }, data: { address: "1 Factory Road", contactName: "Receiving", phone: "03-555" } });
  const by = (await t.db.user.findFirstOrThrow({ where: { username: "sales" } })).id;
  return t.db.salesOrder.create({ data: { soNo: "SO-2026-00001", status: "CONFIRMED", orderDate: new Date("2026-11-10"), customerId: customer.id, customerPoNo: "PO-9", createdById: by, updatedById: by, lines: { create: pjoIds.map((pjoId, i) => ({ lineNo: i + 1, bomId, quantity: 1000, uom: "PCS", deliveryDate: new Date("2026-11-20"), unitPrice: 0.08, pjoId })) } } });
}
const make = (inspectionId: string, destination: string | undefined, totalQty = 1000, qtyPerCarton = 500) => insp.post("/qc/labels", { inspectionId, templateId, totalQty, qtyPerCarton, destination });
const stock = async () => (await admin.get("/wms/finished-goods").expect(200)).body.data;
const delivery = async (id: string) => (await sales.get(`/sales/delivery-orders/${id}`).expect(200)).body.data;

describe("where labelled cartons go", () => {
  it("must be chosen; stock goes to the WMS and one lot can be shared between both", async () => {
    const l = await lot();
    expect((await make(l.id, undefined).expect(422)).body.issues[0]).toMatchObject({ path: "destination", message: "Choose keep in stock or direct delivery" });
    expect((await make(l.id, "STOCK", 600, 250).expect(201)).body.data).toMatchObject({ cartons: 3, deliveryOrder: null });
    expect(await t.db.deliveryOrder.count()).toBe(0);
    expect(await stock()).toMatchObject([{ inspNo: l.inspNo, pjoNo: l.pjoNo, cartons: 3, qty: "600", uom: "PCS", labelDescription: "Mango juice front" }]);
    const d = (await make(l.id, "DELIVERY", 400, 400).expect(201)).body.data.deliveryOrder;
    expect(d.doNo).toBe("DO-2026-00001");
    // Without a sales order the customer comes from the Production Job Order.
    expect(await delivery(d.id)).toMatchObject({ status: "DRAFT", salesOrder: null, pjo: { pjoNo: l.pjoNo }, customerName: "Walk-in customer", customerPoNo: "PO-77", deliveryDate: "2026-11-30T00:00:00.000Z", lines: [{ qty: "400", uom: "PCS", cartons: [{ qty: "400" }] }] });
    expect((await stock())[0].qty).toBe("600");
    expect((await t.db.demoTransfer.findMany({ orderBy: { id: "asc" } })).map((x) => [x.toModule, x.message])).toEqual([["WMS", "Finished goods to stock"], ["SALES", "Cartons for direct delivery"]]);
    const rows = (await insp.get("/qc/labels").expect(200)).body.data;
    expect(rows.map((r: { destination: string; deliveryOrder: { doNo: string } | null }) => [r.destination, r.deliveryOrder?.doNo ?? null]).sort()).toEqual([["DELIVERY", d.doNo], ["STOCK", null], ["STOCK", null], ["STOCK", null]]);
  });

  it("collects a sales order on one draft, and starts a new one after it is issued", async () => {
    const [a, b] = [await lot(), await lot()];
    const so = await salesOrder([a.pjoId, b.pjoId]);
    // Two label runs at the same moment still make one draft.
    const [x, y] = await Promise.all([make(a.id, "DELIVERY", 500), make(b.id, "DELIVERY")]);
    expect([x.status, y.status]).toEqual([201, 201]);
    const id = x.body.data.deliveryOrder.id;
    expect(y.body.data.deliveryOrder.id).toBe(id);
    const d = await delivery(id);
    expect(d).toMatchObject({ salesOrder: { soNo: "SO-2026-00001" }, pjo: null, customerName: "Test customer A012", customerPoNo: "PO-9", address: "1 Factory Road", attn: "Receiving", tel: "03-555", deliveryDate: "2026-11-20T00:00:00.000Z" });
    expect(d.lines.map((l: { qty: string }) => l.qty).sort()).toEqual(["1000", "500"]);
    expect((await sales.get(`/sales/orders/${so.id}`).expect(200)).body.data.deliveryOrders).toMatchObject([{ doNo: d.doNo, status: "DRAFT", cartons: 3 }]);
    expect((await sales.get("/sales/delivery-orders?q=SO-2026&status=DRAFT").expect(200)).body.data).toMatchObject([{ doNo: d.doNo, cartons: 3, soNo: "SO-2026-00001" }]);
    const notes = async () => (await sales.get("/dashboard/notifications").expect(200)).body.data;
    expect(JSON.stringify(await notes())).toContain("Draft delivery order");

    await sales.put(`/sales/delivery-orders/${id}`, { deliveryDate: "2026-11-21", address: "2 Dock Street", attn: "", tel: "", remarks: "Morning only" }).expect(200);
    await sales.put(`/sales/delivery-orders/${id}`, { attn: "" }).expect(200); // what isn't sent keeps its value
    await sales.post(`/sales/delivery-orders/${id}/issue`).expect(200);
    expect(await delivery(id)).toMatchObject({ status: "ISSUED", address: "2 Dock Street", attn: null, remarks: "Morning only" });
    expect(JSON.stringify(await notes())).not.toContain("Draft delivery order");
    expect((await sales.put(`/sales/delivery-orders/${id}`, { deliveryDate: null }).expect(422)).body.code).toBe("DELIVERY_NOT_DRAFT");
    expect((await sales.post(`/sales/delivery-orders/${id}/cancel`, { reason: "Late" }).expect(422)).body.code).toBe("DELIVERY_NOT_DRAFT");
    const next = (await make(a.id, "DELIVERY", 500).expect(201)).body.data.deliveryOrder;
    expect(next.id).not.toBe(id);
  });
});

describe("changes after labelling", () => {
  it("a void label leaves the stock or the draft, never an issued delivery order", async () => {
    const l = await lot();
    const kept = (await make(l.id, "STOCK", 500, 250).expect(201)).body.data.ids;
    const sent = (await make(l.id, "DELIVERY", 500, 250).expect(201)).body.data;
    const voidIt = (id: string) => insp.post(`/qc/labels/${id}/void`, { reason: "Wrong carton" });
    await voidIt(kept[0]).expect(200);
    expect((await stock())[0]).toMatchObject({ cartons: 1, qty: "250" });
    await voidIt(sent.ids[0]).expect(200);
    expect((await delivery(sent.deliveryOrder.id)).lines).toMatchObject([{ qty: "250" }]);
    await sales.post(`/sales/delivery-orders/${sent.deliveryOrder.id}/issue`).expect(200);
    expect((await voidIt(sent.ids[1]).expect(422)).body.code).toBe("CARTON_DELIVERED");
    expect((await t.db.shippingLabel.findUniqueOrThrow({ where: { id: sent.ids[1] } })).status).toBe("ACTIVE");
  });

  it("an empty draft can't be issued; cancelling keeps the cartons in stock", async () => {
    const l = await lot();
    const one = (await make(l.id, "DELIVERY", 500).expect(201)).body.data;
    await insp.post(`/qc/labels/${one.ids[0]}/void`, { reason: "Wrong carton" }).expect(200);
    const id = one.deliveryOrder.id;
    expect((await sales.post(`/sales/delivery-orders/${id}/issue`).expect(422)).body.code).toBe("DELIVERY_EMPTY");
    expect((await make(l.id, "DELIVERY").expect(201)).body.data.deliveryOrder.id).toBe(id);
    await sales.post(`/sales/delivery-orders/${id}/cancel`, {}).expect(422);
    expect((await sales.post(`/sales/delivery-orders/${id}/cancel`, { reason: "Customer postponed" }).expect(200)).body.data).toEqual({ status: "CANCELLED", cartonsToStock: 2 });
    expect(await stock()).toMatchObject([{ cartons: 2, qty: "1000" }]);
  });

  it("is for Sales: others can't read or issue it, and QC needs no Sales permission to make it", async () => {
    const id = (await make((await lot()).id, "DELIVERY").expect(201)).body.data.deliveryOrder.id;
    await planner.get("/sales/delivery-orders").expect(403);
    await insp.get(`/sales/delivery-orders/${id}`).expect(403);
    await insp.post(`/sales/delivery-orders/${id}/issue`).expect(403);
    await sales.get("/wms/finished-goods").expect(403);
  });
});
