import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { dieKey } from "../src/modules/bom/qpa";
import { breakProblems, consume, overlappingShifts, workedSpans, workWindows, type ShiftDef, type Span } from "../src/modules/planning/calendar.rules";
import { buildSchedule, dispatchOrder, qtyInRateUnit, runMinutes, type JobInput } from "../src/modules/planning/schedule.rules";
import { boardDays } from "../src/modules/planning/schedule.service";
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

  it("counts no production in breaks, downtime or outside the shifts, but keeps real overtime", () => {
    const windows = workWindows("2026-11-09", "2026-11-10", [A], []);
    const d = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m);
    const show = (spans: Span[]) => spans.map((s) => [s.start, s.end].map((x) => `${x.getDate()} ${x.getHours()}:${String(x.getMinutes()).padStart(2, "0")}`).join(" - "));
    // Lunch is cut out, also when somebody checks out during it.
    expect(show(workedSpans(windows, d(9, 10), d(9, 15)))).toEqual(["9 10:00 - 9 12:00", "9 13:00 - 9 15:00"]);
    expect(show(workedSpans(windows, d(9, 10), d(9, 12, 20)))).toEqual(["9 10:00 - 9 12:00"]);
    // Worked through lunch on purpose: the whole session is in it.
    expect(show(workedSpans(windows, d(9, 12, 10), d(9, 12, 50)))).toEqual(["9 12:10 - 9 12:50"]);
    // A breakdown in the middle.
    expect(show(workedSpans(windows, d(9, 8), d(9, 11), [{ start: d(9, 9), end: d(9, 10) }]))).toEqual(["9 8:00 - 9 9:00", "9 10:00 - 9 11:00"]);
    // Left open overnight: the night is not production. Checked out at 19:00: overtime.
    expect(show(workedSpans(windows, d(9, 16), d(10, 9)))).toEqual(["9 16:00 - 9 17:00", "10 8:00 - 10 9:00"]);
    expect(show(workedSpans(windows, d(9, 16), d(9, 19)))).toEqual(["9 16:00 - 9 19:00"]);
    expect(show(workedSpans(windows, d(9, 16), d(9, 19), [], true))).toEqual(["9 16:00 - 9 17:00"]);
    expect(show(workedSpans(windows, d(9, 18), d(9, 19), [], true))).toEqual(["9 18:00 - 9 19:00"]);
    expect(show(workedSpans([], d(9, 16), d(9, 19)))).toEqual(["9 16:00 - 9 19:00"]);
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

  it("plans a step only on machines of the Master Card's category, the earliest finish first", () => {
    const now = new Date(2026, 10, 9, 8, 0);
    const windows = workWindows("2026-11-09", "2026-11-09", [{ id: "a", code: "A", startTime: "08:00", endTime: "17:00", breaks: [], weekdays: ALL_DAYS }], []);
    const machine = (id: string, categoryId: string, rate: number, available = true) => ({ id, code: id, categoryId, available, processIds: ["p"], rates: new Map([["p", { rate, ratePer: "MINUTE" as const, rateUom: "PCS", setupMinutes: 0, efficiencyPct: 100 }]]) });
    const job = (id: string, extra: object = {}): JobInput => ({
      workOrderId: id, woNo: id, priority: "NORMAL", requiredDate: null, releasedAt: null, uom: "PCS", webMmPerUnit: null,
      steps: [{ woProcessId: id, seq: 1, processId: "p", processName: "Printing", completed: false, remainingQty: 1000, runningMachineId: null, assignedMachineId: null, category: { id: "press", code: "PRESS" }, ...extra }],
    });
    // The fast machine is in another category; the two presses share the jobs.
    const machines = [machine("fast", "other", 1000), machine("p1", "press", 100), machine("p2", "press", 90)];
    const on = (r: ReturnType<typeof buildSchedule>) => Object.fromEntries(r.operations.map((o) => [o.workOrderId, o.machineId]));
    expect(on(buildSchedule({ now, windows, machines, jobs: [job("J1"), job("J2"), job("J3", { category: null }), job("J4", { assignedMachineId: "fast" })], kept: [] }))).toEqual({ J1: "p1", J2: "p2", J3: "fast", J4: "fast" });
    const none = buildSchedule({ now, windows, machines: [machines[0]!, machine("p1", "press", 100, false)], jobs: [job("J1")], kept: [] });
    expect(none.unscheduled[0]).toMatchObject({ reason: "NO_MACHINE", detail: "No available machine in category PRESS can do Printing" });
  });

  describe("delivery on time", () => {
    const now = new Date(2026, 10, 9, 8, 0);
    const at = (minutes: number) => new Date(now.getTime() + minutes * MIN);
    const windows = workWindows("2026-11-09", "2026-11-11", [{ id: "a", code: "A", startTime: "08:00", endTime: "20:00", breaks: [], weekdays: ALL_DAYS }], []);
    const machine = (id: string, processId: string) => ({ id, code: id, available: true, processIds: [processId], rates: new Map([[processId, { rate: 100, ratePer: "MINUTE" as const, rateUom: "PCS", setupMinutes: 0, efficiencyPct: 100 }]]) });
    const step = (id: string, seq: number, processId: string, remainingQty: number, extra: object = {}) => ({ woProcessId: id, seq, processId, processName: processId, completed: false, remainingQty, runningMachineId: null, assignedMachineId: null, ...extra });
    const job = (id: string, steps: JobInput["steps"], requiredDate: string | null = null): JobInput => ({ workOrderId: id, woNo: id, priority: "NORMAL", requiredDate, releasedAt: null, uom: "PCS", webMmPerUnit: null, steps });
    const times = (jobs: JobInput[], machines: ReturnType<typeof machine>[]) => Object.fromEntries(buildSchedule({ now, windows, machines, jobs, kept: [] }).operations.map((o) => [o.woProcessId, [o.start, o.end, o.seq]]));

    it("fills idle machine time with a later job without moving the earlier one", () => {
      const machines = [machine("P", "print"), machine("P2", "other"), machine("C", "cut")];
      // A cuts from minute 60; B (30 min) fits before it, D (90 min) doesn't.
      const r = times([job("A", [step("a1", 1, "print", 6000), step("a2", 2, "cut", 6000)]), job("B", [step("b", 1, "cut", 3000)]), job("D", [step("d", 1, "cut", 9000)])], machines);
      expect(r.a2).toEqual([at(60), at(120), 2]);
      expect(r.b).toEqual([at(0), at(30), 1]);
      expect(r.d).toEqual([at(120), at(210), 3]);
    });

    it("waits for a repair only when that ends earlier than another machine", () => {
      const down = (minutes: number) => [{ ...machine("M1", "print"), availableFrom: at(minutes) }, machine("M2", "print")];
      // M2 is busy with B for 60 minutes; A was started on M1.
      const jobs = [job("B", [step("b", 1, "print", 6000, { runningMachineId: "M2", assignedMachineId: "M2" })]), job("A", [step("a", 1, "print", 3000, { assignedMachineId: "M1" })])];
      const plan = (minutes: number, stay = false) => buildSchedule({ now, windows, machines: down(minutes), jobs, kept: [], stay }).operations.find((o) => o.woProcessId === "a")!;
      expect(plan(30)).toMatchObject({ machineId: "M1", start: at(30), end: at(60) });
      expect(plan(90)).toMatchObject({ machineId: "M2", start: at(60), end: at(90) });
      // Forecast: without a machine change it waits.
      expect(plan(90, true)).toMatchObject({ machineId: "M1", start: at(90), end: at(120) });
    });

    it("knows one die by its code, typed or from the master", () => {
      expect(dieKey(" d-1002 ")).toBe("D-1002");
      expect(dieKey(undefined, { code: "D-1002" })).toBe("D-1002");
      expect(dieKey("", null)).toBeNull();
    });
    it("never plans one die on two machines at the same time", () => {
      const machines = [machine("C1", "cut"), machine("C2", "cut")];
      const jobs = (second: string) => [job("A", [step("a", 1, "cut", 6000, { dieId: "die-1" })]), job("B", [step("b", 1, "cut", 6000, { dieId: second })])];
      expect(times(jobs("die-2"), machines).b!.slice(0, 2)).toEqual([at(0), at(60)]);
      expect(times(jobs("die-1"), machines).b!.slice(0, 2)).toEqual([at(60), at(120)]);
    });

    it("counts QC and packing in working time before calling a job on time", () => {
      const plan = (finishMinutes: number) => buildSchedule({ now, windows, machines: [machine("P", "print")], jobs: [job("A", [step("a", 1, "print", 66000)], "2026-11-09")], kept: [], finishMinutes }).jobs[0]!;
      // Ends 19:00 on the required day; 2 h of QC carry on to the next shift.
      expect(plan(0)).toMatchObject({ plannedEnd: at(660), readyAt: at(660), lateMinutes: 0 });
      expect(plan(120)).toMatchObject({ plannedEnd: at(660), readyAt: new Date(2026, 10, 10, 9, 0), lateMinutes: 540 });
    });
  });

  describe("supervisor authorisations", () => {
    const now = new Date(2026, 10, 9, 8, 0);
    const at = (minutes: number) => new Date(now.getTime() + minutes * MIN);
    const windows = workWindows("2026-11-09", "2026-11-09", [{ id: "a", code: "A", startTime: "08:00", endTime: "20:00", breaks: [], weekdays: ALL_DAYS }], []);
    const machine = (id: string, processId: string, rate: number, setupMinutes = 0) => ({ id, code: id, available: true, processIds: [processId], rates: new Map([[processId, { rate, ratePer: "MINUTE" as const, rateUom: "PCS", setupMinutes, efficiencyPct: 100 }]]) });
    const step = (id: string, seq: number, processId: string, extra: object = {}) => ({ woProcessId: id, seq, processId, processName: processId, completed: false, remainingQty: 6000, runningMachineId: null, assignedMachineId: null, ...extra });
    const job = (id: string, steps: JobInput["steps"], priority: JobInput["priority"] = "NORMAL"): JobInput => ({ workOrderId: id, woNo: id, priority, requiredDate: null, releasedAt: null, uom: "PCS", webMmPerUnit: null, steps });
    const plan = (machines: ReturnType<typeof machine>[], jobs: JobInput[]) => buildSchedule({ now, windows, machines, jobs, kept: [] }).operations.map((o) => [o.woProcessId, o.machineId, o.qty, o.start, o.end]);
    const running = (...ids: string[]) => ({ runningMachineId: ids[0]!, runningMachineIds: ids, assignedMachineId: ids[0]! });

    it("partial transfer starts the next step early, but never ahead of its supply", () => {
      const print = machine("P", "print", 100, 10);
      const jobs = (extra: object) => [job("J", [step("a", 1, "print"), step("b", 2, "cut", extra)])];
      // Not authorised: one after the other.
      expect(plan([print, machine("C", "cut", 50)], jobs({}))[1]).toEqual(["b", "C", 6000, at(70), at(190)]);
      // Slower next step: from the first output (after the setup).
      expect(plan([print, machine("C", "cut", 50)], jobs({ allowPartialTransfer: true }))[1]).toEqual(["b", "C", 6000, at(10), at(130)]);
      // Faster next step: late enough to end with the previous one.
      const fast = plan([print, machine("C", "cut", 200)], jobs({ allowPartialTransfer: true }))[1]!;
      expect((fast[4] as Date).getTime() - at(70).getTime()).toBeGreaterThanOrEqual(0);
      expect((fast[4] as Date).getTime() - at(70).getTime()).toBeLessThanOrEqual(MIN);
      // Both running now: it can't finish before the step that feeds it.
      const live = plan([print, machine("C", "cut", 200)], [job("J", [step("a", 1, "print", running("P")), step("b", 2, "cut", { allowPartialTransfer: true, ...running("C") })])]);
      expect(live[1]).toEqual(["b", "C", 6000, now, at(60)]);
    });

    it("split production shares a step between two machines only when authorised and quicker", () => {
      const two = [machine("M1", "p", 100), machine("M2", "p", 50)];
      expect(plan(two, [job("J", [step("a", 1, "p")])])).toEqual([["a", "M1", 6000, now, at(60)]]);
      expect(plan(two, [job("J", [step("a", 1, "p", { allowSplit: true })])])).toEqual([
        ["a", "M1", 4000, now, at(40)],
        ["a", "M2", 2000, now, at(40)],
      ]);
      // Authorised while it runs on M1: M2 joins.
      expect(plan(two, [job("J", [step("a", 1, "p", { allowSplit: true, ...running("M1") })])]).map((o) => [o[1], o[2]])).toEqual([["M1", 4000], ["M2", 2000]]);
      // Running on both: neither machine is free for another job before the end.
      const both = plan(two, [job("J", [step("a", 1, "p", { allowSplit: true, ...running("M1", "M2") })]), job("K", [step("k", 1, "p")])]);
      expect(both.slice(0, 2).map((o) => [o[1], o[2], o[4]])).toEqual([["M1", 4000, at(40)], ["M2", 2000, at(40)]]);
      expect(both[2]).toEqual(["k", "M1", 6000, at(40), at(100)]);
      // A setup longer than the time saved: one machine.
      expect(plan([two[0]!, machine("M2", "p", 50, 90)], [job("J", [step("a", 1, "p", { allowSplit: true })])])).toHaveLength(1);
      // A more important job gets the second machine first.
      const queue = plan(two, [job("J", [step("a", 1, "p", { allowSplit: true, ...running("M1") })]), job("U", [step("u", 1, "p", { remainingQty: 1000 })], "URGENT")]);
      expect(queue.find((o) => o[0] === "u")).toEqual(["u", "M2", 1000, now, at(20)]);
      expect(queue.filter((o) => o[0] === "a").map((o) => o[1])).toEqual(["M1", "M2"]);
    });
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
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: up, labelDescription: "Test Label" }).expect(201)).body.data.id;
  const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 100000, uom: "PCS", requiredDate: "2026-11-30" }).expect(201)).body.data.id;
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
    // Changing the hours alone keeps the breaks; an empty list clears them.
    const lunch = [{ name: "Lunch", start: "12:00", end: "13:00", machineRuns: false }];
    expect((await w.admin.patch(`/planning/shifts/${a.id}`, { endTime: "18:00" }).expect(200)).body.data).toMatchObject({ endTime: "18:00", breaks: lunch });
    expect((await w.admin.patch(`/planning/shifts/${a.id}`, { breaks: [] }).expect(200)).body.data.breaks).toEqual([]);
    await w.admin.patch(`/planning/shifts/${a.id}`, { endTime: "17:00", breaks: lunch }).expect(200);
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

  it("plans an authorised split on two machines and queues it on both handhelds", async () => {
    await continuousShifts();
    await rates();
    const fx2 = (await w.admin.post("/planning/machines", { code: "FX-02", name: "Flexo 2", categoryId: w.flexo }).expect(201)).body.data.id;
    await w.admin.put(`/planning/machines/${fx2}/rates`, { rates: [{ processId: w.print, rate: 100, rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 15 }] }).expect(200);
    const wo = await newWo(w.pjo, 10000, [w.print, w.slit]);
    const printStep = (await w.admin.get(`/planning/work-orders/${wo.id}`).expect(200)).body.data.processes[0].id;
    await w.sup.put(`/planning/work-order-processes/${printStep}/authorization`, { allowSplit: true, note: "Rush order" }).expect(200);
    const run = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    const ops = (run.operations as (Op & { woProcessId: string; machineId: string; qty: string })[]).filter((o) => o.woProcessId === printStep);
    expect(ops.map((o) => [o.machineId, Number(o.qty)]).sort()).toEqual([[w.fx1, 5000], [fx2, 5000]].sort());
    await w.planner.post(`/planning/schedule/runs/${run.id}/apply`).expect(200);
    for (const m of [w.fx1, fx2]) {
      const queue = (await w.op.get(`/shopfloor/machines/${m}/eligible-work-orders`).expect(200)).body.data;
      expect(queue[0]).toMatchObject({ woNo: wo.woNo, plan: { seq: 1 } });
    }
    // Planning again keeps it split (frozen window included).
    const again = (await w.planner.post("/planning/schedule/runs", { frozenHours: 8 }).expect(201)).body.data;
    expect((again.operations as { woProcessId: string }[]).filter((o) => o.woProcessId === printStep)).toHaveLength(2);
  });
});

