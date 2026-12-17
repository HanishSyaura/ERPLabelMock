import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { nextNumber } from "../../lib/numbering";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { D, q } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { checkUoms } from "../masterdata/references.routes";
import { text } from "../masterdata/fields";
import type { Prisma, QualityDeviation } from "../../generated/prisma/client";

/**
 * Deviations / customer concessions (mounted at /qc/deviations, end-user review
 * 2026-12-17): permission to make or ship something that differs from the
 * Master Card. Asked for (`qc.deviation.request`) with what differs, for which
 * Job Order / inspection / NCR, and optionally a quantity, a last day and the
 * customer's concession reference (keyed in from Sales). Decided once by
 * `qc.deviation.approve` (not by the person who asked). An OQC USE_AS_IS
 * disposition may name an approved one that is still valid (`usableDeviation`);
 * it is never required (that would be a rule the factory has not confirmed).
 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function usableDeviation(tx: DbOrTx, id: string, workOrderId: string | null, now: Date) {
  const d = await tx.qualityDeviation.findUnique({ where: { id } });
  if (!d || d.status !== "APPROVED") throw errors.validation([{ path: "deviationId", message: "Choose an approved deviation" }]);
  if (d.validUntil && dateColumnKey(d.validUntil) < dayKey(now)) throw errors.validation([{ path: "deviationId", message: `${d.devNo} expired on ${dateColumnKey(d.validUntil)}` }]);
  if (d.workOrderId && workOrderId && d.workOrderId !== workOrderId) throw errors.validation([{ path: "deviationId", message: `${d.devNo} is for another Job Order` }]);
  return d;
}

export function deviationRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requireAnyPermission("qc.ncr.view", "qc.oqc.view", "qc.deviation.request", "qc.deviation.approve");

  const view = async (rows: QualityDeviation[], me: string) => {
    const names = await userNames(db, rows.flatMap((x) => [x.requestedById, x.decidedById]));
    const wos = await db.workOrder.findMany({ where: { id: { in: rows.flatMap((x) => (x.workOrderId ? [x.workOrderId] : [])) } }, select: { id: true, woNo: true } });
    const insps = await db.qcInspection.findMany({ where: { id: { in: rows.flatMap((x) => (x.inspectionId ? [x.inspectionId] : [])) } }, select: { id: true, inspNo: true, type: true } });
    const ncrs = await db.ncr.findMany({ where: { id: { in: rows.flatMap((x) => (x.ncrId ? [x.ncrId] : [])) } }, select: { id: true, ncrNo: true } });
    return rows.map((x) => ({
      id: x.id,
      devNo: x.devNo,
      status: x.status,
      workOrder: wos.find((w) => w.id === x.workOrderId) ?? null,
      inspection: insps.find((i) => i.id === x.inspectionId) ?? null,
      ncr: ncrs.find((n) => n.id === x.ncrId) ?? null,
      description: x.description,
      customerRef: x.customerRef,
      qtyLimit: x.qtyLimit ? q(x.qtyLimit) : null,
      uom: x.uom,
      validUntil: x.validUntil ? dateColumnKey(x.validUntil) : null,
      expired: !!x.validUntil && dateColumnKey(x.validUntil) < dayKey(deps.now()),
      requestedAt: x.requestedAt,
      requestedBy: names.get(x.requestedById) ?? null,
      mine: x.requestedById === me,
      decidedAt: x.decidedAt,
      decidedBy: x.decidedById ? (names.get(x.decidedById) ?? null) : null,
      decisionNote: x.decisionNote,
    }));
  };

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), status: z.enum(["REQUESTED", "APPROVED", "REJECTED"]).optional(), workOrderId: z.uuid().optional(), usable: z.enum(["1"]).optional() }));
    const today = dateColumn(dayKey(deps.now()));
    const where: Prisma.QualityDeviationWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.usable ? { status: "APPROVED", OR: [{ validUntil: null }, { validUntil: { gte: today } }] } : {}),
      ...(f.workOrderId ? (f.usable ? { AND: [{ OR: [{ workOrderId: f.workOrderId }, { workOrderId: null }] }] } : { workOrderId: f.workOrderId }) : {}),
      ...(f.q ? { AND: [{ OR: [{ devNo: { contains: f.q } }, { description: { contains: f.q } }, { customerRef: { contains: f.q } }] }] } : {}),
    };
    const [rows, total] = await Promise.all([db.qualityDeviation.findMany({ where, orderBy: { requestedAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize }), db.qualityDeviation.count({ where })]);
    res.json(ok(await view(rows, requireUser(req).id), pageMeta(f.page, f.pageSize, total)));
  });

  r.post("/", requirePermission("qc.deviation.request"), async (req, res) => {
    const user = requireUser(req);
    const input = body(
      req,
      z.object({
        workOrderId: z.uuid().nullable().optional(),
        inspectionId: z.uuid().nullable().optional(),
        ncrId: z.uuid().nullable().optional(),
        description: z.string().trim().min(1, "Describe what differs and why it is acceptable").max(1000),
        customerRef: text(80),
        qtyLimit: z.union([z.string(), z.number()]).nullable().optional(),
        uom: text(10),
        validUntil: z.string().regex(DAY, "Enter a date").nullable().optional(),
      }),
    );
    if (input.qtyLimit != null && input.qtyLimit !== "" && !(Number(input.qtyLimit) > 0)) throw errors.validation([{ path: "qtyLimit", message: "Enter a quantity above 0" }]);
    const hasQty = input.qtyLimit != null && input.qtyLimit !== "";
    if (hasQty && !input.uom) throw errors.validation([{ path: "uom", message: "Enter the unit" }]);
    if (input.uom) await checkUoms(db, [{ path: "uom", uom: input.uom }]);
    if (input.validUntil && input.validUntil < dayKey(deps.now())) throw errors.validation([{ path: "validUntil", message: "The last day can't be in the past" }]);
    const row = await db.$transaction(async (tx: Tx) => {
      let workOrderId = input.workOrderId ?? null;
      if (input.inspectionId) {
        const i = await tx.qcInspection.findUnique({ where: { id: input.inspectionId }, select: { workOrderId: true } });
        if (!i) throw errors.validation([{ path: "inspectionId", message: "Choose an inspection" }]);
        workOrderId ??= i.workOrderId;
      }
      if (input.ncrId) {
        const n = await tx.ncr.findUnique({ where: { id: input.ncrId }, select: { workOrderId: true } });
        if (!n) throw errors.validation([{ path: "ncrId", message: "Choose an NCR" }]);
        workOrderId ??= n.workOrderId;
      }
      if (workOrderId && !(await tx.workOrder.count({ where: { id: workOrderId } }))) throw errors.validation([{ path: "workOrderId", message: "Choose a Job Order" }]);
      const now = deps.now();
      const devNo = await nextNumber(tx, "DEV", now);
      const d = await tx.qualityDeviation.create({
        data: { devNo, workOrderId, inspectionId: input.inspectionId ?? null, ncrId: input.ncrId ?? null, description: input.description, customerRef: input.customerRef, qtyLimit: hasQty ? D(input.qtyLimit!) : null, uom: hasQty ? input.uom : null, validUntil: input.validUntil ? dateColumn(input.validUntil) : null, requestedAt: now, requestedById: user.id },
      });
      await recordAudit(tx, req.ctx, { module: "qc", action: "DEVIATION_REQUESTED", entityType: "quality_deviation", entityId: d.id, recordRef: devNo, next: { workOrderId, qtyLimit: input.qtyLimit ?? null, uom: input.uom, validUntil: input.validUntil ?? null, customerRef: input.customerRef }, remarks: input.description.slice(0, 500) });
      return d;
    });
    res.status(201).json(ok({ id: row.id, devNo: row.devNo }));
  });

  r.post("/:id/decision", requirePermission("qc.deviation.approve"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object({ decision: z.enum(["APPROVED", "REJECTED"]), note: z.string().trim().min(1, "Give the reason").max(500) }));
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM quality_deviations WHERE id = ${id} FOR UPDATE`;
      const d = await tx.qualityDeviation.findUnique({ where: { id } });
      if (!d) throw errors.notFound("Deviation");
      if (d.status !== "REQUESTED") throw errors.rule("DEVIATION_DECIDED", `${d.devNo} is already ${d.status.toLowerCase()}.`);
      if (d.requestedById === user.id) throw errors.rule("OWN_DEVIATION", "Somebody else decides a deviation you asked for.");
      await tx.qualityDeviation.update({ where: { id }, data: { status: input.decision, decidedAt: deps.now(), decidedById: user.id, decisionNote: input.note } });
      await recordAudit(tx, req.ctx, { module: "qc", action: `DEVIATION_${input.decision}`, entityType: "quality_deviation", entityId: id, recordRef: d.devNo, previous: { status: d.status }, next: { status: input.decision }, remarks: input.note });
    });
    res.json(ok({ id, status: input.decision }));
  });

  r.get("/:id", VIEW, async (req, res) => {
    const d = await db.qualityDeviation.findUnique({ where: { id: params(req, idParam).id } });
    if (!d) throw errors.notFound("Deviation");
    res.json(ok((await view([d], requireUser(req).id))[0]));
  });
  return r;
}
