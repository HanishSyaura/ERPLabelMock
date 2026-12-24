import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { dayKey } from "../src/lib/day";
import { tierFor } from "../src/modules/sales/price";
import { setupDb } from "./db-helpers";

/** Part Code -> quotation -> Master Card -> sales order -> one Production Job Order -> release (user request 2026-12-23). */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let admin: Api, sales: Api, planner: Api, op: Api;
let customerId: string, print: string, routineId: string, machine: string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  await t.createUser("sales", ["SALES_CS"]);
  await t.createUser("planner", ["PRODUCTION_PLANNER"]);
  const o = await t.createUser("op", ["PRODUCTION_OPERATOR"]);
  sales = await t.login("sales");
  planner = await t.login("planner");
  op = await t.login("op");
  customerId = (await t.db.customer.findUniqueOrThrow({ where: { code: "A012" } })).id;
  print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  const cat = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds: [print] }).expect(201)).body.data.id;
  machine = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: cat }).expect(201)).body.data.id;
  await admin.put(`/planning/machine-categories/${cat}/operators`, { userIds: [o.id] }).expect(200);
  await admin.put(`/planning/machines/${machine}/rates`, { rates: [{ processId: print, rate: 100, rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 20 }] }).expect(200);
  for (const s of [{ code: "DAY", name: "Day", startTime: "06:00", endTime: "18:00" }, { code: "NIGHT", name: "Night", startTime: "18:00", endTime: "06:00" }]) await admin.post("/planning/shifts", { ...s, weekdays: [1, 2, 3, 4, 5, 6, 7] }).expect(201);
  routineId = (await admin.post("/shopfloor/routines", { code: "R1", name: "Print only", processIds: [print] }).expect(201)).body.data.id;
  await admin.post("/materials", { code: "PP-80", description: "PP white 80", uom: "M2" }).expect(201);
});

async function partCode(description: string, details: object = {}) {
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f80" } }).png().toBuffer();
  const fileId = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  return (await admin.post("/boms", { customerCode: "A012", fileId, labelDescription: description, materials: ["PP-80 PP white 80"], colourCount: 4, labelHeightMm: 47, labelWidthMm: 47, labelRound: true, ...details }).expect(201)).body.data as { id: string; fatherCode: string };
}
const PRICES = [{ moq: 5000, unitPrice: "0.08" }, { moq: 15000, unitPrice: "0.063" }];
const quoteBody = (bomIds: string[], prices: object[] = PRICES) => ({ customerId, quoteDate: "2026-11-10", attn: "Purchasing", items: bomIds.map((bomId) => ({ bomId, form: "SHEET", uom: "PCS", prices })) });
async function quotation(bomIds: string[], prices?: object[]) {
  const id = (await sales.post("/sales/quotations", quoteBody(bomIds, prices)).expect(201)).body.data.id as string;
  await sales.post(`/sales/quotations/${id}/issue`).expect(200);
  return id;
}
const transfer = async (id: string) => (await sales.post(`/sales/quotations/${id}/transfer`).expect(200)).body.data as { partCode: string; productId: string; created: boolean }[];
async function releaseCard(productId: string, withRoutine = true) {
  const card = (await planner.get(`/products/${productId}`).expect(200)).body.data.draft;
  await planner.patch(`/products/${productId}/cards/${card.id}`, { spec: { ...card.spec, winding: "3", bomDetail: card.component.lines.map((l: { sonCode: string }) => ({ sonCode: l.sonCode, manualQpa: 0.01 })) }, ...(withRoutine ? { routineId } : {}) }).expect(200);
  await planner.post(`/products/${productId}/cards/${card.id}/release`).expect(200);
}
/** A label with an issued quotation and a released Master Card. */
async function readyLabel(description = "Round lid label", withRoutine = true) {
  const bom = await partCode(description);
  const [card] = await transfer(await quotation([bom.id]));
  await releaseCard(card!.productId, withRoutine);
  return bom;
}
const orderBody = (lines: object[]) => ({ customerId, orderDate: "2026-11-10", customerPoNo: "PO-9", lines });
const newOrder = async (lines: object[]) => (await sales.post("/sales/orders", orderBody(lines)).expect(201)).body.data.id as string;
const send = async (id: string) => (await sales.post(`/sales/orders/${id}/send`).expect(200)).body.data.productionJobOrders as { id: string; pjoNo: string }[];
const pjoOf = async (id: string) => (await planner.get(`/planning/production-job-orders/${id}`).expect(200)).body.data;