describe("working days on the board", () => {
  it("is 24 hours from the first shift, night shift and breaks included", async () => {
    await w.admin.post("/planning/shifts", { code: "DAY", name: "Day", startTime: "08:00", endTime: "20:00", breaks: [{ name: "Lunch", start: "12:00", end: "13:00", machineRuns: false }], weekdays: [1, 2, 3, 4, 5] }).expect(201);
    await w.admin.post("/planning/shifts", { code: "NIGHT", name: "Night", startTime: "20:00", endTime: "06:00", weekdays: [1, 2, 3, 4, 5] }).expect(201);
    const board = async (q: string) => (await w.planner.get(`/planning/schedule?days=1${q}`).expect(200)).body.data;
    const iso = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
    // Tuesday 10 Nov 2026: 08:00 to 08:00, although the night shift ends at 06:00.
    const tue = await board("&from=2026-11-10");
    expect(tue.range).toMatchObject({ from: "2026-11-10", start: iso(10, 8), end: iso(11, 8) });
    expect(tue.shifts).toEqual([
      { day: "2026-11-10", code: "DAY", start: iso(10, 8), end: iso(10, 20), netMinutes: 660, breaks: [{ name: "Lunch", start: iso(10, 12), end: iso(10, 13) }] },
      { day: "2026-11-10", code: "NIGHT", start: iso(10, 20), end: iso(11, 6), netMinutes: 600, breaks: [] },
    ]);
    // Saturday: Friday's night shift is not part of it.
    expect(await board("&from=2026-11-14")).toMatchObject({ range: { start: iso(14, 8), end: iso(15, 8) }, shifts: [], windows: [] });
    // In the night shift, "now" still belongs to the day it started on.
    const at = async (d: Date) => (await boardDays(t.db, d, undefined, 1)).from;
    expect(await at(new Date(2026, 10, 11, 2))).toBe("2026-11-10");
    expect(await at(new Date(2026, 10, 11, 7))).toBe("2026-11-10");
    expect(await at(new Date(2026, 10, 11, 8))).toBe("2026-11-11");
  });
});

