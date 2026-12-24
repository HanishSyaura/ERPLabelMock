import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { addDays, dateColumn, dateColumnKey, DAY_KEY, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, idParam, ok, params, query } from "../../lib/http";
import type { DbOrTx } from "../../lib/prisma";
import { q } from "../../lib/qty";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { uomCode } from "../bom/uom";
import { checkUoms } from "../masterdata/references.routes";
import { breakProblems, breakSpan, capacityByDay, HM, overlappingShifts, shiftMinutes, stoppedBreakMinutes, workWindows, type BreakDef, type CalendarException, type ShiftDef } from "./calendar.rules";

/**
 * Planning capacity masters: machine speeds per process, plant shifts and the
 * plant calendar (closed / extra working days). Scheduling reads them.
 */
const VIEW_KEY = "planning.master.view";
const MANAGE_KEY = "planning.master.manage";

const weekdays = z.array(z.number().int().min(1).max(7)).min(1, "Choose at least one day").max(7).transform((v) => [...new Set(v)].sort());
const shiftSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "Enter the code")
    .max(30)
    .regex(/^[A-Za-z0-9._\-/]+$/, "Letters, numbers and . _ - / only")
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(1, "Enter the name").max(80),
  startTime: z.string().regex(HM, "Use HH:MM (24-hour)"),
  endTime: z.string().regex(HM, "Use HH:MM (24-hour)"),
  breaks: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Enter the break name").max(40),
        start: z.string().regex(HM, "Use HH:MM (24-hour)"),
        end: z.string().regex(HM, "Use HH:MM (24-hour)"),
        machineRuns: z.boolean().default(false),
      }),
    )
    .max(10)
    .default([]),
  weekdays,
});

/** What isn't sent stays as it is: a default here would clear the breaks. */
const shiftUpdate = shiftSchema.omit({ code: true }).extend({ breaks: shiftSchema.shape.breaks.removeDefault() }).partial();

const rateSchema = z.object({
  processId: z.uuid(),
  rate: z.union([z.number(), z.string()]).transform((v) => Number(v)).pipe(z.number().positive("Enter a speed above 0").max(1e9)),
  rateUom: uomCode,
  ratePer: z.enum(["MINUTE", "HOUR"]),
  setupMinutes: z.number().int().min(0).max(1440).default(0),
  efficiencyPct: z.number().int().min(1, "1–100 %").max(100, "1–100 %").default(100),
});

export const toShiftDef = (s: { id: string; code: string; startTime: string; endTime: string; breaks: unknown; weekdays: unknown }): ShiftDef => ({
  id: s.id,
  code: s.code,
  startTime: s.startTime,
  endTime: s.endTime,
  breaks: Array.isArray(s.breaks) ? (s.breaks as BreakDef[]) : [],
  weekdays: Array.isArray(s.weekdays) ? (s.weekdays as number[]) : [],
});

/** Active shifts and calendar exceptions covering fromKey..toKey (plus the day before, for night shifts). */
export async function loadCalendar(db: DbOrTx, fromKey: string, toKey: string) {
  const [shifts, days] = await Promise.all([
    db.shift.findMany({ where: { status: "ACTIVE" }, orderBy: { startTime: "asc" } }),
    db.plantCalendarDay.findMany({ where: { day: { gte: dateColumn(addDays(fromKey, -1)), lte: dateColumn(toKey) } } }),
  ]);
  const exceptions: CalendarException[] = days.map((d) => ({ day: dateColumnKey(d.day), kind: d.kind, shiftIds: Array.isArray(d.shiftIds) ? (d.shiftIds as string[]) : [] }));
  return { shifts: shifts.map(toShiftDef), exceptions };
}

