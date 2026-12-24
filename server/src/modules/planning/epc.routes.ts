import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { isQtyInput, maxQ, q, ZERO } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { text } from "../masterdata/fields";
import { idempotent } from "../shopfloor/session.service";
import { MAX_PER_RECEIPT, outOfEpc, peekEpcNo, receiveUnits, voidEpc, wmsCode } from "./epc.service";
import { iqcLots } from "./material.service";
import type { Actor } from "./orders.service";

/** EPC labels (mounted at /epc). They move only with material movements (/material). */
const positive = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)");
const include = { material: { select: { id: true, code: true, materialCode: true, description: true } } } satisfies Prisma.EpcTagInclude;
const view = (x: Prisma.EpcTagGetPayload<{ include: typeof include }>) => ({
  id: x.id,
  epcNo: x.epcNo,
  serialNo: x.serialNo,
  materialId: x.materialId,
  materialCode: wmsCode(x.material),
  description: x.material.description,
  qty: q(x.qty),
  remaining: q(x.remainingQty),
  uom: x.uom,
  lotRef: x.lotRef,
  supplierName: x.supplierName,
  wmsReceiptRef: x.wmsReceiptRef,
  remarks: x.remarks,
  status: x.status,
  voidReason: x.voidReason,
  createdAt: x.createdAt,
});

export function epcRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("planning.epc.view");
  const MANAGE = requirePermission("planning.epc.manage");
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });

  r.get("/", VIEW, async (req, res) => {
    const term = z.string().trim().max(60).optional();
    const f = query(
      req,
      z.object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(MAX_PER_RECEIPT).default(25),
        epcNo: term,
        material: term,
        lot: term,
        supplier: term,
        receipt: term,
        status: z.enum(["AVAILABLE", "ISSUED", "VOID"]).optional(),
      }),
    );
    const where: Prisma.EpcTagWhereInput = {
      ...(f.epcNo ? { epcNo: { contains: f.epcNo } } : {}),
      ...(f.material ? { material: { OR: [{ code: { contains: f.material } }, { materialCode: { contains: f.material } }, { description: { contains: f.material } }] } } : {}),
      ...(f.lot ? { lotRef: { contains: f.lot } } : {}),
      ...(f.supplier ? { supplierName: { contains: f.supplier } } : {}),
      ...(f.receipt ? { wmsReceiptRef: { contains: f.receipt } } : {}),
      ...(f.status ? { status: f.status } : {}),
    };
    const [total, rows] = await Promise.all([db.epcTag.count({ where }), db.epcTag.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { epcNo: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    res.json(ok(rows.map(view), pageMeta(f.page, f.pageSize, total)));
  });

  /** What New EPC shows for a product: the next number and the lots IQC knows. */
  r.get("/new/:id", MANAGE, async (req, res) => {
    const { id } = params(req, idParam);
    const m = await db.material.findUnique({ where: { id }, select: { id: true, code: true, materialCode: true, uom: true, requireIqc: true } });
    if (!m) throw errors.notFound("Product");
    res.json(ok({ nextEpcNo: await peekEpcNo(db, m), uom: m.uom, requireIqc: m.requireIqc, lots: await iqcLots(db, id) }));
  });

  /** A scanned label (the whole EPC). `mrsId`: also what of it is out on that requisition. */
  r.get("/scan/:code", requireAnyPermission("planning.epc.view", "planning.mrs.issue", "shopfloor.material.issue", "planning.mrs.additional", "shopfloor.mrs.return", "shopfloor.mrs.reject", "shopfloor.scrap.record"), async (req, res) => {
    const { code } = params(req, z.object({ code: z.string().trim().min(1).max(60) }));
    const { mrsId } = query(req, z.object({ mrsId: z.uuid().optional() }));
    const x = await db.epcTag.findUnique({ where: { epcNo: code }, include });
    if (!x) throw errors.notFound(`EPC "${code}"`);
    // Per line of the requisition: how much of this unit can still come back from it.
    const lines = mrsId ? await db.mrsLine.findMany({ where: { mrsId, materialId: x.materialId }, select: { id: true } }) : [];
    const out = await Promise.all(lines.map(async (l) => ({ lineId: l.id, qty: q(maxQ(await outOfEpc(db, x.id, l.id), ZERO)) })));
    res.json(ok({ ...view(x), out }));
  });

  r.get("/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const x = await db.epcTag.findUnique({ where: { id }, include: { ...include, transactions: { orderBy: { id: "desc" }, include: { mrs: { select: { id: true, mrsNo: true, workOrder: { select: { id: true, woNo: true } } } } } } } });
    if (!x) throw errors.notFound("EPC");
    const names = await userNames(db, [x.createdById, x.voidedById, ...x.transactions.map((t) => t.createdById)]);
    const by = (userId: string | null) => (userId ? (names.get(userId) ?? null) : null);
    res.json(
      ok({
        ...view(x),
        createdBy: by(x.createdById),
        voidedAt: x.voidedAt,
        voidedBy: by(x.voidedById),
        movements: x.transactions.map((t) => ({ id: t.id.toString(), txnNo: t.txnNo, type: t.type, qty: q(t.qty), uom: t.uom, mrsId: t.mrs.id, mrsNo: t.mrs.mrsNo, workOrder: t.mrs.workOrder, by: by(t.createdById), at: t.createdAt })),
      }),
    );
  });

  r.post("/", MANAGE, async (req, res) => {
    const a = actor(req);
    const { clientTxnId, ...input } = body(
      req,
      z.object({
        materialId: z.uuid({ message: "Choose the product" }),
        qty: positive,
        count: z.number({ message: "Enter the number of units" }).int("Enter a whole number").min(1, "At least 1 unit").max(MAX_PER_RECEIPT, `At most ${MAX_PER_RECEIPT} units at once`),
        lotRef: text(60),
        supplierName: text(120),
        wmsReceiptRef: text(60),
        remarks: text(500),
        clientTxnId: z.string().trim().min(8, "Missing transaction id").max(64),
      }),
    );
    const result = await idempotent(db, a, clientTxnId, "EPC_CREATED", (tx) => receiveUnits(tx, a, input, deps.now()));
    // Read again for the answer: a repeated request shows the units as they are now.
    const units = await db.epcTag.findMany({ where: { id: { in: result.units.map((u) => u.id) } }, include, orderBy: { serialNo: "asc" } });
    res.status(result.replayed ? 200 : 201).json(ok({ ...result, units: units.map(view) }));
  });

  r.post("/:id/void", MANAGE, async (req, res) => {
    const { id } = params(req, idParam);
    const { reason } = body(req, z.object({ reason: z.string().trim().min(1, "Say why").max(500) }));
    await db.$transaction((tx) => voidEpc(tx, actor(req), id, reason, deps.now()));
    res.json(ok({ status: "VOID" }));
  });

  return r;
}
