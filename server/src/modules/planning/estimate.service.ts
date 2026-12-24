import { D } from "../../lib/qty";
import type { Db } from "../../lib/prisma";
import { currentRun, loadScheduleInput, solve, type ScheduleWo } from "./schedule.service";

/**
 * Estimated start and end of Production Job Orders that are not released yet
 * (user request 2026-12-23): the scheduler is run with every draft order added
 * behind the released ones, and only the dates are kept. No plan is made, and
 * material is not looked at. An order that was just released keeps the dates it
 * gets here until a plan is applied.
 */
const HORIZON_DAYS = 60;

export async function refreshEstimates(db: Db, now: Date, releasedId?: string) {
  const drafts = await db.productionJobOrder.findMany({
    where: { status: "DRAFT", splitJobs: false },
    orderBy: { createdAt: "asc" },
    include: { masterCardRevision: { select: { spec: true, routine: { select: { status: true, steps: { orderBy: { seq: "asc" }, include: { process: { select: { name: true, usesDie: true } } } } } } } } },
  });
  const released = releasedId ? await db.workOrder.findMany({ where: { pjoId: releasedId, status: "RELEASED" }, select: { id: true, pjoId: true } }) : [];
  if (!drafts.length && !released.length) return;

  const extra: ScheduleWo[] = [];
  const save = (id: string, start: Date | null, end: Date | null, note: string | null) =>
    db.productionJobOrder.updateMany({ where: { id }, data: { estimatedStart: start, estimatedEnd: end, estimateNote: note?.slice(0, 500) ?? null, estimatedAt: now } });
  for (const [i, p] of drafts.entries()) {
    const routine = p.masterCardRevision?.routine;
    if (!routine?.steps.length || routine.status !== "ACTIVE") {
      await save(p.id, null, null, "The Master Card has no routine in use, so the processes are not known.");
      continue;
    }
    extra.push({
      id: p.id,
      woNo: p.pjoNo,
      priority: p.priority,
      // Behind the released orders of the same priority and date, in the order they came in.
      releasedAt: new Date(now.getTime() + i + 1),
      uom: p.uom,
      quantity: p.orderQty,
      sessions: [],
      pjo: { requiredDate: p.requiredDate, masterCardRevision: { spec: p.masterCardRevision!.spec, routine: { steps: routine.steps } } },
      processes: routine.steps.map((s) => ({
        id: `${p.id}:${s.seq}`,
        seq: s.seq,
        processId: s.processId,
        status: "PENDING" as const,
        goodQty: D(0),
        rejectQty: D(0),
        extraAllowedQty: D(0),
        allowSplit: false,
        allowPartialTransfer: false,
        assignedMachineId: null,
        process: s.process,
      })),
    });
  }
  const targets = [...extra.map((w) => ({ id: w.id, pjoId: w.id })), ...released];
  const input = await loadScheduleInput(db, now, { horizonDays: HORIZON_DAYS, frozenHours: 0 }, null, extra);
  if (!input.windows.length) {
    for (const t of targets) await save(t.pjoId, null, null, "There is no working time: set up the Shift Calendar.");
    return;
  }
  // The estimate is as if the material were there.
  const plan = solve({ ...input, jobs: input.jobs.map((j) => ({ ...j, waitingFor: null })) }, now, null);
  for (const t of targets) {
    const missing = plan.unscheduled.find((u) => u.workOrderId === t.id);
    const ops = plan.operations.filter((o) => o.workOrderId === t.id);
    if (missing || !ops.length) await save(t.pjoId, null, null, missing ? `${missing.process}: ${missing.detail}` : "No work left to plan.");
    else await save(t.pjoId, new Date(Math.min(...ops.map((o) => o.start.getTime()))), new Date(Math.max(...ops.map((o) => o.end.getTime()))), null);
  }
}

/** Start and end of an order's Job Orders in the applied plan; null when they are not in it. */
export async function appliedDates(db: Db, workOrderIds: string[]) {
  const run = workOrderIds.length ? await currentRun(db) : null;
  if (!run) return null;
  const x = await db.scheduleOperation.aggregate({ where: { runId: run.id, workOrderId: { in: workOrderIds } }, _min: { plannedStart: true }, _max: { plannedEnd: true } });
  return x._min.plannedStart && x._max.plannedEnd ? { runNo: run.runNo, start: x._min.plannedStart, end: x._max.plannedEnd } : null;
}
