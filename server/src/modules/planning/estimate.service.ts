import type { Prisma } from "../../generated/prisma/client";
import { dayKey } from "../../lib/day";
import { D, maxQ, q, ZERO } from "../../lib/qty";
import type { Db } from "../../lib/prisma";
import { cardRequirement } from "../bom/product.service";
import { currentRun, loadScheduleInput, solve, type ScheduleWo } from "./schedule.service";

/**
 * Estimated start and end of Production Job Orders that are not released yet
 * (user request 2026-12-23): the scheduler is run with every draft order added
 * behind the released ones, and only the dates are kept. No plan is made, and
 * material is not looked at. An order that was just released keeps the dates it
 * gets here until a plan is applied.
 */
const HORIZON_DAYS = 60;

const CARD = { select: { spec: true, routine: { select: { status: true, steps: { orderBy: { seq: "asc" }, include: { process: { select: { name: true, usesDie: true } } } } } } } } as const;
type Card = Prisma.MasterCardRevisionGetPayload<typeof CARD>;
const NO_ROUTINE = "The Master Card has no routine in use, so the processes are not known.";
const NO_SHIFTS = "There is no working time: set up the Shift Calendar.";
const draftOrders = (db: Db) => db.productionJobOrder.findMany({ where: { status: "DRAFT", splitJobs: false }, orderBy: { createdAt: "asc" }, include: { masterCardRevision: CARD } });

