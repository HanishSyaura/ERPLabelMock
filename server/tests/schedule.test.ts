import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { breakProblems, consume, overlappingShifts, workWindows, type ShiftDef } from "../src/modules/planning/calendar.rules";
import { buildSchedule, dispatchOrder, qtyInRateUnit, runMinutes, type JobInput } from "../src/modules/planning/schedule.rules";
import { setupDb } from "./db-helpers";

/** Capacity masters (machine speeds, shifts, calendar), auto scheduling and urgent insert. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
const MIN = 60_000;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

describe("calendar rules", () => {
  const LUNCH = { name: "Lunch", start: "12:00", end: "13:00", machineRuns: false };
  const A: ShiftDef = { id: "a", code: "A", startTime: "08:00", endTime: "17:00", breaks: [LUNCH], weekdays: [1, 2, 3, 4, 5] };
  // 2026-11-09 is a Monday.
  it("builds windows from the weekly pattern and the exceptions", () => {
    // One shift = two windows around lunch.
    expect(workWindows("2026-11-09", "2026-11-15", [A], [])).toHaveLength(10);
    const w = workWindows("2026-11-09", "2026-11-15", [A], [
      { day: "2026-11-10", kind: "CLOSED", shiftIds: [] },
      { day: "2026-11-14", kind: "WORKING", shiftIds: ["a"] },
    ]);
    expect([...new Set(w.map((x) => x.day))]).toEqual(["2026-11-09", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14"]);
    expect(w[0]).toMatchObject({ start: new Date(2026, 10, 9, 8, 0), end: new Date(2026, 10, 9, 12, 0), netMinutes: 240 });
    expect(w[1]).toMatchObject({ start: new Date(2026, 10, 9, 13, 0), end: new Date(2026, 10, 9, 17, 0), netMinutes: 240 });
    // A break the machines run through stays working time.
    const relieved = workWindows("2026-11-09", "2026-11-09", [{ ...A, breaks: [{ ...LUNCH, machineRuns: true }] }], []);
    expect(relieved).toHaveLength(1);
    expect(relieved[0]!.netMinutes).toBe(540);
  });

  it("stops work for the break and carries work into the next shift", () => {
    const w = workWindows("2026-11-09", "2026-11-13", [A], []);
    expect(consume(w, new Date(2026, 10, 9, 7, 0), 60)).toEqual({ start: new Date(2026, 10, 9, 8, 0), end: new Date(2026, 10, 9, 9, 0) });
    // 11:30 + 60 work minutes: 30 before lunch, 30 after it.
    expect(consume(w, new Date(2026, 10, 9, 11, 30), 60)).toEqual({ start: new Date(2026, 10, 9, 11, 30), end: new Date(2026, 10, 9, 13, 30) });
    // Starting inside the break waits for its end.
    expect(consume(w, new Date(2026, 10, 9, 12, 15), 10)!.start).toEqual(new Date(2026, 10, 9, 13, 0));
    // 30 minutes left on Monday; the rest on Tuesday.
    const r = consume(w, new Date(2026, 10, 9, 16, 30), 60)!;
    expect(r.start).toEqual(new Date(2026, 10, 9, 16, 30));
    expect(r.end).toEqual(new Date(2026, 10, 10, 8, 30));
    expect(consume(w, new Date(2026, 10, 9, 8, 0), 10_000)).toBeNull();
  });

  it("runs night shifts past midnight and finds overlapping shifts", () => {
    const N: ShiftDef = { id: "n", code: "N", startTime: "22:00", endTime: "06:00", breaks: [{ name: "Meal", start: "00:30", end: "01:00", machineRuns: false }], weekdays: ALL_DAYS };
    const D: ShiftDef = { id: "d", code: "D", startTime: "06:00", endTime: "14:00", breaks: [], weekdays: ALL_DAYS };
    const w = workWindows("2026-11-09", "2026-11-09", [N], []);
    // The break after midnight belongs to the shift that started the day before.
    expect(w.map((x) => [x.start, x.end])).toEqual([
      [new Date(2026, 10, 9, 22, 0), new Date(2026, 10, 10, 0, 30)],
      [new Date(2026, 10, 10, 1, 0), new Date(2026, 10, 10, 6, 0)],
    ]);
    expect(breakProblems(N)).toEqual([]);
    expect(breakProblems({ ...N, breaks: [{ name: "Late", start: "06:00", end: "06:30", machineRuns: false }] })[0]![1]).toContain("inside the shift");
    expect(breakProblems({ ...N, breaks: [N.breaks[0]!, { name: "Tea", start: "00:45", end: "01:15", machineRuns: false }] })).toEqual([[1, "Overlaps another break"]]);
    expect(overlappingShifts([N, D])).toBeNull();
    expect(overlappingShifts([N, { ...D, code: "D2", startTime: "05:00" }])).toEqual(["N", "D2"]);
  });
});

describe("schedule rules", () => {
  it("converts pieces to metres with the die feed and orders the queue", () => {
    expect(qtyInRateUnit(1000, "PCS", "M", 50)).toBe(50);
    expect(qtyInRateUnit(1000, "PCS", "M", null)).toBeNull();
    expect(qtyInRateUnit(1000, "PCS", "KG", 50)).toBeNull();
    expect(qtyInRateUnit(20, "M", "RM", null)).toBe(20);
    expect(runMinutes(1000, { rate: 6000, ratePer: "HOUR", rateUom: "PCS", setupMinutes: 0, efficiencyPct: 50 })).toBe(20);

    const job = (woNo: string, priority: JobInput["priority"], requiredDate: string | null): JobInput => ({ workOrderId: woNo, woNo, priority, requiredDate, releasedAt: null, uom: "PCS", webMmPerUnit: null, steps: [] });
    const order = dispatchOrder([job("J1", "NORMAL", null), job("J2", "NORMAL", "2026-11-20"), job("J3", "HIGH", "2026-12-01"), job("J4", "LOW", "2026-11-11")], "J4");
    expect(order.map((j) => j.woNo)).toEqual(["J4", "J3", "J2", "J1"]);
  });

  it("never moves a running step and keeps route order", () => {
    const now = new Date(2026, 10, 9, 8, 0);
    const windows = workWindows("2026-11-09", "2026-11-20", [{ id: "x", code: "X", startTime: "00:00", endTime: "23:59", breaks: [], weekdays: ALL_DAYS }], []);
    const rate = { rate: 100, ratePer: "MINUTE" as const, rateUom: "PCS", setupMinutes: 10, efficiencyPct: 100 };
    const machines = [
      { id: "m1", code: "M1", available: true, processIds: ["p"], rates: new Map([["p", rate]]) },
      { id: "m2", code: "M2", available: true, processIds: ["s"], rates: new Map([["s", rate]]) },
    ];
    const step = (id: string, seq: number, processId: string, running: string | null = null) => ({ woProcessId: id, seq, processId, processName: processId, completed: false, remainingQty: 1000, runningMachineId: running, assignedMachineId: running });
    const jobs: JobInput[] = [
      { workOrderId: "low", woNo: "J-LOW", priority: "LOW", requiredDate: null, releasedAt: null, uom: "PCS", webMmPerUnit: null, steps: [step("l1", 1, "p", "m1")] },
      { workOrderId: "urg", woNo: "J-URG", priority: "URGENT", requiredDate: null, releasedAt: null, uom: "PCS", webMmPerUnit: null, steps: [step("u1", 1, "p"), step("u2", 2, "s")] },
    ];
    const r = buildSchedule({ now, windows, machines, jobs, kept: [] });
    const op = (id: string) => r.operations.find((o) => o.woProcessId === id)!;
    // The running low-priority step keeps the machine (no setup); the urgent job follows it.
    expect(op("l1")).toMatchObject({ machineId: "m1", seq: 1, frozen: true, setupMinutes: 0, runMinutes: 10 });
    expect(op("l1").start).toEqual(now);
    expect(op("u1")).toMatchObject({ machineId: "m1", seq: 2, setupMinutes: 10 });
    expect(op("u1").start).toEqual(op("l1").end);
    expect(op("u2").start.getTime()).toBe(op("u1").end.getTime());
    expect(r.unscheduled).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

interface World {
  admin: Api;
  planner: Api;
  sup: Api;
  op: Api;
  print: string;
  slit: string;
  flexo: string;
  fx1: string;
  sl1: string;
  pjo: string;
}
let w: World;

async function newWo(pjo: string, qty: number, processIds: string[]) {
  const wo = (await w.admin.post("/planning/work-orders", { pjoId: pjo, quantity: qty, processIds }).expect(201)).body.data as { id: string; woNo: string };
  await w.admin.post(`/planning/work-orders/${wo.id}/release`).expect(200);
  return wo;
}

beforeEach(async () => {
  await t.createAdmin();
  const admin = await t.login("admin");
  await t.createUser("planner", ["PRODUCTION_PLANNER"]);
  await t.createUser("sup", ["PRODUCTION_SUPERVISOR"]);
  const opUser = await t.createUser("op", ["PRODUCTION_OPERATOR"]);
  const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  const slit = (await admin.post("/planning/processes", { code: "SLIT", name: "Slitting" }).expect(201)).body.data.id;
  const flexo = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds: [print] }).expect(201)).body.data.id;
  const slitter = (await admin.post("/planning/machine-categories", { code: "SLITTER", name: "Slitter", processIds: [slit] }).expect(201)).body.data.id;
  const fx1 = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: flexo }).expect(201)).body.data.id;
  const sl1 = (await admin.post("/planning/machines", { code: "SL-01", name: "Slitter 1", categoryId: slitter }).expect(201)).body.data.id;
  await admin.put(`/planning/machine-categories/${flexo}/operators`, { userIds: [opUser.id] }).expect(200);
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const up = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { fileId: up, labelDescription: "Test Label" }).expect(201)).body.data.id;
  const pjo = (await admin.post("/planning/production-job-orders", { bomId, orderQty: 100000, uom: "PCS", requiredDate: "2026-11-30" }).expect(201)).body.data.id;
  await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
  w = { admin, planner: await t.login("planner"), sup: await t.login("sup"), op: await t.login("op"), print, slit, flexo, fx1, sl1, pjo };
});

/** Round-the-clock shifts (no breaks) so durations are exact. */
async function continuousShifts() {
  await w.admin.post("/planning/shifts", { code: "DAY", name: "Day", startTime: "06:00", endTime: "18:00", weekdays: ALL_DAYS }).expect(201);
  await w.admin.post("/planning/shifts", { code: "NIGHT", name: "Night", startTime: "18:00", endTime: "06:00", weekdays: ALL_DAYS }).expect(201);
}
async function rates() {
  await w.admin.put(`/planning/machines/${w.fx1}/rates`, { rates: [{ processId: w.print, rate: 100, rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 15 }] }).expect(200);
  await w.admin.put(`/planning/machines/${w.sl1}/rates`, { rates: [{ processId: w.slit, rate: 200, rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 5 }] }).expect(200);
}
type Op = { woNo: string; woProcessId: string; machineId: string; seq: number; plannedStart: string; plannedEnd: string; setupMinutes: number; runMinutes: number; frozen: boolean; process: string };
const ms = (s: string) => new Date(s).getTime();

