import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Release -> MRS made and sent to the demo WMS -> stock booked -> purchase request for the rest -> received (user request 2026-12-23). */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let admin: Api, planner: Api, store: Api, qc: Api, op: Api;
let customerId: string, routineId: string, pp: string, ink: string;

beforeEach(async () => {
  await t.createAdmin();
  for (const [name, role] of [["planner", "PRODUCTION_PLANNER"], ["store", "MATERIAL_CONTROLLER"], ["qc", "QC_SUPERVISOR"], ["op", "PRODUCTION_OPERATOR"]] as const) await t.createUser(name, [role]);
  [admin, planner, store, qc, op] = [await t.login("admin"), await t.login("planner"), await t.login("store"), await t.login("qc"), await t.login("op")];
  customerId = (await t.db.customer.findUniqueOrThrow({ where: { code: "A012" } })).id;
  const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  routineId = (await admin.post("/shopfloor/routines", { code: "R1", name: "Print only", processIds: [print] }).expect(201)).body.data.id;
  pp = (await admin.post("/materials", { code: "PP-80", description: "PP white 80", uom: "M2" }).expect(201)).body.data.id;
  ink = (await admin.post("/materials", { code: "INK-Q", description: "Ink checked at IQC", uom: "KG", requireIqc: true }).expect(201)).body.data.id;
});

/** A label with a released Master Card: 0.01 of each material per piece. */
async function label(materials: Record<string, number> = { "PP-80": 0.01 }) {
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f80" } }).png().toBuffer();
  const fileId = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bom = (await admin.post("/boms", { customerCode: "A012", fileId, labelDescription: "Lid label", materials: Object.keys(materials), colourCount: 4, labelHeightMm: 47, labelWidthMm: 47, labelRound: true }).expect(201)).body.data as { id: string };
  const quote = (await admin.post("/sales/quotations", { customerId, quoteDate: "2026-11-10", items: [{ bomId: bom.id, form: "SHEET", uom: "PCS", prices: [{ moq: 1, unitPrice: "0.08" }] }] }).expect(201)).body.data.id;
  await admin.post(`/sales/quotations/${quote}/issue`).expect(200);
  const productId = (await admin.post(`/sales/quotations/${quote}/transfer`).expect(200)).body.data[0].productId;
  const card = (await admin.get(`/products/${productId}`).expect(200)).body.data.draft;
  const bomDetail = card.component.lines.map((l: { sonCode: string; materialCode: string }) => ({ sonCode: l.sonCode, manualQpa: materials[l.materialCode] }));
  await admin.patch(`/products/${productId}/cards/${card.id}`, { spec: { ...card.spec, winding: "3", bomDetail }, routineId }).expect(200);
  await admin.post(`/products/${productId}/cards/${card.id}/release`).expect(200);
  return bom.id;
}
/** A released order and its MRS. */
async function order(bomId: string, orderQty = 8000, extra: object = {}) {
  const pjoId = (await planner.post("/planning/production-job-orders", { bomId, orderQty, uom: "PCS", ...extra }).expect(201)).body.data.id as string;
  await planner.post(`/planning/production-job-orders/${pjoId}/release`, {}).expect(200);
  const material = (await planner.get(`/planning/production-job-orders/${pjoId}`).expect(200)).body.data.material;
  return { pjoId, mrsId: material.mrs[0]?.id as string, material };
}
const stock = (materialId: string, lotRef: string, qty: number, uom = "M2") => store.post("/wms/stock", { materialId, lotRef, qty, uom });
const check = async (id: string) => (await store.post(`/wms/requests/${id}/check`).expect(200)).body.data.status as string;
const request = async (id: string) => (await store.get(`/wms/requests/${id}`).expect(200)).body.data;
const raise = async (id: string) => (await store.post(`/wms/requests/${id}/purchase-request`).expect(201)).body.data.id as string;
const prOf = async (id: string) => (await store.get(`/wms/purchase-requests/${id}`).expect(200)).body.data;
async function receive(prId: string, qty: number, lotRef: string) {
  const line = (await prOf(prId)).lines[0];
  return store.post(`/wms/purchase-requests/${prId}/receive`, { lines: [{ lineId: line.id, qty, lotRef }] });
}
const move = (path: string, lineId: string, body: object) => store.post(`/material/lines/${lineId}/${path}`, { clientTxnId: randomUUID(), ...body });
const lot = (lotRef: string) => t.db.demoStockLot.findFirstOrThrow({ where: { lotRef } });

