import { autoSchedule } from "../planning/auto-schedule.service";
import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { D, isQtyInput, q } from "../../lib/qty";
import type { DbOrTx } from "../../lib/prisma";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { BOM_CODE, codeContains, partCodeOf } from "../bom/art-no";
import { uomCode } from "../bom/uom";
import { checkUoms } from "../masterdata/references.routes";
import { statusIn } from "../planning/orders.routes";
import type { Actor } from "../planning/orders.service";
import { finishedStock } from "../sales/delivery-order.service";
import { transferLog } from "../sales/transfer-log";
import { SHOPFLOOR_TX } from "../shopfloor/session.service";
import * as receive from "./receive.service";
import { checkStock, mrsCoverage } from "./stock.service";

/** Demo WMS: material requests from the MES, stock per lot and purchase requests. */
const qty = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)");
const lotRef = z.string().trim().min(1, "Enter the lot / roll no.").max(60);
const listSchema = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25), q: z.string().trim().max(60).optional(), status: z.string().max(100).optional() });

/** What the WMS knows about one MRS: shown in the WMS and on the MRS page. */
export async function requestView(db: DbOrTx, mrsId: string) {
  const [lines, prs, log] = await Promise.all([
    mrsCoverage(db, mrsId),
    db.purchaseRequest.findMany({ where: { mrsId }, orderBy: { prNo: "asc" }, select: { id: true, prNo: true, status: true } }),
    transferLog(db, mrsId),
  ]);
  return {
    lines: lines.map((l) => ({ ...l, requested: q(l.requested), issued: q(l.issued), booked: q(l.booked), lots: l.lots.map((x) => ({ lotRef: x.lotRef, qty: q(x.qty) })), short: q(l.short), free: q(l.free), onOrder: q(l.onOrder), atIqc: q(l.atIqc), toOrder: q(l.toOrder) })),
    purchaseRequests: prs,
    log,
  };
}

const JOB = { select: { id: true, woNo: true, status: true, priority: true, pjo: { select: { id: true, pjoNo: true, requiredDate: true, bom: { select: BOM_CODE }, artworkRevision: { select: { labelDescription: true } } } } } } as const;