describe("jobs of a machine", () => {
  it("lists every step assigned to it, planned or not, running first", async () => {
    await continuousShifts();
    await rates();
    const a = await newWo(w.pjo, 1000, [w.print, w.slit]);
    const b = await newWo(w.pjo, 2000, [w.print]);
    const run = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    await w.planner.post(`/planning/schedule/runs/${run.id}/apply`).expect(200);
    const jobs = async (id: string) => (await w.planner.get(`/planning/schedule/machines/${id}/jobs`).expect(200)).body.data.jobs as { workOrderId: string; planned: boolean; startedAt: string | null }[];
    expect((await jobs(w.fx1)).map((j) => j.workOrderId).sort()).toEqual([a.id, b.id].sort());
    expect(await jobs(w.sl1)).toMatchObject([{ workOrderId: a.id, planned: true, startedAt: null, waiting: false }]);
    // Released after the plan: listed once it is started on the machine, first because it runs.
    const c = await newWo(w.pjo, 500, [w.print]);
    expect(await jobs(w.fx1)).toHaveLength(2);
    await w.op.post("/shopfloor/check-in", { machineId: w.fx1, workOrderId: c.id, clientTxnId: randomUUID() }).expect(201);
    const now = await jobs(w.fx1);
    expect(now).toHaveLength(3);
    expect(now[0]).toMatchObject({ workOrderId: c.id, planned: false, startedAt: t.clock.now().toISOString() });
    await w.planner.get(`/planning/schedule/machines/${randomUUID()}/jobs`).expect(404);
  });
});

