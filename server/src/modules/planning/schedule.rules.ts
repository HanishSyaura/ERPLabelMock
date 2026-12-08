import { dayRange } from "../../lib/day";
import { consume, type WorkWindow } from "./calendar.rules";

/**
 * Finite-capacity forward scheduling (pure, no database).
 *
 * 1. Kept operations go first, in their old order: steps running now (on
 *    their machine, from now), cut queues that stop a running step (the urgent
 *    step, then the rest of the stopped one with a new setup) and steps of the
 *    applied plan inside the frozen window. Only a cut queue the planner chose
 *    interrupts a running step.
 * 2. Every other open route step is dispatched job by job in this order:
 *    the urgent Job Order (cut queue) → priority (URGENT, HIGH, NORMAL, LOW)
 *    → required date (earliest first, none last) → release time → Job Order no.
 *    Each step starts after the previous step ends, on the eligible machine
 *    that finishes it earliest (a step already worked on stays on its machine).
 *    Machines take jobs one after another (no gap filling), so a job placed
 *    earlier in the order is never pushed back by a later one.
 * 3. Duration = setup + quantity ÷ (rate × efficiency), in working time only.
 */

export type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";
export const PRIORITY_RANK: Record<Priority, number> = { URGENT: 3, HIGH: 2, NORMAL: 1, LOW: 0 };

export interface RateDef {
  rate: number;
  ratePer: "MINUTE" | "HOUR";
  rateUom: string;
  setupMinutes: number;
  efficiencyPct: number;
}

export interface MachineInput {
  id: string;
  code: string;
  /** Active and not in breakdown / maintenance / offline. */
  available: boolean;
  processIds: string[];
  /** Rates by process id. */
  rates: Map<string, RateDef>;
}

export interface StepInput {
  woProcessId: string;
  seq: number;
  processId: string;
  processName: string;
  completed: boolean;
  /** Quantity still to make on this step, in the Job Order unit. */
  remainingQty: number;
  /** Machine of the session running now. */
  runningMachineId: string | null;
  /** Machine the step already worked on (paused / partial). */
  assignedMachineId: string | null;
}

export interface JobInput {
  workOrderId: string;
  woNo: string;
  priority: Priority;
  /** Required date of the order (day key) or null. */
  requiredDate: string | null;
  releasedAt: Date | null;
  uom: string;
  /** Millimetres of web per unit (from the Master Card die spec), for PCS → metres. */
  webMmPerUnit: number | null;
  steps: StepInput[];
}

/** Operation of the applied plan inside the frozen window. */
export interface KeptOp {
  woProcessId: string;
  machineId: string;
  start: Date;
}

/** A running (or already stopped) step that makes way for an urgent step on its machine. */
export interface InterruptInput {
  woProcessId: string;
  urgentWoProcessId: string;
  machineId: string;
  /** Where the stopped step continues (same machine = pause). */
  resumeMachineId: string;
  /** The step still runs and is to be stopped now. */
  stopping: boolean;
}

export interface ScheduleInput {
  now: Date;
  windows: WorkWindow[];
  machines: MachineInput[];
  jobs: JobInput[];
  kept: KeptOp[];
  /** Newest first. */
  interrupts?: InterruptInput[];
  urgentWorkOrderId?: string | null;
}

export interface PlannedOp {
  workOrderId: string;
  woProcessId: string;
  machineId: string;
  seq: number;
  start: Date;
  end: Date;
  setupMinutes: number;
  runMinutes: number;
  qty: number;
  uom: string;
  frozen: boolean;
}

export type UnscheduledReason = "NO_MACHINE" | "NO_RATE" | "UNIT_MISMATCH" | "BEYOND_HORIZON" | "PREVIOUS_STEP";

export interface Unscheduled {
  workOrderId: string;
  woNo: string;
  woProcessId: string;
  process: string;
  reason: UnscheduledReason;
  detail: string;
}

export interface JobPlan {
  workOrderId: string;
  woNo: string;
  priority: Priority;
  requiredDate: string | null;
  /** End of the last open step, null when a step could not be scheduled. */
  plannedEnd: Date | null;
  /** Minutes after the end of the required date (0 = on time), null = unknown. */
  lateMinutes: number | null;
}

