import type { Prisma } from "../../generated/prisma/client";
import { dayKey, dayRange } from "../../lib/day";
import type { DbOrTx } from "../../lib/prisma";
import { D, q, ZERO } from "../../lib/qty";

/**
 * Where the jobs of Production Job Orders stand on the shopfloor, for the order
 * list (it took over from the Daily jobs tab, user request 2026-12-24).
 */

const started: Prisma.ProductionJobOrderWhereInput = { workOrders: { some: { sessions: { some: {} } } } };
const openJob: Prisma.ProductionJobOrderWhereInput = { workOrders: { some: { status: { notIn: ["COMPLETED", "CANCELLED"] } } } };
const running: Prisma.ProductionJobOrderWhereInput = { workOrders: { some: { sessions: { some: { status: "RUNNING" } } } } };
const onHold: Prisma.ProductionJobOrderWhereInput = { workOrders: { some: { status: "ON_HOLD" } } };

export const PJO_STAGES = ["planned", "in_progress", "to_finish", "completed"] as const;
export type PjoStage = (typeof PJO_STAGES)[number];

/**
 * Stage of an order, one per tab of the list:
 * - planned: draft, or released with no production session on any job yet;
 * - in_progress: released, production has started and a job still has work;
 * - to_finish: released and started, every job completed or cancelled: only Finish order is left;
 * - completed: closed or cancelled.
 */
export const PJO_STAGE: Record<PjoStage, Prisma.ProductionJobOrderWhereInput> = {
  planned: { OR: [{ status: "DRAFT" }, { status: "RELEASED", NOT: started }] },
  in_progress: { status: "RELEASED", AND: [started, openJob] },
  to_finish: { status: "RELEASED", AND: [started], NOT: openJob },
  completed: { status: { in: ["CLOSED", "CANCELLED"] } },
};
export function pjoStage(p: { status: string; workOrders: { status: string; _count: { sessions: number } }[] }): PjoStage {
  if (p.status === "CLOSED" || p.status === "CANCELLED") return "completed";
  if (p.status !== "RELEASED" || !p.workOrders.some((w) => w._count.sessions > 0)) return "planned";
  return p.workOrders.some((w) => w.status !== "COMPLETED" && w.status !== "CANCELLED") ? "in_progress" : "to_finish";
}

export const FLOOR_STATES = ["RUNNING", "ON_HOLD", "PAUSED"] as const;
export type FloorState = (typeof FLOOR_STATES)[number];
/** Orders in production by what happens now; the same rule as `state` below. */
export const FLOOR_WHERE: Record<FloorState, Prisma.ProductionJobOrderWhereInput> = {
  RUNNING: { AND: [PJO_STAGE.in_progress, running] },
  ON_HOLD: { AND: [PJO_STAGE.in_progress, onHold], NOT: running },
  PAUSED: { AND: [PJO_STAGE.in_progress], NOT: [running, onHold] },
};

/** Material statuses at the WMS, the worst first: an order shows the worst of its MRS. */
export const MATERIAL_ORDER = ["REQUESTED", "SHORT", "WAITING", "READY"] as const;
export const MATERIAL_FILTERS = [...MATERIAL_ORDER, "NONE"] as const;
/** Orders by the material status they show; NONE = no status shown. */
export function materialWhere(m: (typeof MATERIAL_FILTERS)[number]): Prisma.ProductionJobOrderWhereInput {
  const has = (list: readonly (typeof MATERIAL_ORDER)[number][]): Prisma.ProductionJobOrderWhereInput => ({ workOrders: { some: { requisitions: { some: { status: { not: "CANCELLED" }, wmsStatus: { in: [...list] } } } } } });
  if (m === "NONE") return { NOT: has(MATERIAL_ORDER) };
  return { AND: [has([m])], NOT: has(MATERIAL_ORDER.slice(0, MATERIAL_ORDER.indexOf(m))) };
}