describe("production time", () => {
  it("leaves lunch blank on the board and out of the running hours", async () => {
    await rates();
    const now = t.clock.now();
    const hm = (min: number) => { const d = new Date(now.getTime() + min * MIN); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
    const at = (min: number) => { const d = new Date(now.getTime() + min * MIN); d.setSeconds(0, 0); return d; };
    await w.admin.post("/planning/shifts", { code: "DAY", name: "Day", startTime: hm(-60), endTime: hm(240), breaks: [{ name: "Lunch", start: hm(30), end: hm(60), machineRuns: false }], weekdays: ALL_DAYS }).expect(201);
    const wo = await newWo(w.pjo, 10000, [w.print]);
    await w.op.post("/shopfloor/check-in", { machineId: w.fx1, workOrderId: wo.id, clientTxnId: randomUUID() }).expect(201);
    // Running before lunch: the rest continues after it.
    const run = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    await w.planner.post(`/planning/schedule/runs/${run.id}/apply`).expect(200);
    const session = async () => (await w.planner.get("/planning/schedule").expect(200)).body.data.sessions[0];
    const parts = (await session()).expected.parts;
    expect(parts).toHaveLength(2);
    expect([parts[0].end, parts[1].start]).toEqual([at(30).toISOString(), at(60).toISOString()]);
    // 90 minutes later: 60 of them were production.
    t.clock.advance(90 * MIN);
    w.sup = await t.login("sup");
    w.planner = await t.login("planner");
    expect((await session()).worked).toHaveLength(2);
    const util = (await w.sup.get(`/shopfloor/utilization?from=${encodeURIComponent(now.toISOString())}`).expect(200)).body.data;
    expect(util.periodHours).toBe(1);
    expect((util.machines as { code: string }[]).find((m) => m.code === "FX-01")).toMatchObject({ runningHours: 1, downtimeHours: 0, utilizationPct: 100 });
    expect((await w.sup.get("/shopfloor/sessions").expect(200)).body.data[0].durationMinutes).toBe(60);
  });
});

describe("delivery check", () => {
  type Job = { woNo: string; state: string; readyAt: string | null; lateMinutes: number | null; issues: { code: string; severity: string; text: string }[] };
  const check = async () => (await w.planner.get("/planning/schedule/delivery").expect(200)).body.data as { counts: Record<string, number>; jobs: Job[]; orders: { missing: string }[] };
  const codes = (j: Job | undefined) => j!.issues.map((i) => i.code);
  const of = async (wo: { woNo: string }) => (await check()).jobs.find((j) => j.woNo === wo.woNo)!;
  const apply = async (input: object = {}) => {
    const run = (await w.planner.post("/planning/schedule/runs", input).expect(201)).body.data;
    await w.planner.post(`/planning/schedule/runs/${run.id}/apply`).expect(200);
    return run;
  };

  it("shows jobs the plan can't see, and follows hold and the applied plan", async () => {
    await w.op.get("/planning/schedule/delivery").expect(403);
    await continuousShifts();
    await rates();
    const a = await newWo(w.pjo, 1000, [w.print, w.slit]);
    const b = (await w.admin.post("/planning/work-orders", { pjoId: w.pjo, quantity: 1000, processIds: [w.print] }).expect(201)).body.data;
    expect((await check()).orders).toEqual([expect.objectContaining({ missing: "98000" })]);
    expect(codes(await of(a))).toContain("NOT_IN_PLAN");
    expect(codes(await of(b))).toContain("NOT_RELEASED");
    await apply();
    expect(codes(await of(a))).not.toContain("NOT_IN_PLAN");
    // Nobody checked in: the plan slips and the forecast moves with the clock.
    const before = await of(a);
    t.clock.advance(60 * MIN);
    const after = await of(a);
    expect(codes(after)).toContain("BEHIND");
    expect(ms(after.readyAt!) - ms(before.readyAt!)).toBe(60 * MIN);
    await w.admin.post(`/planning/work-orders/${a.id}/hold`, { reason: "Artwork query" }).expect(200);
    expect(await of(a)).toMatchObject({ state: "AT_RISK", readyAt: null });
    expect(codes(await of(a))).toContain("ON_HOLD");
  });

  it("tells too little time from waiting behind other jobs, and counts QC and packing", async () => {
    await continuousShifts();
    await rates();
    const day = t.clock.now();
    const due = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    const bomId = (await t.db.productionJobOrder.findUniqueOrThrow({ where: { id: w.pjo } })).bomId;
    const pjo = (await w.admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 500000, uom: "PCS", requiredDate: due }).expect(201)).body.data.id;
    await w.admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
    const small = await newWo(pjo, 1000, [w.print]);
    const front = await newWo(w.pjo, 100000, [w.print]);
    await w.admin.put(`/planning/work-orders/${front.id}/priority`, { priority: "URGENT", reason: "Customer call" }).expect(200);
    // 200000 pcs at 100 a minute is more than a day, whatever the order.
    const big = await newWo(pjo, 200000, [w.print]);
    await apply();
    const late = await of(small);
    expect(late.state).toBe("LATE");
    expect(late.issues[0]).toMatchObject({ code: "QUEUE", severity: "late", text: expect.stringContaining(front.woNo) });
    expect((await of(big)).issues[0]).toMatchObject({ code: "NO_TIME" });
    expect((await of(front)).state).not.toBe("LATE");
    const ready = (await of(front)).readyAt!;
    const run = await apply({ finishHours: 10 });
    expect(run.summary.finishHours).toBe(10);
    expect(ms((await of(front)).readyAt!) - ms(ready)).toBe(600 * MIN);
    // The next run keeps the setting.
    expect((await apply()).summary.finishHours).toBe(10);
  });

  it("plans the next step for what the step before really gave and flags the short quantity", async () => {
    await continuousShifts();
    await rates();
    const wo = await newWo(w.pjo, 1000, [w.print, w.slit]);
    const [p1] = await t.db.workOrderProcess.findMany({ where: { workOrderId: wo.id }, orderBy: { seq: "asc" } });
    await t.db.workOrderProcess.update({ where: { id: p1!.id }, data: { status: "COMPLETED", goodQty: 700, rejectQty: 300, startedAt: t.clock.now() } });
    const run = await apply();
    expect((run.operations as { process: string; qty: string }[]).map((o) => [o.process, Number(o.qty)])).toEqual([["Slitting", 700]]);
    const j = await of(wo);
    expect(j.state).toBe("AT_RISK");
    expect(j.issues.find((i) => i.code === "SHORT")!.text).toContain("Only 700 of 1,000 PCS");
  });

  it("follows a breakdown in the middle of a job: repair time, waiting or moving, and the jobs behind it", async () => {
    await continuousShifts();
    await rates();
    const wo = await newWo(w.pjo, 10000, [w.print]);
    const next = await newWo(w.pjo, 1000, [w.print]);
    await apply();
    const step = (await t.db.workOrderProcess.findFirstOrThrow({ where: { workOrderId: wo.id } })).id;
    await w.op.post("/shopfloor/check-in", { machineId: w.fx1, workOrderId: wo.id, clientTxnId: randomUUID() }).expect(201);
    t.clock.advance(60 * MIN);
    await w.op.post(`/shopfloor/machines/${w.fx1}/breakdowns`, { reason: "MECHANICAL", totalGood: 4000, totalReject: 0, clientTxnId: randomUUID() }).expect(201);
    const down = async () => (await w.planner.get("/planning/schedule/delivery").expect(200)).body.data.down;

    // The board: what was made ends at the breakdown, and nothing is drawn until the machine is back.
    type BoardOp = { woNo: string; waiting: boolean; expected: { start: string; end: string } | null };
    const live = async () => (await w.planner.get("/planning/schedule").expect(200)).body.data;
    const stop = t.clock.now();
    const before = await live();
    expect(before.sessions[0].worked).toEqual([{ start: new Date(stop.getTime() - 60 * MIN).toISOString(), end: stop.toISOString() }]);
    expect((before.run.operations as BoardOp[]).map((o) => [o.expected, o.waiting])).toEqual([[null, true], [null, true]]);

    // No repair time, no other machine: the end is not known.
    expect(await down()).toMatchObject([{ machineCode: "FX-01", expectedReadyAt: null, stuck: [{ woNo: wo.woNo, made: "4000", left: "6000", waitEnd: null, best: null }], waiting: [{ woNo: next.woNo }] }]);
    expect(await of(wo)).toMatchObject({ readyAt: null, state: "AT_RISK" });
    expect(codes(await of(wo))).toContain("MACHINE_DOWN");
    expect(codes(await of(next))).toContain("PLANNED_DOWN");
    // One notification for the machine, with its jobs; it replaces the plain breakdown alert.
    type Note = { type: string; record: string; severity: string; detail?: { down?: { stuck: { woNo: string }[] } } };
    const notes = (await w.planner.get("/dashboard/notifications").expect(200)).body.data as Note[];
    expect(notes[0]).toMatchObject({ type: "Machine down", record: "FX-01", severity: "critical", detail: { down: { stuck: [{ woNo: wo.woNo }] } } });
    expect(notes.some((n) => n.type === "Machine breakdown")).toBe(false);
    // An operator doesn't see the schedule.
    expect(((await w.op.get("/dashboard/notifications").expect(200)).body.data as Note[]).some((n) => n.detail)).toBe(false);
    const board = (await w.planner.get("/planning/schedule").expect(200)).body.data;
    expect(board.downtime).toMatchObject([{ machineId: w.fx1, reason: "MECHANICAL", to: null, open: true }]);
    expect((board.run.operations as { woProcessId: string; stopped: object | null }[]).find((o) => o.woProcessId === step)!.stopped).toMatchObject({ breakdown: true, madeQty: "4000", leftQty: "6000" });

    // A repair time: waits for it (15 min setup + 60 min).
    const id = (await t.db.machineBreakdown.findFirstOrThrow()).id;
    const back = new Date(t.clock.now().getTime() + 120 * MIN);
    const set = (expectedReadyAt: string | null) => ({ expectedReadyAt });
    await w.op.put(`/shopfloor/breakdowns/${id}/expected-ready`, set(back.toISOString())).expect(403);
    await w.sup.put(`/shopfloor/breakdowns/${id}/expected-ready`, set(new Date(t.clock.now().getTime() - MIN).toISOString())).expect(422);
    await w.sup.put(`/shopfloor/breakdowns/${id}/expected-ready`, set(back.toISOString())).expect(200);
    expect(await t.db.auditLog.count({ where: { action: "BREAKDOWN_ESTIMATE_SET" } })).toBe(1);
    expect((await down())[0].stuck[0]).toMatchObject({ waitEnd: new Date(back.getTime() + 75 * MIN).toISOString(), best: { code: "FX-01", move: false } });

    const after = (await live()).run.operations as BoardOp[];
    expect(after.find((o) => o.woNo === wo.woNo)).toMatchObject({ waiting: false, expected: { start: back.toISOString(), end: new Date(back.getTime() + 75 * MIN).toISOString() } });

    // Another machine is free now: moving ends earlier, but the forecast waits until somebody changes the machine.
    const fx2 = (await w.admin.post("/planning/machines", { code: "FX-02", name: "Flexo 2", categoryId: w.flexo }).expect(201)).body.data.id;
    await w.admin.put(`/planning/machines/${fx2}/rates`, { rates: [{ processId: w.print, rate: 100, rateUom: "PCS", ratePer: "MINUTE", setupMinutes: 15 }] }).expect(200);
    expect((await down())[0].stuck[0]).toMatchObject({ best: { code: "FX-02", move: true, end: new Date(t.clock.now().getTime() + 75 * MIN).toISOString() } });
    expect(ms((await of(wo)).readyAt!)).toBeGreaterThan(back.getTime());
    await w.sup.post("/shopfloor/machine-changes", { woProcessId: step, toMachineId: fx2, reason: "FX-01 is down", clientTxnId: randomUUID() }).expect(201);
    // Moved: it neither is stuck on FX-01 nor waits there, although the old plan still has it there.
    expect((await down())[0]).toMatchObject({ stuck: [], waiting: [{ woNo: next.woNo }] });
    expect(codes(await of(wo))).not.toContain("PLANNED_DOWN");
    expect(codes(await of(wo))).not.toContain("MACHINE_DOWN");

    // The expected time passes and the machine is still down: unknown again.
    t.clock.advance(121 * MIN);
    w.planner = await t.login("planner"); // the session timed out
    expect((await down())[0]).toMatchObject({ estimatePassed: true });
    const ops = (await apply()).operations as Op[];
    expect(ops.every((o) => o.machineId === fx2)).toBe(true);
  });
});

