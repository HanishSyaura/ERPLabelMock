import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Supervisor corrections of recorded output: the entry stays, a reversing row and the right figures are added. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let n = 0;
const txn = () => `corr-txn-${Date.now()}-${++n}`;

interface World {
  admin: Api;
  op: Api;
  sup: Api;
  supId: string;
  press: string;
  slitter: string;
  wo: string;
  steps: string[];
  colour: string;
}
let w: World;

beforeEach(async () => {
  await t.createAdmin();
  const admin = await t.login("admin");
  const opUser = await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
  const supUser = await t.createUser("sup1", ["PRODUCTION_SUPERVISOR"]);
  const process = async (code: string, sequence: number) => (await admin.post("/planning/processes", { code, name: code, sequence }).expect(201)).body.data.id as string;
  const print = await process("PRINT", 10);
  const slit = await process("SLIT", 20);
  const machine = async (code: string, processId: string) => {
    const cat = (await admin.post("/planning/machine-categories", { code: `C-${code}`, name: code, processIds: [processId] }).expect(201)).body.data.id;
    await admin.put(`/planning/machine-categories/${cat}/operators`, { userIds: [opUser.id] }).expect(200);
    return (await admin.post("/planning/machines", { code, name: code, categoryId: cat }).expect(201)).body.data.id as string;
  };
  const press = await machine("FX-01", print);
  const slitter = await machine("SL-01", slit);
  const colour = (await admin.post("/qc/defects", { code: "CL-01", name: "Colour", category: "COLOUR" }).expect(201)).body.data.id;
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const stock = (await admin.post("/materials", { code: "PP330", description: "PP", uom: "M2" }).expect(201)).body.data.id;
  const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: "Label" }).expect(201)).body.data.id;
  await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: stock }] }).expect(201);
  const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 1000, uom: "PCS" }).expect(201)).body.data.id;
  await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
  const wo = (await admin.post("/planning/work-orders", { pjoId: pjo, quantity: 1000, processIds: [print, slit] }).expect(201)).body.data.id as string;
  await admin.post(`/planning/work-orders/${wo}/release`).expect(200);
  const steps = (await t.db.workOrderProcess.findMany({ where: { workOrderId: wo }, orderBy: { seq: "asc" } })).map((s) => s.id);
  w = { admin, op: await t.login("op1"), sup: await t.login("sup1"), supId: supUser.id, press, slitter, wo, steps, colour };
});

const setup = (qty: number) => ({ type: "SETUP", qty, unit: "PCS" });
const start = async (machineId = w.press) => (await w.op.post("/shopfloor/check-in", { machineId, workOrderId: w.wo, clientTxnId: txn() }).expect(201)).body.data.sessionId as string;
const output = (s: string, goodQty: number, waste: object[] = []) => w.op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty, waste, clientTxnId: txn() }).expect(201);
const checkOut = (s: string, body: object) => w.op.post(`/shopfloor/sessions/${s}/check-out`, { type: "PARTIAL", ...body, clientTxnId: txn() });
const done = (s: string, totalGood: number, waste: object[] = []) => checkOut(s, { type: "COMPLETED", totalGood, waste, remarks: "Short" }).expect(200);
const correct = (id: bigint | string, body: object, api = w.sup, clientTxnId = txn()) => api.post(`/shopfloor/outputs/${id}/corrections`, { goodQty: 0, reason: "Counter misread", ...body, clientTxnId });
const lastEntry = async () => (await t.db.productionOutput.findFirstOrThrow({ orderBy: { id: "desc" } })).id;
const totals = async (seq = 0) => {
  const s = await t.db.workOrderProcess.findUniqueOrThrow({ where: { id: w.steps[seq]! } });
  const sum = await t.db.productionOutput.aggregate({ where: { woProcessId: s.id }, _sum: { goodQty: true, rejectQty: true } });
  const waste = await t.db.productionWaste.aggregate({ where: { woProcessId: s.id }, _sum: { rejectQty: true } });
  const ses = await t.db.productionSession.aggregate({ where: { woProcessId: s.id }, _sum: { goodQty: true, rejectQty: true } });
  // Step, session, output rows and waste rows must always agree.
  expect([sum._sum.goodQty?.toString(), sum._sum.rejectQty?.toString()]).toEqual([s.goodQty.toString(), s.rejectQty.toString()]);
  expect([ses._sum.goodQty?.toString(), ses._sum.rejectQty?.toString()]).toEqual([s.goodQty.toString(), s.rejectQty.toString()]);
  expect(Number(waste._sum.rejectQty ?? 0)).toBe(Number(s.rejectQty));
  return [Number(s.goodQty), Number(s.rejectQty)];
};
const journey = async () => (await w.admin.get(`/planning/work-orders/${w.wo}/journey`).expect(200)).body.data.sessions;