describe("capacity masters", () => {
  it("keeps machine speeds to the category's processes, audited", async () => {
    const bad = await w.admin.put(`/planning/machines/${w.fx1}/rates`, { rates: [{ processId: w.slit, rate: 10, rateUom: "PCS", ratePer: "MINUTE" }] }).expect(422);
    expect(bad.body.issues[0].path).toBe("rates.0.processId");
    await w.admin.put(`/planning/machines/${w.fx1}/rates`, { rates: [{ processId: w.print, rate: 0, rateUom: "PCS", ratePer: "MINUTE" }] }).expect(422);
    await w.op.put(`/planning/machines/${w.fx1}/rates`, { rates: [] }).expect(403);
    await rates();
    const view = (await w.admin.get(`/planning/machines/${w.fx1}/rates`).expect(200)).body.data;
    expect(view.processes[0]).toMatchObject({ process: { code: "PRINT" }, rate: { rate: "100", rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 15, efficiencyPct: 100 } });
    const list = (await w.admin.get("/planning/machines").expect(200)).body.data;
    expect(list.find((m: { code: string }) => m.code === "FX-01")).toMatchObject({ processCount: 1, rateCount: 1 });
    expect(await t.db.auditLog.count({ where: { action: "MACHINE_RATES_CHANGED" } })).toBe(2);
  });

  it("refuses overlapping shifts and applies calendar exceptions to capacity", async () => {
    const a = (await w.admin.post("/planning/shifts", { code: "A", name: "Day", startTime: "08:00", endTime: "17:00", breaks: [{ name: "Lunch", start: "12:00", end: "13:00" }], weekdays: [1, 2, 3, 4, 5] }).expect(201)).body.data;
    const clash = await w.admin.post("/planning/shifts", { code: "B", name: "Late", startTime: "16:00", endTime: "23:00", weekdays: [5] }).expect(422);
    expect(clash.body.issues[0].message).toContain("Overlaps shift A");
    await w.admin.post("/planning/shifts", { code: "C", name: "Bad", startTime: "08:00", endTime: "08:00", weekdays: [1] }).expect(422);
    const outside = await w.admin.post("/planning/shifts", { code: "E", name: "Eve", startTime: "18:00", endTime: "22:00", breaks: [{ name: "Tea", start: "17:30", end: "18:15" }], weekdays: [1] }).expect(422);
    expect(outside.body.issues[0]).toMatchObject({ path: "breaks.0.start" });
    const shifts = (await w.admin.get("/planning/shifts").expect(200)).body.data;
    expect(shifts[0]).toMatchObject({ code: "A", grossMinutes: 540, breakMinutes: 60, netMinutes: 480, breaks: [{ name: "Lunch", start: "12:00", end: "13:00", machineRuns: false }] });
    await w.admin.put("/planning/calendar/days/2026-11-11", { kind: "CLOSED", note: "Holiday" }).expect(200);
    await w.admin.put("/planning/calendar/days/2026-11-14", { kind: "WORKING", shiftIds: [] }).expect(422);
    await w.admin.put("/planning/calendar/days/2026-11-14", { kind: "WORKING", shiftIds: [a.id], note: "Overtime" }).expect(200);
    const cap = (await w.admin.get("/planning/calendar/capacity?from=2026-11-09&to=2026-11-15").expect(200)).body.data.days;
    expect(cap.map((d: { netMinutes: number }) => d.netMinutes)).toEqual([480, 480, 0, 480, 480, 480, 0]);
    await w.admin.delete("/planning/calendar/days/2026-11-11").expect(200);
    const again = (await w.admin.get("/planning/calendar/capacity?from=2026-11-11&to=2026-11-11").expect(200)).body.data.days;
    expect(again[0].netMinutes).toBe(480);
  });
});