describe("round label on the Part Code", () => {
  it("keeps the diameter as height and width, and refuses two different sizes", async () => {
    const bom = await partCode("Round lid label");
    expect((await admin.get(`/boms/${bom.id}`).expect(200)).body.data.artwork).toMatchObject({ labelRound: true, labelHeightMm: 47, labelWidthMm: 47 });
    const bad = await admin.patch(`/boms/${bom.id}/artwork`, { labelWidthMm: 50 });
    const res = bad.status === 404 ? await admin.post(`/boms/${bom.id}/artwork`, { labelWidthMm: 50 }) : bad;
    expect(res.status).toBe(422);
    expect(res.body.issues[0].path).toBe("labelHeightMm");
  });
});

describe("quotation", () => {
  it("takes the label from the Part Code, prices by MOQ and keeps its revisions", async () => {
    const bom = await partCode("Round lid label");
    const id = await quotation([bom.id]);
    const q = (await sales.get(`/sales/quotations/${id}`).expect(200)).body.data;
    expect(q).toMatchObject({ quotationNo: "QT-2026-00001", revisionNo: 0, status: "ISSUED", customerName: "Test customer A012" });
    expect(q.items[0]).toMatchObject({ partCode: bom.fatherCode, measurement: "47 mm diameter", materials: ["PP-80 PP white 80"], colourCount: 4, form: "SHEET", prices: [{ moq: "5000", unitPrice: "0.08" }, { moq: "15000", unitPrice: "0.063" }], masterCard: null });
    // Issued = frozen: a change is a new revision, and issuing it replaces the old one.
    expect((await sales.put(`/sales/quotations/${id}`, quoteBody([bom.id])).expect(422)).body.code).toBe("QUOTATION_NOT_DRAFT");
    const r1 = (await sales.post(`/sales/quotations/${id}/revise`).expect(201)).body.data;
    expect(r1.revisionNo).toBe(1);
    expect((await sales.post(`/sales/quotations/${id}/revise`).expect(422)).body.code).toBe("DRAFT_EXISTS");
    await sales.put(`/sales/quotations/${r1.id}`, quoteBody([bom.id], [{ moq: 5000, unitPrice: 0.09 }])).expect(200);
    await sales.post(`/sales/quotations/${r1.id}/issue`).expect(200);
    expect((await sales.get(`/sales/quotations/${id}`).expect(200)).body.data.status).toBe("SUPERSEDED");
    expect((await sales.get("/sales/quotations").expect(200)).body.data).toHaveLength(1);
  });

  it("refuses the same MOQ twice, no price, and people without the permission", async () => {
    const bom = await partCode("Round lid label");
    const twice = await sales.post("/sales/quotations", quoteBody([bom.id], [PRICES[0]!, PRICES[0]!])).expect(422);
    expect(twice.body.issues[0].path).toBe("items.0.prices.1.moq");
    await sales.post("/sales/quotations", quoteBody([bom.id], [])).expect(422);
    await planner.get("/sales/quotations").expect(403);
    await op.get("/sales/orders").expect(403);
  });

  it("Sales makes a new Part Code from the quotation form and quotes it", async () => {
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#08f" } }).png().toBuffer();
    const fileId = (await sales.upload("label.png", png).expect(201)).body.data.file.id;
    const next = (await sales.get("/boms/next-part-code?customerCode=A012").expect(200)).body.data.partCode;
    const bom = (await sales.post("/boms", { customerCode: "A012", fileId, labelDescription: "New from quotation" }).expect(201)).body.data;
    expect(bom.fatherCode).toBe(next);
    const [card] = await transfer(await quotation([bom.id]));
    expect(card).toMatchObject({ partCode: next, created: true });
  });

  it("transfers to one draft Master Card per Part Code, never a second one, without prices", async () => {
    const [a, b] = [await partCode("Round lid label"), await partCode("Side label", { labelRound: false, labelHeightMm: 30, labelWidthMm: 50 })];
    const draft = (await sales.post("/sales/quotations", quoteBody([a.id])).expect(201)).body.data.id;
    expect((await sales.post(`/sales/quotations/${draft}/transfer`).expect(422)).body.code).toBe("QUOTATION_NOT_ISSUED");
    const first = await transfer(await quotation([a.id]));
    expect(first).toMatchObject([{ partCode: a.fatherCode, created: true }]);
    const second = await transfer(await quotation([a.id, b.id]));
    expect(second.map((x) => x.created)).toEqual([false, true]);
    expect(second[0]!.productId).toBe(first[0]!.productId);
    expect(await t.db.masterCardRevision.count()).toBe(2);
    const card = (await planner.get(`/products/${first[0]!.productId}`).expect(200)).body.data.draft;
    expect(card.spec).toMatchObject({ customerCode: "A012", labelHeightMm: 47, labelWidthMm: 47, afrfColor: "4C", afrfForm: "Sheet" });
    expect(card.component.lines).toMatchObject([{ materialCode: "PP-80" }]);
    expect(JSON.stringify(card)).not.toContain("0.08");
    expect(await t.db.demoTransfer.count()).toBe(3);
  });
});

