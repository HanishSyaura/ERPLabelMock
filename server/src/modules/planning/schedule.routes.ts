import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { addDays, DAY_KEY, dayKey, dayRange } from "../../lib/day";
import { body, idParam, ok, params, query } from "../../lib/http";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { cancelInterruption, interruptionsForBoard } from "../shopfloor/cut-queue.service";
import { SHOPFLOOR_TX } from "../shopfloor/session.service";
import { applyRun, createRun, currentRun, discardRun, runView, urgentOptions } from "./schedule.service";

/**
 * Production schedule (Planning › Machine Schedule).
 * Auto schedule and urgent insert both create a DRAFT run; the planner
 * reviews it and applies or discards it.
 */
const runOptions = z.object({
  horizonDays: z.number().int().min(1).max(60).default(14),
  frozenHours: z.number().min(0).max(72).default(0),
});

const cutChoice = z.discriminatedUnion("action", [
  z.object({ action: z.literal("PAUSE"), machineId: z.uuid() }),
  z.object({ action: z.literal("MOVE"), machineId: z.uuid(), resumeMachineId: z.uuid() }),
]);

export function scheduleRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("planning.schedule.view");

  /** Applied plan for a date range (default: today + 2 days). */
  r.get("/schedule", VIEW, async (req, res) => {
    const today = dayKey(deps.now());
    const { from = today, days } = query(req, z.object({ from: z.string().regex(DAY_KEY).optional(), days: z.coerce.number().int().min(1).max(14).default(3) }));
    const range = { from: dayRange(from).start, to: dayRange(addDays(from, days - 1)).end };
    const machines = await db.machine.findMany({
      where: { isActive: true },
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true, status: true, category: { select: { name: true } }, _count: { select: { processRates: true } } },
    });
    const run = await currentRun(db);
    const drafts = await db.scheduleRun.findMany({ where: { status: "DRAFT" }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, runNo: true, kind: true, createdAt: true } });
    res.json(
      ok({
        range: { from, days, start: range.from, end: range.to },
        machines: machines.map(({ _count, ...m }) => ({ ...m, rateCount: _count.processRates })),
        run: run ? await runView(db, run.id, range) : null,
        drafts,
        interruptions: await interruptionsForBoard(db, deps.now(), range),
      }),
    );
  });

  r.get("/schedule/runs", VIEW, async (_req, res) => {
    const rows = await db.scheduleRun.findMany({ orderBy: { createdAt: "desc" }, take: 30, select: { id: true, runNo: true, kind: true, status: true, createdAt: true, decidedAt: true, reason: true, urgentWorkOrderId: true } });
    res.json(ok(rows));
  });

  r.get("/schedule/runs/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    res.json(ok(await runView(db, id)));
  });

  /** Auto schedule: calculate a draft for every open Job Order. */
  r.post("/schedule/runs", requirePermission("planning.schedule.manage"), async (req, res) => {
    const user = requireUser(req);
    const opts = body(req, runOptions);
    const run = await db.$transaction((tx) => createRun(tx, req.ctx, user, deps.now(), opts, null), { timeout: 30_000 });
    res.status(201).json(ok(await runView(db, run.id)));
  });

  /** Ways to cut the queue when the machine is busy: wait, pause the running job, or move it. Saves nothing. */
  r.post("/schedule/urgent/options", requirePermission("planning.schedule.urgent"), async (req, res) => {
    const user = requireUser(req);
    const input = body(req, runOptions.extend({ workOrderId: z.uuid({ message: "Choose a Job Order" }) }));
    res.json(ok(await urgentOptions(db, deps.now(), input, input.workOrderId, user.permissions.has("shopfloor.machine.change.approve"))));
  });

  /** Cancel a cut queue that stops a running job, before the stopped job continues. */
  r.post("/schedule/interruptions/:id/cancel", requirePermission("planning.schedule.urgent"), async (req, res) => {
    const { id } = params(req, idParam);
    res.json(ok(await db.$transaction((tx) => cancelInterruption(tx, req.ctx, id, deps.now()), SHOPFLOOR_TX)));
  });

  /** Urgent insert: a draft with this Job Order at the front of the queue, and its impact. */
  r.post("/schedule/urgent", requirePermission("planning.schedule.urgent"), async (req, res) => {
    const user = requireUser(req);
    const input = body(req, runOptions.extend({ workOrderId: z.uuid({ message: "Choose a Job Order" }), reason: z.string().trim().min(3, "Enter the reason").max(500), cut: cutChoice.nullish() }));
    const run = await db.$transaction((tx) => createRun(tx, req.ctx, user, deps.now(), input, { workOrderId: input.workOrderId, reason: input.reason, cut: input.cut }), { timeout: 30_000 });
    res.status(201).json(ok(await runView(db, run.id)));
  });

  r.post("/schedule/runs/:id/apply", requireAnyPermission("planning.schedule.manage", "planning.schedule.urgent"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    await db.$transaction((tx) => applyRun(tx, req.ctx, user, deps.now(), id));
    res.json(ok(await runView(db, id)));
  });

  r.post("/schedule/runs/:id/discard", requireAnyPermission("planning.schedule.manage", "planning.schedule.urgent"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    await db.$transaction((tx) => discardRun(tx, req.ctx, user, deps.now(), id));
    res.json(ok({ discarded: true }));
  });

  return r;
}
