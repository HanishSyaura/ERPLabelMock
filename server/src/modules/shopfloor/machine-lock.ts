import type { Machine, WorkOrder, WorkOrderProcess } from "../../generated/prisma/client";
import type { DbOrTx } from "../../lib/prisma";
import type { CardSpec } from "../bom/product.service";

/**
 * Which machine a Job Order step belongs to (user request 2026-12-09). Any
 * other machine needs an approved machine change:
 *   1. started, or moved by a machine change -> that machine
 *   2. in the applied plan -> the machine(s) planned for it
 *   3. otherwise -> any machine of the Master Card's category (none = any
 *      machine that can do the process)
 * Split production (authorised by a supervisor) lifts the lock.
 */

interface CardLike {
  spec: unknown;
  routine: { steps: { seq: number; processId: string }[] } | null;
}

/** Category of the card's routine step; a Job Order with a changed route keeps it by process. */
export function cardCategoryId(card: CardLike | null, seq: number, processId: string): string | null {
  const steps = card?.routine?.steps ?? [];
  const step = steps.find((s) => s.seq === seq && s.processId === processId) ?? steps.find((s) => s.processId === processId);
  return (step && (card!.spec as CardSpec | null)?.processDetail?.find((d) => d.seq === step.seq)?.machineCategoryId) || null;
}

export async function stepCategoryId(db: DbOrTx, pjoId: string, step: Pick<WorkOrderProcess, "seq" | "processId">) {
  const pjo = await db.productionJobOrder.findUnique({ where: { id: pjoId }, select: { masterCardRevision: { select: { spec: true, routine: { select: { steps: { select: { seq: true, processId: true } } } } } } } });
  return cardCategoryId(pjo?.masterCardRevision ?? null, step.seq, step.processId);
}

/** Machines of each step in the applied plan, first planned first. */
export async function plannedMachines(db: DbOrTx, woProcessIds: string[]) {
  const out = new Map<string, { id: string; code: string; name: string; status: Machine["status"] }[]>();
  const run = woProcessIds.length ? await db.scheduleRun.findFirst({ where: { status: "APPLIED" }, orderBy: { decidedAt: "desc" }, select: { id: true } }) : null;
  if (!run) return out;
  const ops = await db.scheduleOperation.findMany({ where: { runId: run.id, woProcessId: { in: woProcessIds } }, orderBy: { plannedStart: "asc" }, select: { woProcessId: true, machineId: true } });
  const machines = new Map((await db.machine.findMany({ where: { id: { in: ops.map((o) => o.machineId) } }, select: { id: true, code: true, name: true, status: true } })).map((m) => [m.id, m]));
  for (const o of ops) out.set(o.woProcessId, [...(out.get(o.woProcessId) ?? []), machines.get(o.machineId)!]);
  return out;
}

/** Why this step may not start on this machine without an approved machine change (null = it may). */
export async function lockedElsewhere(db: DbOrTx, wo: Pick<WorkOrder, "pjoId">, step: WorkOrderProcess, machine: Pick<Machine, "id" | "categoryId" | "code">, process: string) {
  if (step.allowSplit) return null;
  if (step.assignedMachineId) {
    if (step.assignedMachineId === machine.id) return null;
    const m = await db.machine.findUniqueOrThrow({ where: { id: step.assignedMachineId }, select: { code: true } });
    return { code: "ASSIGNED_ELSEWHERE", message: `${process} ${step.startedAt ? "was started on" : "was moved to"} ${m.code}. Running it on ${machine.code} needs an approved machine change.` };
  }
  const planned = (await plannedMachines(db, [step.id])).get(step.id);
  if (planned) return planned.some((m) => m.id === machine.id) ? null : { code: "PLANNED_ELSEWHERE", message: `${process} is planned on ${planned.map((m) => m.code).join(" and ")}. Running it on ${machine.code} needs an approved machine change.` };
  const categoryId = await stepCategoryId(db, wo.pjoId, step);
  if (!categoryId || categoryId === machine.categoryId) return null;
  const category = await db.machineCategory.findUnique({ where: { id: categoryId }, select: { name: true } });
  return { code: "OTHER_CATEGORY", message: `The Master Card runs ${process} on ${category?.name ?? "another machine category"}. Running it on ${machine.code} needs an approved machine change.` };
}
