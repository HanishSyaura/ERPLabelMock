import type { Prisma } from "../../generated/prisma/client";
import { addDays, dateColumnKey, dayKey, dayRange } from "../../lib/day";
import { errors } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { DbOrTx } from "../../lib/prisma";
import { D, maxQ, q } from "../../lib/qty";
import type { AuthUser, RequestContext } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import type { CardSpec } from "../bom/product.service";
import { cardCategoryId } from "../shopfloor/machine-lock";
import { dieKey, dieSpec } from "../bom/qpa";
import { openInterruptions } from "../shopfloor/cut-queue.service";
import { BLOCKED_MACHINE } from "../shopfloor/state";
import { loadCalendar } from "./capacity.routes";
import { hmMinutes, workedSpans, workingSpans, workWindows } from "./calendar.rules";
import { buildSchedule, compareJobs, machinesFor, type InterruptInput, type JobInput, type KeptOp, type MachineInput, type Priority, type ScheduleResult, type StepInput } from "./schedule.rules";
import { BOM_CODE, partCodeOf } from "../bom/art-no";

/**
 * Production schedule: every calculation is stored as a run (DRAFT preview),
 * the planner applies one (it supersedes the previous APPLIED run) or
 * discards it. Urgent insert = a run that puts one Job Order at the front of
 * the queue; applying it also raises that Job Order to URGENT. When the
 * machine is busy the planner can wait for the running job (default), pause it
 * and continue it right after, or move the rest of it to another machine.
 */
const NO_WORKING_TIME = "There is no working time in the horizon. Set up the shifts (Master Data › Shift Calendar) first.";

export interface RunOptions {
  /** Days ahead to plan (working windows are taken from the shift calendar). */
  horizonDays: number;
  /** Operations of the applied plan starting within this many hours keep their machine and order. */
  frozenHours: number;
  /** Working hours for QC and packing after the last step (not given = as in the applied plan). */
  finishHours?: number;
}

type Db = DbOrTx;

/**
 * Quantity still to make per step and what it is expected to give. A step can
 * only use what the step before it gives, so a short or rejected quantity
 * carries on to the steps after it.
 */
export function expectedOutput(wo: { quantity: Prisma.Decimal }, processes: { id: string; seq: number; status: string; goodQty: Prisma.Decimal; rejectQty: Prisma.Decimal; extraAllowedQty: Prisma.Decimal }[]) {
  const target = D(wo.quantity);
  const out = new Map<string, { remaining: number; expected: number }>();
  let before: Prisma.Decimal | null = null;
  for (const p of [...processes].sort((a, b) => a.seq - b.seq)) {
    const good = D(p.goodQty);
    const most: Prisma.Decimal = before ? before.plus(D(p.extraAllowedQty)).minus(D(p.rejectQty)) : target;
    const remaining = p.status === "COMPLETED" ? D(0) : maxQ(minQ(target, most).minus(good), D(0));
    before = good.plus(remaining);
    out.set(p.id, { remaining: Number(remaining), expected: Number(before) });
  }
  return out;
}
const minQ = (a: Prisma.Decimal, b: Prisma.Decimal) => (a.lessThan(b) ? a : b);

export async function currentRun(db: Db) {
  return db.scheduleRun.findFirst({ where: { status: "APPLIED" }, orderBy: { decidedAt: "desc" } });
}

/** Machines that can't work now, since when, and when they are expected back. */
export async function openDowntime(db: Db, now: Date) {
  const rows = await db.machine.findMany({
    where: { isActive: true, status: { in: ["BREAKDOWN", "MAINTENANCE", "OFFLINE"] } },
    orderBy: { code: "asc" },
    select: { id: true, code: true, status: true, statusChangedAt: true, breakdowns: { where: { status: { not: "RESOLVED" } }, orderBy: { reportedAt: "asc" } } },
  });
  return rows.map(({ breakdowns: open, ...m }) => {
    // Every open breakdown must have an expected time; the last one counts.
    const expectedReadyAt = open.length && open.every((b) => b.expectedReadyAt) ? new Date(Math.max(...open.map((b) => b.expectedReadyAt!.getTime()))) : null;
    const b = open.find((x) => !x.expectedReadyAt) ?? open.find((x) => x.expectedReadyAt!.getTime() === expectedReadyAt?.getTime());
    return {
      machineId: m.id,
      machineCode: m.code,
      status: m.status,
      since: open[0]?.reportedAt ?? m.statusChangedAt,
      breakdown: b ? { id: b.id, breakdownNo: b.breakdownNo, reason: b.reason, status: b.status } : null,
      expectedReadyAt,
      /** The expected time is over and the machine is still down: it is unknown again. */
      estimatePassed: !!expectedReadyAt && expectedReadyAt <= now,
    };
  });
}

/** Times machines were down in the range (the timeline shows them on the machine row). */
export async function boardDowntime(db: Db, now: Date, range: { from: Date; to: Date }) {
  const past = await db.machineBreakdown.findMany({ where: { status: "RESOLVED", reportedAt: { lt: range.to }, resolvedAt: { gt: range.from } }, orderBy: { reportedAt: "asc" } });
  return [
    ...past.map((b) => ({ machineId: b.machineId, reason: b.reason as string, from: b.reportedAt, to: b.resolvedAt, open: false, estimated: false })),
    ...(await openDowntime(db, now)).map((d) => ({ machineId: d.machineId, reason: d.breakdown?.reason ?? (d.status as string), from: d.since, to: d.estimatePassed ? null : d.expectedReadyAt, open: true, estimated: !d.estimatePassed && !!d.expectedReadyAt })),
  ];
}

