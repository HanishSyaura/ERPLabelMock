import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Cut queue on a machine that is running another Job Order: wait, pause and continue, or move. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
const MIN = 60_000;
interface Wo {
  id: string;
  woNo: string;
}
interface Op {
  woNo: string;
  machineId: string;
  seq: number;
  setupMinutes: number;
  qty: string;
  queue: string;
  plannedStart: string;
}

let admin: Api, planner: Api, sup: Api, op: Api;
let print: string, flexo: string, fx1: string, fx2: string, pjo: string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  await t.createUser("planner", ["PRODUCTION_PLANNER"]);
  await t.createUser("sup", ["PRODUCTION_SUPERVISOR"]);
  const opUser = await t.createUser("op", ["PRODUCTION_OPERATOR"]);
  print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  flexo = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds: [print] }).expect(201)).body.data.id;
  fx1 = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: flexo }).expect(201)).body.data.id;
  await admin.put(`/planning/machine-categories/${flexo}/operators`, { userIds: [opUser.id] }).expect(200);
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const up = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: up, labelDescription: "Test Label" }).expect(201)).body.data.id;
  pjo = (await admin.post("/planning/production-job-orders", { bomId, orderQty: 1_000_000, uom: "PCS", requiredDate: "2026-11-30" }).expect(201)).body.data.id;
  await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
  await admin.post("/planning/shifts", { code: "DAY", name: "Day", startTime: "06:00", endTime: "18:00", weekdays: [1, 2, 3, 4, 5, 6, 7] }).expect(201);
  await admin.post("/planning/shifts", { code: "NIGHT", name: "Night", startTime: "18:00", endTime: "06:00", weekdays: [1, 2, 3, 4, 5, 6, 7] }).expect(201);
  await rate(fx1);
  planner = await t.login("planner");
  sup = await t.login("sup");
  op = await t.login("op");
});

const rate = (machineId: string) => admin.put(`/planning/machines/${machineId}/rates`, { rates: [{ processId: print, rate: 1000, rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 15 }] }).expect(200);
async function secondFlexo() {
  fx2 = (await admin.post("/planning/machines", { code: "FX-02", name: "Flexo 2", categoryId: flexo }).expect(201)).body.data.id;
  await rate(fx2);
}
async function newWo(quantity: number): Promise<Wo> {
  const wo = (await admin.post("/planning/work-orders", { pjoId: pjo, quantity, processIds: [print] }).expect(201)).body.data as Wo;
  await admin.post(`/planning/work-orders/${wo.id}/release`).expect(200);
  return wo;
}
const tryIn = (machineId: string, wo: Wo) => op.post("/shopfloor/check-in", { machineId, workOrderId: wo.id, clientTxnId: randomUUID() });
const start = async (machineId: string, wo: Wo) => (await tryIn(machineId, wo).expect(201)).body.data.sessionId as string;
const stop = async (sessionId: string, type: string, totalGood: number, extra: object = {}) =>
  (await op.post(`/shopfloor/sessions/${sessionId}/check-out`, { type, totalGood, totalReject: 0, clientTxnId: randomUUID(), ...extra }).expect(200)).body.data;
const options = async (wo: Wo, by = planner) => (await by.post("/planning/schedule/urgent/options", { workOrderId: wo.id }).expect(200)).body.data;
const draft = async (wo: Wo, cut: object | null, by = planner) => (await by.post("/planning/schedule/urgent", { workOrderId: wo.id, reason: "Customer line down", cut }).expect(201)).body.data;
const apply = (run: { id: string }, by = planner) => by.post(`/planning/schedule/runs/${run.id}/apply`);
const order = (run: { operations: Op[] }, machineId: string) =>
  run.operations
    .filter((o) => o.machineId === machineId)
    .sort((a, b) => a.seq - b.seq)
    .map((o) => o.woNo);