describe("sales order", () => {
  it("takes the tier the quantity reaches", () => {
    const tiers = [{ moq: 15000, unitPrice: 0.063 }, { moq: 5000, unitPrice: 0.08 }];
    expect([4999, 5000, 8000, 15000].map((n) => tierFor(tiers, n)?.unitPrice ?? null)).toEqual([null, 0.08, 0.08, 0.063]);
  });

  it("needs a released Master Card and a price below the lowest MOQ", async () => {
    const bom = await partCode("Round lid label");
    const [card] = await transfer(await quotation([bom.id]));
    const line = { bomId: bom.id, quantity: 8000, deliveryDate: "2026-11-20" };
    const early = await sales.post("/sales/orders", orderBody([line])).expect(422);
    expect(early.body.issues[0].message).toContain("no released Master Card");
    await releaseCard(card!.productId);
    const label = (await sales.get(`/sales/labels?customerId=${customerId}`).expect(200)).body.data[0];
    expect(label).toMatchObject({ partCode: bom.fatherCode, uom: "PCS", measurement: "47 mm diameter", masterCard: { revisionNo: 1, form: "Sheet" } });

    const below = await sales.post("/sales/orders", orderBody([{ ...line, quantity: 1000 }])).expect(422);
    expect(below.body.issues[0]).toMatchObject({ path: "lines.0.unitPrice", message: "Below the lowest quoted MOQ (5000): enter the price" });
    const id = await newOrder([line, { ...line, quantity: 1000, unitPrice: "0.12" }]);
    const o = (await sales.get(`/sales/orders/${id}`).expect(200)).body.data;
    expect(o.lines).toMatchObject([
      { unitPrice: "0.08", amount: "640.00", priceSource: "QT-2026-00001, from 5000", pjo: null },
      { unitPrice: "0.12", amount: "120.00", priceSource: null },
    ]);
  });

  it("makes one draft Production Job Order per line with estimated dates", async () => {
    const bom = await readyLabel();
    const id = await newOrder([{ bomId: bom.id, quantity: 6000, deliveryDate: "2026-11-20" }, { bomId: bom.id, quantity: 6000, deliveryDate: "2026-11-25" }]);
    const made = await send(id);
    expect(made.map((m) => m.pjoNo)).toEqual(["P26-00001-01", "P26-00001-02"]);
    const [a, b] = [await pjoOf(made[0]!.id), await pjoOf(made[1]!.id)];
    expect(a).toMatchObject({ status: "DRAFT", splitJobs: false, orderQty: "6000", customerRef: "Test customer A012", customerPoRef: "PO-9", salesOrderRef: "SO2600000001", salesOrder: { id }, workOrders: [], route: ["Printing"], plan: null });
    // 20 min setup + 60 min run, the second order behind the first (same machine).
    const now = t.clock.now().getTime();
    const min = (v: string) => (new Date(v).getTime() - now) / 60_000;
    expect([min(a.estimate.start), min(a.estimate.end)]).toEqual([0, 80]);
    expect(min(b.estimate.start)).toBe(80);
    expect(b.estimate.note).toBeNull();
    // Nothing is planned or requested by an estimate.
    expect(await t.db.scheduleRun.count()).toBe(0);
    expect(await t.db.materialRequisition.count()).toBe(0);
    expect((await sales.post(`/sales/orders/${id}/send`).expect(422)).body.code).toBe("NOTHING_TO_SEND");
    expect((await sales.put(`/sales/orders/${id}`, orderBody([{ bomId: bom.id, quantity: 1, deliveryDate: "2026-11-20" }])).expect(422)).body.code).toBe("SALES_ORDER_NOT_DRAFT");
  });

  it("takes the delivery date from production, and an earlier one only for an urgent customer", async () => {
    const bom = await readyLabel();
    const ask = async (lines: object[], by = sales) => (await by.post("/sales/delivery-dates", { lines }).expect(200)).body.data;
    // 20 min setup + 100 labels a minute, on a machine that never stops: 6 000 = 80 min, 720 000 = 5 days and 20 min.
    const now = t.clock.now().getTime();
    const [small] = await ask([{ bomId: bom.id, quantity: 6000 }]);
    expect(small).toMatchObject({ date: dayKey(new Date(now + 80 * 60_000)), note: null, steps: [{ process: "Printing", machine: "FX-01", setupMinutes: 20, runMinutes: 60 }], ahead: [], pushed: [] });
    // 0.01 m² a label; nothing at the WMS, then 100 m² that the first line takes.
    expect(small.materials).toMatchObject([{ code: "PP-80", uom: "M2", need: "60", free: "0", short: "60" }]);
    const material = await t.db.material.findUniqueOrThrow({ where: { code: "PP-80" } });
    await t.db.demoStockLot.create({ data: { materialId: material.id, lotRef: "L1", uom: "M2", status: "AVAILABLE", receivedQty: 100, onHandQty: 100, bookedQty: 10, receivedAt: t.clock.now(), receivedById: material.id } });
    const shared = await ask([{ bomId: bom.id, quantity: 6000 }, { bomId: bom.id, quantity: 6000 }]);
    expect(shared.map((x: { materials: { free: string; short: string }[] }) => [x.materials[0]!.free, x.materials[0]!.short])).toEqual([["90", "0"], ["30", "30"]]);
    const [first, second] = await ask([{ bomId: bom.id, quantity: 720_000 }, { bomId: bom.id, quantity: 720_000 }]);
    expect(first.date).toBe(dayKey(new Date(now + 7220 * 60_000)));
    expect(second.date).toBe(dayKey(new Date(now + 14_440 * 60_000)));
    expect(await t.db.scheduleRun.count()).toBe(0);
    await op.post("/sales/delivery-dates", { lines: [{ bomId: bom.id, quantity: 1 }] }).expect(403);

    // Not earlier than production's date, and urgent only with a reason.
    const line = { bomId: bom.id, quantity: 720_000, deliveryDate: dayKey(new Date(now + 24 * 3_600_000)) };
    const early = await sales.post("/sales/orders", orderBody([line])).expect(422);
    expect(early.body.issues).toMatchObject([{ path: "lines.0.deliveryDate", message: expect.stringContaining("Production is ready on") }]);
    expect((await sales.post("/sales/orders", orderBody([{ ...line, urgent: true }])).expect(422)).body.issues).toMatchObject([{ path: "lines.0.urgentReason" }]);
    expect((await sales.post("/sales/orders", orderBody([{ ...line, urgent: true, urgentReason: "Launch", deliveryDate: "2020-01-01" }])).expect(422)).body.issues).toMatchObject([{ path: "lines.0.deliveryDate", message: "This day has passed" }]);

    // A later day needs no reason and keeps the normal priority.
    const later = await newOrder([{ ...line, deliveryDate: dayKey(new Date(now + 40 * 24 * 3_600_000)) }]);
    expect((await sales.get(`/sales/orders/${later}`).expect(200)).body.data.lines).toMatchObject([{ urgent: false, suggestedDate: `${first.date}T00:00:00.000Z` }]);

    const normal = await newOrder([{ ...line, deliveryDate: first.date }]);
    const waiting = await newOrder([{ ...line, deliveryDate: first.date }]);
    const urgent = await newOrder([{ ...line, urgent: true, urgentReason: "Launch moved forward" }]);
    expect((await sales.get(`/sales/orders/${urgent}`).expect(200)).body.data.lines).toMatchObject([{ urgent: true, urgentReason: "Launch moved forward", deliveryDate: `${line.deliveryDate}T00:00:00.000Z`, suggestedDate: `${first.date}T00:00:00.000Z` }]);
    const [n] = await send(normal);
    // The second draft was promised the same day: now it is behind the first one.
    const moved = await sales.post(`/sales/orders/${waiting}/send`).expect(422);
    expect(moved.body.code).toBe("DELIVERY_DATE_MOVED");
    // Behind the order just sent, but as soon as that one when it is put first.
    expect((await ask([line]))[0]).toMatchObject({ date: second.date, urgentDate: first.date, ahead: [{ no: n!.pjoNo }], pushed: [{ no: n!.pjoNo, becomesLate: true }] });
    const [u] = await send(urgent);
    expect((await pjoOf(n!.id)).priority).toBe("NORMAL");
    expect((await pjoOf(u!.id)).priority).toBe("URGENT");
  });

  it("says why production has no date, and then only an urgent order can be saved", async () => {
    const bom = await readyLabel("Round lid label", false);
    const line = { bomId: bom.id, quantity: 6000, deliveryDate: "2026-11-30" };
    expect((await sales.post("/sales/delivery-dates", { lines: [line] }).expect(200)).body.data[0]).toMatchObject({ date: null, urgentDate: null, note: expect.stringContaining("no routine") });
    expect((await sales.post("/sales/orders", orderBody([line])).expect(422)).body.issues[0].message).toContain("Production can't work out a date");
    await newOrder([{ ...line, urgent: true, urgentReason: "Agreed with the planner" }]);
  });

  it("cancels its draft orders, not a released one, and can send a cancelled line again", async () => {
    const bom = await readyLabel();
    const id = await newOrder([{ bomId: bom.id, quantity: 6000, deliveryDate: "2026-11-20" }]);
    const [first] = await send(id);
    await planner.post(`/planning/production-job-orders/${first!.id}/release`).expect(200);
    expect((await sales.post(`/sales/orders/${id}/cancel`).expect(422)).body.code).toBe("PJO_RELEASED");
    await planner.post(`/planning/production-job-orders/${first!.id}/cancel`, { reason: "Wrong quantity" }).expect(200);
    const [again] = await send(id);
    expect(again!.id).not.toBe(first!.id);
    await sales.post(`/sales/orders/${id}/cancel`, { reason: "Customer cancelled" }).expect(200);
    expect((await pjoOf(again!.id)).status).toBe("CANCELLED");
  });
});

