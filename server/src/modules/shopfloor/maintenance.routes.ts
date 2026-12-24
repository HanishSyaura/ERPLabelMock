import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { addDays, DAY_KEY, dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, changes, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { nextNumber } from "../../lib/numbering";
import type { Tx } from "../../lib/prisma";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { statusSchema, text } from "../masterdata/fields";
import { planHours } from "./running-hours";
import { setManualStatus, SHOPFLOOR_TX, type Actor } from "./session.service";

/**
 * Maintenance (mounted at /maintenance): plans repeated every N days per
 * machine, and work orders (preventive from a plan, or corrective). Breakdown
 * repairs stay on the breakdown record.
 * - One open work order per plan. Finishing it sets the plan's next date:
 *   finish day + interval (the real date counts, not the planned one).
 * - A plan may also be due after N running hours (running-hours.ts), counted
 *   since it was set or last finished; whichever comes first.
 * - Starting may take the machine out of production; finishing then puts it back
 *   through setManualStatus(), with the same safety confirmation.
 */
export interface ChecklistItem {
  label: string;
  done: boolean;
  note: string | null;
}
const day = z.string({ message: "Enter the date" }).regex(DAY_KEY, "Enter the date");
const title = z.string().trim().min(1, "Enter the title").max(160);
const checklist = z.array(z.string().trim().min(1, "Enter the check").max(160)).max(40);
const planShape = { title, intervalDays: z.number({ message: "Enter the interval in days" }).int().min(1, "At least 1 day").max(3650), intervalHours: z.number({ message: "Enter the running hours" }).int("Whole hours only").min(1, "At least 1 hour").max(100_000).nullable().optional(), checklist: checklist.min(1, "Add at least one check"), nextDueDate: day };
const userId = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable());

