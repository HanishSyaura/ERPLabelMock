import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** An order starts when its material is ready and its planned day has come; the plan follows the material (user request 2026-12-23). */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let admin: Api, planner: Api, store: Api, qc: Api, op: Api;
let sup: Api, fx1: string;
let customerId: string, routineId: string, pp: string, ink: string;

beforeEach(async () => {
  await t.createAdmin();
  for (const [name, role] of [["planner", "PRODUCTION_PLANNER"], ["store", "MATERIAL_CONTROLLER"], ["qc", "QC_SUPERVISOR"], ["op", "PRODUCTION_OPERATOR"]] as const) await t.createUser(name, [role]);
  [admin, planner, store, qc, op] = [await t.login("admin"), await t.login("planner"), await t.login("store"), await t.login("qc"), await t.login("op")];
  customerId = (await t.db.customer.findUniqueOrThrow({ where: { code: "A012" } })).id;
  const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  const flexo = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds: [print] }).expect(201)).body.data.id;
  fx1 = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: flexo }).expect(201)).body.data.id;
  // 8,000 labels take two hours; one shift of 8 hours a day.
  await admin.put(`/planning/machines/${fx1}/rates`, { rates: [{ processId: print, rate: 4000, rateUom: "PCS", ratePer: "HOUR", setupMinutes: 0 }] }).expect(200);
  await admin.post("/planning/shifts", { code: "DAY", name: "Day", startTime: "14:00", endTime: "22:00", weekdays: [1, 2, 3, 4, 5, 6, 7] }).expect(201);
  await admin.put(`/planning/machine-categories/${flexo}/operators`, { userIds: [(await t.db.user.findUniqueOrThrow({ where: { username: "op" } })).id] }).expect(200);
  await t.createUser("sup", ["PRODUCTION_SUPERVISOR"]);
  sup = await t.login("sup");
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
interface Job { pjoId: string; mrsId: string; woId: string; no: string }
async function job(bomId: string, orderQty = 8000, extra: object = {}): Promise<Job> {
  const o = await order(bomId, orderQty, extra);
  const wo = await t.db.workOrder.findFirstOrThrow({ where: { pjoId: o.pjoId } });
  return { ...o, woId: wo.id, no: wo.woNo };
}
const plan = async () => {
  const run = await t.db.scheduleRun.findFirst({ where: { status: "APPLIED" }, include: { operations: { orderBy: { plannedStart: "asc" }, include: { workOrder: { select: { woNo: true } } } } } });
  return run && { ...run, order: run.operations.map((o) => o.workOrder.woNo) };
};
const checkIn = (j: Job, by = op) => by.post("/shopfloor/check-in", { machineId: fx1, workOrderId: j.woId, clientTxnId: randomUUID() });
/** The operator scans the booked material of the job, then starts it. */
const start = async (j: Job, by = op) => {
  expect((await checkIn(j, by).expect(422)).body.code).toBe("ISSUE_MATERIAL_FIRST");
  for (const l of (await request(j.mrsId)).lines) await op.post(`/material/lines/${l.lineId}/issue`, { qty: l.requested, clientTxnId: randomUUID() }).expect(201);
  return checkIn(j, by).expect(201);
};
const finish = (sessionId: string, totalGood: number) => op.post(`/shopfloor/sessions/${sessionId}/check-out`, { type: "COMPLETED", totalGood, totalReject: 0, clientTxnId: randomUUID() }).expect(200);
const codes = async (j: Job) => (await planner.get(`/planning/work-orders/${j.woId}`).expect(200)).body.data.startBlockers.map((b: { code: string }) => b.code);

