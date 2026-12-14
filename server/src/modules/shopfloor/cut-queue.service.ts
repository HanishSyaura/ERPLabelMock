import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { q } from "../../lib/qty";
import type { RequestContext } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { processQuantities, WORKABLE_WO } from "./state";

/**
 * Cut queue that stops a running Job Order (A) for an urgent one (B):
 *   REQUESTED  planner applied it; A still runs until the operator checks out
 *   WAITING    A is checked out with its real output, waiting to continue
 *   RESUMED    A was checked in again (same machine, or the one it moved to)
 *   CLOSED     A finished / was moved by the operator, B didn't need the machine
 *              any more, or A itself became the urgent job
 *   CANCELLED  planner cancelled it
 * The system never stops a session itself.
 */

const include = {
  run: { select: { runNo: true } },
  machine: { select: { id: true, code: true } },
  resumeMachine: { select: { id: true, code: true } },
  session: { select: { status: true, checkInAt: true, checkOutAt: true, goodQty: true } },
  woProcess: { include: { workOrder: { include: { processes: true } }, process: { select: { name: true } } } },
  urgentWoProcess: { include: { workOrder: { select: { id: true, woNo: true, status: true } }, process: { select: { name: true } } } },
} satisfies Prisma.QueueInterruptionInclude;
export type Interruption = Prisma.QueueInterruptionGetPayload<{ include: typeof include }>;

/** The urgent step still has to run (or finish) on the machine it was given. */
const urgentNeedsMachine = (i: Interruption) =>
  i.urgentWoProcess.status !== "COMPLETED" &&
  WORKABLE_WO.has(i.urgentWoProcess.workOrder.status) &&
  (!i.urgentWoProcess.assignedMachineId || i.urgentWoProcess.assignedMachineId === i.machineId);

/** The stopped step continues on this machine, but only after the urgent step that took it. */
const heldByUrgent = (i: Interruption) => i.status === "WAITING" && i.resumeMachineId === i.machineId && urgentNeedsMachine(i);

/** Open interruptions that still mean something, newest first. */
export async function openInterruptions(db: DbOrTx, where: Prisma.QueueInterruptionWhereInput = {}): Promise<Interruption[]> {
  const rows = await db.queueInterruption.findMany({ where: { ...where, status: { in: ["REQUESTED", "WAITING"] } }, include, orderBy: { requestedAt: "desc" } });
  return rows.filter((i) => {
    if (i.woProcess.status === "COMPLETED" || ["COMPLETED", "CANCELLED"].includes(i.woProcess.workOrder.status)) return false;
    return i.status === "WAITING" || (i.session.status === "RUNNING" && urgentNeedsMachine(i));
  });
}

export function interruptionView(i: Interruption) {
  const wo = i.woProcess.workOrder;
  return {
    id: i.id,
    runNo: i.run.runNo,
    action: i.action,
    status: i.status,
    reason: i.reason,
    machine: i.machine,
    resumeMachine: i.resumeMachine,
    moveApproved: i.moveApproved,
    workOrderId: wo.id,
    woNo: wo.woNo,
    process: i.woProcess.process.name,
    uom: wo.uom,
    /** Made in the session that was (or will be) stopped. */
    sessionGood: q(i.session.goodQty),
    remaining: q(processQuantities(wo, wo.processes, i.woProcess).outstanding),
    urgentWorkOrderId: i.urgentWoProcess.workOrder.id,
    urgentWoNo: i.urgentWoProcess.workOrder.woNo,
    urgentProcess: i.urgentWoProcess.process.name,
    /** Waiting for the urgent step on the same machine. */
    held: heldByUrgent(i),
  };
}

/** Open cut queues, plus past ones in the range: their first part stays on the timeline. */
export async function interruptionsForBoard(db: DbOrTx, now: Date, range: { from: Date; to: Date }) {
  const open = await openInterruptions(db);
  const openIds = open.map((i) => i.id);
  const past = await db.queueInterruption.findMany({
    where: { id: { notIn: openIds }, stoppedAt: { not: null }, session: { checkInAt: { lt: range.to }, checkOutAt: { gt: range.from } } },
    include,
    orderBy: { requestedAt: "desc" },
  });
  return [...open, ...past].map((i) => ({ ...interruptionView(i), open: openIds.includes(i.id), segmentStart: i.session.checkInAt, segmentEnd: i.session.checkOutAt ?? now }));
}