/** Everything the scheduler needs, read in one go. */
export async function loadScheduleInput(db: Db, now: Date, opts: RunOptions, urgentWorkOrderId: string | null) {
  const fromKey = dayKey(now);
  const toKey = addDays(fromKey, opts.horizonDays);
  const cal = await loadCalendar(db, fromKey, toKey);
  // Night shifts starting yesterday may still be running now.
  const windows = workWindows(addDays(fromKey, -1), toKey, cal.shifts, cal.exceptions).filter((w) => w.end > now);
  const horizonEnd = windows.length ? windows[windows.length - 1]!.end : now;

  const machineRows = await db.machine.findMany({
    where: { isActive: true },
    include: { category: { include: { processes: true } }, processRates: true },
    orderBy: { code: "asc" },
  });
  const downtime = new Map((await openDowntime(db, now)).map((d) => [d.machineId, d]));
  const machines: MachineInput[] = machineRows.map((m) => {
    const back = downtime.get(m.id);
    const availableFrom = back?.estimatePassed ? null : (back?.expectedReadyAt ?? null);
    const processIds = m.category.status === "ACTIVE" ? m.category.processes.map((p) => p.processId) : [];
    return {
      id: m.id,
      code: m.code,
      categoryId: m.categoryId,
      available: !BLOCKED_MACHINE.has(m.status) || !!availableFrom,
      availableFrom,
      processIds,
      rates: new Map(
        m.processRates
          .filter((x) => processIds.includes(x.processId))
          .map((x) => [x.processId, { rate: Number(x.rate), ratePer: x.ratePer, rateUom: x.rateUom, setupMinutes: x.setupMinutes, efficiencyPct: x.efficiencyPct }]),
      ),
    };
  });

  const wos = await db.workOrder.findMany({
    where: { status: { in: ["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED"] }, pjo: { status: "RELEASED" } },
    include: {
      processes: { include: { process: { select: { name: true, usesDie: true } } } },
      sessions: { where: { status: "RUNNING" }, select: { woProcessId: true, machineId: true } },
      pjo: { select: { requiredDate: true, masterCardRevision: { select: { spec: true, routine: { select: { steps: true } } } } } },
    },
  });
  const dieIds = [...new Set(wos.map((w) => (w.pjo.masterCardRevision?.spec as CardSpec | null)?.dieCutId).filter((x): x is string => !!x))];
  const dies = new Map((dieIds.length ? await db.dieCut.findMany({ where: { id: { in: dieIds } } }) : []).map((d) => [d.id, d]));

  const categoryCode = new Map((await db.machineCategory.findMany({ select: { id: true, code: true } })).map((c) => [c.id, c.code]));

  const jobs: JobInput[] = wos.map((w) => {
    const spec = (w.pjo.masterCardRevision?.spec as CardSpec | null) ?? null;
    const die = spec?.dieCutId ? dies.get(spec.dieCutId) : undefined;
    const web = spec
      ? dieSpec({ feedLengthMm: spec.feedLengthMm ?? null, feedUps: spec.feedUps ?? null, actualUps: spec.actualUps ?? null, die: die ? { across: die.across, around: die.around, repeatMm: die.repeatMm ? Number(die.repeatMm) : null } : null }).qpa
      : null;
    const left = expectedOutput(w, w.processes);
    const running = (id: string) => w.sessions.filter((s) => s.woProcessId === id).map((s) => s.machineId);
    const categoryOf = (seq: number, processId: string) => {
      const id = cardCategoryId(w.pjo.masterCardRevision, seq, processId);
      return id ? { id, code: categoryCode.get(id) ?? "?" } : null;
    };
    return {
      workOrderId: w.id,
      woNo: w.woNo,
      priority: w.priority as Priority,
      requiredDate: w.pjo.requiredDate ? dateColumnKey(w.pjo.requiredDate) : null,
      releasedAt: w.releasedAt,
      uom: w.uom,
      webMmPerUnit: web,
      steps: w.processes.map((p) => ({
        woProcessId: p.id,
        seq: p.seq,
        processId: p.processId,
        processName: p.process.name,
        completed: p.status === "COMPLETED",
        remainingQty: left.get(p.id)!.remaining,
        dieId: p.process.usesDie ? dieKey(spec?.dieRef, die) : null,
        runningMachineId: running(p.id)[0] ?? null,
        runningMachineIds: running(p.id),
        allowSplit: p.allowSplit,
        allowPartialTransfer: p.allowPartialTransfer,
        assignedMachineId: p.assignedMachineId,
        category: categoryOf(p.seq, p.processId),
      })),
    };
  });

  const frozenUntil = new Date(now.getTime() + opts.frozenHours * 3_600_000);
  const applied = await currentRun(db);
  const finishHours = opts.finishHours ?? (applied?.summary as { finishHours?: number } | undefined)?.finishHours ?? 0;
  const appliedOps = applied ? await db.scheduleOperation.findMany({ where: { runId: applied.id }, orderBy: { plannedStart: "asc" } }) : [];
  // No frozen window = only running steps are kept (they never move).
  // A split step is kept on its first machine; its share for a second one is worked out again.
  const kept: KeptOp[] = appliedOps
    .filter((o, i) => opts.frozenHours > 0 && o.plannedStart < frozenUntil && appliedOps.findIndex((x) => x.woProcessId === o.woProcessId) === i)
    .map((o) => ({ woProcessId: o.woProcessId, machineId: o.machineId, start: o.plannedStart }));

  if (urgentWorkOrderId && !jobs.some((j) => j.workOrderId === urgentWorkOrderId)) {
    throw errors.rule("NOT_SCHEDULABLE", "Only released Job Orders of released orders that still have work (not on hold, completed or cancelled) can be scheduled.");
  }
  // Cut queues already decided stay in every later plan, except the stop of a
  // Job Order that is now the urgent one itself.
  const interrupts: InterruptInput[] = (await openInterruptions(db))
    .filter((i) => i.woProcess.workOrder.id !== urgentWorkOrderId)
    .map((i) => ({ woProcessId: i.woProcessId, urgentWoProcessId: i.urgentWoProcessId, machineId: i.machineId, resumeMachineId: i.resumeMachineId, stopping: i.status === "REQUESTED" }));
  return { windows, horizonEnd, frozenUntil, machines, jobs, kept, interrupts, applied, appliedOps, machineRows, finishHours };
}
export type LoadedInput = Awaited<ReturnType<typeof loadScheduleInput>>;