describe("auto schedule", () => {
  it("needs working time, plans every step in order and applies with audit", async () => {
    await rates();
    const a = await newWo(w.pjo, 1000, [w.print, w.slit]);
    await w.planner.post("/planning/schedule/runs", {}).expect(422); // no shifts yet
    await continuousShifts();
    await w.op.post("/planning/schedule/runs", {}).expect(403);

    const draft = (await w.planner.post("/planning/schedule/runs", { horizonDays: 7 }).expect(201)).body.data;
    expect(draft).toMatchObject({ status: "DRAFT", kind: "AUTO" });
    const ops = draft.operations as Op[];
    const pr = ops.find((o) => o.process === "Printing")!;
    const sl = ops.find((o) => o.process === "Slitting")!;
    expect(pr).toMatchObject({ woNo: a.woNo, machineId: w.fx1, setupMinutes: 15, runMinutes: 10 });
    expect(ms(pr.plannedEnd) - ms(pr.plannedStart)).toBe(25 * MIN);
    expect(ms(pr.plannedStart)).toBe(t.clock.now().getTime());
    expect(ms(sl.plannedStart)).toBe(ms(pr.plannedEnd));
    expect(sl).toMatchObject({ machineId: w.sl1, setupMinutes: 5, runMinutes: 5 });

    // Nothing applied yet: the board is empty.
    expect((await w.planner.get("/planning/schedule").expect(200)).body.data.run).toBeNull();
    await w.planner.post(`/planning/schedule/runs/${draft.id}/apply`).expect(200);
    await w.planner.post(`/planning/schedule/runs/${draft.id}/apply`).expect(422);
    const board = (await w.planner.get("/planning/schedule").expect(200)).body.data;
    expect(board.run).toMatchObject({ id: draft.id, status: "APPLIED" });
    expect(board.run.operations).toHaveLength(2);
    expect((await t.db.auditLog.findMany({ where: { entityType: "schedule_run" }, orderBy: { id: "asc" } })).map((x) => x.action)).toEqual(["SCHEDULE_CALCULATED", "SCHEDULE_APPLIED"]);
  });

  it("lists steps it can't plan with the reason", async () => {
    await continuousShifts();
    await w.admin.put(`/planning/machines/${w.fx1}/rates`, { rates: [{ processId: w.print, rate: 50, rateUom: "M", ratePer: "MINUTE" }] }).expect(200);
    const a = await newWo(w.pjo, 1000, [w.print, w.slit]);
    const run = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    expect(run.summary.unscheduled).toEqual([
      expect.objectContaining({ woNo: a.woNo, process: "Printing", reason: "UNIT_MISMATCH" }),
      expect.objectContaining({ woNo: a.woNo, process: "Slitting", reason: "PREVIOUS_STEP" }),
    ]);
  });

  it("orders the handheld queue by the applied plan", async () => {
    await continuousShifts();
    await rates();
    const a = await newWo(w.pjo, 1000, [w.print]);
    const b = await newWo(w.pjo, 1000, [w.print]);
    await w.admin.put(`/planning/work-orders/${b.id}/priority`, { priority: "HIGH", reason: "Customer call" }).expect(200);
    const run = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    expect((run.operations as Op[]).sort((x, y) => x.seq - y.seq).map((o) => o.woNo)).toEqual([b.woNo, a.woNo]);
    await w.planner.post(`/planning/schedule/runs/${run.id}/apply`).expect(200);
    const queue = (await w.op.get(`/shopfloor/machines/${w.fx1}/eligible-work-orders`).expect(200)).body.data;
    expect(queue.map((x: { woNo: string; plan: { seq: number } | null }) => [x.woNo, x.plan?.seq])).toEqual([
      [b.woNo, 1],
      [a.woNo, 2],
    ]);
  });
});