describe("MRS at the release", () => {
  it("is made from the Master Card and sent to the WMS; the order names what no MRS asks for", async () => {
    const { pjoId, mrsId, material } = await order(await label());
    expect(material).toMatchObject({ mrs: [{ mrsNo: "MRS-2026-00001", status: "OPEN", wmsStatus: "REQUESTED" }], notRequested: [] });
    const x = await request(mrsId);
    expect(x).toMatchObject({ wmsStatus: "REQUESTED", lines: [{ materialCode: "PP-80", requested: "80", booked: "0", short: "80", toOrder: "80" }], log: [{ from: "MES", to: "WMS", message: "Material requested" }] });
    expect((await planner.get("/planning/production-job-orders").expect(200)).body.data[0].material).toBe("REQUESTED");
    // Nothing is booked before the WMS checked.
    await stock(pp, "L1", 100).expect(201);
    expect((await request(mrsId)).lines[0]).toMatchObject({ booked: "0", free: "100" });
    await planner.post(`/material/requisitions/${mrsId}/cancel`, { reason: "Raise it again" }).expect(200);
    expect((await planner.get(`/planning/production-job-orders/${pjoId}`).expect(200)).body.data.material).toEqual({ waiting: "Waiting for material: no MRS asks for it.", mrs: [], notRequested: ["PP-80"] });
  });

  it("is not sent by itself for an order split into Job Orders, but can be sent", async () => {
    const pjoId = (await planner.post("/planning/production-job-orders", { splitJobs: true, bomId: await label(), orderQty: 8000, uom: "PCS" }).expect(201)).body.data.id;
    await planner.post(`/planning/production-job-orders/${pjoId}/release`, {}).expect(200);
    const workOrderId = (await planner.post("/planning/work-orders", { pjoId, quantity: 8000 }).expect(201)).body.data.id;
    const line = (await planner.get(`/material/work-orders/${workOrderId}/mrs-template`).expect(200)).body.data.lines[0];
    const id = (await planner.post("/material/requisitions", { workOrderId, lines: [{ sonCodeId: line.sonCodeId, requestedQty: 80 }] }).expect(201)).body.data.id;
    await store.get(`/wms/requests/${id}`).expect(404);
    await planner.post(`/material/requisitions/${id}/send-to-wms`).expect(200);
    expect((await request(id)).wmsStatus).toBe("REQUESTED");
    expect((await planner.post(`/material/requisitions/${id}/send-to-wms`).expect(422)).body.code).toBe("MRS_SENT");
  });
});