/**
 * Real working time of sessions: the one rule for the timeline, the session
 * list and utilisation (see `workedSpans`). `from` = the earliest Check In asked for.
 */
export async function workedTime(db: Db, now: Date, from: Date) {
  const first = addDays(dayKey(from), -1);
  const cal = await loadCalendar(db, first, dayKey(now));
  const windows = workWindows(first, dayKey(now), cal.shifts, cal.exceptions);
  const breakdowns = await db.machineBreakdown.findMany({ where: { reportedAt: { lt: now }, OR: [{ resolvedAt: null }, { resolvedAt: { gt: from } }] }, select: { machineId: true, reportedAt: true, resolvedAt: true } });
  const down = (machineId: string) => breakdowns.filter((b) => b.machineId === machineId).map((b) => ({ start: b.reportedAt, end: b.resolvedAt ?? now }));
  return {
    windows,
    down,
    of: (s: { machineId: string; checkInAt: Date; checkOutAt: Date | null }) => workedSpans(windows, s.checkInAt, s.checkOutAt ?? now, down(s.machineId), !s.checkOutAt),
  };
}

/**
 * The applied plan replayed from now: same machines and order, with the real
 * output, stops and machine status. A step waits for the machine it was started on.
 */
export async function liveForecast(db: Db, now: Date) {
  const input = await loadScheduleInput(db, now, { horizonDays: 30, frozenHours: 24 * 366 }, null);
  return { input, forecast: solve({ ...input, stay: true }, now, null) };
}
export type LiveForecast = Awaited<ReturnType<typeof liveForecast>>;

/** When a step is expected on a machine now, as working parts (no breaks, nothing before now). */
function expectedOn({ input, forecast }: LiveForecast, now: Date, woProcessId: string, machineId: string) {
  const mine = forecast.operations.filter((o) => o.woProcessId === woProcessId);
  const step = input.jobs.flatMap((j) => j.steps).find((s) => s.woProcessId === woProcessId);
  // Started on or moved to another machine than planned: it runs there.
  const op = mine.find((o) => o.machineId === machineId) ?? (step?.allowSplit ? undefined : mine.find((o) => o.machineId === step?.assignedMachineId));
  if (!op) return null;
  const parts = workingSpans(input.windows, op.start > now ? op.start : now, op.end);
  return parts.length ? { machineId: op.machineId, start: parts[0]!.start, end: op.end, parts } : null;
}

// ----- Cut queue on a busy machine -------------------------------------------------

/** How the planner makes room on a busy machine. Nothing chosen = wait. */
export type CutChoice = { action: "PAUSE"; machineId: string } | { action: "MOVE"; machineId: string; resumeMachineId: string };

/** Stored with the draft; becomes a queue interruption when applied. */
interface PlannedInterrupt {
  action: "PAUSE" | "MOVE";
  machineId: string;
  resumeMachineId: string;
  sessionId: string;
  woProcessId: string;
  urgentWoProcessId: string;
}
const plannedInterrupt = (summary: unknown) => (summary as { interrupt?: PlannedInterrupt }).interrupt;

/** First step of a job not completed yet. */
const nextStep = (job: JobInput) => [...job.steps].sort((a, b) => a.seq - b.seq).find((s) => !s.completed);

/** Running steps the urgent Job Order's next step could take over from, and where each could continue. */
async function possibleInterrupts(db: Db, input: LoadedInput, urgentWorkOrderId: string): Promise<PlannedInterrupt[]> {
  const step = nextStep(input.jobs.find((j) => j.workOrderId === urgentWorkOrderId)!);
  if (!step || step.remainingQty <= 0 || step.runningMachineId) return [];
  // One cut at a time per urgent step.
  if (input.interrupts.some((i) => i.urgentWoProcessId === step.woProcessId)) return [];
  if (await db.machineChange.count({ where: { woProcessId: step.woProcessId, status: "PENDING" } })) return [];
  const usable = (s: StepInput) => machinesFor(input.machines, s.assignedMachineId ? { processId: s.processId } : s).filter((m) => m.rates.has(s.processId));
  // Where a running step may move to: always within its category.
  const movable = (s: StepInput) => machinesFor(input.machines, s).filter((m) => m.rates.has(s.processId) && !m.availableFrom);
  const sessions = await db.productionSession.findMany({ where: { status: "RUNNING" }, select: { id: true, machineId: true, woProcessId: true, workOrderId: true } });
  const out: PlannedInterrupt[] = [];
  for (const m of usable(step)) {
    if (step.assignedMachineId && m.id !== step.assignedMachineId) continue;
    const s = sessions.find((x) => x.machineId === m.id);
    if (!s || s.workOrderId === urgentWorkOrderId) continue;
    // Not for split production (one step on several machines) or a stop already requested.
    if (sessions.filter((x) => x.woProcessId === s.woProcessId).length > 1 || input.interrupts.some((i) => i.stopping && i.woProcessId === s.woProcessId)) continue;
    const running = input.jobs.flatMap((j) => j.steps).find((x) => x.woProcessId === s.woProcessId);
    if (!running || running.remainingQty <= 0) continue;
    const base = { machineId: m.id, sessionId: s.id, woProcessId: s.woProcessId, urgentWoProcessId: step.woProcessId };
    out.push({ ...base, action: "PAUSE", resumeMachineId: m.id });
    for (const alt of movable(running)) if (alt.id !== m.id) out.push({ ...base, action: "MOVE", resumeMachineId: alt.id });
  }
  return out;
}