describe("material", () => {
  it("keeps an order out of the plan and off the machine until every line is booked; the next one goes first", async () => {
    const bom = await label();
    const a = await job(bom, 8000, { priority: "HIGH" });
    const b = await job(bom, 4000);
    expect(await plan()).toBeNull();
    expect((await checkIn(a).expect(422)).body).toMatchObject({ code: "WAITING_FOR_MATERIAL" });
    // 40 M2: not enough for A, enough for B.
    await stock(pp, "L1", 40).expect(201);
    expect(await check(b.mrsId)).toBe("READY");
    expect(await check(a.mrsId)).toBe("SHORT");
    expect((await plan())!.order).toEqual([b.no]);
    expect(await codes(a)).toEqual(["WAITING_FOR_MATERIAL"]);
    expect((await planner.get(`/planning/production-job-orders/${a.pjoId}`).expect(200)).body.data.material.waiting).toContain("short of material");
    // The planner's own run leaves A out as well and says why; it can't be pushed in as urgent.
    const own = (await planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    expect(own.summary.unscheduled).toMatchObject([{ woNo: a.no, reason: "WAITING_FOR_MATERIAL" }]);
    expect((await planner.post("/planning/schedule/urgent", { workOrderId: a.woId, reason: "Rush" }).expect(422)).body.code).toBe("WAITING_FOR_MATERIAL");
    expect((await op.get(`/shopfloor/machines/${fx1}/eligible-work-orders`).expect(200)).body.data.map((w: { woNo: string }) => w.woNo)).toEqual([b.no]);
    const s = (await start(b)).body.data.sessionId;

    // Material arrives while B runs: A is planned by itself, after B, which goes on.
    const prId = await raise(a.mrsId);
    await receive(prId, 80, "L2").then((r) => expect(r.status).toBe(200));
    const now = (await plan())!;
    expect(now.order).toEqual([b.no, a.no]);
    expect(now.reason).toContain(a.no);
    expect((await t.db.productionSession.findUniqueOrThrow({ where: { id: s } })).status).toBe("RUNNING");
    // The planner's older draft can't undo it.
    expect((await planner.post(`/planning/schedule/runs/${own.id}/apply`).expect(422)).body.code).toBe("RUN_STALE");
    await finish(s, 4000);
    await start(a);
  });

  it("puts the returning order in by priority, then required date", async () => {
    const bom = await label();
    const late = await job(bom, 4000, { requiredDate: "2027-02-20" });
    const soon = await job(bom, 4000, { requiredDate: "2027-02-10" });
    const high = await job(bom, 4000, { requiredDate: "2027-02-25", priority: "HIGH" });
    for (const j of [late, soon, high]) {
      await stock(pp, `L-${j.no}`, 40).expect(201);
      await check(j.mrsId);
    }
    expect((await plan())!.order).toEqual([high.no, soon.no, late.no]);
  });

  it("counts a lot that needs IQC only after it passed", async () => {
    const a = await job(await label({ "INK-Q": 0.01 }));
    await check(a.mrsId);
    const inspNo = (await receive(await raise(a.mrsId), 80, "K1")).body.data.atIqc[0];
    expect((await checkIn(a).expect(422)).body.title).toContain("at IQC");
    expect(await plan()).toBeNull();
    const { id } = await t.db.qcInspection.findUniqueOrThrow({ where: { inspNo } });
    await qc.post(`/qc/inspections/${id}/check-out`, { results: [] }).expect(200);
    expect((await plan())!.order).toEqual([a.no]);
    await start(a);
  });

  it("plans the order that gets the stock of a cancelled one", async () => {
    const bom = await label();
    const [a, b] = [await job(bom), await job(bom)];
    await stock(pp, "L1", 80).expect(201);
    expect(await check(a.mrsId)).toBe("READY");
    expect(await check(b.mrsId)).toBe("SHORT");
    await planner.post(`/planning/production-job-orders/${a.pjoId}/cancel`, { reason: "Customer stopped it" }).expect(200);
    expect((await plan())!.order).toEqual([b.no]);
    await start(b);
  });

  it("does nothing while the plan is right, and waits when no MRS asks for the material any more", async () => {
    const a = await job(await label());
    await stock(pp, "L1", 80).expect(201);
    await check(a.mrsId);
    const runs = await t.db.scheduleRun.count();
    await stock(pp, "L9", 500).expect(201);
    expect(await t.db.scheduleRun.count()).toBe(runs);
    await planner.post(`/material/requisitions/${a.mrsId}/cancel`, { reason: "Wrong quantity" }).expect(200);
    expect((await plan())!.order).toEqual([]);
    expect((await checkIn(a).expect(422)).body.code).toBe("WAITING_FOR_MATERIAL");
  });
});

describe("planned day", () => {
  it("lets an order start any time on its day, earlier only with a supervisor", async () => {
    const bom = await label();
    await stock(pp, "L1", 1000).expect(201);
    // A fills today; B is planned for tomorrow.
    const a = await job(bom, 32_000);
    await check(a.mrsId);
    const b = await job(bom, 8000);
    await check(b.mrsId);
    expect((await plan())!.order[0]).toBe(a.no);
    expect(await codes(a)).toEqual([]);
    expect((await checkIn(b).expect(422)).body.code).toBe("NOT_PLANNED_YET");
    const early = (by: Api, j: Job, body: object = { reason: "Press is free, customer waits" }) => by.post(`/planning/work-orders/${j.woId}/early-start`, body);
    await early(op, b).expect(403);
    await early(sup, b, {}).expect(422);
    expect((await early(sup, a).expect(422)).body.code).toBe("NOT_NEEDED");
    await early(sup, b).expect(200);
    expect(await t.db.auditLog.count({ where: { action: "EARLY_START_ALLOWED", recordRef: b.no } })).toBe(1);
    await start(b);
  });

  it("starts on the day itself without a supervisor", async () => {
    const bom = await label();
    await stock(pp, "L1", 1000).expect(201);
    const a = await job(bom, 32_000);
    await check(a.mrsId);
    const b = await job(bom, 8000);
    await check(b.mrsId);
    await checkIn(b).expect(422);
    t.clock.advance(24 * 3_600_000);
    op = await t.login("op");
    store = await t.login("store");
    await start(b);
  });

  it("never lets a supervisor skip the material", async () => {
    const a = await job(await label());
    expect((await sup.post(`/planning/work-orders/${a.woId}/early-start`, { reason: "Rush" }).expect(422)).body.code).toBe("NOT_NEEDED");
    expect((await checkIn(a, sup).expect(422)).body.code).toBe("WAITING_FOR_MATERIAL");
  });
});
