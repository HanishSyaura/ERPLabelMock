import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { DAY_KEY, dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import type { DbOrTx } from "../../lib/prisma";
import { q } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { text } from "../masterdata/fields";
import { openStops } from "./downtime.service";

/**
 * Shift handover (mounted at /shopfloor/handovers): notes of the shift that
 * leaves, with the floor as it is then. Somebody else confirms reading it.
 */
async function floorNow(db: DbOrTx) {
  const [sessions, stops, down] = await Promise.all([
    db.productionSession.findMany({ where: { status: "RUNNING" }, include: { machine: { select: { code: true } }, workOrder: { select: { woNo: true, uom: true, quantity: true } }, woProcess: { select: { goodQty: true, process: { select: { name: true } } } } } }),
    openStops(db),
    db.machineBreakdown.findMany({ where: { status: { not: "RESOLVED" } }, orderBy: { reportedAt: "asc" }, include: { machine: { select: { code: true } } } }),
  ]);
  const names = await userNames(db, sessions.map((s) => s.operatorId));
  return {
    running: sessions.map((s) => ({ machine: s.machine.code, woNo: s.workOrder.woNo, process: s.woProcess.process.name, good: q(s.woProcess.goodQty), target: q(s.workOrder.quantity), uom: s.workOrder.uom, operator: names.get(s.operatorId) ?? null, stop: stops.get(s.machineId)?.reason ?? null })).sort((a, b) => a.machine.localeCompare(b.machine)),
    down: down.map((b) => ({ machine: b.machine.code, breakdownNo: b.breakdownNo, reason: b.reason, since: b.reportedAt.toISOString() })),
  };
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

  /** What the handover will carry, and the shifts to choose from. */
  r.get("/floor", VIEW, async (_req, res) => {
    const shifts = await db.shift.findMany({ where: { status: "ACTIVE" }, orderBy: { startTime: "asc" }, select: { id: true, code: true, name: true, startTime: true, endTime: true } });
    res.json(ok({ day: dayKey(deps.now()), shifts, ...(await floorNow(db)) }));
  });

  r.post("/", RECORD, async (req, res) => {
    const user = requireUser(req);
    const input = body(req, z.object({ day: z.string().regex(DAY_KEY, "Enter the day"), shiftId: z.uuid({ message: "Choose the shift" }), area: text(80), notes: z.string().trim().min(1, "Write what the next shift must know").max(2000) }));
    if (input.day > dayKey(deps.now())) throw errors.validation([{ path: "day", message: "The day is in the future" }]);
    const id = await db.$transaction(async (tx) => {
      const shift = await tx.shift.findUnique({ where: { id: input.shiftId } });
      if (!shift || shift.status !== "ACTIVE") throw errors.validation([{ path: "shiftId", message: "Choose an active shift" }]);
      const floor = await floorNow(tx);
      const h = await tx.shiftHandover.create({ data: { day: dateColumn(input.day), shiftId: shift.id, area: input.area, notes: input.notes, floor: floor as unknown as Prisma.InputJsonValue, givenAt: deps.now(), givenById: user.id } });
      await recordAudit(tx, req.ctx, { module: "shopfloor", action: "SHIFT_HANDOVER_GIVEN", entityType: "shift_handover", entityId: h.id, recordRef: `${shift.code} · ${input.day}`, next: { area: input.area, running: floor.running.length, down: floor.down.length }, remarks: input.notes.slice(0, 500) });
      return h.id;
    });
    res.status(201).json(ok({ id }));
  });

  r.post("/:id/receive", RECORD, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { note } = body(req, z.object({ note: text(500) }));
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM shift_handovers WHERE id = ${id} FOR UPDATE`;
      const h = await tx.shiftHandover.findUnique({ where: { id }, include: { shift: true } });
      if (!h) throw errors.notFound("Shift handover");
      if (h.receivedAt) throw errors.rule("HANDOVER_RECEIVED", "This handover was already received.");
      if (h.givenById === user.id) throw errors.rule("OWN_HANDOVER", "Somebody from the next shift receives it, not the person who wrote it.");
      await tx.shiftHandover.update({ where: { id }, data: { receivedAt: deps.now(), receivedById: user.id, receivedNote: note } });
      await recordAudit(tx, req.ctx, { module: "shopfloor", action: "SHIFT_HANDOVER_RECEIVED", entityType: "shift_handover", entityId: id, recordRef: `${h.shift.code} · ${dateColumnKey(h.day)}`, remarks: note });
    });
    res.json(ok({ id }));
  });
  return r;
}