/** Open orders whose current step is this process: a running step, else the next one to do (as `current` below). */
export async function pjosAtProcess(db: DbOrTx, processId: string): Promise<string[]> {
  const rows = await db.$queryRaw<{ pjoId: string }[]>`
    SELECT DISTINCT w.pjo_id AS pjoId
    FROM work_order_processes s JOIN work_orders w ON w.id = s.work_order_id
    WHERE s.process_id = ${processId} AND w.status NOT IN ('COMPLETED', 'CANCELLED') AND s.status <> 'COMPLETED'
      AND (EXISTS (SELECT 1 FROM production_sessions r WHERE r.wo_process_id = s.id AND r.status = 'RUNNING')
        OR (NOT EXISTS (SELECT 1 FROM production_sessions r WHERE r.work_order_id = w.id AND r.status = 'RUNNING')
          AND NOT EXISTS (SELECT 1 FROM work_order_processes e WHERE e.work_order_id = w.id AND e.seq < s.seq AND e.status <> 'COMPLETED')))`;
  return rows.map((r) => r.pjoId);
}

/** Progress of the orders whose production has started (the others are not in the map). */
export async function pjoProgress(db: DbOrTx, pjoIds: string[], now: Date) {
  const jobs = pjoIds.length
    ? await db.workOrder.findMany({
        where: { pjoId: { in: pjoIds }, status: { not: "CANCELLED" }, sessions: { some: {} } },
        orderBy: { woNo: "asc" },
        include: { processes: { orderBy: { seq: "asc" }, include: { process: { select: { name: true } } } } },
      })
    : [];
  const steps = jobs.flatMap((w) => w.processes);
  const stepIds = steps.map((s) => s.id);
  const { start, end } = dayRange(dayKey(now));
  const [outputs, sessions, machines] = await Promise.all([
    db.productionOutput.groupBy({ by: ["woProcessId"], where: { woProcessId: { in: stepIds }, recordedAt: { gte: start, lt: end } }, _sum: { goodQty: true, rejectQty: true } }),
    db.productionSession.findMany({ where: { woProcessId: { in: stepIds }, status: "RUNNING" }, select: { woProcessId: true, machine: { select: { code: true, name: true } } } }),
    db.machine.findMany({ where: { id: { in: steps.map((s) => s.assignedMachineId).filter((m): m is string => !!m) } }, select: { id: true, code: true, name: true } }),
  ]);
  const machineOf = new Map(machines.map(({ id, ...m }) => [id, m]));

  return new Map(
    [...new Set(jobs.map((w) => w.pjoId))].map((pjoId) => {
      const own = jobs.filter((w) => w.pjoId === pjoId);
      const all = own.flatMap((w) => w.processes);
      const active = all.filter((s) => sessions.some((x) => x.woProcessId === s.id));
      const next = own.filter((w) => w.status !== "COMPLETED").flatMap((w) => w.processes).find((s) => s.status !== "COMPLETED");
      const current = active.length ? active : next ? [next] : [];
      const held = own.find((w) => w.status === "ON_HOLD");
      const state: FloorState | "DONE" = active.length ? "RUNNING" : held ? "ON_HOLD" : own.some((w) => w.status !== "COMPLETED") ? "PAUSED" : "DONE";
      const done = own.map((w) => w.completedAt).filter((d): d is Date => !!d);
      return [
        pjoId,
        {
          state,
          holdReason: held?.holdReason ?? null,
          stepsDone: all.filter((s) => s.status === "COMPLETED").length,
          stepsTotal: all.length,
          /** Running steps, else the next one to do. */
          current: current.map((s) => {
            const assigned = s.assignedMachineId ? machineOf.get(s.assignedMachineId) : undefined;
            return { process: s.process.name, machines: active.length ? sessions.filter((x) => x.woProcessId === s.id).map((x) => x.machine) : assigned ? [assigned] : [] };
          }),
          /** Recorded today, per step: steps are never added together. */
          outputToday: all.flatMap((s) => {
            const o = outputs.find((x) => x.woProcessId === s.id);
            const good = D(o?._sum.goodQty ?? 0);
            const reject = D(o?._sum.rejectQty ?? 0);
            return good.isZero() && reject.isZero() ? [] : [{ process: s.process.name, good: q(good), reject: q(reject) }];
          }),
          /** Good output of the last step. */
          finishedQty: q(own.reduce((sum, w) => sum.plus(D(w.processes.at(-1)?.goodQty ?? 0)), ZERO)),
          completedAt: state === "DONE" && done.length ? new Date(Math.max(...done.map(Number))) : null,
        },
      ] as const;
    }),
  );
}
