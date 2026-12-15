import { Prisma, type Process, type WorkOrderProcess } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import type { Tx } from "../../lib/prisma";
import { D, maxQ, q, type Qty } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import type { Actor } from "./session.service";
import { WORKABLE_WO } from "./state";

/**
 * Reject limits per process (Process master, both optional, none shipped):
 *   above rejectWarnPct      -> warning only
 *   above rejectApprovalPct  -> HOLD: no new Check In on the step or the next
 *                               one, and no Job Order completion, until a
 *                               supervisor approves up to a higher percentage.
 *
 * Output and waste are always recorded: refusing them would hide the loss.
 *
 * Reject % = reject / the larger of the target and good + reject. Set-up waste
 * before the first good label would otherwise read as 100%. Once the step is
 * completed the target no longer matters: reject / (good + reject).
 */
export type RejectLevel = "NONE" | "OK" | "WARN" | "APPROVED" | "HOLD";
export type RejectLimits = Pick<Process, "rejectWarnPct" | "rejectApprovalPct">;
type StepFigures = Pick<WorkOrderProcess, "status" | "goodQty" | "rejectQty" | "approvedRejectPct">;

/** Rounded up, so a figure above a limit never shows as equal to it. */
const pct2 = (v: Qty) => v.toDecimalPlaces(2, Prisma.Decimal.ROUND_UP);

export function rejectStatus(limits: RejectLimits, step: StepFigures, target: Qty | string) {
  const good = D(step.goodQty);
  const reject = D(step.rejectQty);
  const made = good.plus(reject);
  const base = step.status === "COMPLETED" ? made : maxQ(D(target), made);
  const rate = base.isZero() ? D(0) : reject.times(100).div(base);
  const over = (limit: Qty | null) => limit !== null && rate.greaterThan(limit);
  let level: RejectLevel = "NONE";
  if (limits.rejectWarnPct !== null || limits.rejectApprovalPct !== null) {
    if (over(limits.rejectApprovalPct)) level = step.approvedRejectPct !== null && !over(step.approvedRejectPct) ? "APPROVED" : "HOLD";
    else level = over(limits.rejectWarnPct) ? "WARN" : "OK";
  }
  return { level, rate };
}

const optional = (v: Qty | null) => (v === null ? null : q(v));

export function rejectView(limits: RejectLimits, step: StepFigures, target: Qty | string) {
  const { level, rate } = rejectStatus(limits, step, target);
  return { level, pct: q(pct2(rate)), warnPct: optional(limits.rejectWarnPct), approvalPct: optional(limits.rejectApprovalPct), approvedPct: optional(step.approvedRejectPct) };
}

/** Why work can't continue past this step, or null. One wording for scans, Check In and completion. */
export function rejectHold(name: string, limits: RejectLimits, step: StepFigures, target: Qty | string) {
  const v = rejectView(limits, step, target);
  if (v.level !== "HOLD") return null;
  const limit = v.approvedPct !== null && Number(v.approvedPct) > Number(v.approvalPct) ? `the approved ${v.approvedPct}%` : `the ${v.approvalPct}% limit`;
  return { code: "REJECT_APPROVAL", message: `Reject of ${name} is ${v.pct}%, above ${limit}. A supervisor must approve it before work continues.` };
}

/** Supervisor lets a step continue up to a reject percentage, with a reason. Never edited: a later approval replaces it. */
export async function approveReject(tx: Tx, a: Actor, woProcessId: string, input: { maxPct: string; reason: string }, now: Date) {
  await tx.$queryRaw`SELECT id FROM work_order_processes WHERE id = ${woProcessId} FOR UPDATE`;
  const step = await tx.workOrderProcess.findUnique({ where: { id: woProcessId }, include: { process: true, workOrder: true } });
  if (!step) throw errors.notFound("Job Order process");
  const wo = step.workOrder;
  if (!WORKABLE_WO.has(wo.status) && wo.status !== "ON_HOLD") throw errors.rule("WO_CLOSED", `${wo.woNo} is ${wo.status.toLowerCase()}.`);
  const { level, rate } = rejectStatus(step.process, step, wo.quantity);
  if (level !== "HOLD") throw errors.rule("APPROVAL_NOT_NEEDED", `Reject of ${step.process.name} is not waiting for approval. Reload the page.`);
  const max = D(input.maxPct);
  if (max.lessThan(rate)) throw errors.validation([{ path: "maxPct", message: `Reject is already ${q(pct2(rate))}%. Enter at least that.` }]);
  await tx.rejectApproval.create({
    data: {
      workOrderId: wo.id,
      woProcessId,
      goodQty: step.goodQty,
      rejectQty: step.rejectQty,
      ratePct: pct2(rate),
      limitPct: step.process.rejectApprovalPct!,
      maxPct: max,
      reason: input.reason,
      approvedById: a.user.id,
      approvedAt: now,
    },
  });
  await tx.workOrderProcess.update({ where: { id: woProcessId }, data: { approvedRejectPct: max } });
  await recordAudit(tx, a.ctx, {
    module: "shopfloor",
    action: "REJECT_APPROVED",
    entityType: "work_order",
    entityId: wo.id,
    recordRef: `${wo.woNo} / ${step.process.name}`,
    previous: { approvedRejectPct: optional(step.approvedRejectPct) },
    next: { approvedRejectPct: q(max), rejectPct: q(pct2(rate)), limitPct: optional(step.process.rejectApprovalPct), good: q(step.goodQty), reject: q(step.rejectQty) },
    remarks: input.reason,
  });
  return { approvedPct: q(max), rejectPct: q(pct2(rate)) };
}