describe("stock and purchase request", () => {
  it("books the oldest lot first, and a purchase request asks only for the rest", async () => {
    const { mrsId } = await order(await label());
    await stock(pp, "L1", 30).expect(201);
    t.clock.advance(60_000);
    await stock(pp, "L2", 20).expect(201);
    await stock(pp, "OTHER-UNIT", 500, "M").expect(201);
    expect(await check(mrsId)).toBe("SHORT");
    expect((await request(mrsId)).lines[0]).toMatchObject({ booked: "50", short: "30", toOrder: "30", lots: [{ lotRef: "L1", qty: "30" }, { lotRef: "L2", qty: "20" }] });
    const prId = await raise(mrsId);
    expect(await prOf(prId)).toMatchObject({ prNo: "PR-2026-00001", status: "OPEN", lines: [{ materialCode: "PP-80", qty: "30", remaining: "30" }] });
    expect((await request(mrsId)).wmsStatus).toBe("WAITING");
    expect((await store.post(`/wms/requests/${mrsId}/purchase-request`).expect(422)).body.code).toBe("NOTHING_SHORT");
    // Part of it, then more than the rest: the extra stays free.
    await receive(prId, 10, "L3").then((r) => expect(r.body.data.status).toBe("PARTIALLY_RECEIVED"));
    expect((await request(mrsId)).wmsStatus).toBe("WAITING");
    await receive(prId, 25, "L4").then((r) => expect(r.body.data.status).toBe("RECEIVED"));
    const done = await request(mrsId);
    expect(done).toMatchObject({ wmsStatus: "READY", lines: [{ booked: "80", short: "0", free: "5" }] });
    expect(done.log.map((l: { message: string }) => l.message)).toEqual(["Material ready", "Material received", "Part of the material received", "Waiting for material", "Purchase request raised", "Short of material", "Material requested"]);
    expect((await receive(prId, 1, "L5")).body.code).toBe("PR_CLOSED");
    expect((await planner.get(`/material/requisitions/${mrsId}`).expect(200)).body.data).toMatchObject({ wmsStatus: "READY", wms: { purchaseRequests: [{ status: "RECEIVED" }] } });
  });

  it("holds a lot that needs IQC until it passes, and orders again when it is rejected", async () => {
    const { mrsId } = await order(await label({ "INK-Q": 0.01 }));
    await check(mrsId);
    const prId = await raise(mrsId);
    const inspNo = (await receive(prId, 80, "K1")).body.data.atIqc[0];
    expect((await request(mrsId))).toMatchObject({ wmsStatus: "WAITING", lines: [{ booked: "0", atIqc: "80", toOrder: "0" }] });
    const insp = await t.db.qcInspection.findUniqueOrThrow({ where: { inspNo } });
    expect(insp).toMatchObject({ type: "IQC", lotRef: "K1", purchaseOrderRef: "PR-2026-00001", status: "IN_INSPECTION" });
    // 80 rejected: fails, waits for the decision, then goes back to the supplier.
    await qc.post(`/qc/inspections/${insp.id}/check-out`, { results: [], rejectQty: 80 }).expect(200);
    expect((await request(mrsId)).wmsStatus).toBe("WAITING");
    await qc.post(`/qc/inspections/${insp.id}/disposition`, { disposition: "RETURN_TO_SUPPLIER", note: "Wrong shade" }).expect(200);
    expect(await request(mrsId)).toMatchObject({ wmsStatus: "SHORT", lines: [{ toOrder: "80" }] });
    const second = await raise(mrsId);
    expect((await receive(second, 80, "K1")).body.issues[0].path).toBe("lines.0.lotRef");
    const again = (await receive(second, 80, "K2")).body.data.atIqc[0];
    const { id } = await t.db.qcInspection.findUniqueOrThrow({ where: { inspNo: again } });
    await qc.post(`/qc/inspections/${id}/check-out`, { results: [] }).expect(200);
    expect(await request(mrsId)).toMatchObject({ wmsStatus: "READY", lines: [{ booked: "80" }] });
  });

  it("gives free stock to the urgent order first, and to the next one when an order is cancelled", async () => {
    const bom = await label();
    const normal = await order(bom);
    const urgent = await order(bom, 8000, { priority: "URGENT" });
    for (const x of [normal, urgent]) expect(await check(x.mrsId)).toBe("SHORT");
    const prId = await raise(urgent.mrsId);
    await stock(pp, "L1", 100).expect(201);
    expect((await request(urgent.mrsId)).wmsStatus).toBe("READY");
    expect((await request(normal.mrsId)).lines[0]).toMatchObject({ booked: "20", short: "60" });
    await planner.post(`/planning/production-job-orders/${urgent.pjoId}/cancel`, { reason: "Customer stopped it" }).expect(200);
    expect(await request(urgent.mrsId)).toMatchObject({ status: "CANCELLED", wmsStatus: "RELEASED", lines: [{ booked: "0" }] });
    expect(await prOf(prId)).toMatchObject({ status: "CANCELLED" });
    expect((await request(normal.mrsId)).wmsStatus).toBe("READY");
    expect(Number((await lot("L1")).bookedQty)).toBe(80);
  });

  it("cancels a purchase request with a reason and is short again", async () => {
    const { mrsId } = await order(await label());
    const prId = await raise(mrsId);
    expect((await store.post(`/wms/purchase-requests/${prId}/cancel`, {}).expect(422)).body.issues[0].path).toBe("reason");
    await store.post(`/wms/purchase-requests/${prId}/cancel`, { reason: "Wrong material" }).expect(200);
    expect((await request(mrsId)).wmsStatus).toBe("SHORT");
  });

  it("never books one lot twice when two checks run at once", async () => {
    const bom = await label();
    const [a, b] = [await order(bom), await order(bom)];
    await stock(pp, "L1", 100).expect(201);
    await Promise.all([store.post(`/wms/requests/${a.mrsId}/check`), store.post(`/wms/requests/${b.mrsId}/check`)]);
    const booked = await t.db.demoBooking.aggregate({ _sum: { qty: true } });
    expect(Number(booked._sum.qty)).toBe(100);
    expect(Number((await lot("L1")).bookedQty)).toBe(100);
  });
});