export function maintenanceRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("shopfloor.maintenance.view");
  const MANAGE = requirePermission("shopfloor.maintenance.manage");
  const PERFORM = requirePermission("shopfloor.maintenance.perform");
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });
  const machine = { select: { id: true, code: true, name: true, status: true } } as const;

  // ----- Plans ----------------------------------------------------------------
  r.get("/plans", VIEW, async (_req, res) => {
    const today = dayKey(deps.now());
    const rows = await db.maintenancePlan.findMany({ orderBy: [{ status: "asc" }, { nextDueDate: "asc" }, { id: "asc" }], include: { machine, orders: { where: { status: { in: ["OPEN", "IN_PROGRESS"] } }, select: { id: true, orderNo: true } } } });
    const hours = await planHours(db, deps.now(), rows);
    res.json(ok(rows.map(({ orders, nextDueDate, ...p }) => {
      const runHours = hours.get(p.id) ?? null;
      const hoursDue = runHours !== null && runHours >= p.intervalHours!;
      return { id: p.id, machine: p.machine, title: p.title, intervalDays: p.intervalDays, intervalHours: p.intervalHours, runHours, checklist: p.checklist, status: p.status, nextDueDate: dateColumnKey(nextDueDate), due: p.status === "ACTIVE" && (hoursDue || dateColumnKey(nextDueDate) <= today), openOrder: orders[0] ?? null };
    })));
  });
  r.post("/plans", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const input = body(req, z.object({ machineId: z.uuid({ message: "Choose the machine" }), ...planShape }));
    const id = await db.$transaction(async (tx) => {
      const m = await tx.machine.findUnique({ where: { id: input.machineId } });
      if (!m || !m.isActive) throw errors.validation([{ path: "machineId", message: "Choose an active machine" }]);
      const p = await tx.maintenancePlan.create({ data: { ...input, hoursFrom: input.intervalHours ? deps.now() : null, nextDueDate: dateColumn(input.nextDueDate), createdById: user.id, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "shopfloor", action: "MAINTENANCE_PLAN_CREATED", entityType: "maintenance_plan", entityId: p.id, recordRef: `${m.code} · ${p.title}`, next: input });
      return p.id;
    });
    res.status(201).json(ok({ id }));
  });
  r.patch("/plans/:id", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = changes(req, z.object(planShape).partial());
    await db.$transaction(async (tx) => {
      const p = await tx.maintenancePlan.findUnique({ where: { id }, include: { machine } });
      if (!p) throw errors.notFound("Maintenance plan");
      const change = diff({ ...p, nextDueDate: dateColumnKey(p.nextDueDate) } as Record<string, unknown>, input);
      if (!change.changed) return;
      const { nextDueDate, ...rest } = input;
      const hoursFrom = input.intervalHours === undefined ? {} : { hoursFrom: input.intervalHours ? (p.hoursFrom ?? deps.now()) : null };
      await tx.maintenancePlan.update({ where: { id }, data: { ...rest, ...hoursFrom, ...(nextDueDate ? { nextDueDate: dateColumn(nextDueDate) } : {}), updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "shopfloor", action: "MAINTENANCE_PLAN_UPDATED", entityType: "maintenance_plan", entityId: id, recordRef: `${p.machine.code} · ${p.title}`, previous: change.previous, next: change.next });
    });
    res.json(ok({ id }));
  });
  r.put("/plans/:id/status", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status } = body(req, statusSchema);
    await db.$transaction(async (tx) => {
      const p = await tx.maintenancePlan.findUnique({ where: { id }, include: { machine } });
      if (!p) throw errors.notFound("Maintenance plan");
      if (p.status === status) return;
      await tx.maintenancePlan.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "shopfloor", action: status === "ACTIVE" ? "MAINTENANCE_PLAN_ACTIVATED" : "MAINTENANCE_PLAN_STOPPED", entityType: "maintenance_plan", entityId: id, recordRef: `${p.machine.code} · ${p.title}`, previous: { status: p.status }, next: { status } });
    });
    res.json(ok({ id }));
  });

  // ----- Work orders ------------------------------------------------------------
  const include = { machine, plan: { select: { id: true, intervalDays: true, intervalHours: true } } } satisfies Prisma.MaintenanceOrderInclude;
  type Row = Prisma.MaintenanceOrderGetPayload<{ include: typeof include }>;
  const view = (o: Row, names: Map<string, string>) => ({
    id: o.id,
    orderNo: o.orderNo,
    kind: o.kind,
    status: o.status,
    machine: o.machine,
    plan: o.plan,
    title: o.title,
    description: o.description,
    dueDate: dateColumnKey(o.dueDate),
    overdue: (o.status === "OPEN" || o.status === "IN_PROGRESS") && dateColumnKey(o.dueDate) < dayKey(deps.now()),
    assigneeId: o.assigneeId,
    assignee: o.assigneeId ? (names.get(o.assigneeId) ?? null) : null,
    checklist: o.checklist as unknown as ChecklistItem[],
    stopsMachine: o.stopsMachine,
    startedAt: o.startedAt,
    startedBy: o.startedById ? (names.get(o.startedById) ?? null) : null,
    finishedAt: o.finishedAt,
    finishedBy: o.finishedById ? (names.get(o.finishedById) ?? null) : null,
    workDone: o.workDone,
    partsUsed: o.partsUsed,
    createdAt: o.createdAt,
  });
  const people = (rows: Row[]) => userNames(db, rows.flatMap((o) => [o.assigneeId, o.startedById, o.finishedById]));
  const detail = async (id: string) => {
    const o = await db.maintenanceOrder.findUnique({ where: { id }, include });
    if (!o) throw errors.notFound("Maintenance order");
    return view(o, await people([o]));
  };
  const lock = async (tx: Tx, id: string) => {
    await tx.$queryRaw`SELECT id FROM maintenance_orders WHERE id = ${id} FOR UPDATE`;
    const o = await tx.maintenanceOrder.findUnique({ where: { id }, include });
    if (!o) throw errors.notFound("Maintenance order");
    return o;
  };

  r.get("/people", VIEW, async (_req, res) => {
    res.json(ok(await db.user.findMany({ where: { status: "ACTIVE" }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true } })));
  });
  r.get("/orders", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), status: z.enum(["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"]).optional(), machineId: z.uuid().optional() }));
    const where: Prisma.MaintenanceOrderWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.machineId ? { machineId: f.machineId } : {}),
      ...(f.q ? { OR: [{ orderNo: { contains: f.q } }, { title: { contains: f.q } }, { machine: { code: { contains: f.q } } }] } : {}),
    };
    const [total, rows] = await Promise.all([db.maintenanceOrder.count({ where }), db.maintenanceOrder.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { orderNo: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    const names = await people(rows);
    res.json(ok(rows.map((o) => view(o, names)), pageMeta(f.page, f.pageSize, total)));
  });
  r.get("/orders/:id", VIEW, async (req, res) => res.json(ok(await detail(params(req, idParam).id))));

  /** From a plan (title, checklist and date come from it), or corrective for a machine. */
  r.post("/orders", MANAGE, async (req, res) => {
    const a = actor(req);
    const input = body(req, z.union([z.object({ planId: z.uuid(), assigneeId: userId }), z.object({ machineId: z.uuid({ message: "Choose the machine" }), title, description: text(1000), dueDate: day, checklist: checklist.default([]), assigneeId: userId })]));
    const plans = "planId" in input ? await db.maintenancePlan.findMany({ where: { id: input.planId } }) : [];
    const hoursDue = [...(await planHours(db, deps.now(), plans)).values()].some((h) => h >= plans[0]!.intervalHours!);
    const id = await db.$transaction(async (tx) => {
      if (input.assigneeId && !(await tx.user.count({ where: { id: input.assigneeId, status: "ACTIVE" } }))) throw errors.validation([{ path: "assigneeId", message: "Choose an active user" }]);
      const base = { assigneeId: input.assigneeId, createdAt: deps.now(), createdById: a.user.id };
      const items = (labels: string[]) => labels.map((label) => ({ label, done: false, note: null }));
      let data: Omit<Prisma.MaintenanceOrderUncheckedCreateInput, "orderNo">;
      if ("planId" in input) {
        await tx.$queryRaw`SELECT id FROM maintenance_plans WHERE id = ${input.planId} FOR UPDATE`;
        const p = await tx.maintenancePlan.findUnique({ where: { id: input.planId } });
        if (!p || p.status !== "ACTIVE") throw errors.rule("PLAN_NOT_ACTIVE", "This maintenance plan is stopped.");
        const open = await tx.maintenanceOrder.findFirst({ where: { planId: p.id, status: { in: ["OPEN", "IN_PROGRESS"] } } });
        if (open) throw errors.rule("PLAN_HAS_ORDER", `${open.orderNo} is still open for this plan.`);
        data = { ...base, kind: "PREVENTIVE", planId: p.id, machineId: p.machineId, title: p.title, dueDate: hoursDue && dateColumnKey(p.nextDueDate) > dayKey(deps.now()) ? dateColumn(dayKey(deps.now())) : p.nextDueDate, checklist: items(p.checklist as string[]) };
      } else {
        if (!(await tx.machine.count({ where: { id: input.machineId, isActive: true } }))) throw errors.validation([{ path: "machineId", message: "Choose an active machine" }]);
        data = { ...base, kind: "CORRECTIVE", machineId: input.machineId, title: input.title, description: input.description, dueDate: dateColumn(input.dueDate), checklist: items(input.checklist) };
      }
      const orderNo = await nextNumber(tx, "MWO", deps.now());
      const o = await tx.maintenanceOrder.create({ data: { ...data, orderNo } });
      await recordAudit(tx, a.ctx, { module: "shopfloor", action: "MAINTENANCE_ORDER_CREATED", entityType: "maintenance_order", entityId: o.id, recordRef: orderNo, next: { kind: o.kind, title: o.title, dueDate: dateColumnKey(o.dueDate) } });
      return o.id;
    });
    res.status(201).json(ok(await detail(id)));
  });

  r.post("/orders/:id/start", PERFORM, async (req, res) => {
    const a = actor(req);
    const { id } = params(req, idParam);
    const { stopsMachine } = body(req, z.object({ stopsMachine: z.boolean() }));
    await db.$transaction(async (tx) => {
      const o = await lock(tx, id);
      if (o.status !== "OPEN") throw errors.rule("ORDER_NOT_OPEN", `${o.orderNo} is already ${o.status.toLowerCase().replace("_", " ")}.`);
      if (stopsMachine) {
        const m = await tx.machine.findUniqueOrThrow({ where: { id: o.machineId } });
        if (m.status === "BREAKDOWN" || m.status === "MAINTENANCE" || m.status === "OFFLINE") throw errors.rule("MACHINE_BLOCKED", `${m.code} is already under ${m.status.toLowerCase()}. Start without taking it out of production.`);
        await setManualStatus(tx, a, o.machineId, { status: "MAINTENANCE", note: `${o.orderNo}: ${o.title}`.slice(0, 500) }, deps.now());
      }
      await tx.maintenanceOrder.update({ where: { id }, data: { status: "IN_PROGRESS", stopsMachine, startedAt: deps.now(), startedById: a.user.id } });
      await recordAudit(tx, a.ctx, { module: "shopfloor", action: "MAINTENANCE_ORDER_STARTED", entityType: "maintenance_order", entityId: id, recordRef: o.orderNo, next: { machineStopped: stopsMachine } });
    }, SHOPFLOOR_TX);
    res.json(ok(await detail(id)));
  });

  r.post("/orders/:id/finish", PERFORM, async (req, res) => {
    const a = actor(req);
    const { id } = params(req, idParam);
    const input = body(
      req,
      z.object({ checklist: z.array(z.object({ done: z.boolean(), note: text(255) })).max(40), workDone: z.string().trim().min(1, "Describe the work done").max(1000), partsUsed: text(1000), safetyConfirmed: z.boolean().default(false) }),
    );
    await db.$transaction(async (tx) => {
      const o = await lock(tx, id);
      if (o.status !== "IN_PROGRESS") throw errors.rule("ORDER_NOT_STARTED", `${o.orderNo} is not in progress.`);
      const items = (o.checklist as unknown as ChecklistItem[]).map((c, i) => ({ label: c.label, done: input.checklist[i]?.done ?? false, note: input.checklist[i]?.note ?? null }));
      const missing = items.flatMap((c, i) => (!c.done && !c.note ? [{ path: `checklist.${i}`, message: `Do "${c.label}" or say why not` }] : []));
      if (missing.length) throw errors.validation(missing);
      const now = deps.now();
      const m = await tx.machine.findUniqueOrThrow({ where: { id: o.machineId } });
      // Released by hand or broken down meanwhile: its own record decides.
      if (o.stopsMachine && m.status === "MAINTENANCE" && !(await tx.machineBreakdown.count({ where: { machineId: m.id, status: { not: "RESOLVED" } } })))
        await setManualStatus(tx, a, m.id, { status: "AVAILABLE", note: `${o.orderNo} finished`, safetyConfirmed: input.safetyConfirmed }, now);
      await tx.maintenanceOrder.update({ where: { id }, data: { status: "DONE", checklist: items, workDone: input.workDone, partsUsed: input.partsUsed, finishedAt: now, finishedById: a.user.id } });
      if (o.plan) await tx.maintenancePlan.update({ where: { id: o.plan.id }, data: { nextDueDate: dateColumn(addDays(dayKey(now), o.plan.intervalDays)), ...(o.plan.intervalHours ? { hoursFrom: now } : {}) } });
      await recordAudit(tx, a.ctx, { module: "shopfloor", action: "MAINTENANCE_ORDER_DONE", entityType: "maintenance_order", entityId: id, recordRef: o.orderNo, next: { notDone: items.filter((c) => !c.done).map((c) => c.label), partsUsed: input.partsUsed, ...(o.plan ? { nextDueDate: addDays(dayKey(now), o.plan.intervalDays) } : {}) }, remarks: input.workDone });
    }, SHOPFLOOR_TX);
    res.json(ok(await detail(id)));
  });

  r.post("/orders/:id/cancel", MANAGE, async (req, res) => {
    const a = actor(req);
    const { id } = params(req, idParam);
    const { reason } = body(req, z.object({ reason: z.string().trim().min(1, "Give the reason").max(500) }));
    await db.$transaction(async (tx) => {
      const o = await lock(tx, id);
      if (o.status !== "OPEN") throw errors.rule("ORDER_NOT_OPEN", "Only a work order that hasn't started can be cancelled.");
      await tx.maintenanceOrder.update({ where: { id }, data: { status: "CANCELLED", workDone: reason, finishedAt: deps.now(), finishedById: a.user.id } });
      await recordAudit(tx, a.ctx, { module: "shopfloor", action: "MAINTENANCE_ORDER_CANCELLED", entityType: "maintenance_order", entityId: id, recordRef: o.orderNo, previous: { status: "OPEN" }, next: { status: "CANCELLED" }, remarks: reason });
    });
    res.json(ok(await detail(id)));
  });
  return r;
}