export const solve = (input: LoadedInput & { stay?: boolean }, now: Date, urgentWorkOrderId: string | null, cut?: PlannedInterrupt) =>
  buildSchedule({
    now,
    windows: input.windows,
    machines: input.machines,
    // The urgent Job Order counts as URGENT while dispatching.
    jobs: input.jobs.map((j) => (j.workOrderId === urgentWorkOrderId ? { ...j, priority: "URGENT" as const } : j)),
    kept: input.kept,
    interrupts: cut ? [{ ...cut, stopping: true }, ...input.interrupts] : input.interrupts,
    urgentWorkOrderId,
    finishMinutes: input.finishHours * 60,
    stay: input.stay,
  });
/** Both steps landed on the machines the planner chose. */
const fits = (r: ScheduleResult, c: PlannedInterrupt) => {
  const on = (id: string) => r.operations.find((o) => o.woProcessId === id)?.machineId;
  return on(c.urgentWoProcessId) === c.machineId && on(c.woProcessId) === c.resumeMachineId;
};

/** Compare the ways to cut the queue (nothing is saved). */
export async function urgentOptions(db: Db, now: Date, opts: RunOptions, workOrderId: string, mayApproveMove: boolean) {
  const input = await loadScheduleInput(db, now, opts, workOrderId);
  if (!input.windows.length) throw errors.rule("NO_WORKING_TIME", NO_WORKING_TIME);
  const code = new Map(input.machineRows.map((m) => [m.id, m.code]));
  const step = nextStep(input.jobs.find((j) => j.workOrderId === workOrderId)!);
  const lateIds = (r: ScheduleResult) => new Set(r.jobs.filter((j) => (j.lateMinutes ?? 0) > 0).map((j) => j.workOrderId));
  // "Becomes late" is measured against the same queue without the cut.
  const lateNow = lateIds(solve(input, now, null));
  const outcome = (r: ScheduleResult) => {
    const op = r.operations.find((o) => o.woProcessId === step?.woProcessId);
    const late = lateIds(r);
    return {
      machine: op ? { id: op.machineId, code: code.get(op.machineId)! } : null,
      stepStart: op?.start ?? null,
      stepEnd: op?.end ?? null,
      jobEnd: r.jobs.find((j) => j.workOrderId === workOrderId)?.plannedEnd ?? null,
      late: late.has(workOrderId),
      /** Runs on that machine now, but its end can't be calculated: the real start is after it. */
      occupiedBy: (op && input.jobs.find((j) => j.workOrderId !== workOrderId && j.steps.some((s) => s.runningMachineId === op.machineId && !r.operations.some((o) => o.woProcessId === s.woProcessId)))?.woNo) ?? null,
      becomesLate: r.jobs.filter((j) => late.has(j.workOrderId) && !lateNow.has(j.workOrderId)).map((j) => j.woNo),
    };
  };
  const waitPlan = solve(input, now, workOrderId);
  const wait = outcome(waitPlan);
  const options = [];
  for (const c of await possibleInterrupts(db, input, workOrderId)) {
    const r = solve(input, now, workOrderId, c);
    if (!fits(r, c)) continue;
    const x = outcome(r);
    const rest = r.operations.find((o) => o.woProcessId === c.woProcessId)!;
    const job = input.jobs.find((j) => j.workOrderId === rest.workOrderId)!;
    options.push({
      ...x,
      action: c.action,
      /** False = the urgent job can start as early without stopping anything (the planner may still need this machine). */
      startsEarlier: !wait.stepStart || x.stepStart! < wait.stepStart,
      machine: { id: c.machineId, code: code.get(c.machineId)! },
      needsApproval: c.action === "MOVE" && !mayApproveMove,
      stopped: {
        workOrderId: job.workOrderId,
        woNo: job.woNo,
        process: job.steps.find((s) => s.woProcessId === c.woProcessId)!.processName,
        remaining: q(D(rest.qty)),
        uom: job.uom,
        resumeMachine: { id: c.resumeMachineId, code: code.get(c.resumeMachineId)! },
        resumeStart: rest.start,
        stepEnd: rest.end,
        stepEndIfWaiting: waitPlan.operations.find((o) => o.woProcessId === c.woProcessId)?.end ?? null,
        extraSetupMinutes: rest.setupMinutes,
      },
    });
  }
  return { wait, options };
}

/** Summary stored with the run (what the planner sees before applying). */
function summarize(result: ScheduleResult, machineRows: { id: string; code: string }[], extra: Record<string, unknown>) {
  const code = new Map(machineRows.map((m) => [m.id, m.code]));
  const late = result.jobs.filter((j) => (j.lateMinutes ?? 0) > 0);
  return {
    operationCount: result.operations.length,
    jobCount: result.jobs.length,
    frozenCount: result.operations.filter((o) => o.frozen).length,
    machinesUsed: [...new Set(result.operations.map((o) => code.get(o.machineId) ?? o.machineId))],
    late: late.map((j) => ({ workOrderId: j.workOrderId, woNo: j.woNo, requiredDate: j.requiredDate, plannedEnd: j.plannedEnd, lateMinutes: j.lateMinutes })),
    unscheduled: result.unscheduled,
    jobs: result.jobs,
    ...extra,
  };
}