describe("one Production Job Order, one job", () => {
  async function draftPjo(orderQty = 1000) {
    const bom = await readyLabel();
    return (await planner.post("/planning/production-job-orders", { bomId: bom.id, orderQty, uom: "PCS", requiredDate: "2026-11-20" }).expect(201)).body.data as { id: string; pjoNo: string };
  }

  it("release makes the one released job with the order's number and full quantity", async () => {
    const pjo = await draftPjo();
    expect((await admin.post("/planning/work-orders", { pjoId: pjo.id, quantity: 100, processIds: [print] }).expect(422)).body.code).toBe("PJO_NOT_SPLIT");
    await planner.post(`/planning/production-job-orders/${pjo.id}/release`).expect(200);
    const p = await pjoOf(pjo.id);
    expect(p.workOrders).toMatchObject([{ woNo: pjo.pjoNo, status: "RELEASED", quantity: "1000" }]);
    expect(p.estimate.start).not.toBeNull();
    expect((await admin.post(`/planning/work-orders/${p.workOrders[0].id}/cancel`).expect(422)).body.code).toBe("PJO_NOT_SPLIT");
    // It gets its place in the plan by itself once the material is ready; the page then shows the plan.
    expect(p.plan).toBeNull();
    const mrsId = p.material.mrs[0].id;
    const line = (await admin.get(`/wms/requests/${mrsId}`).expect(200)).body.data.lines[0];
    await admin.post("/wms/stock", { materialId: line.materialId, lotRef: "L1", qty: Number(line.requested), uom: line.uom }).expect(201);
    await admin.post(`/wms/requests/${mrsId}/check`).expect(200);
    expect((await pjoOf(pjo.id)).plan).toMatchObject({ runNo: "SCH-2026-00001" });
  });

  it("asks for the route when the Master Card has no routine", async () => {
    const bom = await readyLabel("No routine label", false);
    const id = (await planner.post("/planning/production-job-orders", { bomId: bom.id, orderQty: 100, uom: "PCS" }).expect(201)).body.data.id;
    expect((await pjoOf(id)).estimate).toMatchObject({ start: null, note: expect.stringContaining("no routine") });
    await planner.post(`/planning/production-job-orders/${id}/release`).expect(422);
    expect((await pjoOf(id)).status).toBe("DRAFT");
    await planner.post(`/planning/production-job-orders/${id}/release`, { routineId }).expect(200);
  });

  it("is finished in one go once every process is done", async () => {
    const pjo = await draftPjo();
    await planner.post(`/planning/production-job-orders/${pjo.id}/release`).expect(200);
    const released = await pjoOf(pjo.id);
    const woId = released.workOrders[0].id;
    // The MRS made at the release: booked by the demo WMS and issued.
    const mrsId = released.material.mrs[0].id;
    const line = (await admin.get(`/wms/requests/${mrsId}`).expect(200)).body.data.lines[0];
    const materialId = (await t.db.material.findUniqueOrThrow({ where: { code: line.materialCode } })).id;
    await admin.post("/wms/stock", { materialId, lotRef: "L1", qty: line.requested, uom: line.uom }).expect(201);
    await admin.post(`/wms/requests/${mrsId}/check`).expect(200);
    await admin.post(`/material/lines/${line.lineId}/issue`, { qty: line.requested, clientTxnId: randomUUID() }).expect(201);
    const check = async () => (await admin.get(`/planning/completion/${pjo.id}`)).body.data;
    const s = (await op.post("/shopfloor/check-in", { machineId: machine, workOrderId: woId, clientTxnId: randomUUID() }).expect(201)).body.data.sessionId;
    expect((await check()).blockers).toContain("Not every process is completed yet: Printing.");
    await op.post(`/shopfloor/sessions/${s}/check-out`, { type: "COMPLETED", totalGood: 1000, totalReject: 0, clientTxnId: randomUUID() }).expect(200);
    const ready = await check();
    expect(ready).toMatchObject({ blockers: [], warnings: [], goodOutput: "1000" });
    await admin.post(`/planning/completion/${pjo.id}/complete`, {}).expect(200);
    const done = await pjoOf(pjo.id);
    expect(done).toMatchObject({ status: "CLOSED", workOrders: [{ status: "COMPLETED" }] });
  });
});
