import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Cut queue: the urgent Job Order goes right after the one running now, which is never stopped (user request 2026-12-23). */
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

let admin: Api, planner: Api, op: Api;
let print: string, flexo: string, fx1: string, fx2: string, pjo: string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  await t.createUser("planner", ["PRODUCTION_PLANNER"]);
  const opUser = await t.createUser("op", ["PRODUCTION_OPERATOR"]);
  print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  flexo = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds: [print] }).expect(201)).body.data.id;
  fx1 = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: flexo }).expect(201)).body.data.id;
  await admin.put(`/planning/machine-categories/${flexo}/operators`, { userIds: [opUser.id] }).expect(200);
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const up = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: up, labelDescription: "Test Label" }).expect(201)).body.data.id;
  pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 1_000_000, uom: "PCS", requiredDate: "2026-11-30" }).expect(201)).body.data.id;
  await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
  await admin.post("/planning/shifts", { code: "DAY", name: "Day", startTime: "06:00", endTime: "18:00", weekdays: [1, 2, 3, 4, 5, 6, 7] }).expect(201);
  await admin.post("/planning/shifts", { code: "NIGHT", name: "Night", startTime: "18:00", endTime: "06:00", weekdays: [1, 2, 3, 4, 5, 6, 7] }).expect(201);
  await rate(fx1);
  planner = await t.login("planner");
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
const draft = async (wo: Wo) => (await planner.post("/planning/schedule/urgent", { workOrderId: wo.id, reason: "Customer line down" }).expect(201)).body.data;
const apply = (run: { id: string }) => planner.post(`/planning/schedule/runs/${run.id}/apply`);
const order = (run: { operations: Op[] }, machineId: string) =>
  run.operations
    .filter((o) => o.machineId === machineId)
    .sort((a, b) => a.seq - b.seq)
    .map((o) => o.woNo);
const auto = async () => (await planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
const dash = async (machineId: string) => (await op.get(`/shopfloor/machines/${machineId}/dashboard`).expect(200)).body.data;
const interruption = (wo: Wo) => t.db.queueInterruption.findFirstOrThrow({ where: { woProcess: { workOrderId: wo.id } }, orderBy: { requestedAt: "desc" } });

/** A stop asked for before 2026-12-24, still open in the database. */
async function oldStop(sessionId: string, stopped: Wo, urgent: Wo, status: "REQUESTED" | "WAITING") {
  const step = async (wo: Wo) => (await t.db.workOrderProcess.findFirstOrThrow({ where: { workOrderId: wo.id } })).id;
  const run = await draft(urgent);
  await apply(run).expect(200);
  const userId = (await t.db.user.findFirstOrThrow({ where: { username: "planner" } })).id;
  return t.db.queueInterruption.create({ data: { runId: run.id, action: "PAUSE", status, machineId: fx1, resumeMachineId: fx1, sessionId, woProcessId: await step(stopped), urgentWoProcessId: await step(urgent), requestedAt: t.clock.now(), requestedById: userId } });
}

describe("urgent insert", () => {
  it("goes after the running job and before the rest; nobody is told to stop", async () => {
    const [a, c, b] = [await newWo(100_000), await newWo(5_000), await newWo(20_000)];
    const s = await start(fx1, a);
    await op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty: 40_000, rejectQty: 0, clientTxnId: randomUUID() }).expect(201);
    await op.post("/planning/schedule/urgent", { workOrderId: b.id, reason: "Rush" }).expect(403);
    // An old screen that still asks to pause the running job is not obeyed.
    const run = (await planner.post("/planning/schedule/urgent", { workOrderId: b.id, reason: "Customer line down", cut: { action: "PAUSE", machineId: fx1 } }).expect(201)).body.data;
    expect(order(run, fx1)).toEqual([a.woNo, b.woNo, c.woNo]);
    const first = run.operations.find((x: Op) => x.woNo === b.woNo);
    // A has 60,000 left at 1,000 a minute.
    expect(new Date(first.plannedStart).getTime() - t.clock.now().getTime()).toBe(60 * MIN);
    await apply(run).expect(200);
    expect(await t.db.queueInterruption.count()).toBe(0);
    expect((await dash(fx1)).cutQueue).toEqual({ stop: null, next: null, resume: [] });
    expect((await t.db.workOrder.findUniqueOrThrow({ where: { id: b.id } })).priority).toBe("URGENT");
    await stop(s, "COMPLETED", 100_000);
    const list = (await op.get(`/shopfloor/machines/${fx1}/eligible-work-orders`).expect(200)).body.data;
    expect(list.map((w: Wo) => w.woNo)).toEqual([b.woNo, c.woNo]);
    await start(fx1, b);
  });

  it("uses a machine that is free now", async () => {
    await secondFlexo();
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    await start(fx1, a);
    const run = await draft(b);
    expect(order(run, fx2)).toEqual([b.woNo]);
    expect(new Date(run.operations.find((x: Op) => x.woNo === b.woNo).plannedStart).getTime()).toBe(t.clock.now().getTime());
  });
});