export async function createRun(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  user: AuthUser,
  now: Date,
  opts: RunOptions,
  urgent: { workOrderId: string; reason: string; cut?: CutChoice | null } | null,
) {
  const input = await loadScheduleInput(tx, now, opts, urgent?.workOrderId ?? null);
  if (!input.windows.length) throw errors.rule("NO_WORKING_TIME", NO_WORKING_TIME);
  let interrupt: PlannedInterrupt | undefined;
  if (urgent?.cut) {
    const choice = urgent.cut;
    const resumeOn = choice.action === "MOVE" ? choice.resumeMachineId : choice.machineId;
    interrupt = (await possibleInterrupts(tx, input, urgent.workOrderId)).find((c) => c.action === choice.action && c.machineId === choice.machineId && c.resumeMachineId === resumeOn);
    if (!interrupt) throw errors.rule("CUT_NOT_POSSIBLE", "This option is no longer possible: the machines changed. Compare the options again.");
  }
  const result = solve(input, now, urgent?.workOrderId ?? null, interrupt);
  if (interrupt && !fits(result, interrupt)) throw errors.rule("CUT_NOT_POSSIBLE", "This option doesn't fit in the working time or has no machine speed. Choose another one.");

  let impact: ReturnType<typeof compareJobs> | undefined;
  if (urgent) {
    const before = new Map<string, Date | null>();
    for (const o of input.appliedOps) {
      const prev = before.get(o.workOrderId);
      if (!prev || o.plannedEnd > prev) before.set(o.workOrderId, o.plannedEnd);
    }
    impact = compareJobs(before, result.jobs, input.windows, input.finishHours * 60).filter((x) => x.workOrderId === urgent.workOrderId || (x.shiftMinutes ?? 0) !== 0 || x.becomesLate);
  }

  const runNo = await nextNumber(tx, "SCH", now);
  const run = await tx.scheduleRun.create({
    data: {
      runNo,
      kind: urgent ? "URGENT_INSERT" : "AUTO",
      fromAt: now,
      horizonEnd: input.horizonEnd,
      frozenUntil: input.frozenUntil,
      urgentWorkOrderId: urgent?.workOrderId ?? null,
      reason: urgent?.reason ?? null,
      summary: JSON.parse(JSON.stringify(summarize(result, input.machineRows, { horizonDays: opts.horizonDays, frozenHours: opts.frozenHours, finishHours: input.finishHours, basedOnRunId: input.applied?.id ?? null, impact, interrupt }))),
      createdById: user.id,
    },
  });
  if (result.operations.length) {
    await tx.scheduleOperation.createMany({
      data: result.operations.map((o) => ({
        runId: run.id,
        workOrderId: o.workOrderId,
        woProcessId: o.woProcessId,
        machineId: o.machineId,
        seq: o.seq,
        plannedStart: o.start,
        plannedEnd: o.end,
        setupMinutes: o.setupMinutes,
        runMinutes: o.runMinutes,
        qty: D(o.qty),
        uom: o.uom,
        frozen: o.frozen,
      })),
    });
  }
  await recordAudit(tx, ctx, {
    module: "planning",
    action: urgent ? "SCHEDULE_URGENT_PREVIEWED" : "SCHEDULE_CALCULATED",
    entityType: "schedule_run",
    entityId: run.id,
    recordRef: runNo,
    next: { kind: run.kind, horizonDays: opts.horizonDays, frozenHours: opts.frozenHours, finishHours: input.finishHours, operations: result.operations.length, unscheduled: result.unscheduled.length, urgentWorkOrderId: urgent?.workOrderId, reason: urgent?.reason, ...(urgent ? { runningJob: interrupt?.action ?? "WAIT" } : {}) },
  });
  return run;
}