describe("output corrections", () => {
  it("keeps the entry, adds a reversing row and the right figures at the production time, and audits it", async () => {
    const s = await start();
    await output(s, 800, [setup(50)]);
    const id = await lastEntry();
    const producedAt = (await t.db.productionOutput.findUniqueOrThrow({ where: { id } })).recordedAt;
    t.clock.advance(26 * 3600_000);
    w.sup = await t.login("sup1");
    w.admin = await t.login("admin");
    const r = await correct(id, { goodQty: 80, waste: [setup(50), { type: "RUNNING", qty: 20, unit: "PCS", defectCodeId: w.colour }] }).expect(201);
    expect(r.body.data).toMatchObject({ good: "80", reject: "70", sessionGood: "80", sessionReject: "70", processGood: "80" });
    expect(await totals()).toEqual([80, 70]);

    const rows = await t.db.productionOutput.findMany({ orderBy: { id: "asc" } });
    expect(rows.map((x) => [x.kind, Number(x.goodQty), Number(x.rejectQty)])).toEqual([["INTERIM", 800, 50], ["REVERSAL", -800, -50], ["CORRECTION", 80, 70]]);
    expect(rows.every((x) => x.recordedAt.getTime() === producedAt.getTime() && x.operatorId === rows[0]!.operatorId && x.machineId === w.press)).toBe(true);

    const [session] = await journey();
    expect(session).toMatchObject({ goodQty: "80", rejectQty: "70", unexplainedReject: "0" });
    expect(session.waste.map((x: { type: string; rejectQty: string }) => [x.type, x.rejectQty])).toEqual([["SETUP", "50"], ["RUNNING", "20"]]);
    expect(session.entries).toMatchObject([
      { id: String(id), goodQty: "800", correction: { reason: "Counter misread", goodQty: "80", rejectQty: "70" } },
      { kind: "CORRECTION", goodQty: "80", correction: null },
    ]);
    const log = await t.db.auditLog.findFirstOrThrow({ where: { action: "OUTPUT_CORRECTED" } });
    expect(log).toMatchObject({ userId: w.supId, remarks: "Counter misread", previous: { good: "800", reject: "50" }, next: { good: "80", reject: "70", sessionGood: "80" } });
  });

  it("needs the permission and a reason, and refuses a correction that changes nothing", async () => {
    await output(await start(), 100, [setup(5)]);
    const id = await lastEntry();
    await correct(id, { goodQty: 10 }, w.op).expect(403);
    expect((await correct(id, { goodQty: 10, reason: " " }).expect(422)).body.issues[0].path).toBe("reason");
    expect((await correct(id, { goodQty: 100, waste: [setup(5)] }).expect(422)).body.code).toBe("NOTHING_CHANGED");
    await correct("999999", { goodQty: 10 }).expect(404);
    // Only the cause was wrong: that is a correction too.
    await correct(id, { goodQty: 100, waste: [{ type: "SPLICE", qty: 5, unit: "PCS" }] }).expect(201);
    expect(await totals()).toEqual([100, 5]);
  });

  it("corrects an entry once; its replacement can be corrected, its reversal can't, and a retry applies once", async () => {
    await output(await start(), 100);
    const id = await lastEntry();
    const key = txn();
    await correct(id, { goodQty: 90 }, w.sup, key).expect(201);
    expect((await correct(id, { goodQty: 90 }, w.sup, key).expect(200)).body.data.replayed).toBe(true);
    expect((await correct(id, { goodQty: 70 }).expect(422)).body.code).toBe("ALREADY_CORRECTED");
    const reversal = await t.db.productionOutput.findFirstOrThrow({ where: { kind: "REVERSAL" } });
    expect((await correct(reversal.id, { goodQty: 70 }).expect(422)).body.code).toBe("NOT_CORRECTABLE");
    await correct(await lastEntry(), { goodQty: 70 }).expect(201);
    expect(await totals()).toEqual([70, 0]);
  });

  it("applies only one of two corrections sent at the same time", async () => {
    await output(await start(), 100);
    const id = await lastEntry();
    const rs = await Promise.all([correct(id, { goodQty: 90 }), correct(id, { goodQty: 80 })]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    await totals();
    expect(await t.db.productionOutput.count()).toBe(3);
  });

  it("cancels an entry recorded by mistake, and counts only standing entries", async () => {
    const s = await start();
    await output(s, 100);
    await output(s, 100, [setup(3)]);
    await correct(await lastEntry(), { goodQty: 0, reason: "Recorded twice" }).expect(201);
    expect(await totals()).toEqual([100, 0]);
    expect((await t.db.productionOutput.findMany()).map((x) => x.kind).sort()).toEqual(["INTERIM", "INTERIM", "REVERSAL"]);
    const [row] = (await w.admin.get("/shopfloor/output-summary?groupBy=machine").expect(200)).body.data;
    expect(row).toMatchObject({ good: "100", reject: "0", entries: 1 });
  });

  it("never takes back output the next process already used", async () => {
    await done(await start(), 1000);
    const id = await lastEntry();
    await output(await start(w.slitter), 600, [setup(50)]);
    const r = await correct(id, { goodQty: 649 }).expect(422);
    expect(r.body).toMatchObject({ code: "USED_BY_NEXT", title: "The next process already used 650 PCS of this output, so the good total can't drop to 649. Correct the next process first." });
    await correct(id, { goodQty: 650 }).expect(201);
    expect(await totals()).toEqual([650, 0]);
    expect((await t.db.workOrderProcess.findUniqueOrThrow({ where: { id: w.steps[0]! } })).status).toBe("COMPLETED");
    // Nothing is left for the next process now.
    await w.op.post(`/shopfloor/sessions/${(await t.db.productionSession.findFirstOrThrow({ where: { status: "RUNNING" } })).id}/outputs`, { goodQty: 1, waste: [], clientTxnId: txn() }).expect(422);
  });

  it("never takes back output already offered to OQC, and stops at a closed Job Order", async () => {
    await done(await start(), 1000);
    await done(await start(w.slitter), 900);
    const id = await lastEntry();
    await w.admin.post("/qc/oqc", { workOrderId: w.wo, qty: 500 }).expect(201);
    expect((await correct(id, { goodQty: 499 }).expect(422)).body.code).toBe("USED_BY_OQC");
    await correct(id, { goodQty: 800 }).expect(201);
    await w.admin.post(`/planning/work-orders/${w.wo}/complete`, { note: "Short" }).expect(200);
    const closed = await correct(await lastEntry(), { goodQty: 810 }).expect(422);
    expect(closed.body.code).toBe("WO_CLOSED");
    expect(await totals(1)).toEqual([800, 0]);
  });

  it("keeps the authorised limits when the figures go up", async () => {
    await done(await start(), 500);
    const printId = await lastEntry();
    expect((await correct(printId, { goodQty: 1001 }).expect(422)).body.code).toBe("QTY_EXCEEDS_AUTHORIZED");
    await output(await start(w.slitter), 400);
    const slitId = await lastEntry();
    expect((await correct(slitId, { goodQty: 480, waste: [setup(30)] }).expect(422)).body.code).toBe("QTY_EXCEEDS_AUTHORIZED");
    await correct(printId, { goodQty: 510 }).expect(201);
    await correct(slitId, { goodQty: 480, waste: [setup(30)] }).expect(201);
    expect([await totals(0), await totals(1)]).toEqual([[510, 0], [480, 30]]);
  });

  it("keeps an unchanged waste line as it was recorded, even when its defect was switched off", async () => {
    await output(await start(), 100, [{ type: "RUNNING", qty: 5, unit: "PCS", defectCodeId: w.colour }]);
    const id = await lastEntry();
    await w.admin.post("/qc/defects", { code: "CL-02", name: "Other", category: "COLOUR" }).expect(201);
    await w.admin.put(`/qc/defects/${w.colour}/status`, { status: "INACTIVE" }).expect(200);
    await correct(id, { goodQty: 90, waste: [{ type: "RUNNING", qty: 5, unit: "PCS", defectCodeId: w.colour }] }).expect(201);
    expect(await totals()).toEqual([90, 5]);
  });

  it("refuses a Check Out or breakdown whose screen still shows the figures from before the correction", async () => {
    const s = await start();
    await output(s, 500);
    await correct(await lastEntry(), { goodQty: 50 }).expect(201);
    expect((await checkOut(s, { totalGood: 500, recordedGood: "500" }).expect(422)).body.code).toBe("RECORDED_OUTPUT_CHANGED");
    const b = await w.op.post(`/shopfloor/machines/${w.press}/breakdowns`, { reason: "MECHANICAL", totalGood: 500, recordedGood: "500", waste: [], clientTxnId: txn() }).expect(422);
    expect(b.body.code).toBe("RECORDED_OUTPUT_CHANGED");
    await checkOut(s, { totalGood: 60, recordedGood: "50" }).expect(200);
    expect(await totals()).toEqual([60, 0]);
  });

  it("is append-only", async () => {
    await output(await start(), 100);
    await correct(await lastEntry(), { goodQty: 90 }).expect(201);
    await expect(t.db.$executeRawUnsafe("UPDATE production_corrections SET reason = 'x'")).rejects.toThrow(/append-only/);
    await expect(t.db.$executeRawUnsafe("DELETE FROM production_corrections")).rejects.toThrow(/append-only/);
  });
});
