import type { Request } from "express";
import type { Deps } from "../../deps";
import { AppError } from "../../lib/errors";
import type { Tx } from "../../lib/prisma";
import { requireUser } from "../../middleware/context";
import type { Actor } from "./orders.service";
import { commitRun, createRun, currentRun } from "./schedule.service";
import { waitingForMaterial } from "./start-gate";

/**
 * The plan follows the material by itself (user request 2026-12-23): an order
 * gets its place as soon as its material is ready, and gives it up when the
 * material is taken away before it started. It is planned by priority, then
 * required date; running steps never move. The planner's own settings of the
 * applied plan (days ahead, frozen window, QC and packing) are kept.
 *
 * It compares the orders with the applied plan, so it can be called after any
 * change and does nothing when the plan is right.
 */
async function reschedule(tx: Tx, a: Actor, now: Date) {
  // One at a time; the row is the one a run takes its number from.
  await tx.$queryRaw`SELECT \`key\` FROM number_sequences WHERE \`key\` = 'SCH' FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM schedule_runs WHERE status = 'APPLIED' FOR UPDATE`;
  const orders = await tx.workOrder.findMany({
    where: {
      status: "RELEASED",
      pjo: { status: "RELEASED" },
      processes: { none: { startedAt: { not: null } } },
      // Orders split by hand are planned by the planner, unless the WMS handles their material.
      OR: [{ pjo: { splitJobs: false } }, { requisitions: { some: { wmsStatus: { not: null } } } }],
    },
    orderBy: { woNo: "asc" },
    select: { id: true, woNo: true },
  });
  if (!orders.length) return null;
  const applied = await currentRun(tx);
  const summary = (applied?.summary ?? {}) as { horizonDays?: number; frozenHours?: number; unscheduled?: { workOrderId: string; reason: string }[] };
  const planned = new Set(applied ? (await tx.scheduleOperation.findMany({ where: { runId: applied.id }, distinct: ["workOrderId"], select: { workOrderId: true } })).map((o) => o.workOrderId) : []);
  // No speed, no machine …: planning again would not help.
  const failed = new Set(summary.unscheduled?.filter((u) => u.reason !== "WAITING_FOR_MATERIAL").map((u) => u.workOrderId));
  const waiting = await waitingForMaterial(tx, orders.map((o) => o.id));
  const add = orders.filter((o) => !waiting.has(o.id) && !planned.has(o.id) && !failed.has(o.id));
  const drop = orders.filter((o) => waiting.has(o.id) && planned.has(o.id));
  if (!add.length && !drop.length) return null;
  const names = (list: typeof orders) => `${list.slice(0, 5).map((o) => o.woNo).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;
  const reason = [add.length ? `Ready to plan: ${names(add)}` : "", drop.length ? `Waits for material again: ${names(drop)}` : ""].filter(Boolean).join(". ");
  const run = await createRun(tx, a.ctx, a.user, now, { horizonDays: summary.horizonDays ?? 14, frozenHours: summary.frozenHours ?? 0 }, null, reason);
  return commitRun(tx, a.ctx, a.user, now, run);
}

/** Call after a change that is saved already: a plan that can't be made must not turn it into an error. */
export async function autoSchedule(deps: Deps, req: Request) {
  const a = { user: requireUser(req), ctx: req.ctx };
  try {
    await deps.db.$transaction((tx) => reschedule(tx, a, deps.now()), { isolationLevel: "ReadCommitted", timeout: 30_000 });
  } catch (err) {
    // No shifts yet: there is nothing to plan in.
    if (err instanceof AppError && err.code === "NO_WORKING_TIME") return;
    deps.logger.error({ err }, "automatic schedule failed");
  }
}
