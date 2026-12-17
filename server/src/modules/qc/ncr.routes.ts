import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Ncr, Prisma } from "../../generated/prisma/client";
import { DAY_KEY, dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors, type FieldIssue } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { nextNumber } from "../../lib/numbering";
import type { Tx } from "../../lib/prisma";
import { D, isQtyInput } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { dec, text } from "../masterdata/fields";
import { checkUoms } from "../masterdata/references.routes";
import { uomCode } from "../bom/uom";

/**
 * Non-conformance reports with corrective / preventive actions (mounted at
 * /qc/ncrs); a customer complaint is an NCR with source CUSTOMER.
 * OPEN -> ACTION (first action added) -> CLOSED. Closing needs the root cause,
 * at least one action, every action done, and a note how the result was
 * checked. An NCR never changes a lot, a Job Order or a disposition.
 */
const day = z.string().regex(DAY_KEY, "Enter the date");
const requiredText = (max: number, message: string) => z.string({ message }).trim().min(1, message).max(max);
const idOrNull = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable());
const fields = {
  severity: z.enum(["MINOR", "MAJOR", "CRITICAL"]),
  title: requiredText(160, "Enter a short title"),
  description: requiredText(2000, "Describe what is wrong"),
  qty: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.union([z.number(), z.string()]).refine(isQtyInput, "Enter a quantity (max 4 decimals)").nullable()),
  uom: z.preprocess((v) => (v === "" ? null : v), uomCode.nullish()),
  customerName: text(200),
  customerRef: text(120),
  containment: text(1000),
};
const createSchema = z.object({ source: z.enum(["INCOMING", "IN_PROCESS", "FINAL", "CUSTOMER", "OTHER"], { message: "Choose where it was found" }), ...fields, workOrderId: idOrNull, qcInspectionId: idOrNull, processInspectionId: idOrNull });
const updateSchema = z.object({ ...fields, rootCause: text(2000) }).partial();