export interface ScheduleResult {
  operations: PlannedOp[];
  unscheduled: Unscheduled[];
  jobs: JobPlan[];
}

const LENGTH_UOMS = new Set(["M", "RM"]);

/** Quantity in the rate's unit, or null when it can't be converted. */
export function qtyInRateUnit(qty: number, jobUom: string, rateUom: string, webMmPerUnit: number | null): number | null {
  const from = jobUom.toUpperCase();
  const to = rateUom.toUpperCase();
  if (from === to || (LENGTH_UOMS.has(from) && LENGTH_UOMS.has(to))) return qty;
  if (from === "PCS" && LENGTH_UOMS.has(to) && webMmPerUnit && webMmPerUnit > 0) return (qty * webMmPerUnit) / 1000;
  return null;
}

/** Run minutes (without setup) for a quantity already in the rate unit. */
export function runMinutes(qty: number, rate: RateDef) {
  const perMinute = (rate.ratePer === "HOUR" ? rate.rate / 60 : rate.rate) * (rate.efficiencyPct / 100);
  if (perMinute <= 0) return null;
  return Math.ceil(qty / perMinute);
}

/** Dispatch order (urgent Job Order first). */
export function dispatchOrder(jobs: JobInput[], urgentWorkOrderId?: string | null) {
  return [...jobs].sort(
    (a, b) =>
      Number(b.workOrderId === urgentWorkOrderId) - Number(a.workOrderId === urgentWorkOrderId) ||
      PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
      (a.requiredDate ?? "9999").localeCompare(b.requiredDate ?? "9999") ||
      (a.releasedAt?.getTime() ?? Infinity) - (b.releasedAt?.getTime() ?? Infinity) ||
      a.woNo.localeCompare(b.woNo),
  );
}