const auto = async () => (await planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
const dash = async (machineId: string) => (await op.get(`/shopfloor/machines/${machineId}/dashboard`).expect(200)).body.data;
const interruption = (wo: Wo) => t.db.queueInterruption.findFirstOrThrow({ where: { woProcess: { workOrderId: wo.id } }, orderBy: { requestedAt: "desc" } });

describe("pause the running job, then continue it", () => {
  it("compares the options and runs the whole story", async () => {
    const a = await newWo(100_000);
    const b = await newWo(20_000);
    const c = await newWo(5_000);
    const s = await start(fx1, a);
    await op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty: 40_000, rejectQty: 0, clientTxnId: randomUUID() }).expect(201);

    await op.post("/planning/schedule/urgent/options", { workOrderId: b.id }).expect(403);
    const o = await options(b);
    const now = t.clock.now().getTime();
    // Waiting: A's last 60,000 (60 min) first. Pausing: B at once, A goes back on with a new setup.
    expect(new Date(o.wait.stepStart).getTime() - now).toBe(60 * MIN);
    expect(o.options).toHaveLength(1);
    expect(o.options[0]).toMatchObject({ action: "PAUSE", machine: { code: "FX-01" }, stopped: { woNo: a.woNo, remaining: "60000", extraSetupMinutes: 15, resumeMachine: { code: "FX-01" } } });
    expect(new Date(o.options[0].stepStart).getTime()).toBe(now);
    expect(new Date(o.options[0].stopped.stepEnd).getTime() - now).toBe((35 + 75) * MIN);
    expect(new Date(o.options[0].stopped.stepEndIfWaiting).getTime() - now).toBe(60 * MIN);
    expect(await t.db.scheduleRun.count()).toBe(0);

    const run = await draft(b, { action: "PAUSE", machineId: fx1 });
    expect(order(run, fx1)).toEqual([b.woNo, a.woNo, c.woNo]);
    expect(run.operations.find((x: Op) => x.woNo === a.woNo).queue).toBe("RESUME");
    // A draft asks nothing of the operator yet.
    expect((await dash(fx1)).cutQueue.stop).toBeNull();
    await apply(run).expect(200);

    // Still running: the operator stops it, not the system.
    let d = await dash(fx1);
    expect(d.current.workOrder.woNo).toBe(a.woNo);
    expect(d.cutQueue.stop).toMatchObject({ urgentWoNo: b.woNo, action: "PAUSE", resumeMachine: { code: "FX-01" } });
    t.clock.advance(5 * MIN);
    await stop(s, "PARTIAL", 45_000);

    d = await dash(fx1);
    expect(d.cutQueue).toMatchObject({ stop: null, next: { urgentWoNo: b.woNo }, resume: [] });
    expect(d.pausedWork[0]).toMatchObject({ woNo: a.woNo, cutQueueBy: b.woNo });
    expect((await tryIn(fx1, a).expect(422)).body.code).toBe("CUT_QUEUE_WAIT");
    // A later auto schedule keeps B first and A's rest directly after it, before C.
    expect(order(await auto(), fx1)).toEqual([b.woNo, a.woNo, c.woNo]);

    const sb = await start(fx1, b);
    expect(order(await auto(), fx1)).toEqual([b.woNo, a.woNo, c.woNo]);
    await stop(sb, "COMPLETED", 20_000);
    d = await dash(fx1);
    expect(d.cutQueue).toMatchObject({ next: null, resume: [{ woNo: a.woNo, remaining: "55000", approvalPending: false }] });
    await start(fx1, a);
    expect((await interruption(a)).status).toBe("RESUMED");
    expect((await dash(fx1)).cutQueue).toEqual({ stop: null, next: null, resume: [] });

    const board = (await planner.get("/planning/schedule").expect(200)).body.data;
    expect(board.interruptions).toEqual([expect.objectContaining({ woNo: a.woNo, open: false, sessionGood: "45000", machine: expect.objectContaining({ code: "FX-01" }) })]);
    // The timeline shows the real work: A made 45,000, B ran, A is running again.
    expect(board.sessions.map((x: { woNo: string; goodQty: string; stoppedFor: string | null }) => [x.woNo, x.goodQty, x.stoppedFor]).sort()).toEqual([[a.woNo, "0", null], [a.woNo, "45000", b.woNo], [b.woNo, "20000", null]]);
    expect(board.windows.length).toBeGreaterThan(0);
    expect(board.machines[0].processes).toEqual([expect.objectContaining({ name: "Printing" })]);
    expect((await t.db.auditLog.findMany({ where: { action: "CUT_QUEUE_STOP_REQUESTED" } })).map((x) => x.recordRef)).toEqual([a.woNo]);
  });

  it("works through a cut of a cut: C, then B, then A", async () => {
    const [a, b, c] = [await newWo(50_000), await newWo(20_000), await newWo(5_000)];
    const sa = await start(fx1, a);
    await apply(await draft(b, { action: "PAUSE", machineId: fx1 })).expect(200);
    await stop(sa, "PARTIAL", 10_000);
    const sb = await start(fx1, b);
    t.clock.advance(MIN);
    await apply(await draft(c, { action: "PAUSE", machineId: fx1 })).expect(200);
    expect(order(await auto(), fx1)).toEqual([c.woNo, b.woNo, a.woNo]);
    await stop(sb, "PARTIAL", 1_000);
    expect((await dash(fx1)).cutQueue.next.urgentWoNo).toBe(c.woNo);
    await tryIn(fx1, a).expect(422);
    await tryIn(fx1, b).expect(422);
    await stop(await start(fx1, c), "COMPLETED", 5_000);
    await tryIn(fx1, a).expect(422);
    await stop(await start(fx1, b), "COMPLETED", 20_000 - 1_000);
    await start(fx1, a);
  });

  it("lets the stopped job become the urgent one itself", async () => {
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    const sa = await start(fx1, a);
    await apply(await draft(b, { action: "PAUSE", machineId: fx1 })).expect(200);
    await stop(sa, "PARTIAL", 10_000);
    t.clock.advance(MIN);
    const run = await draft(a, null);
    expect(order(run, fx1)).toEqual([a.woNo, b.woNo]);
    await apply(run).expect(200);
    expect((await interruption(a)).status).toBe("CLOSED");
    await start(fx1, a);
  });

  it("refuses a stale draft, closes when the job finishes first, and can be cancelled", async () => {
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    const s1 = await start(fx1, a);
    const run = await draft(b, { action: "PAUSE", machineId: fx1 });
    await stop(s1, "SHIFT_END", 10_000);
    expect((await apply(run).expect(422)).body.code).toBe("RUN_STALE");
    expect(await t.db.queueInterruption.count()).toBe(0);
    expect((await planner.post("/planning/schedule/urgent", { workOrderId: b.id, reason: "Rush", cut: { action: "PAUSE", machineId: fx1 } }).expect(422)).body.code).toBe("CUT_NOT_POSSIBLE");

    // Cancelled while A waits: A may continue at once.
    const s2 = await start(fx1, a);
    await apply(await draft(b, { action: "PAUSE", machineId: fx1 })).expect(200);
    await stop(s2, "PARTIAL", 5_000);
    await tryIn(fx1, a).expect(422);
    const id = (await interruption(a)).id;
    await op.post(`/planning/schedule/interruptions/${id}/cancel`).expect(403);
    await planner.post(`/planning/schedule/interruptions/${id}/cancel`).expect(200);
    await planner.post(`/planning/schedule/interruptions/${id}/cancel`).expect(422);

    // The operator finishes A instead of stopping it: nothing left to continue.
    t.clock.advance(MIN);
    const s3 = await start(fx1, a);
    await apply(await draft(b, { action: "PAUSE", machineId: fx1 })).expect(200);
    await stop(s3, "COMPLETED", 35_000);
    expect((await interruption(a)).status).toBe("CLOSED");
    await start(fx1, b);
  });

  it("frees the stopped job when the urgent one is put on hold", async () => {
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    const s = await start(fx1, a);
    await apply(await draft(b, { action: "PAUSE", machineId: fx1 })).expect(200);
    await stop(s, "PARTIAL", 10_000);
    await t.db.workOrder.update({ where: { id: b.id }, data: { status: "ON_HOLD" } });
    expect((await dash(fx1)).cutQueue).toMatchObject({ next: null, resume: [{ woNo: a.woNo }] });
    await start(fx1, a);
  });
});