export function capacityRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission(VIEW_KEY);
  const MANAGE = requirePermission(MANAGE_KEY);

  // ----- Machine speeds ---------------------------------------------------
  r.get("/machines/:id/rates", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const machine = await db.machine.findUnique({
      where: { id },
      include: { category: { include: { processes: { include: { process: true } } } }, processRates: true },
    });
    if (!machine) throw errors.notFound("Machine");
    const rates = new Map(machine.processRates.map((x) => [x.processId, x]));
    res.json(
      ok({
        machine: { id: machine.id, code: machine.code, name: machine.name, category: { id: machine.category.id, code: machine.category.code, name: machine.category.name } },
        processes: machine.category.processes
          .map((cp) => cp.process)
          .sort((a, b) => a.sequence - b.sequence || a.code.localeCompare(b.code))
          .map((p) => {
            const x = rates.get(p.id);
            return {
              process: { id: p.id, code: p.code, name: p.name, status: p.status },
              rate: x ? { rate: q(x.rate), rateUom: x.rateUom, ratePer: x.ratePer, setupMinutes: x.setupMinutes, efficiencyPct: x.efficiencyPct, updatedAt: x.updatedAt } : null,
            };
          }),
      }),
    );
  });

  /** Replaces the machine's speeds (processes left out have no speed). */
  r.put("/machines/:id/rates", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { rates } = body(req, z.object({ rates: z.array(rateSchema).max(50) }));
    await checkUoms(db, rates.map((x, i) => ({ path: `rates.${i}.rateUom`, uom: x.rateUom })), { allowInactive: true });
    await db.$transaction(async (tx) => {
      const machine = await tx.machine.findUnique({ where: { id }, include: { category: { include: { processes: true } }, processRates: true } });
      if (!machine) throw errors.notFound("Machine");
      const allowed = new Set(machine.category.processes.map((p) => p.processId));
      const seen = new Set<string>();
      rates.forEach((x, i) => {
        if (!allowed.has(x.processId)) throw errors.validation([{ path: `rates.${i}.processId`, message: `${machine.category.name} machines don't do this process` }]);
        if (seen.has(x.processId)) throw errors.validation([{ path: `rates.${i}.processId`, message: "Each process once" }]);
        seen.add(x.processId);
      });
      const fmt = (x: { processId: string; rate: unknown; rateUom: string; ratePer: string; setupMinutes: number; efficiencyPct: number }) =>
        `${x.processId}|${Number(x.rate)}|${x.rateUom}|${x.ratePer}|${x.setupMinutes}|${x.efficiencyPct}`;
      const before = machine.processRates.map(fmt).sort();
      const after = rates.map(fmt).sort();
      if (before.join() === after.join()) return;
      await tx.machineProcessRate.deleteMany({ where: { machineId: id } });
      await tx.machineProcessRate.createMany({ data: rates.map((x) => ({ ...x, machineId: id, updatedById: user.id })) });
      await recordAudit(tx, req.ctx, {
        module: "planning",
        action: "MACHINE_RATES_CHANGED",
        entityType: "machine",
        entityId: id,
        recordRef: machine.code,
        previous: { rates: machine.processRates.map((x) => ({ processId: x.processId, rate: q(x.rate), rateUom: x.rateUom, ratePer: x.ratePer, setupMinutes: x.setupMinutes, efficiencyPct: x.efficiencyPct })) },
        next: { rates },
      });
    });
    res.json(ok({ saved: true }));
  });

  // ----- Shifts -------------------------------------------------------------
  r.get("/shifts", VIEW, async (_req, res) => {
    const rows = await db.shift.findMany({ orderBy: [{ status: "asc" }, { startTime: "asc" }] });
    res.json(
      ok(
        rows.map((s) => {
          const def = toShiftDef(s);
          // Breaks in clock order inside the shift.
          const breaks = [...def.breaks].sort((a, b) => breakSpan(s.startTime, a).from - breakSpan(s.startTime, b).from);
          const gross = shiftMinutes(s.startTime, s.endTime);
          return { ...s, weekdays: def.weekdays, breaks, grossMinutes: gross, breakMinutes: stoppedBreakMinutes(def), netMinutes: Math.max(0, gross - stoppedBreakMinutes(def)) };
        }),
      ),
    );
  });

  type ShiftInput = z.infer<typeof shiftSchema>;
  /** Length, break and no overlap with the other active shifts. */
  async function checkShift(tx: DbOrTx, input: ShiftInput, selfId: string | null) {
    const gross = shiftMinutes(input.startTime, input.endTime);
    if (gross === 0) throw errors.validation([{ path: "endTime", message: "The end can't be the same as the start" }]);
    const bad = breakProblems(input);
    if (bad.length) throw errors.validation(bad.map(([i, message]) => ({ path: `breaks.${i}.start`, message })));
    if (stoppedBreakMinutes(input) >= gross) throw errors.validation([{ path: "breaks", message: "Breaks can't take the whole shift" }]);
    const others = (await tx.shift.findMany({ where: { status: "ACTIVE", ...(selfId ? { id: { not: selfId } } : {}) } })).map(toShiftDef);
    const clash = overlappingShifts([...others, { ...input, id: selfId ?? "new" }]);
    if (clash) throw errors.validation([{ path: "startTime", message: `Overlaps shift ${clash[0] === input.code ? clash[1] : clash[0]} on the same day` }]);
  }

  /** Breaks of an inactive shift still have to fit it. */
  async function checkBreaksOnly(input: Pick<ShiftDef, "startTime" | "endTime" | "breaks">) {
    const bad = breakProblems(input);
    if (bad.length) throw errors.validation(bad.map(([i, message]) => ({ path: `breaks.${i}.start`, message })));
  }

  r.post("/shifts", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const input = body(req, shiftSchema);
    const row = await db.$transaction(async (tx) => {
      if (await tx.shift.findUnique({ where: { code: input.code } })) throw errors.validation([{ path: "code", message: "This shift code already exists" }]);
      await checkShift(tx, input, null);
      const s = await tx.shift.create({ data: { ...input, createdById: user.id, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "planning", action: "SHIFT_CREATED", entityType: "shift", entityId: s.id, recordRef: s.code, next: input });
      return s;
    });
    res.status(201).json(ok(row));
  });

  r.patch("/shifts/:id", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = body(req, shiftUpdate);
    const row = await db.$transaction(async (tx) => {
      const before = await tx.shift.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Shift");
      const change = diff({ ...before, weekdays: toShiftDef(before).weekdays } as Record<string, unknown>, input);
      if (!change.changed) return before;
      const merged = { ...toShiftDef(before), ...input };
      if (input.startTime || input.endTime || input.breaks) await checkBreaksOnly(merged);
      if (before.status === "ACTIVE") await checkShift(tx, { ...merged, name: before.name }, id);
      const s = await tx.shift.update({ where: { id }, data: { ...input, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "planning", action: "SHIFT_UPDATED", entityType: "shift", entityId: id, recordRef: s.code, previous: change.previous, next: change.next });
      return s;
    });
    res.json(ok(row));
  });

  r.put("/shifts/:id/status", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status } = body(req, z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) }));
    const row = await db.$transaction(async (tx) => {
      const before = await tx.shift.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Shift");
      if (before.status === status) return before;
      if (status === "ACTIVE") await checkShift(tx, { ...toShiftDef(before), name: before.name }, id);
      const s = await tx.shift.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, {
        module: "planning", action: status === "ACTIVE" ? "SHIFT_ACTIVATED" : "SHIFT_DEACTIVATED", entityType: "shift", entityId: id, recordRef: s.code,
        previous: { status: before.status }, next: { status },
      });
      return s;
    });
    res.json(ok(row));
  });

  // ----- Plant calendar -----------------------------------------------------
  const rangeSchema = z
    .object({ from: z.string().regex(DAY_KEY, "YYYY-MM-DD"), to: z.string().regex(DAY_KEY, "YYYY-MM-DD") })
    .refine((v) => v.from <= v.to, { path: ["to"], message: "The end is before the start" })
    .refine((v) => v.to <= addDays(v.from, 92), { path: ["to"], message: "At most 93 days" });

  r.get("/calendar/days", VIEW, async (req, res) => {
    const { from, to } = query(req, rangeSchema);
    const rows = await db.plantCalendarDay.findMany({ where: { day: { gte: dateColumn(from), lte: dateColumn(to) } }, orderBy: { day: "asc" } });
    res.json(ok(rows.map((d) => ({ ...d, day: dateColumnKey(d.day), shiftIds: Array.isArray(d.shiftIds) ? d.shiftIds : [] }))));
  });

  const dayParam = z.object({ day: z.string().regex(DAY_KEY, "YYYY-MM-DD") });
  r.put("/calendar/days/:day", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { day } = params(req, dayParam);
    const input = body(
      req,
      z.object({
        kind: z.enum(["CLOSED", "WORKING"]),
        shiftIds: z.array(z.uuid()).max(10).default([]),
        note: z.string().trim().max(255).optional().nullable().transform((v) => (v ? v : null)),
      }),
    );
    const row = await db.$transaction(async (tx) => {
      if (input.kind === "WORKING") {
        if (!input.shiftIds.length) throw errors.validation([{ path: "shiftIds", message: "Choose the shifts that work that day" }]);
        const found = await tx.shift.count({ where: { id: { in: input.shiftIds }, status: "ACTIVE" } });
        if (found !== new Set(input.shiftIds).size) throw errors.validation([{ path: "shiftIds", message: "Choose active shifts only" }]);
      }
      const shiftIds = input.kind === "WORKING" ? [...new Set(input.shiftIds)] : [];
      const before = await tx.plantCalendarDay.findUnique({ where: { day: dateColumn(day) } });
      const data = { kind: input.kind, shiftIds, note: input.note, updatedById: user.id };
      const d = before ? await tx.plantCalendarDay.update({ where: { id: before.id }, data }) : await tx.plantCalendarDay.create({ data: { ...data, day: dateColumn(day), createdById: user.id } });
      await recordAudit(tx, req.ctx, {
        module: "planning", action: "CALENDAR_DAY_SET", entityType: "plant_calendar_day", entityId: d.id, recordRef: day,
        previous: before ? { kind: before.kind, shiftIds: before.shiftIds, note: before.note } : undefined,
        next: { kind: input.kind, shiftIds, note: input.note },
      });
      return { ...d, day, shiftIds };
    });
    res.json(ok(row));
  });

  /** Back to the normal weekly pattern for that day. */
  r.delete("/calendar/days/:day", MANAGE, async (req, res) => {
    const { day } = params(req, dayParam);
    await db.$transaction(async (tx) => {
      const before = await tx.plantCalendarDay.findUnique({ where: { day: dateColumn(day) } });
      if (!before) throw errors.notFound("Calendar exception");
      await tx.plantCalendarDay.delete({ where: { id: before.id } });
      await recordAudit(tx, req.ctx, {
        module: "planning", action: "CALENDAR_DAY_CLEARED", entityType: "plant_calendar_day", entityId: before.id, recordRef: day,
        previous: { kind: before.kind, shiftIds: before.shiftIds, note: before.note },
      });
    });
    res.json(ok({ cleared: true }));
  });

  /** Working windows and net minutes per day (what scheduling will use). */
  r.get("/calendar/capacity", VIEW, async (req, res) => {
    const { from, to } = query(req, rangeSchema);
    const cal = await loadCalendar(db, from, to);
    const windows = workWindows(from, to, cal.shifts, cal.exceptions);
    const perDay = capacityByDay(windows);
    const exceptions = new Map(cal.exceptions.map((e) => [e.day, e]));
    const days = [];
    for (let key = from; key <= to; key = addDays(key, 1)) {
      days.push({
        day: key,
        exception: exceptions.get(key)?.kind ?? null,
        netMinutes: Math.round(perDay.get(key) ?? 0),
        windows: windows.filter((w) => w.day === key).map((w) => ({ shiftCode: w.shiftCode, start: w.start, end: w.end, netMinutes: Math.round(w.netMinutes) })),
      });
    }
    res.json(ok({ today: dayKey(deps.now()), days }));
  });

  return r;
}