export function buildSchedule(input: ScheduleInput): ScheduleResult {
  const { now, windows } = input;
  const machines = new Map(input.machines.map((m) => [m.id, m]));
  const cursor = new Map<string, Date>(input.machines.map((m) => [m.id, now]));
  const ops: PlannedOp[] = [];
  const unscheduled: Unscheduled[] = [];
  const stepEnd = new Map<string, Date>(); // woProcessId -> end
  const failed = new Set<string>(); // woProcessIds not scheduled
  const jobs = dispatchOrder(input.jobs, input.urgentWorkOrderId);
  const open = (j: JobInput) => [...j.steps].sort((a, b) => a.seq - b.seq).filter((s) => !s.completed && s.remainingQty > 0);

  const place = (job: JobInput, step: StepInput, machineId: string, earliest: Date, frozen: boolean, withSetup: boolean): Unscheduled | null => {
    const m = machines.get(machineId);
    const rate = m?.rates.get(step.processId);
    const fail = (reason: UnscheduledReason, detail: string): Unscheduled => ({ workOrderId: job.workOrderId, woNo: job.woNo, woProcessId: step.woProcessId, process: step.processName, reason, detail });
    if (!m || !rate) return fail("NO_RATE", `No speed for ${step.processName} on ${m?.code ?? "the machine"}`);
    const qty = qtyInRateUnit(step.remainingQty, job.uom, rate.rateUom, job.webMmPerUnit);
    if (qty === null) return fail("UNIT_MISMATCH", `${m.code} speed is in ${rate.rateUom}; the Job Order is in ${job.uom}${job.uom.toUpperCase() === "PCS" ? " (Master Card has no die feed length / UPS)" : ""}`);
    const run = runMinutes(qty, rate);
    if (run === null) return fail("NO_RATE", `Speed of ${m.code} for ${step.processName} is zero`);
    const setup = withSetup ? rate.setupMinutes : 0;
    const from = new Date(Math.max(earliest.getTime(), cursor.get(machineId)!.getTime(), now.getTime()));
    const slot = consume(windows, from, setup + run);
    if (!slot) return fail("BEYOND_HORIZON", `Doesn't fit in the working time of the horizon on ${m.code}`);
    ops.push({ workOrderId: job.workOrderId, woProcessId: step.woProcessId, machineId, seq: 0, start: slot.start, end: slot.end, setupMinutes: setup, runMinutes: run, qty: step.remainingQty, uom: job.uom, frozen });
    cursor.set(machineId, slot.end);
    stepEnd.set(step.woProcessId, slot.end);
    return null;
  };

  // 1. Kept operations: running now, cut queues, then the frozen part of the plan.
  const interrupts = input.interrupts ?? [];
  const stopping = new Set(interrupts.filter((i) => i.stopping).map((i) => i.woProcessId));
  const keptStart = new Map(input.kept.map((k) => [k.woProcessId, k]));
  const keptSteps: { job: JobInput; step: StepInput; machineId: string; order: number; running: boolean }[] = [];
  for (const job of jobs) {
    for (const step of open(job)) {
      if (stopping.has(step.woProcessId)) continue;
      if (step.runningMachineId) keptSteps.push({ job, step, machineId: step.runningMachineId, order: now.getTime(), running: true });
      else if (keptStart.has(step.woProcessId) && machines.get(keptStart.get(step.woProcessId)!.machineId)?.available) {
        const k = keptStart.get(step.woProcessId)!;
        keptSteps.push({ job, step, machineId: k.machineId, order: k.start.getTime(), running: false });
      }
    }
  }
  keptSteps.sort((a, b) => Number(b.running) - Number(a.running) || a.order - b.order || a.step.seq - b.step.seq);
  const keptIds = new Set<string>();
  const endOf = (steps: StepInput[]) => steps.reduce((t, s) => (stepEnd.get(s.woProcessId)! > t ? stepEnd.get(s.woProcessId)! : t), now);
  const keep = (k: (typeof keptSteps)[number]) => {
    const prev = open(k.job).filter((s) => s.seq < k.step.seq);
    // A frozen step waits for its earlier steps; if they aren't kept too, it is re-dispatched instead.
    if (!k.running && prev.some((s) => !stepEnd.has(s.woProcessId))) return;
    const err = place(k.job, k.step, k.machineId, endOf(prev), true, !k.running);
    if (err) {
      unscheduled.push(err);
      failed.add(k.step.woProcessId);
    }
    keptIds.add(k.step.woProcessId);
  };
  keptSteps.filter((k) => k.running).forEach(keep);

  // Cut queues: the urgent steps first (newest cut first: when C cut B and B
  // cut A, the machine runs C, B, A), then the stopped steps – paused, then moved.
  const stepOf = new Map(jobs.flatMap((job) => open(job).map((step) => [step.woProcessId, { job, step }] as const)));
  const resumeOn = new Map([...interrupts].reverse().map((i) => [i.woProcessId, i.resumeMachineId]));
  const keepOn = (woProcessId: string, machineId: string) => {
    const x = stepOf.get(woProcessId);
    if (!x || keptIds.has(woProcessId) || !machines.get(machineId)?.available) return;
    const prev = open(x.job).filter((s) => s.seq < x.step.seq);
    if (prev.some((s) => !stepEnd.has(s.woProcessId))) return;
    // Not placeable here: the normal dispatch finds a place or reports why.
    if (!place(x.job, x.step, machineId, endOf(prev), false, true)) keptIds.add(woProcessId);
  };
  for (const i of interrupts) {
    // An urgent step that was itself stopped or moved follows its own machine.
    const own = resumeOn.get(i.urgentWoProcessId) ?? stepOf.get(i.urgentWoProcessId)?.step.assignedMachineId;
    keepOn(i.urgentWoProcessId, own ?? i.machineId);
  }
  for (const i of interrupts) if (i.resumeMachineId === i.machineId) keepOn(i.woProcessId, i.resumeMachineId);
  for (const i of interrupts) if (i.resumeMachineId !== i.machineId) keepOn(i.woProcessId, i.resumeMachineId);

  keptSteps.filter((k) => !k.running && !keptIds.has(k.step.woProcessId)).forEach(keep);

  // 2. Dispatch everything else.
  for (const job of jobs) {
    let earliest = now;
    let blocked = false;
    for (const step of open(job)) {
      if (keptIds.has(step.woProcessId)) {
        if (failed.has(step.woProcessId)) blocked = true;
        else earliest = stepEnd.get(step.woProcessId)!;
        continue;
      }
      if (blocked) {
        unscheduled.push({ workOrderId: job.workOrderId, woNo: job.woNo, woProcessId: step.woProcessId, process: step.processName, reason: "PREVIOUS_STEP", detail: "An earlier step could not be scheduled" });
        continue;
      }
      const capable = input.machines.filter((m) => m.available && m.processIds.includes(step.processId));
      const pinned = step.assignedMachineId ? capable.filter((m) => m.id === step.assignedMachineId) : [];
      const candidates = pinned.length ? pinned : capable;
      if (!candidates.length) {
        unscheduled.push({ workOrderId: job.workOrderId, woNo: job.woNo, woProcessId: step.woProcessId, process: step.processName, reason: "NO_MACHINE", detail: `No available machine can do ${step.processName}` });
        blocked = true;
        continue;
      }
      // Try each candidate, keep the earliest finish (undo the trial placements).
      let best: { machineId: string; end: Date } | null = null;
      let lastErr: Unscheduled | null = null;
      for (const m of candidates) {
        const before = cursor.get(m.id)!;
        const err = place(job, step, m.id, earliest, false, true);
        if (err) {
          if (!lastErr || err.reason !== "NO_RATE") lastErr = err;
          continue;
        }
        const op = ops.pop()!;
        cursor.set(m.id, before);
        stepEnd.delete(step.woProcessId);
        if (!best || op.end < best.end) best = { machineId: m.id, end: op.end };
      }
      if (!best) {
        unscheduled.push(lastErr!);
        blocked = true;
        continue;
      }
      place(job, step, best.machineId, earliest, false, true);
      earliest = stepEnd.get(step.woProcessId)!;
    }
  }

  // Machine sequence numbers.
  const byMachine = new Map<string, PlannedOp[]>();
  for (const op of ops) byMachine.set(op.machineId, [...(byMachine.get(op.machineId) ?? []), op]);
  for (const list of byMachine.values()) list.sort((a, b) => a.start.getTime() - b.start.getTime()).forEach((op, i) => (op.seq = i + 1));

  const badJobs = new Set(unscheduled.map((u) => u.workOrderId));
  const jobPlans: JobPlan[] = jobs.map((job) => {
    const ends = ops.filter((o) => o.workOrderId === job.workOrderId).map((o) => o.end.getTime());
    const plannedEnd = badJobs.has(job.workOrderId) || !ends.length ? null : new Date(Math.max(...ends));
    const due = job.requiredDate ? dayRange(job.requiredDate).end : null;
    return {
      workOrderId: job.workOrderId,
      woNo: job.woNo,
      priority: job.priority,
      requiredDate: job.requiredDate,
      plannedEnd,
      lateMinutes: plannedEnd && due ? Math.max(0, Math.round((plannedEnd.getTime() - due.getTime()) / 60_000)) : null,
    };
  });
  return { operations: ops, unscheduled, jobs: jobPlans };
}