describe("move the running job to another machine", () => {
  const busy = async () => {
    await secondFlexo();
    const [a, b, d] = [await newWo(100_000), await newWo(20_000), await newWo(30_000)];
    const sa = await start(fx1, a);
    await start(fx2, d); // the operator runs both presses
    return { a, b, d, sa };
  };

  it("moves at Check Out when a supervisor applied it; old output stays on the old machine", async () => {
    const { a, b, d, sa } = await busy();
    const o = await options(b, sup);
    expect(o.options.map((x: { action: string; machine: { code: string }; stopped: { resumeMachine: { code: string } } }) => [x.action, x.machine.code, x.stopped.resumeMachine.code])).toEqual([
      ["PAUSE", "FX-01", "FX-01"],
      ["MOVE", "FX-01", "FX-02"],
      ["PAUSE", "FX-02", "FX-02"],
      ["MOVE", "FX-02", "FX-01"],
    ]);
    const run = await draft(b, { action: "MOVE", machineId: fx1, resumeMachineId: fx2 }, sup);
    expect(order(run, fx1)).toEqual([b.woNo]);
    expect(order(run, fx2)).toEqual([d.woNo, a.woNo]);
    await apply(run, sup).expect(200);
    expect((await stop(sa, "PARTIAL", 40_000)).machineChange).toMatchObject({ status: "APPROVED" });
    // B starts now; A is assigned to FX-02 and no longer waits for B.
    await start(fx1, b);
    expect((await dash(fx2)).cutQueue.resume).toEqual([expect.objectContaining({ woNo: a.woNo, remaining: "60000" })]);
    const d2 = await t.db.productionSession.findFirstOrThrow({ where: { machineId: fx2, status: "RUNNING" } });
    await stop(d2.id, "COMPLETED", 30_000);
    await start(fx2, a);
    expect((await interruption(a)).status).toBe("RESUMED");
    const out = await t.db.productionOutput.findMany({ where: { sessionId: sa } });
    expect(out.every((x) => x.machineId === fx1)).toBe(true);
  });

  it("waits for a supervisor when a planner applied it; a rejected move stays on the old machine", async () => {
    const { a, b, sa } = await busy();
    expect((await options(b)).options.find((x: { action: string }) => x.action === "MOVE").needsApproval).toBe(true);
    await apply(await draft(b, { action: "MOVE", machineId: fx1, resumeMachineId: fx2 })).expect(200);
    expect((await stop(sa, "PARTIAL", 40_000)).machineChange).toMatchObject({ status: "PENDING" });
    expect((await dash(fx2)).cutQueue.resume[0]).toMatchObject({ woNo: a.woNo, approvalPending: true });
    const change = await t.db.machineChange.findFirstOrThrow({ where: { status: "PENDING" } });
    await sup.post(`/shopfloor/machine-changes/${change.id}/decision`, { approve: false, note: "Wrong web width" }).expect(200);
    // Back to FX-01, after B.
    expect((await tryIn(fx1, a).expect(422)).body.code).toBe("CUT_QUEUE_WAIT");
    await stop(await start(fx1, b), "COMPLETED", 20_000);
    await start(fx1, a);
  });

  it("still lets the operator check out when the target machine broke down", async () => {
    const { a, b, sa } = await busy();
    await apply(await draft(b, { action: "MOVE", machineId: fx1, resumeMachineId: fx2 }, sup), sup).expect(200);
    await op.post(`/shopfloor/machines/${fx2}/breakdowns`, { reason: "MECHANICAL", clientTxnId: randomUUID() }).expect(201);
    expect((await stop(sa, "PARTIAL", 40_000)).machineChange).toBeNull();
    expect(await interruption(a)).toMatchObject({ status: "WAITING", resumeMachineId: fx1 });
  });
});

describe("an idle machine can also do the urgent job", () => {
  it("needs no stop, but still offers the busy machine", async () => {
    await secondFlexo();
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    await start(fx1, a);
    const o = await options(b, sup);
    expect(o.wait).toMatchObject({ machine: { code: "FX-02" }, occupiedBy: null });
    expect(o.options.map((x: { action: string; startsEarlier: boolean }) => [x.action, x.startsEarlier])).toEqual([
      ["PAUSE", false],
      ["MOVE", false],
    ]);
  });

  it("says so when the running job's end can't be calculated", async () => {
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    await start(fx1, a);
    await t.db.workOrder.update({ where: { id: a.id }, data: { uom: "KG" } });
    expect((await options(b)).wait.occupiedBy).toBe(a.woNo);
  });
});