describe("a stop asked for before running jobs were left alone", () => {
  it("still lets the stopped job continue after the urgent one", async () => {
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    const s = await start(fx1, a);
    await oldStop(s, a, b, "REQUESTED");
    expect((await dash(fx1)).cutQueue.stop).toMatchObject({ urgentWoNo: b.woNo, action: "PAUSE" });
    await stop(s, "PARTIAL", 10_000);
    expect((await tryIn(fx1, a).expect(422)).body.code).toBe("CUT_QUEUE_WAIT");
    expect(order(await auto(), fx1)).toEqual([b.woNo, a.woNo]);
    await stop(await start(fx1, b), "COMPLETED", 20_000);
    await start(fx1, a);
    expect((await interruption(a)).status).toBe("RESUMED");
  });

  it("can be cancelled, and the stopped job continues at once", async () => {
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    const s = await start(fx1, a);
    const { id } = await oldStop(s, a, b, "REQUESTED");
    await stop(s, "PARTIAL", 5_000);
    await op.post(`/planning/schedule/interruptions/${id}/cancel`).expect(403);
    await planner.post(`/planning/schedule/interruptions/${id}/cancel`).expect(200);
    await planner.post(`/planning/schedule/interruptions/${id}/cancel`).expect(422);
    await start(fx1, a);
  });
});

describe("moved to another machine by the cut queue (user request 2026-12-24)", () => {
  const move = async (api: Api, wo: Wo, machineId: string) => {
    const step = await t.db.workOrderProcess.findFirstOrThrow({ where: { workOrderId: wo.id } });
    return api.post("/planning/schedule/urgent", { workOrderId: wo.id, reason: "FX-01 is too busy", move: { woProcessId: step.id, machineId } });
  };
  const assigned = async (wo: Wo) => (await t.db.workOrderProcess.findFirstOrThrow({ where: { workOrderId: wo.id } })).assignedMachineId;

  it("runs first on the chosen machine, although another one is free, and stays there", async () => {
    await secondFlexo();
    const [a, c, b] = [await newWo(60_000), await newWo(5_000), await newWo(20_000)];
    await start(fx1, a);
    await planner.post(`/planning/schedule/runs/${(await auto()).id}/apply`).expect(200);
    const run = (await (await move(admin, b, fx1)).body).data;
    expect(order(run, fx1)[1]).toBe(b.woNo);
    expect(run.summary.move).toMatchObject({ machineId: fx1, machineCode: "FX-01" });
    // A draft changes nothing yet.
    expect(await assigned(b)).toBeNull();
    // Whoever applies it approves the machine change.
    await planner.post(`/planning/schedule/runs/${run.id}/apply`).expect(403);
    await admin.post(`/planning/schedule/runs/${run.id}/apply`).expect(200);
    expect(await assigned(b)).toBe(fx1);
    expect(await t.db.machineChange.findFirstOrThrow({ where: { workOrderId: b.id } })).toMatchObject({ status: "APPROVED", toMachineId: fx1, reason: `${run.runNo}: FX-01 is too busy` });
    // Later plans keep it, FX-02 being free or not.
    expect(order(await auto(), fx1)).toContain(b.woNo);
    expect((await tryIn(fx2, b).expect(422)).body.code).toBe("ASSIGNED_ELSEWHERE");
    expect(c.woNo).toBeTruthy();
  });

  it("only to a machine that can take it, and never a running job", async () => {
    await secondFlexo();
    const other = (await admin.post("/planning/machines", { code: "FX-03", name: "No speed", categoryId: flexo }).expect(201)).body.data.id;
    const [a, b] = [await newWo(50_000), await newWo(20_000)];
    await start(fx1, a);
    await planner.post(`/planning/schedule/runs/${(await auto()).id}/apply`).expect(200);
    const board = (await planner.get("/planning/schedule").expect(200)).body.data.run.operations as (Op & { moveTo: string[] })[];
    expect(board.find((o) => o.woNo === b.woNo)!.moveTo.sort()).toEqual([fx1, fx2].sort());
    expect(board.find((o) => o.woNo === a.woNo)!.moveTo).toEqual([]);
    expect((await move(planner, b, fx1)).status).toBe(403);
    expect((await move(admin, b, other)).body.code).toBe("MACHINE_NOT_POSSIBLE");
    expect((await move(admin, a, fx2)).body.code).toBe("SESSION_RUNNING");
    // It started somewhere between the preview and Apply.
    const run = (await move(admin, b, fx1)).body.data;
    await start(fx2, b);
    expect((await admin.post(`/planning/schedule/runs/${run.id}/apply`).expect(422)).body.code).toBe("SESSION_RUNNING");
    expect((await t.db.scheduleRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("DRAFT");
  });
});