export interface JobImpact {
  workOrderId: string;
  woNo: string;
  priority: Priority;
  requiredDate: string | null;
  before: Date | null;
  after: Date | null;
  /** Minutes later (+) or earlier (−) than before. */
  shiftMinutes: number | null;
  lateBefore: number | null;
  lateAfter: number | null;
  /** On time before, late now. */
  becomesLate: boolean;
}

/** Effect of a new plan on each Job Order's finish compared with the current plan. */
export function compareJobs(before: Map<string, Date | null>, after: JobPlan[]): JobImpact[] {
  return after.map((j) => {
    const prev = before.get(j.workOrderId) ?? null;
    const due = j.requiredDate ? dayRange(j.requiredDate).end : null;
    const lateBefore = prev && due ? Math.max(0, Math.round((prev.getTime() - due.getTime()) / 60_000)) : null;
    return {
      workOrderId: j.workOrderId,
      woNo: j.woNo,
      priority: j.priority,
      requiredDate: j.requiredDate,
      before: prev,
      after: j.plannedEnd,
      shiftMinutes: prev && j.plannedEnd ? Math.round((j.plannedEnd.getTime() - prev.getTime()) / 60_000) : null,
      lateBefore,
      lateAfter: j.lateMinutes,
      becomesLate: lateBefore === 0 && (j.lateMinutes ?? 0) > 0,
    };
  });
}
