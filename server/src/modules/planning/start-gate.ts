import type { WmsStatus, WorkOrder } from "../../generated/prisma/client";
import { dayKey } from "../../lib/day";
import type { DbOrTx } from "../../lib/prisma";
import { boardDays } from "./schedule.service";

/**
 * May a Job Order start? (user request 2026-12-23)
 *   1. Its material is booked or issued: every MRS the WMS handles is READY. A
 *      lot that needs IQC counts only after it passed. No way around it.
 *   2. Its planned day has come. A supervisor may allow an earlier start.
 * Only the first Check In is held back: a job that started is never stopped.
 * A sample is only warned about its material, never held back.
 * The scheduler, Check In and the pages all use this one rule.
 */
export interface MaterialWait {
  text: string;
  mrs: { id: string; mrsNo: string; wmsStatus: WmsStatus } | null;
}
const WAIT: Partial<Record<WmsStatus, string>> = { REQUESTED: "the WMS has not checked the stock yet", SHORT: "short of material", WAITING: "the rest is on order or at IQC" };
const RANK: WmsStatus[] = ["REQUESTED", "SHORT", "WAITING"];

/** Job Orders that can't start for want of material, and why. A started one is never in it. */
export async function waitingForMaterial(db: DbOrTx, workOrderIds: string[]) {
  const out = new Map<string, MaterialWait>();
  if (!workOrderIds.length) return out;
  const rows = await db.workOrder.findMany({
    where: { id: { in: workOrderIds }, pjo: { kind: { not: "SAMPLE" } }, processes: { none: { startedAt: { not: null } } } },
    select: {
      id: true,
      requisitions: { where: { status: { not: "CANCELLED" } }, orderBy: { createdAt: "asc" }, select: { id: true, mrsNo: true, wmsStatus: true } },
      pjo: { select: { splitJobs: true, componentRevision: { select: { _count: { select: { lines: true } } } } } },
    },
  });
  for (const w of rows) {
    const status = RANK.find((s) => w.requisitions.some((m) => m.wmsStatus === s));
    const mrs = w.requisitions.find((m) => m.wmsStatus === status);
    if (status && mrs) out.set(w.id, { text: `Waiting for material on ${mrs.mrsNo}: ${WAIT[status]}.`, mrs: { id: mrs.id, mrsNo: mrs.mrsNo, wmsStatus: status } });
    // One order, one job: its material always goes through an MRS.
    else if (!w.requisitions.length && !w.pjo.splitJobs && w.pjo.componentRevision?._count.lines) out.set(w.id, { text: "Waiting for material: no MRS asks for it.", mrs: null });
  }
  return out;
}

type Gate = Pick<WorkOrder, "id" | "earlyStartAt">;

/** Planned start when it is after the working day of now and nobody allowed an earlier one. */
async function plannedLater(db: DbOrTx, wo: Gate, now: Date) {
  if (wo.earlyStartAt) return null;
  const run = await db.scheduleRun.findFirst({ where: { status: "APPLIED" }, orderBy: { decidedAt: "desc" }, select: { id: true } });
  const first = run && (await db.scheduleOperation.findFirst({ where: { runId: run.id, workOrderId: wo.id }, orderBy: { plannedStart: "asc" }, select: { plannedStart: true } }));
  if (!first || dayKey(first.plannedStart) <= dayKey(now)) return null;
  // After midnight a night shift still belongs to the day it started on.
  return first.plannedStart < (await boardDays(db, now, undefined, 1)).range.to ? null : first.plannedStart;
}

/** Why the first Check In has to wait; empty = it may start, or has started. */
export async function startBlockers(db: DbOrTx, wo: Gate, steps: { startedAt: Date | null }[], now: Date): Promise<{ code: "WAITING_FOR_MATERIAL" | "NOT_PLANNED_YET"; message: string }[]> {
  if (steps.some((s) => s.startedAt)) return [];
  const material = (await waitingForMaterial(db, [wo.id])).get(wo.id);
  const later = await plannedLater(db, wo, now);
  return [
    ...(material ? [{ code: "WAITING_FOR_MATERIAL" as const, message: material.text }] : []),
    ...(later ? [{ code: "NOT_PLANNED_YET" as const, message: `Planned to start on ${dayKey(later).split("-").reverse().join("/")}. A supervisor can allow an earlier start.` }] : []),
  ];
}