describe("a Job Order belongs to its planned machine", () => {
  it("needs an approved machine change to start on another one; without a plan the Master Card's category is free", async () => {
    await continuousShifts();
    await rates();
    const fx2 = (await w.admin.post("/planning/machines", { code: "FX-02", name: "Flexo 2", categoryId: w.flexo }).expect(201)).body.data.id;
    const start = (woId: string, machineId: string) => w.op.post("/shopfloor/check-in", { machineId, workOrderId: woId, clientTxnId: randomUUID() });
    const scan = async (woNo: string, machineId: string) => (await w.op.get(`/shopfloor/work-orders/by-number/${woNo}?machineId=${machineId}`).expect(200)).body.data.eligibility;
    const wo = await newWo(w.pjo, 1000, [w.print]);
    expect((await scan(wo.woNo, fx2)).canStart).toBe(true); // no plan, no category: free

    const run = (await w.planner.post("/planning/schedule/runs", {}).expect(201)).body.data;
    await w.planner.post(`/planning/schedule/runs/${run.id}/apply`).expect(200); // FX-02 has no speed, so it is planned on FX-01
    const step = (await t.db.workOrderProcess.findFirstOrThrow({ where: { workOrderId: wo.id } })).id;
    expect((await start(wo.id, fx2)).body.code).toBe("PLANNED_ELSEWHERE");
    expect(await scan(wo.woNo, fx2)).toMatchObject({ canStart: false, change: { woProcessId: step } });
    expect((await scan(wo.woNo, w.fx1)).canStart).toBe(true);
    expect((await w.op.get("/shopfloor/machine-changes/candidates").expect(200)).body.data).toMatchObject([{ id: step, started: false, assignedMachine: { code: "FX-01" } }]);

    // Rejected: it stays where it was planned. Approved: it runs only on the new machine.
    const ask = async () => (await w.op.post("/shopfloor/machine-changes", { woProcessId: step, toMachineId: fx2, reason: "FX-01 is busy", clientTxnId: randomUUID() }).expect(201)).body.data;
    const first = await ask();
    expect(first.status).toBe("PENDING");
    expect((await start(wo.id, w.fx1)).body.code).toBe("CHANGE_PENDING");
    await w.sup.post(`/shopfloor/machine-changes/${first.id}/decision`, { approve: false }).expect(200);
    expect((await scan(wo.woNo, w.fx1)).canStart).toBe(true);
    await w.sup.post(`/shopfloor/machine-changes/${(await ask()).id}/decision`, { approve: true }).expect(200);
    const seen = (await w.op.get("/shopfloor/machine-changes").expect(200)).body.data; // the operator sees the answers
    expect(seen.map((c: { status: string; from: { code: string } }) => [c.status, c.from.code]).sort()).toEqual([["APPROVED", "FX-01"], ["REJECTED", "FX-01"]]);
    expect((await start(wo.id, w.fx1)).body.code).toBe("ASSIGNED_ELSEWHERE");
    await start(wo.id, fx2).expect(201);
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
    const drafts = ((await w.planner.get("/dashboard/notifications").expect(200)).body.data as { type: string; record: string }[]).filter((n) => n.type === "Draft plan");
    expect(drafts.map((n) => n.record)).toEqual([other.runNo]);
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