/** Lock a run row for a decision. */
async function lockRun(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM schedule_runs WHERE id = ${id} FOR UPDATE`;
  const run = await tx.scheduleRun.findUnique({ where: { id } });
  if (!run) throw errors.notFound("Schedule run");
  if (run.status !== "DRAFT") throw errors.rule("RUN_DECIDED", `${run.runNo} is already ${run.status.toLowerCase()}.`);
  return run;
}

/** Turn the draft's chosen stop into an instruction for the operator (the session itself isn't touched). */
async function requestInterruption(tx: Prisma.TransactionClient, ctx: RequestContext, user: AuthUser, now: Date, run: { id: string; runNo: string; reason: string | null }, c: PlannedInterrupt) {
  // Same lock order as the shopfloor (machine first); locking reads see the latest state.
  await tx.$queryRaw`SELECT id FROM machines WHERE id = ${c.machineId} FOR UPDATE`;
  const [step] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM work_order_processes WHERE id = ${c.urgentWoProcessId} FOR UPDATE`;
  const [session] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM production_sessions WHERE id = ${c.sessionId} FOR UPDATE`;
  if (session?.status !== "RUNNING" || step?.status === "RUNNING" || step?.status === "COMPLETED") {
    throw errors.rule("RUN_STALE", `The shopfloor changed after ${run.runNo} was calculated: the job to stop is no longer running, or the urgent one already started. Discard it and compare the options again.`);
  }
  const moveApproved = c.action === "MOVE" && user.permissions.has("shopfloor.machine.change.approve");
  const row = await tx.queueInterruption.create({
    data: { ...c, runId: run.id, reason: run.reason, moveApproved, requestedAt: now, requestedById: user.id },
    include: { machine: true, resumeMachine: true, woProcess: { include: { workOrder: true } }, urgentWoProcess: { include: { workOrder: true } } },
  });
  const wo = row.woProcess.workOrder;
  await recordAudit(tx, ctx, {
    module: "planning", action: "CUT_QUEUE_STOP_REQUESTED", entityType: "work_order", entityId: wo.id, recordRef: wo.woNo,
    next: { action: c.action, machine: row.machine.code, continueOn: row.resumeMachine.code, urgentJobOrder: row.urgentWoProcess.workOrder.woNo, scheduleRun: run.runNo, reason: run.reason, ...(c.action === "MOVE" ? { moveApproved } : {}) },
  });
}

export async function applyRun(tx: Prisma.TransactionClient, ctx: RequestContext, user: AuthUser, now: Date, id: string) {
  const run = await lockRun(tx, id);
  const needed = run.kind === "URGENT_INSERT" ? "planning.schedule.urgent" : "planning.schedule.manage";
  if (!user.permissions.has(needed)) throw errors.forbidden();
  // Serialise decisions: lock the applied run too.
  await tx.$queryRaw`SELECT id FROM schedule_runs WHERE status = 'APPLIED' FOR UPDATE`;
  const applied = await currentRun(tx);
  const basedOn = (run.summary as { basedOnRunId?: string | null }).basedOnRunId ?? null;
  if ((applied?.id ?? null) !== basedOn) {
    throw errors.rule("RUN_STALE", `Another schedule (${applied?.runNo ?? "none"}) was applied after ${run.runNo} was calculated. Calculate again.`);
  }
  if (applied) await tx.scheduleRun.update({ where: { id: applied.id }, data: { status: "SUPERSEDED" } });
  const done = await tx.scheduleRun.update({ where: { id }, data: { status: "APPLIED", decidedAt: now, decidedById: user.id } });

  if (run.kind === "URGENT_INSERT" && run.urgentWorkOrderId) {
    // A Job Order stopped for another one that is now urgent itself no longer waits.
    await tx.queueInterruption.updateMany({ where: { woProcess: { workOrderId: run.urgentWorkOrderId }, status: { in: ["REQUESTED", "WAITING"] } }, data: { status: "CLOSED", closedAt: now } });
    const interrupt = plannedInterrupt(run.summary);
    if (interrupt) await requestInterruption(tx, ctx, user, now, run, interrupt);
    const wo = await tx.workOrder.findUniqueOrThrow({ where: { id: run.urgentWorkOrderId } });
    if (wo.priority !== "URGENT") {
      await tx.workOrder.update({ where: { id: wo.id }, data: { priority: "URGENT", updatedById: user.id } });
      await recordAudit(tx, ctx, {
        module: "planning", action: "JO_PRIORITY_CHANGED", entityType: "work_order", entityId: wo.id, recordRef: wo.woNo,
        previous: { priority: wo.priority }, next: { priority: "URGENT", reason: run.reason, scheduleRun: run.runNo },
      });
    }
  }
  await recordAudit(tx, ctx, {
    module: "planning", action: run.kind === "URGENT_INSERT" ? "SCHEDULE_URGENT_APPLIED" : "SCHEDULE_APPLIED", entityType: "schedule_run", entityId: id, recordRef: run.runNo,
    previous: applied ? { appliedRun: applied.runNo } : undefined, next: { appliedRun: run.runNo, reason: run.reason },
  });
  return done;
}

export async function discardRun(tx: Prisma.TransactionClient, ctx: RequestContext, user: AuthUser, now: Date, id: string) {
  const run = await lockRun(tx, id);
  const done = await tx.scheduleRun.update({ where: { id }, data: { status: "DISCARDED", decidedAt: now, decidedById: user.id } });
  await recordAudit(tx, ctx, { module: "planning", action: "SCHEDULE_DISCARDED", entityType: "schedule_run", entityId: id, recordRef: run.runNo });
  return done;
}

/** A run with its operations. The board passes the live forecast for the expected times, and its range (none = the whole plan). */
export async function runView(db: Db, id: string, board?: { range?: { from: Date; to: Date }; live: LiveForecast; now: Date }) {
  const range = board?.range;
  const run = await db.scheduleRun.findUnique({ where: { id } });
  if (!run) throw errors.notFound("Schedule run");
  const ops = await db.scheduleOperation.findMany({
    where: { runId: id, ...(range
        ? {
            OR: [
              { plannedStart: { lt: range.to }, OR: [{ plannedEnd: { gt: range.from } }, { woProcess: { status: "PAUSED" as const } }] },
              // A delay can move a step into (or out of) the range.
              { woProcessId: { in: board!.live.forecast.operations.filter((o) => o.start < range.to && o.end > range.from).map((o) => o.woProcessId) } },
            ],
          }
        : {}) },
    orderBy: [{ machineId: "asc" }, { seq: "asc" }],
    include: {
      workOrder: { select: { woNo: true, priority: true, status: true, quantity: true, pjo: { select: { pjoNo: true, requiredDate: true, customerRef: true, bom: { select: BOM_CODE } } } } },
      woProcess: { select: { seq: true, status: true, goodQty: true, process: { select: { name: true } } } },
      machine: { select: { code: true } },
    },
  });
  const users = await db.user.findMany({ where: { id: { in: [run.createdById, run.decidedById].filter((x): x is string => !!x) } }, select: { id: true, fullName: true } });
  const name = new Map(users.map((u) => [u.id, u.fullName]));
  // Steps stopped before they were finished: when, and whether a breakdown stopped them.
  const lastStop = new Map(
    (await db.productionSession.findMany({ where: { woProcessId: { in: ops.filter((o) => o.woProcess.status === "PAUSED").map((o) => o.woProcessId) }, checkOutAt: { not: null } }, orderBy: { checkOutAt: "asc" }, select: { woProcessId: true, checkOutAt: true, checkOutType: true } })).map((s) => [s.woProcessId, s]),
  );
  const stopOf = (o: (typeof ops)[number]) => {
    const s = lastStop.get(o.woProcessId);
    return s ? { at: s.checkOutAt!, breakdown: s.checkOutType === "MACHINE_BREAKDOWN", madeQty: q(o.woProcess.goodQty), leftQty: q(maxQ(D(o.workOrder.quantity).minus(D(o.woProcess.goodQty)), D(0))) } : null;
  };
  // Work left on a step (null = its Job Order is on hold, so it isn't in the forecast).
  const left = new Map(board?.live.input.jobs.flatMap((j) => j.steps.map((s) => [s.woProcessId, s.remainingQty] as const)));
  const liveOf = (o: (typeof ops)[number]) => {
    if (!board) return { expected: null, waiting: false };
    const expected = expectedOn(board.live, board.now, o.woProcessId, o.machineId);
    const open = !["COMPLETED", "RUNNING"].includes(o.woProcess.status) && !["COMPLETED", "CANCELLED"].includes(o.workOrder.status);
    return { expected, waiting: !expected && open && (left.get(o.woProcessId) ?? 1) > 0 };
  };
  // Cut queue: Job Orders put at the front by an applied urgent insert (or by this
  // urgent draft). Pushed: Job Orders this urgent run moves later.
  const inserted = await db.scheduleRun.findMany({
    where: { kind: "URGENT_INSERT", urgentWorkOrderId: { in: [...new Set(ops.map((o) => o.workOrderId))] }, OR: [{ status: { in: ["APPLIED", "SUPERSEDED"] } }, { id: run.id }] },
    orderBy: { createdAt: "asc" },
    select: { urgentWorkOrderId: true, runNo: true, reason: true },
  });
  const cut = new Map(inserted.map((r) => [r.urgentWorkOrderId!, { runNo: r.runNo, reason: r.reason }]));
  const impact = run.kind === "URGENT_INSERT" ? ((run.summary as { impact?: { workOrderId: string; shiftMinutes: number | null }[] }).impact ?? []) : [];
  // Rest of a step that was stopped (or will be, in a draft) for a cut queue.
  const stopped = await db.queueInterruption.findMany({ where: { woProcessId: { in: ops.map((o) => o.woProcessId) }, status: { in: ["REQUESTED", "WAITING", "RESUMED"] } }, select: { woProcessId: true } });
  const draftStop = run.status === "DRAFT" ? plannedInterrupt(run.summary) : undefined;
  const rest = new Set([...stopped.map((s) => s.woProcessId), ...(draftStop ? [draftStop.woProcessId] : [])]);
  const pushed = new Set(impact.filter((x) => (x.shiftMinutes ?? 0) > 0 && x.workOrderId !== run.urgentWorkOrderId).map((x) => x.workOrderId));
  return {
    ...run,
    createdByName: name.get(run.createdById) ?? null,
    decidedByName: run.decidedById ? (name.get(run.decidedById) ?? null) : null,
    operations: ops.map((o) => ({
      id: o.id,
      workOrderId: o.workOrderId,
      woNo: o.workOrder.woNo,
      woStatus: o.workOrder.status,
      priority: o.workOrder.priority,
      pjoNo: o.workOrder.pjo.pjoNo,
      fatherCode: partCodeOf(o.workOrder.pjo.bom),
      customerRef: o.workOrder.pjo.customerRef,
      requiredDate: o.workOrder.pjo.requiredDate ? dateColumnKey(o.workOrder.pjo.requiredDate) : null,
      woProcessId: o.woProcessId,
      stepSeq: o.woProcess.seq,
      stepStatus: o.woProcess.status,
      process: o.woProcess.process.name,
      machineId: o.machineId,
      machineCode: o.machine.code,
      seq: o.seq,
      plannedStart: o.plannedStart,
      plannedEnd: o.plannedEnd,
      setupMinutes: o.setupMinutes,
      runMinutes: o.runMinutes,
      qty: q(o.qty),
      uom: o.uom,
      frozen: o.frozen,
      queue: (rest.has(o.woProcessId) ? "RESUME" : cut.has(o.workOrderId) ? "CUT_QUEUE" : pushed.has(o.workOrderId) ? "PUSHED" : "NORMAL") as "CUT_QUEUE" | "RESUME" | "PUSHED" | "NORMAL",
      cutQueue: cut.get(o.workOrderId) ?? null,
      stopped: stopOf(o),
      /** Board only: expected times from now on. Waiting = can't run on its planned machine (down, on hold, not calculable). */
      ...liveOf(o),
    })),
  };
}

/** Start of the plant's day while no shift is set up. */
const NO_SHIFT_START = "08:00";

/**
 * Working days for the board. A day is always 24 hours (user request
 * 2026-12-24) from the earliest shift of the Shift Calendar, so 08:00 to 08:00
 * with shifts 08:00-20:00 and 20:00-08:00: the hours after midnight belong to
 * the day the night shift started on. Without `from` the board starts on the
 * working day of now.
 */
export async function boardDays(db: Db, now: Date, from: string | undefined, days: number) {
  const first = from ?? dayKey(now);
  const cal = await loadCalendar(db, addDays(first, -2), addDays(first, days));
  const dayStart = hmMinutes(cal.shifts.map((s) => s.startTime).sort()[0] ?? NO_SHIFT_START);
  const startOf = (key: string) => new Date(dayRange(key).start.getTime() + dayStart * 60_000);
  const start = from ?? (now < startOf(first) ? addDays(first, -1) : first);
  const last = addDays(start, days - 1);
  const windows = workWindows(start, last, cal.shifts, cal.exceptions);
  const shifts: { day: string; code: string; start: Date; end: Date; netMinutes: number; breaks: { name: string; start: Date; end: Date }[] }[] = [];
  for (const w of windows) {
    const s = shifts.find((x) => x.day === w.day && x.code === w.shiftCode);
    if (!s) {
      shifts.push({ day: w.day, code: w.shiftCode, start: w.start, end: w.end, netMinutes: w.netMinutes, breaks: [] });
      continue;
    }
    const at = `${String(s.end.getHours()).padStart(2, "0")}:${String(s.end.getMinutes()).padStart(2, "0")}`;
    s.breaks.push({ name: cal.shifts.find((d) => d.id === w.shiftId)?.breaks.find((b) => b.start === at)?.name ?? "Break", start: s.end, end: w.start });
    s.end = w.end;
    s.netMinutes += w.netMinutes;
  }
  return {
    from: start,
    range: { from: startOf(start), to: startOf(addDays(last, 1)) },
    windows: windows.map((w) => ({ start: w.start, end: w.end })),
    shifts,
  };
}

/** What the machines really did in the range (the timeline left of now). */
export async function boardSessions(db: Db, now: Date, range: { from: Date; to: Date }, live: LiveForecast) {
  const rows = await db.productionSession.findMany({
    where: { checkInAt: { lt: range.to }, OR: [{ checkOutAt: null }, { checkOutAt: { gt: range.from } }] },
    orderBy: { checkInAt: "asc" },
    include: {
      workOrder: { select: { woNo: true, uom: true, pjo: { select: { customerRef: true, bom: { select: BOM_CODE } } } } },
      woProcess: { select: { seq: true, process: { select: { name: true } } } },
      interruptions: { where: { stoppedAt: { not: null } }, select: { urgentWoProcess: { select: { workOrder: { select: { woNo: true } } } } } },
    },
  });
  const worked = await workedTime(db, now, rows[0]?.checkInAt ?? now);
  return rows.map((s) => ({
    id: s.id,
    workOrderId: s.workOrderId,
    woNo: s.workOrder.woNo,
    fatherCode: partCodeOf(s.workOrder.pjo.bom),
    customerRef: s.workOrder.pjo.customerRef,
    woProcessId: s.woProcessId,
    stepSeq: s.woProcess.seq,
    process: s.woProcess.process.name,
    machineId: s.machineId,
    checkInAt: s.checkInAt,
    checkOutAt: s.checkOutAt,
    goodQty: q(s.goodQty),
    rejectQty: q(s.rejectQty),
    uom: s.workOrder.uom,
    stoppedFor: s.interruptions[0]?.urgentWoProcess.workOrder.woNo ?? null,
    /** When it really produced: no breaks, downtime or time outside the shifts. */
    worked: worked.of(s),
    /** The rest of a running session on this machine. */
    expected: s.checkOutAt ? null : expectedOn(live, now, s.woProcessId, s.machineId),
  }));
}

/**
 * Every Job Order step assigned to a machine, whatever the day: planned on it
 * (applied plan, at the time expected now), running on it, or tied to it by a
 * start or a machine change without a place in the plan. Running first, then
 * in the order they run, finished steps of the plan last.
 */
export async function machineJobs(db: Db, now: Date, machineId: string) {
  const machine = await db.machine.findUnique({ where: { id: machineId }, select: { id: true, code: true, name: true, status: true } });
  if (!machine) throw errors.notFound("Machine");
  const live = await liveForecast(db, now);
  const run = await currentRun(db);
  // A step started on or moved to another machine is listed there, not where it was planned.
  const planned = run ? (await runView(db, run.id, { live, now })).operations.filter((o) => (o.expected?.machineId ?? o.machineId) === machineId) : [];
  const running = await db.productionSession.findMany({ where: { machineId, status: "RUNNING" }, select: { woProcessId: true, checkInAt: true } });
  const startedAt = new Map(running.map((s) => [s.woProcessId, s.checkInAt]));
  const steps = await db.workOrderProcess.findMany({
    where: {
      OR: [
        { id: { in: [...planned.map((o) => o.woProcessId), ...startedAt.keys()] } },
        { assignedMachineId: machineId, status: { not: "COMPLETED" }, workOrder: { status: { notIn: ["COMPLETED", "CANCELLED"] } } },
      ],
    },
    include: { process: { select: { name: true } }, workOrder: { select: { woNo: true, status: true, priority: true, quantity: true, uom: true, pjo: { select: { requiredDate: true, customerRef: true, bom: { select: BOM_CODE } } } } } },
  });
  const jobs = steps.map((s) => {
    const op = planned.find((o) => o.woProcessId === s.id);
    const expected = op ? op.expected : expectedOn(live, now, s.id, machineId);
    const open = s.status !== "COMPLETED" && !["COMPLETED", "CANCELLED"].includes(s.workOrder.status);
    return {
      id: s.id,
      workOrderId: s.workOrderId,
      woNo: s.workOrder.woNo,
      woStatus: s.workOrder.status,
      priority: s.workOrder.priority,
      fatherCode: partCodeOf(s.workOrder.pjo.bom),
      customerRef: s.workOrder.pjo.customerRef,
      requiredDate: s.workOrder.pjo.requiredDate ? dateColumnKey(s.workOrder.pjo.requiredDate) : null,
      stepSeq: s.seq,
      process: s.process.name,
      stepStatus: s.status,
      /** Planned on this machine (part of the step when it is split). */
      qty: op?.qty ?? q(s.workOrder.quantity),
      /** Good output of the step so far, on every machine. */
      madeQty: q(s.goodQty),
      uom: s.workOrder.uom,
      queue: op?.queue ?? ("NORMAL" as const),
      startedAt: startedAt.get(s.id) ?? null,
      planned: !!op,
      plannedStart: op?.plannedStart ?? null,
      plannedEnd: op?.plannedEnd ?? null,
      expectedStart: expected?.machineId === machineId ? expected.start : null,
      expectedEnd: expected?.machineId === machineId ? expected.end : null,
      /** Still to do, but nobody can say when (machine down, on hold …). */
      waiting: open && !startedAt.has(s.id) && !expected,
    };
  });
  const group = (j: (typeof jobs)[number]) => (j.startedAt ? 0 : j.stepStatus === "COMPLETED" ? 2 : 1);
  const at = (j: (typeof jobs)[number]) => (j.startedAt ?? j.expectedStart ?? j.plannedStart)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  return { machine, jobs: jobs.sort((a, b) => group(a) - group(b) || at(a) - at(b)) };
}

/** Applied plan position of open steps on one machine (handheld queue order). */
export async function machinePlan(db: Db, machineId: string) {
  const run = await currentRun(db);
  if (!run) return new Map<string, { seq: number; plannedStart: Date }>();
  const ops = await db.scheduleOperation.findMany({ where: { runId: run.id, machineId }, select: { workOrderId: true, seq: true, plannedStart: true }, orderBy: { seq: "asc" } });
  const m = new Map<string, { seq: number; plannedStart: Date }>();
  for (const o of ops) if (!m.has(o.workOrderId)) m.set(o.workOrderId, { seq: o.seq, plannedStart: o.plannedStart });
  return m;
}