/** An order that is not released yet, as the scheduler reads one; null = its Master Card has no routine in use. */
function asJob(x: { id: string; no: string; card: Card | null; quantity: Prisma.Decimal; uom: string; priority: ScheduleWo["priority"]; releasedAt: Date; requiredDate: Date | null }): ScheduleWo | null {
  const routine = x.card?.routine;
  if (!routine?.steps.length || routine.status !== "ACTIVE") return null;
  return {
    id: x.id,
    woNo: x.no,
    priority: x.priority,
    releasedAt: x.releasedAt,
    uom: x.uom,
    quantity: x.quantity,
    sessions: [],
    pjo: { requiredDate: x.requiredDate, masterCardRevision: { spec: x.card!.spec, routine: { steps: routine.steps } } },
    processes: routine.steps.map((s) => ({
      id: `${x.id}:${s.seq}`,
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
  };
}
// Behind the released orders of the same priority and date, in the order they came in.
const draftJob = (p: Awaited<ReturnType<typeof draftOrders>>[number], i: number, now: Date) =>
  asJob({ id: p.id, no: p.pjoNo, card: p.masterCardRevision, quantity: p.orderQty, uom: p.uom, priority: p.priority, releasedAt: new Date(now.getTime() + i + 1), requiredDate: p.requiredDate });

export async function refreshEstimates(db: Db, now: Date, releasedId?: string) {
  const drafts = await draftOrders(db);
  const released = releasedId ? await db.workOrder.findMany({ where: { pjoId: releasedId, status: "RELEASED" }, select: { id: true, pjoId: true } }) : [];
  if (!drafts.length && !released.length) return;

  const extra: ScheduleWo[] = [];
  const save = (id: string, start: Date | null, end: Date | null, note: string | null) =>
    db.productionJobOrder.updateMany({ where: { id }, data: { estimatedStart: start, estimatedEnd: end, estimateNote: note?.slice(0, 500) ?? null, estimatedAt: now } });
  for (const [i, p] of drafts.entries()) {
    const job = draftJob(p, i, now);
    if (job) extra.push(job);
    else await save(p.id, null, null, NO_ROUTINE);
  }
  const targets = [...extra.map((w) => ({ id: w.id, pjoId: w.id })), ...released];
  const input = await loadScheduleInput(db, now, { horizonDays: HORIZON_DAYS, frozenHours: 0 }, null, extra);
  if (!input.windows.length) {
    for (const t of targets) await save(t.pjoId, null, null, NO_SHIFTS);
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

/** What production says about a quantity Sales is about to order. */
export interface DeliverySuggestion {
  /** The day it is ready behind the orders already there, "YYYY-MM-DD"; null = can't be worked out, see `note`. */
  date: string | null;
  readyAt: Date | null;
  steps: { process: string; machine: string; start: Date; end: Date; setupMinutes: number; runMinutes: number }[];
  /** Orders on the first machine before this one, in turn. */
  ahead: { no: string; end: Date }[];
  /** Hours for QC and packing after the last process, part of `readyAt`. */
  finishHours: number;
  /** The day it is ready when it is put before every order not started yet. */
  urgentDate: string | null;
  /** Orders that end later when it is put first, the ones that become late first. */
  pushed: { no: string; from: Date; to: Date; becomesLate: boolean }[];
  /** What the quantity needs and what is free at the WMS now; only when asked for. */
  materials: { code: string; description: string; uom: string; need: string | null; free: string; short: string | null; note: string | null }[];
  note: string | null;
}

/**
 * Delivery dates for sales order lines (user request 2026-12-24): quantity and
 * released Master Card go through the scheduler behind the released and the
 * draft orders. A second run puts the lines first, for an urgent customer.
 * Nothing is stored. The date is as if the material were there; `withMaterial`
 * adds what is missing.
 */
export async function suggestDelivery(db: Db, now: Date, lines: { bomId: string; quantity: string | number }[], withMaterial = false): Promise<DeliverySuggestion[]> {
  const cards = new Map(
    (await db.masterCardRevision.findMany({ where: { status: "RELEASED", product: { bomId: { in: lines.map((l) => l.bomId) } } }, select: { id: true, ...CARD.select, product: { select: { bomId: true, uom: true } } } })).map((c) => [c.product.bomId, c]),
  );
  const none = (note: string): DeliverySuggestion => ({ date: null, readyAt: null, steps: [], ahead: [], finishHours: 0, urgentDate: null, pushed: [], materials: [], note });
  const drafts = (await draftOrders(db)).map((p, i) => draftJob(p, i, now)).filter((j) => j !== null);
  const jobs = lines.map((l, i) => {
    const card = cards.get(l.bomId);
    return card ? asJob({ id: `line:${i}`, no: `Line ${i + 1}`, card, quantity: D(l.quantity), uom: card.product.uom, priority: "NORMAL", releasedAt: new Date(now.getTime() + drafts.length + i + 1), requiredDate: null }) : null;
  });
  const mine = jobs.filter((j) => j !== null);
  const input = mine.length ? await loadScheduleInput(db, now, { horizonDays: HORIZON_DAYS, frozenHours: 0 }, null, [...drafts, ...mine]) : null;
  const ids = new Set(mine.map((j) => j.id));
  const plan = (first: boolean) =>
    solve({ ...input!, jobs: input!.jobs.map((j) => ({ ...j, waitingFor: null, ...(first && ids.has(j.workOrderId) ? { priority: "URGENT" as const, requiredDate: dayKey(now), releasedAt: new Date(0) } : {}) })) }, now, null);
  const [normal, urgent] = input?.windows.length ? [plan(false), plan(true)] : [null, null];
  const machine = new Map(input?.machineRows.map((m) => [m.id, m.code]));
  const materials = withMaterial ? await materialCheck(db, lines.map((l) => ({ cardId: cards.get(l.bomId)?.id ?? null, quantity: l.quantity, uom: cards.get(l.bomId)?.product.uom ?? "" }))) : [];
  const before = new Map(normal?.jobs.map((j) => [j.workOrderId, j]));
  const pushed = (urgent?.jobs ?? [])
    .flatMap((j) => {
      const was = before.get(j.workOrderId);
      if (ids.has(j.workOrderId) || !was?.readyAt || !j.readyAt || j.readyAt <= was.readyAt) return [];
      return [{ no: j.woNo, from: was.readyAt, to: j.readyAt, becomesLate: was.lateMinutes === 0 && (j.lateMinutes ?? 0) > 0 }];
    })
    .sort((a, b) => Number(b.becomesLate) - Number(a.becomesLate) || a.from.getTime() - b.from.getTime());
  const noOf = new Map(normal?.jobs.map((j) => [j.workOrderId, j.woNo]));
  return lines.map((l, i) => {
    const job = jobs[i];
    if (!job) return none(cards.has(l.bomId) ? NO_ROUTINE : "This Part Code has no released Master Card yet.");
    if (!normal) return none(NO_SHIFTS);
    const missing = normal.unscheduled.find((u) => u.workOrderId === job.id);
    const readyAt = normal.jobs.find((j) => j.workOrderId === job.id)?.readyAt ?? null;
    const first = urgent!.jobs.find((j) => j.workOrderId === job.id)?.readyAt ?? null;
    if (!readyAt) return { ...none(missing ? `${missing.process}: ${missing.detail}` : "No work to plan."), urgentDate: first ? dayKey(first) : null };
    const ops = normal.operations.filter((o) => o.workOrderId === job.id).sort((a, b) => a.start.getTime() - b.start.getTime());
    const front = new Map<string, Date>();
    for (const o of normal.operations.filter((o) => o.machineId === ops[0]!.machineId && o.workOrderId !== job.id && o.start < ops[0]!.start).sort((a, b) => a.start.getTime() - b.start.getTime())) front.set(noOf.get(o.workOrderId)!, o.end);
    const name = new Map(job.processes.map((p) => [p.id, p.process.name]));
    return {
      date: dayKey(readyAt),
      readyAt,
      steps: ops.map((o) => ({ process: name.get(o.woProcessId)!, machine: machine.get(o.machineId) ?? "", start: o.start, end: o.end, setupMinutes: Math.round(o.setupMinutes), runMinutes: Math.round(o.runMinutes) })),
      ahead: [...front].map(([no, end]) => ({ no, end })),
      finishHours: input!.finishHours,
      urgentDate: first ? dayKey(first) : null,
      pushed,
      materials: materials[i] ?? [],
      note: null,
    };
  });
}

/** Need of each line against the free stock; lines of one question share it in turn. */
async function materialCheck(db: Db, lines: { cardId: string | null; quantity: string | number; uom: string }[]) {
  const needs = await Promise.all(lines.map((l) => (l.cardId ? cardRequirement(db, l.cardId, { qty: l.quantity, uom: l.uom }) : null)));
  const codes = [...new Set(needs.flatMap((n) => n?.lines.map((x) => x.materialCode) ?? []))];
  const lots = await db.demoStockLot.findMany({ where: { status: "AVAILABLE", onHandQty: { gt: 0 }, material: { code: { in: codes } } }, select: { uom: true, onHandQty: true, bookedQty: true, material: { select: { code: true } } } });
  const free = new Map<string, Prisma.Decimal>();
  const key = (code: string, uom: string) => `${code}|${uom}`;
  for (const l of lots) free.set(key(l.material.code, l.uom), (free.get(key(l.material.code, l.uom)) ?? ZERO).plus(D(l.onHandQty).minus(l.bookedQty)));
  return needs.map((n) =>
    (n?.lines ?? []).map((x) => {
      const k = key(x.materialCode, x.uom);
      const have = free.get(k) ?? ZERO;
      if (x.total !== null) free.set(k, maxQ(have.minus(x.total), ZERO));
      return { code: x.materialCode, description: x.materialDescription, uom: x.uom, need: x.total, free: q(have), short: x.total === null ? null : q(maxQ(D(x.total).minus(have), ZERO)), note: x.total === null ? x.formula : null };
    }),
  );
}

/** Start and end of an order's Job Orders in the applied plan; null when they are not in it. */
export async function appliedDates(db: Db, workOrderIds: string[]) {
  const run = workOrderIds.length ? await currentRun(db) : null;
  if (!run) return null;
  const x = await db.scheduleOperation.aggregate({ where: { runId: run.id, workOrderId: { in: workOrderIds } }, _min: { plannedStart: true }, _max: { plannedEnd: true } });
  return x._min.plannedStart && x._max.plannedEnd ? { runNo: run.runNo, start: x._min.plannedStart, end: x._max.plannedEnd } : null;
}