describe("urgent insert (cut queue)", () => {
  it("previews the impact, moves the urgent job first and raises its priority", async () => {
    await continuousShifts();
    await rates();
    const a = await newWo(w.pjo, 1000, [w.print]);
    const b = await newWo(w.pjo, 3000, [w.print]);
    const base = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    const other = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    await w.planner.post(`/planning/schedule/runs/${base.id}/apply`).expect(200);
    // A draft calculated before that apply is stale.
    expect((await w.planner.post(`/planning/schedule/runs/${other.id}/apply`).expect(422)).body.code).toBe("RUN_STALE");

    await w.op.post("/planning/schedule/urgent", { workOrderId: b.id, reason: "Rush" }).expect(403);
    await w.sup.post("/planning/schedule/urgent", { workOrderId: b.id }).expect(422);
    const urgent = (await w.sup.post("/planning/schedule/urgent", { workOrderId: b.id, reason: "Customer line down" }).expect(201)).body.data;
    expect(urgent).toMatchObject({ kind: "URGENT_INSERT", urgentWorkOrderId: b.id, reason: "Customer line down" });
    expect((urgent.operations as Op[]).sort((x, y) => x.seq - y.seq).map((o) => o.woNo)).toEqual([b.woNo, a.woNo]);
    const impact = urgent.summary.impact as { woNo: string; shiftMinutes: number }[];
    // B (15 + 30 min) now runs first: A finishes 45 minutes later; B 25 minutes earlier.
    expect(impact.find((x) => x.woNo === a.woNo)!.shiftMinutes).toBe(45);
    expect(impact.find((x) => x.woNo === b.woNo)!.shiftMinutes).toBe(-25);
    // The draft marks the cut-queue job and the job it pushes later.
    const queueOf = (ops: Op[]) => Object.fromEntries(ops.map((o) => [o.woNo, (o as Op & { queue: string }).queue]));
    expect(queueOf(urgent.operations)).toEqual({ [b.woNo]: "CUT_QUEUE", [a.woNo]: "PUSHED" });

    await w.sup.post(`/planning/schedule/runs/${urgent.id}/apply`).expect(200);
    // A later auto schedule still shows the inserted job as cut queue; the others are normal.
    const again = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    expect(queueOf(again.operations)).toEqual({ [b.woNo]: "CUT_QUEUE", [a.woNo]: "NORMAL" });
    await w.planner.post(`/planning/schedule/runs/${again.id}/discard`).expect(200);
    expect((await t.db.workOrder.findUniqueOrThrow({ where: { id: b.id } })).priority).toBe("URGENT");
    expect((await t.db.scheduleRun.findUniqueOrThrow({ where: { id: base.id } })).status).toBe("SUPERSEDED");
    const audit = await t.db.auditLog.findMany({ where: { action: { in: ["JO_PRIORITY_CHANGED", "SCHEDULE_URGENT_APPLIED"] } } });
    expect(audit).toHaveLength(2);
    // The supervisor can't run a full auto schedule.
    await w.sup.post("/planning/schedule/runs", {}).expect(403);
  });

  it("doesn't cut ahead of frozen work or a running job", async () => {
    await continuousShifts();
    await rates();
    const a = await newWo(w.pjo, 1000, [w.print]);
    const b = await newWo(w.pjo, 1000, [w.print]);
    const c = await newWo(w.pjo, 1000, [w.print]);
    const base = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    await w.planner.post(`/planning/schedule/runs/${base.id}/apply`).expect(200);
    // A is running on FX-01 now.
    await w.op.post("/shopfloor/check-in", { machineId: w.fx1, workOrderId: a.id, clientTxnId: randomUUID() }).expect(201);
    t.clock.advance(5 * MIN);
    // B starts within the next 30 minutes in the applied plan, so it keeps its place; C comes after it.
    const urgent = (await w.sup.post("/planning/schedule/urgent", { workOrderId: c.id, reason: "Rush", frozenHours: 0.5 }).expect(201)).body.data;
    const order = (urgent.operations as Op[]).sort((x, y) => x.seq - y.seq);
    expect(order.map((o) => [o.woNo, o.frozen])).toEqual([
      [a.woNo, true],
      [b.woNo, true],
      [c.woNo, false],
    ]);
    expect(order[0]!.setupMinutes).toBe(0);
    // Without a frozen window C goes straight after the running job, even
    // when B's planned start has already passed (B never started).
    t.clock.advance(30 * MIN);
    const nofreeze = (await w.sup.post("/planning/schedule/urgent", { workOrderId: c.id, reason: "Rush" }).expect(201)).body.data;
    expect((nofreeze.operations as Op[]).sort((x, y) => x.seq - y.seq).map((o) => o.woNo)).toEqual([a.woNo, c.woNo, b.woNo]);
  });
});