describe("issue from the booking", () => {
  it("issues only booked stock, takes it off the lot and puts a return back", async () => {
    const { mrsId } = await order(await label());
    const lineId = (await request(mrsId)).lines[0].lineId;
    await stock(pp, "L1", 50).expect(201);
    t.clock.advance(60_000);
    await stock(pp, "L2", 50).expect(201);
    expect((await move("issue", lineId, { qty: 10 }).expect(422)).body.code).toBe("NOT_BOOKED");
    await check(mrsId);
    expect((await move("issue", lineId, { qty: 10 }).expect(422)).body.issues[0].path).toBe("lotRef");
    expect((await move("issue", lineId, { qty: 60, lotRef: "L1" }).expect(422)).body.issues[0].path).toBe("qty");
    const first = (await move("issue", lineId, { qty: 50, lotRef: "L1" }).expect(201)).body.data;
    expect(first.warnings).toEqual([]);
    // One lot left: it is filled in.
    await move("issue", lineId, { qty: 30 }).expect(201);
    expect((await t.db.materialTransaction.findMany({ orderBy: { id: "asc" } })).map((x) => x.lotRef)).toEqual(["L1", "L2"]);
    expect(await request(mrsId)).toMatchObject({ status: "ISSUED", wmsStatus: "READY", lines: [{ booked: "0", short: "0", free: "20" }] });
    expect((await store.get(`/material/lines/${lineId}/lots`).expect(200)).body.data.booked).toEqual([]);
    // Additional issue from free stock only; a return goes back to its lot.
    const reasonCodeId = (await admin.post("/material/reasons", { category: "ADDITIONAL_ISSUE", code: "TEST-X", description: "Test" }).expect(201)).body.data.id;
    expect((await move("additional-issue", lineId, { qty: 25, reasonCodeId }).expect(422)).body.code).toBe("NOT_IN_STOCK");
    await move("additional-issue", lineId, { qty: 5, reasonCodeId }).expect(201);
    expect((await move("return", lineId, { qty: 5 }).expect(422)).body.issues[0].path).toBe("lotRef");
    expect((await move("return", lineId, { qty: 51, lotRef: "L1" }).expect(422)).body.issues[0].path).toBe("qty");
    await move("return", lineId, { qty: 5, lotRef: "L2" }).expect(201);
    expect(Number((await lot("L2")).onHandQty)).toBe(20);
  });
});

describe("permissions", () => {
  it("lets the planner look, the store act, and the operator neither", async () => {
    const { mrsId } = await order(await label());
    await planner.get(`/wms/requests/${mrsId}`).expect(200);
    await planner.post(`/wms/requests/${mrsId}/check`).expect(403);
    await planner.post(`/wms/requests/${mrsId}/purchase-request`).expect(403);
    await op.get("/wms/stock").expect(403);
    expect((await store.get("/dashboard/notifications").expect(200)).body.data.some((n: { type: string }) => n.type === "Material requested")).toBe(true);
  });
});

describe("Issue by EPC from the WMS stock", () => {
  it("takes the lot of the scanned unit from the stock, refuses one that is not booked and gives a return back to both", async () => {
    const { mrsId } = await order(await label());
    await stock(pp, "L1", 60).expect(201);
    await check(mrsId);
    await stock(pp, "L2", 100).expect(201);
    await stock(pp, "L3", 100).expect(201);
    const unit = async (lotRef: string, qty: number) => (await store.post("/epc", { materialId: pp, qty, count: 1, lotRef, clientTxnId: randomUUID() }).expect(201)).body.data.units[0].epcNo as string;
    const [a, b, c] = [await unit("L1", 60), await unit("L2", 50), await unit("L3", 50)];
    const lineId = (await request(mrsId)).lines[0].lineId;
    // Booked: 60 of L1, 20 of L2. The lot comes from the unit, nobody types it.
    const r = (await move("issue", lineId, { qty: 60, epcNo: a }).expect(201)).body.data;
    expect(r.warnings).toEqual([]);
    expect(await t.db.materialTransaction.findFirstOrThrow({ where: { txnNo: r.txnNo } })).toMatchObject({ lotRef: "L1" });
    expect(Number((await lot("L1")).onHandQty)).toBe(0);
    expect((await move("issue", lineId, { qty: 20, epcNo: c }).expect(422)).body.issues[0]).toMatchObject({ path: "lotRef", message: expect.stringContaining("not booked") });
    // Refused by the WMS: nothing left the unit either.
    expect((await store.get(`/epc/scan/${c}`).expect(200)).body.data).toMatchObject({ remaining: "50", status: "AVAILABLE" });
    await move("issue", lineId, { qty: 20, epcNo: b }).expect(201);
    await move("return", lineId, { qty: 5, epcNo: b }).expect(201);
    expect((await store.get(`/epc/scan/${b}`).expect(200)).body.data).toMatchObject({ remaining: "35" });
    expect(Number((await lot("L2")).onHandQty)).toBe(85);
  });
});