/** What a machine's operator has to do about cut queues (handheld dashboard). */
export async function machineCutQueue(db: DbOrTx, machineId: string, sessionId: string | null) {
  const rows = await openInterruptions(db, { OR: [{ machineId }, { resumeMachineId: machineId }] });
  const changes = await db.machineChange.findMany({ where: { woProcessId: { in: rows.map((i) => i.woProcessId) }, status: "PENDING" }, select: { woProcessId: true } });
  const pending = new Set(changes.map((c) => c.woProcessId));
  const waiting = rows.filter((i) => i.status === "WAITING");
  // An urgent step that was itself stopped waits for the newer urgent job.
  const held = new Set(waiting.filter(heldByUrgent).map((i) => i.woProcessId));
  const stop = rows.find((i) => i.status === "REQUESTED" && i.sessionId === sessionId);
  const next = waiting.find((i) => i.machineId === machineId && urgentNeedsMachine(i) && i.urgentWoProcess.status !== "RUNNING" && !held.has(i.urgentWoProcessId) && !pending.has(i.urgentWoProcessId));
  return {
    stop: stop ? interruptionView(stop) : null,
    next: next ? interruptionView(next) : null,
    // The urgent job goes first: nothing to continue while one is due here.
    resume: next ? [] : waiting.filter((i) => i.resumeMachineId === machineId && !heldByUrgent(i)).map((i) => ({ ...interruptionView(i), approvalPending: pending.has(i.woProcessId) })),
  };
}

/** Why the stopped step can't continue on this machine yet (null = it can). */
export async function cutQueueBlocker(db: DbOrTx, woProcessId: string, machineId: string): Promise<string | null> {
  const i = (await openInterruptions(db, { woProcessId, machineId })).find(heldByUrgent);
  if (!i) return null;
  return `${i.urgentWoProcess.workOrder.woNo} cuts the queue on ${i.machine.code}: finish it first, then continue ${i.woProcess.workOrder.woNo}. To continue now, ask the planner to cancel the cut queue.`;
}

// ----- Transitions (inside the session engine's transactions) -------------------------

export const closeRequested = (tx: Tx, sessionId: string, now: Date) => tx.queueInterruption.updateMany({ where: { sessionId, status: "REQUESTED" }, data: { status: "CLOSED", closedAt: now } });

export const markStopped = (tx: Tx, id: string, resumeMachineId: string, now: Date) => tx.queueInterruption.update({ where: { id }, data: { status: "WAITING", stoppedAt: now, resumeMachineId } });

export const markResumed = (tx: Tx, woProcessId: string, now: Date) => tx.queueInterruption.updateMany({ where: { woProcessId, status: "WAITING" }, data: { status: "RESUMED", resumedAt: now } });

/** The stopped step was moved by a machine change, or its move was rejected. */
export const retarget = (tx: Tx, woProcessId: string, resumeMachineId: string) => tx.queueInterruption.updateMany({ where: { woProcessId, status: "WAITING" }, data: { resumeMachineId } });

export async function cancelInterruption(tx: Tx, ctx: RequestContext, id: string, now: Date) {
  const i0 = await tx.queueInterruption.findUnique({ where: { id }, select: { machineId: true } });
  if (!i0) throw errors.notFound("Cut queue");
  await tx.$queryRaw`SELECT id FROM machines WHERE id = ${i0.machineId} FOR UPDATE`;
  const i = await tx.queueInterruption.findUniqueOrThrow({ where: { id }, include });
  if (i.status !== "REQUESTED" && i.status !== "WAITING") throw errors.rule("CUT_QUEUE_CLOSED", "This cut queue is already finished.");
  await tx.queueInterruption.update({ where: { id }, data: { status: "CANCELLED", closedAt: now } });
  await recordAudit(tx, ctx, {
    module: "planning",
    action: "CUT_QUEUE_CANCELLED",
    entityType: "work_order",
    entityId: i.woProcess.workOrder.id,
    recordRef: i.woProcess.workOrder.woNo,
    previous: { status: i.status },
    next: { status: "CANCELLED", machine: i.machine.code, urgentJobOrder: i.urgentWoProcess.workOrder.woNo },
  });
  return { cancelled: true };
}