export function wmsRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });

  // ----- Material requests (MRS) --------------------------------------------
  r.get("/requests", requirePermission("wms.view"), async (req, res) => {
    const f = query(req, listSchema);
    const status = statusIn(f.status, ["REQUESTED", "SHORT", "WAITING", "READY", "RELEASED"] as const);
    const where: Prisma.MaterialRequisitionWhereInput = {
      wmsStatus: status ? { in: status } : { not: null },
      ...(f.q ? { OR: [{ mrsNo: { contains: f.q } }, { workOrder: { pjo: { pjoNo: { contains: f.q } } } }, { workOrder: { pjo: { bom: codeContains(f.q) } } }, { lines: { some: { materialCode: { contains: f.q } } } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      db.materialRequisition.count({ where }),
      db.materialRequisition.findMany({ where, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { lines: { orderBy: { lineNo: "asc" }, select: { materialCode: true } }, workOrder: JOB, purchaseRequests: { orderBy: { prNo: "asc" }, select: { prNo: true, status: true } } } }),
    ]);
    res.json(
      ok(
        rows.map((m) => ({
          id: m.id,
          mrsNo: m.mrsNo,
          status: m.status,
          wmsStatus: m.wmsStatus,
          pjoNo: m.workOrder.pjo.pjoNo,
          partCode: partCodeOf(m.workOrder.pjo.bom),
          requiredDate: m.workOrder.pjo.requiredDate,
          priority: m.workOrder.priority,
          materials: m.lines.map((l) => l.materialCode),
          prNos: m.purchaseRequests.filter((p) => p.status !== "CANCELLED").map((p) => p.prNo),
          createdAt: m.createdAt,
        })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });
  r.get("/requests/:id", requirePermission("wms.view"), async (req, res) => {
    const { id } = params(req, idParam);
    const m = await db.materialRequisition.findUnique({ where: { id }, include: { workOrder: JOB } });
    if (!m?.wmsStatus) throw errors.notFound("Material request");
    const pjo = m.workOrder.pjo;
    res.json(ok({ id, mrsNo: m.mrsNo, status: m.status, wmsStatus: m.wmsStatus, createdAt: m.createdAt, pjo: { id: pjo.id, pjoNo: pjo.pjoNo, requiredDate: pjo.requiredDate }, priority: m.workOrder.priority, partCode: partCodeOf(pjo.bom), labelDescription: pjo.artworkRevision.labelDescription, ...(await requestView(db, id)) }));
  });
  r.post("/requests/:id/check", requirePermission("wms.stock.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const { status } = await db.$transaction((tx) => checkStock(tx, actor(req), id, deps.now()), SHOPFLOOR_TX);
    await autoSchedule(deps, req);
    res.json(ok({ status }));
  });
  r.post("/requests/:id/purchase-request", requirePermission("wms.pr.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const pr = await db.$transaction((tx) => receive.raisePr(tx, actor(req), id, deps.now()), SHOPFLOOR_TX);
    res.status(201).json(ok({ id: pr.id, prNo: pr.prNo }));
  });

  // ----- Stock ----------------------------------------------------------------
  r.get("/stock", requirePermission("wms.view"), async (req, res) => {
    const f = query(req, listSchema);
    const status = statusIn(f.status, ["QC_HOLD", "AVAILABLE", "REJECTED"] as const);
    const where: Prisma.DemoStockLotWhereInput = {
      ...(status ? { status: { in: status } } : {}),
      onHandQty: { gt: 0 },
      ...(f.q ? { OR: [{ lotRef: { contains: f.q } }, { material: { code: { contains: f.q } } }, { material: { description: { contains: f.q } } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      db.demoStockLot.count({ where }),
      db.demoStockLot.findMany({
        where,
        orderBy: [{ material: { code: "asc" } }, { receivedAt: "asc" }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: { material: { select: { code: true, description: true } }, prLine: { select: { pr: { select: { prNo: true } } } }, bookings: { select: { qty: true, mrsLine: { select: { mrs: { select: { mrsNo: true } } } } } } },
      }),
    ]);
    res.json(
      ok(
        rows.map((x) => ({
          id: x.id,
          materialCode: x.material.code,
          materialDescription: x.material.description,
          lotRef: x.lotRef,
          uom: x.uom,
          status: x.status,
          onHand: q(x.onHandQty),
          booked: q(x.bookedQty),
          free: x.status === "AVAILABLE" ? q(D(x.onHandQty).minus(x.bookedQty)) : "0",
          bookedFor: x.bookings.map((b) => b.mrsLine.mrs.mrsNo),
          prNo: x.prLine?.pr.prNo ?? null,
          receivedAt: x.receivedAt,
        })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });
  r.post("/stock", requirePermission("wms.stock.manage"), async (req, res) => {
    const input = body(req, z.object({ materialId: z.uuid({ message: "Choose the material" }), lotRef, qty, uom: uomCode }));
    await checkUoms(db, [{ path: "uom", uom: input.uom }]);
    const lot = await db.$transaction((tx) => receive.addStock(tx, actor(req), input, deps.now()), SHOPFLOOR_TX);
    await autoSchedule(deps, req);
    res.status(201).json(ok(lot));
  });

  /** Labelled cartons kept in stock. */
  r.get("/finished-goods", requirePermission("wms.view"), async (req, res) => {
    const f = query(req, listSchema.omit({ status: true }));
    const { total, rows } = await finishedStock(db, f);
    res.json(ok(rows, pageMeta(f.page, f.pageSize, total)));
  });

  // ----- Purchase requests ------------------------------------------------------
  r.get("/purchase-requests", requirePermission("wms.view"), async (req, res) => {
    const f = query(req, listSchema);
    const status = statusIn(f.status, ["OPEN", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"] as const);
    const where: Prisma.PurchaseRequestWhereInput = {
      ...(status ? { status: { in: status } } : {}),
      ...(f.q ? { OR: [{ prNo: { contains: f.q } }, { mrs: { mrsNo: { contains: f.q } } }, { lines: { some: { material: { code: { contains: f.q } } } } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      db.purchaseRequest.count({ where }),
      db.purchaseRequest.findMany({ where, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { mrs: { select: { mrsNo: true, workOrder: JOB } }, lines: { orderBy: { lineNo: "asc" }, include: { material: { select: { code: true } } } } } }),
    ]);
    res.json(
      ok(
        rows.map((p) => ({ id: p.id, prNo: p.prNo, status: p.status, mrsNo: p.mrs.mrsNo, pjoNo: p.mrs.workOrder.pjo.pjoNo, requiredDate: p.mrs.workOrder.pjo.requiredDate, lines: p.lines.map((l) => ({ materialCode: l.material.code, qty: q(l.qty), uom: l.uom })), createdAt: p.createdAt })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });
  r.get("/purchase-requests/:id", requirePermission("wms.view"), async (req, res) => {
    const { id } = params(req, idParam);
    const p = await db.purchaseRequest.findUnique({ where: { id }, include: { mrs: { select: { id: true, mrsNo: true, workOrder: JOB } }, lines: { orderBy: { lineNo: "asc" }, include: { material: { select: { code: true, description: true, requireIqc: true } }, lots: { orderBy: { receivedAt: "asc" } } } } } });
    if (!p) throw errors.notFound("Purchase request");
    const by = await db.user.findUnique({ where: { id: p.createdById }, select: { fullName: true } });
    const pjo = p.mrs.workOrder.pjo;
    res.json(
      ok({
        id,
        prNo: p.prNo,
        status: p.status,
        cancelReason: p.cancelReason,
        createdAt: p.createdAt,
        createdBy: by?.fullName ?? null,
        mrs: { id: p.mrs.id, mrsNo: p.mrs.mrsNo },
        pjo: { id: pjo.id, pjoNo: pjo.pjoNo, requiredDate: pjo.requiredDate },
        lines: p.lines.map((l) => ({
          id: l.id,
          lineNo: l.lineNo,
          materialCode: l.material.code,
          materialDescription: l.material.description,
          requireIqc: l.material.requireIqc,
          uom: l.uom,
          qty: q(l.qty),
          received: q(l.receivedQty),
          remaining: q(D(l.qty).greaterThan(l.receivedQty) ? D(l.qty).minus(l.receivedQty) : 0),
          lots: l.lots.map((x) => ({ lotRef: x.lotRef, qty: q(x.receivedQty), status: x.status })),
        })),
        log: await transferLog(db, id),
      }),
    );
  });
  r.post("/purchase-requests/:id/receive", requirePermission("wms.stock.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ lines: z.array(z.object({ lineId: z.uuid(), qty, lotRef })).min(1, "Enter what was received").max(100) }));
    const received = await db.$transaction((tx) => receive.receivePr(tx, actor(req), id, input, deps.now()), SHOPFLOOR_TX);
    await autoSchedule(deps, req);
    res.json(ok(received));
  });
  r.post("/purchase-requests/:id/cancel", requirePermission("wms.pr.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const { reason } = body(req, z.object({ reason: z.string().trim().max(500).nullish().transform((v) => v || null) }));
    await db.$transaction((tx) => receive.cancelPr(tx, actor(req), id, reason, deps.now()), SHOPFLOOR_TX);
    res.json(ok({ status: "CANCELLED" }));
  });

  return r;
}