export function ncrRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("qc.ncr.view");
  const MANAGE = requirePermission("qc.ncr.manage");
  const CLOSE = requirePermission("qc.ncr.close");
  const include = { workOrder: { select: { id: true, woNo: true } }, qcInspection: { select: { id: true, inspNo: true, type: true } }, processInspection: { select: { id: true, inspNo: true } }, actions: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } satisfies Prisma.NcrInclude;
  type Row = Prisma.NcrGetPayload<{ include: typeof include }>;

  const view = (n: Row, names: Map<string, string>, today: string) => ({
    id: n.id,
    ncrNo: n.ncrNo,
    source: n.source,
    status: n.status,
    severity: n.severity,
    title: n.title,
    description: n.description,
    qty: dec(n.qty),
    uom: n.uom,
    customerName: n.customerName,
    customerRef: n.customerRef,
    workOrder: n.workOrder,
    qcInspection: n.qcInspection,
    processInspection: n.processInspection,
    containment: n.containment,
    rootCause: n.rootCause,
    raisedAt: n.raisedAt,
    raisedBy: names.get(n.raisedById) ?? null,
    closedAt: n.closedAt,
    closedBy: n.closedById ? (names.get(n.closedById) ?? null) : null,
    closureNote: n.closureNote,
    actions: n.actions.map((a) => ({
      id: a.id,
      kind: a.kind,
      description: a.description,
      ownerId: a.ownerId,
      owner: names.get(a.ownerId) ?? null,
      dueDate: dateColumnKey(a.dueDate),
      overdue: !a.completedAt && dateColumnKey(a.dueDate) < today && n.status === "ACTION",
      completedAt: a.completedAt,
      completedBy: a.completedById ? (names.get(a.completedById) ?? null) : null,
      completionNote: a.completionNote,
    })),
  });
  const people = (rows: Row[]) => userNames(db, rows.flatMap((n) => [n.raisedById, n.closedById, ...n.actions.flatMap((a) => [a.ownerId, a.completedById])]));
  const detail = async (id: string) => {
    const n = await db.ncr.findUnique({ where: { id }, include });
    if (!n) throw errors.notFound("NCR");
    return view(n, await people([n]), dayKey(deps.now()));
  };
  const lock = async (tx: Tx, id: string): Promise<Ncr> => {
    await tx.$queryRaw`SELECT id FROM ncrs WHERE id = ${id} FOR UPDATE`;
    const n = await tx.ncr.findUnique({ where: { id } });
    if (!n) throw errors.notFound("NCR");
    if (n.status === "CLOSED" || n.status === "CANCELLED") throw errors.rule("NCR_CLOSED", `${n.ncrNo} is already ${n.status.toLowerCase()}.`);
    return n;
  };

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), status: z.enum(["OPEN", "ACTION", "CLOSED", "CANCELLED", "UNFINISHED"]).optional(), source: createSchema.shape.source.optional(), workOrderId: z.uuid().optional() }));
    const where: Prisma.NcrWhereInput = {
      // UNFINISHED = open or actions running (the user journey continues these).
      ...(f.status === "UNFINISHED" ? { status: { in: ["OPEN", "ACTION"] } } : f.status ? { status: f.status } : {}),
      ...(f.source ? { source: f.source } : {}),
      ...(f.workOrderId ? { workOrderId: f.workOrderId } : {}),
      ...(f.q ? { OR: [{ ncrNo: { contains: f.q } }, { title: { contains: f.q } }, { customerName: { contains: f.q } }, { workOrder: { woNo: { contains: f.q } } }] } : {}),
    };
    const [total, rows] = await Promise.all([db.ncr.count({ where }), db.ncr.findMany({ where, include, orderBy: [{ raisedAt: "desc" }, { ncrNo: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    const names = await people(rows);
    const today = dayKey(deps.now());
    res.json(ok(rows.map((n) => view(n, names, today)), pageMeta(f.page, f.pageSize, total)));
  });

  /** People an action can be given to. */
  r.get("/owners", MANAGE, async (_req, res) => {
    res.json(ok(await db.user.findMany({ where: { status: "ACTIVE" }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true } })));
  });
  r.get("/:id", VIEW, async (req, res) => res.json(ok(await detail(params(req, idParam).id))));

  r.post("/", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { qty, ...input } = body(req, createSchema);
    await checkUoms(db, [{ path: "uom", uom: input.uom }]);
    const issues: FieldIssue[] = [];
    if (input.source === "CUSTOMER" && !input.customerName) issues.push({ path: "customerName", message: "Enter the customer" });
    if (qty !== null && !input.uom) issues.push({ path: "uom", message: "Enter the unit" });
    if (issues.length) throw errors.validation(issues);
    const id = await db.$transaction(async (tx) => {
      const insp = input.qcInspectionId ? await tx.qcInspection.findUnique({ where: { id: input.qcInspectionId } }) : null;
      const ipq = input.processInspectionId ? await tx.processInspection.findUnique({ where: { id: input.processInspectionId } }) : null;
      if (input.qcInspectionId && !insp) throw errors.notFound("Inspection");
      if (input.processInspectionId && !ipq) throw errors.notFound("Inspection");
      const workOrderId = input.workOrderId ?? insp?.workOrderId ?? ipq?.workOrderId ?? null;
      if (workOrderId && !(await tx.workOrder.findUnique({ where: { id: workOrderId } }))) throw errors.validation([{ path: "workOrderId", message: "Choose a Job Order" }]);
      const ncrNo = await nextNumber(tx, "NCR", deps.now());
      const n = await tx.ncr.create({ data: { ...input, qty: qty === null ? null : D(qty), workOrderId, ncrNo, raisedAt: deps.now(), raisedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "NCR_RAISED", entityType: "ncr", entityId: n.id, recordRef: ncrNo, next: { source: input.source, severity: input.severity, title: input.title, qty, uom: input.uom } });
      return n.id;
    });
    res.status(201).json(ok(await detail(id)));
  });

  r.patch("/:id", MANAGE, async (req, res) => {
    const { id } = params(req, idParam);
    const parsed = body(req, updateSchema);
    await checkUoms(db, [{ path: "uom", uom: parsed.uom }], { allowInactive: true });
    const input = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in (req.body as object))) as typeof parsed;
    await db.$transaction(async (tx) => {
      const before = await lock(tx, id);
      const change = diff({ ...before, qty: dec(before.qty) } as Record<string, unknown>, { ...input, ...(input.qty == null ? {} : { qty: dec(D(input.qty)) }) });
      if (!change.changed) return;
      await tx.ncr.update({ where: { id }, data: input });
      await recordAudit(tx, req.ctx, { module: "qc", action: "NCR_UPDATED", entityType: "ncr", entityId: id, recordRef: before.ncrNo, previous: change.previous, next: change.next });
    });
    res.json(ok(await detail(id)));
  });

  r.post("/:id/actions", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object({ kind: z.enum(["CORRECTIVE", "PREVENTIVE"]), description: requiredText(1000, "Describe the action"), ownerId: z.uuid({ message: "Choose who does it" }), dueDate: day }));
    await db.$transaction(async (tx) => {
      const n = await lock(tx, id);
      const owner = await tx.user.findUnique({ where: { id: input.ownerId } });
      if (!owner || owner.status !== "ACTIVE") throw errors.validation([{ path: "ownerId", message: "Choose an active user" }]);
      await tx.ncrAction.create({ data: { ...input, dueDate: dateColumn(input.dueDate), ncrId: id, createdAt: deps.now(), createdById: user.id } });
      if (n.status === "OPEN") await tx.ncr.update({ where: { id }, data: { status: "ACTION" } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "NCR_ACTION_ADDED", entityType: "ncr", entityId: id, recordRef: n.ncrNo, next: { kind: input.kind, description: input.description, owner: owner.fullName, dueDate: input.dueDate } });
    });
    res.status(201).json(ok(await detail(id)));
  });

  /** The person it was given to, or someone who manages NCRs. */
  r.post("/:id/actions/:actionId/complete", VIEW, async (req, res) => {
    const user = requireUser(req);
    const { id, actionId } = params(req, z.object({ id: z.uuid(), actionId: z.uuid() }));
    const { note } = body(req, z.object({ note: requiredText(1000, "Say what was done") }));
    await db.$transaction(async (tx) => {
      const n = await lock(tx, id);
      const a = await tx.ncrAction.findFirst({ where: { id: actionId, ncrId: id } });
      if (!a) throw errors.notFound("Action");
      if (a.ownerId !== user.id && !user.permissions.has("qc.ncr.manage")) throw errors.forbidden("This action was given to someone else.");
      if (a.completedAt) throw errors.rule("ACTION_DONE", "This action is already done.");
      await tx.ncrAction.update({ where: { id: actionId }, data: { completedAt: deps.now(), completedById: user.id, completionNote: note } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "NCR_ACTION_DONE", entityType: "ncr", entityId: id, recordRef: n.ncrNo, next: { description: a.description }, remarks: note });
    });
    res.json(ok(await detail(id)));
  });

  r.post("/:id/close", CLOSE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { note } = body(req, z.object({ note: requiredText(1000, "Say how you checked that it worked") }));
    await db.$transaction(async (tx) => {
      const n = await lock(tx, id);
      const actions = await tx.ncrAction.findMany({ where: { ncrId: id } });
      if (!n.rootCause) throw errors.rule("NCR_NO_ROOT_CAUSE", "Record the root cause first.");
      if (!actions.length) throw errors.rule("NCR_NO_ACTION", "Add at least one corrective or preventive action first.");
      const open = actions.filter((a) => !a.completedAt).length;
      if (open) throw errors.rule("NCR_ACTIONS_OPEN", `${open} action${open === 1 ? " is" : "s are"} not done yet.`);
      await tx.ncr.update({ where: { id }, data: { status: "CLOSED", closedAt: deps.now(), closedById: user.id, closureNote: note } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "NCR_CLOSED", entityType: "ncr", entityId: id, recordRef: n.ncrNo, previous: { status: n.status }, next: { status: "CLOSED" }, remarks: note });
    });
    res.json(ok(await detail(id)));
  });
  r.post("/:id/cancel", CLOSE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { note } = body(req, z.object({ note: requiredText(1000, "Say why it is cancelled") }));
    await db.$transaction(async (tx) => {
      const n = await lock(tx, id);
      await tx.ncr.update({ where: { id }, data: { status: "CANCELLED", closedAt: deps.now(), closedById: user.id, closureNote: note } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "NCR_CANCELLED", entityType: "ncr", entityId: id, recordRef: n.ncrNo, previous: { status: n.status }, next: { status: "CANCELLED" }, remarks: note });
    });
    res.json(ok(await detail(id)));
  });
  return r;
}
