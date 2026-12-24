import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { DAY_KEY, addDays, dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import type { Db } from "../../lib/prisma";
import { q } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { hasPermission, requireUser, type AuthUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { waitingNow } from "../documents/dashboard.routes";
import { text } from "../masterdata/fields";
import { loadCalendar } from "../planning/capacity.routes";
import { currentRun } from "../planning/schedule.service";
import { firstArticleState } from "../qc/process-inspection.service";
import { idempotentIf, optionalTxnId } from "./session.service";
import { openStops } from "./downtime.service";
import { leavingShift, nextShift, shiftPeriod, shiftPeriods } from "./handover.rules";

/**
 * Shift handover (mounted at /shopfloor/handovers): notes of the shift that
 * leaves, with the floor as it is then. Somebody else confirms reading it.
 * The floor snapshot (`floor`, v2) keeps record ids so the page can link them:
 * running jobs, machines down, what the shift produced and stopped for, what
 * waits for somebody (the notification pane of the writer), rolls on hold and
 * the applied plan of the next shift. Older handovers have running + down only.
 */

type ShiftRow = { id: string; code: string; name: string; startTime: string; endTime: string };

/** Things in the notification pane that the floor hands over (not planning or orders). */
const FLOOR_AREAS = new Set(["MACHINES", "QUALITY"]);

async function snapshot(deps: Deps, user: AuthUser, day: string, shift: ShiftRow) {
  const { db } = deps;
  const now = deps.now();
  const can = (k: string) => hasPermission(user, k);
  const period = shiftPeriod(day, shift);
  const upTo = new Date(Math.min(period.end.getTime(), now.getTime()));

  const [sessions, stops, down, outputs, shiftStops, shiftBreakdowns] = await Promise.all([
    db.productionSession.findMany({ where: { status: "RUNNING" }, include: { machine: { select: { code: true } }, workOrder: { select: { woNo: true, uom: true, quantity: true } }, woProcess: { select: { id: true, processId: true, goodQty: true, process: { select: { name: true } } } } } }),
    openStops(db),
    db.machineBreakdown.findMany({ where: { status: { not: "RESOLVED" } }, orderBy: { reportedAt: "asc" }, include: { machine: { select: { code: true } } } }),
    db.productionOutput.findMany({ where: { recordedAt: { gte: period.start, lte: upTo } }, select: { machineId: true, goodQty: true, rejectQty: true, session: { select: { workOrder: { select: { uom: true } } } } } }),
    db.machineDowntime.findMany({ where: { startedAt: { lte: upTo }, OR: [{ endedAt: null }, { endedAt: { gt: period.start } }] }, orderBy: { startedAt: "asc" }, include: { machine: { select: { code: true } }, reasonCode: { select: { description: true } } } }),
    db.machineBreakdown.findMany({ where: { OR: [{ reportedAt: { gte: period.start, lte: upTo } }, { resolvedAt: { gte: period.start, lte: upTo } }] }, orderBy: { reportedAt: "asc" }, include: { machine: { select: { code: true } } } }),
  ]);
  const names = await userNames(db, sessions.map((s) => s.operatorId));
  const firstArticle = await Promise.all(sessions.map((s) => firstArticleState(db, { id: s.woProcess.id, processId: s.woProcess.processId }, s.machineId)));

  const running = sessions
    .map((s, i) => {
      const stop = stops.get(s.machineId);
      const fa = firstArticle[i]!;
      return { machineId: s.machineId, machine: s.machine.code, workOrderId: s.workOrderId, woNo: s.workOrder.woNo, process: s.woProcess.process.name, good: q(s.woProcess.goodQty), target: q(s.workOrder.quantity), uom: s.workOrder.uom, operator: names.get(s.operatorId) ?? null, stop: stop?.reason ?? null, stopSince: stop?.startedAt.toISOString() ?? null, firstArticle: fa.required ? (fa.passed ? "PASSED" : "NOT_PASSED") : null };
    })
    .sort((a, b) => a.machine.localeCompare(b.machine));

  // Output per machine and unit: units are never added together.
  const codes = new Map([...sessions.map((s) => [s.machineId, s.machine.code] as const)]);
  const missing = [...new Set(outputs.map((o) => o.machineId))].filter((id) => !codes.has(id));
  if (missing.length) for (const m of await db.machine.findMany({ where: { id: { in: missing } }, select: { id: true, code: true } })) codes.set(m.id, m.code);
  const byMachine = new Map<string, { machineId: string; machine: string; uom: string; good: Prisma.Decimal; reject: Prisma.Decimal }>();
  for (const o of outputs) {
    const uom = o.session.workOrder.uom;
    const key = `${o.machineId}|${uom}`;
    const row = byMachine.get(key) ?? { machineId: o.machineId, machine: codes.get(o.machineId) ?? "?", uom, good: o.goodQty.mul(0), reject: o.rejectQty.mul(0) };
    row.good = row.good.add(o.goodQty);
    row.reject = row.reject.add(o.rejectQty);
    byMachine.set(key, row);
  }

  const waiting = (await waitingNow(deps, user))
    .filter((n) => (FLOOR_AREAS.has(n.area) || n.type === "Cut queue") && n.type !== "Shift handover")
    .map((n) => ({ severity: n.severity, type: n.type, record: n.record, reason: n.reason, action: n.action, path: n.path }));

  const rollsOnHold = can("shopfloor.roll.view")
    ? (await db.productionRoll.findMany({ where: { status: "HOLD" }, orderBy: { createdAt: "asc" }, take: 30, include: { workOrder: { select: { woNo: true } } } })).map((r) => ({ rollNo: r.rollNo, workOrderId: r.workOrderId, woNo: r.workOrder.woNo, qty: q(r.qty), uom: r.uom, location: r.location, remarks: r.remarks }))
    : [];

  // The shift that takes over and what the applied plan gives it.
  const cal = await loadCalendar(db, addDays(day, -1), addDays(day, 3));
  const after = nextShift(shiftPeriods(addDays(day, -1), addDays(day, 3), cal.shifts, cal.exceptions), { day, shiftId: shift.id, start: period.start });
  let next = null;
  if (after) {
    const nextRow = await db.shift.findUnique({ where: { id: after.shiftId }, select: { id: true, name: true } });
    const run = can("planning.schedule.view") ? await currentRun(db as Db) : null;
    const ops = run ? await db.scheduleOperation.findMany({ where: { runId: run.id, plannedStart: { lt: after.end }, plannedEnd: { gt: after.start } }, orderBy: [{ plannedStart: "asc" }], include: { machine: { select: { code: true } }, workOrder: { select: { woNo: true, status: true } }, woProcess: { select: { process: { select: { name: true } } } } } }) : [];
    next = {
      shiftId: after.shiftId,
      shift: nextRow?.name ?? null,
      day: after.day,
      start: after.start.toISOString(),
      end: after.end.toISOString(),
      planned: run !== null,
      jobs: ops
        .filter((o) => o.workOrder.status !== "COMPLETED" && o.workOrder.status !== "CANCELLED")
        .map((o) => ({ machineId: o.machineId, machine: o.machine.code, workOrderId: o.workOrderId, woNo: o.workOrder.woNo, process: o.woProcess.process.name, plannedStart: o.plannedStart.toISOString(), plannedEnd: o.plannedEnd.toISOString(), qty: q(o.qty), uom: o.uom })),
    };
  }

  return {
    v: 2 as const,
    running,
    down: down.map((b) => ({ id: b.id, machineId: b.machineId, machine: b.machine.code, breakdownNo: b.breakdownNo, reason: b.reason, since: b.reportedAt.toISOString() })),
    shift: {
      start: period.start.toISOString(),
      end: period.end.toISOString(),
      upTo: upTo.toISOString(),
      output: [...byMachine.values()].sort((a, b) => a.machine.localeCompare(b.machine) || a.uom.localeCompare(b.uom)).map((r) => ({ machineId: r.machineId, machine: r.machine, uom: r.uom, good: q(r.good), reject: q(r.reject) })),
      stops: shiftStops.map((d) => ({ machineId: d.machineId, machine: d.machine.code, reason: d.reasonCode.description, startedAt: d.startedAt.toISOString(), endedAt: d.endedAt?.toISOString() ?? null })),
      breakdowns: shiftBreakdowns.map((b) => ({ id: b.id, machineId: b.machineId, machine: b.machine.code, breakdownNo: b.breakdownNo, reason: b.reason, reportedAt: b.reportedAt.toISOString(), resolvedAt: b.resolvedAt?.toISOString() ?? null })),
    },
    waiting,
    rollsOnHold,
    next,
  };
}

/** The shift handing over now, from the Shift Calendar (null when none ran yet). */
async function suggestedShift(deps: Deps) {
  const today = dayKey(deps.now());
  const cal = await loadCalendar(deps.db, addDays(today, -1), today);
  const p = leavingShift(shiftPeriods(addDays(today, -1), today, cal.shifts, cal.exceptions), deps.now());
  return p ? { day: p.day, shiftId: p.shiftId } : null;
}

async function activeShift(db: Db, id: string) {
  const shift = await db.shift.findUnique({ where: { id }, select: { id: true, code: true, name: true, startTime: true, endTime: true, status: true } });
  if (!shift || shift.status !== "ACTIVE") throw errors.validation([{ path: "shiftId", message: "Choose an active shift" }]);
  return shift;
}

function checkStarted(deps: Deps, day: string, shift: ShiftRow) {
  if (day > dayKey(deps.now())) throw errors.validation([{ path: "day", message: "The day is in the future" }]);
  if (shiftPeriod(day, shift).start > deps.now()) throw errors.validation([{ path: "shiftId", message: "This shift has not started yet" }]);
}

export function handoverRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("shopfloor.handover.view");
  const RECORD = requirePermission("shopfloor.handover.record");

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), open: z.enum(["1"]).optional(), q: z.string().trim().max(60).optional() }));
    const where: Prisma.ShiftHandoverWhereInput = { ...(f.open ? { receivedAt: null } : {}), ...(f.q ? { OR: [{ notes: { contains: f.q } }, { area: { contains: f.q } }] } : {}) };
    const [total, rows] = await Promise.all([db.shiftHandover.count({ where }), db.shiftHandover.findMany({ where, orderBy: [{ givenAt: "desc" }, { id: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { shift: { select: { id: true, code: true, name: true } } } })]);
    const names = await userNames(db, rows.flatMap((h) => [h.givenById, h.receivedById]));
    const me = requireUser(req).id;
    res.json(
      ok(
        rows.map((h) => ({ id: h.id, day: dateColumnKey(h.day), shift: h.shift, area: h.area, notes: h.notes, floor: h.floor, givenAt: h.givenAt, givenBy: names.get(h.givenById) ?? null, mine: h.givenById === me, receivedAt: h.receivedAt, receivedBy: h.receivedById ? (names.get(h.receivedById) ?? null) : null, receivedNote: h.receivedNote })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });

  /**
   * What the handover will carry, the shifts to choose from and the shift
   * handing over now. `day` + `shiftId` preview another shift.
   */
  r.get("/floor", VIEW, async (req, res) => {
    const f = query(req, z.object({ day: z.string().regex(DAY_KEY).optional(), shiftId: z.uuid().optional() }));
    const shifts = await db.shift.findMany({ where: { status: "ACTIVE" }, orderBy: { startTime: "asc" }, select: { id: true, code: true, name: true, startTime: true, endTime: true } });
    const suggested = await suggestedShift(deps);
    const day = f.day ?? suggested?.day ?? dayKey(deps.now());
    const shift = shifts.find((s) => s.id === (f.shiftId ?? suggested?.shiftId));
    const started = shift ? shiftPeriod(day, shift).start <= deps.now() : false;
    res.json(ok({ day, shiftId: shift?.id ?? null, suggested, shifts, snapshot: shift && started ? await snapshot(deps, requireUser(req), day, shift) : null }));
  });

  r.post("/", RECORD, async (req, res) => {
    const user = requireUser(req);
    const input = body(req, z.object({ day: z.string().regex(DAY_KEY, "Enter the day"), shiftId: z.uuid({ message: "Choose the shift" }), area: text(80), notes: z.string().trim().min(1, "Write what the next shift must know").max(2000), clientTxnId: optionalTxnId }));
    const shift = await activeShift(db, input.shiftId);
    checkStarted(deps, input.day, shift);
    const floor = await snapshot(deps, user, input.day, shift);
    const { id } = await idempotentIf(db, { user, ctx: req.ctx }, input.clientTxnId, "SHIFT_HANDOVER_GIVEN", async (tx) => {
      const h = await tx.shiftHandover.create({ data: { day: dateColumn(input.day), shiftId: shift.id, area: input.area, notes: input.notes, floor: floor as unknown as Prisma.InputJsonValue, givenAt: deps.now(), givenById: user.id } });
      await recordAudit(tx, req.ctx, { module: "shopfloor", action: "SHIFT_HANDOVER_GIVEN", entityType: "shift_handover", entityId: h.id, recordRef: `${shift.code} · ${input.day}`, next: { area: input.area, running: floor.running.length, down: floor.down.length, waiting: floor.waiting.length }, remarks: input.notes.slice(0, 500) });
      return { id: h.id };
    });
    res.status(201).json(ok({ id }));
  });

  r.post("/:id/receive", RECORD, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { note, clientTxnId } = body(req, z.object({ note: text(500), clientTxnId: optionalTxnId }));
    await idempotentIf(db, { user, ctx: req.ctx }, clientTxnId, "SHIFT_HANDOVER_RECEIVED", async (tx) => {
      await tx.$queryRaw`SELECT id FROM shift_handovers WHERE id = ${id} FOR UPDATE`;
      const h = await tx.shiftHandover.findUnique({ where: { id }, include: { shift: true } });
      if (!h) throw errors.notFound("Shift handover");
      if (h.receivedAt) throw errors.rule("HANDOVER_RECEIVED", "This handover was already received.");
      if (h.givenById === user.id) throw errors.rule("OWN_HANDOVER", "Somebody from the next shift receives it, not the person who wrote it.");
      await tx.shiftHandover.update({ where: { id }, data: { receivedAt: deps.now(), receivedById: user.id, receivedNote: note } });
      await recordAudit(tx, req.ctx, { module: "shopfloor", action: "SHIFT_HANDOVER_RECEIVED", entityType: "shift_handover", entityId: id, recordRef: `${h.shift.code} · ${dateColumnKey(h.day)}`, remarks: note });
      return { id };
    });
    res.json(ok({ id }));
  });
  return r;
}
