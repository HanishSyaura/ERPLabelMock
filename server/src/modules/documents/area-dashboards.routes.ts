import { Router } from "express";
import type { Deps } from "../../deps";
import { dateColumn, dateColumnKey, dayKey, dayRange } from "../../lib/day";
import { ok } from "../../lib/http";
import { D, q } from "../../lib/qty";
import { requireAnyPermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { BOM_CODE, partCodeOf } from "../bom/art-no";

/**
 * Dashboards of Sales, WMS and Configuration (user request 2026-12-24); MES has
 * GET /dashboard, Core GET /master-data/overview. Everything is counted at
 * request time, and only what the user may view is in the answer: a part that
 * is missing is a part they may not see. Prices are never sent.
 */
const ROWS = 8;
/** Records behind the Configuration pages, by the permission of their page. */
const CONFIG_CHANGES = [
  { permission: "system.users.view", page: "users", entities: ["user"] },
  { permission: "system.roles.view", page: "roles", entities: ["role"] },
  { permission: "system.documents.manage", page: "document-templates", entities: ["document_template", "document_setting"] },
  { permission: "qc.label.view", page: "label-templates", entities: ["label_template"] },
] as const;

export function areaDashboardRoutes(deps: Deps) {
  const r = Router();
  const { db, config } = deps;

  // ----- Sales ----------------------------------------------------------------
  r.get("/sales", requireAnyPermission("sales.quotation.view", "sales.order.view", "sales.delivery.view"), async (req, res) => {
    const can = (key: string) => requireUser(req).permissions.has(key);
    const now = deps.now();
    const quotations = async () => {
      const [draft, issued] = await Promise.all((["DRAFT", "ISSUED"] as const).map((status) => db.quotation.count({ where: { status } })));
      return { draft, issued };
    };
    const orders = async () => {
      const [draft, lines] = await Promise.all([
        db.salesOrder.count({ where: { status: "DRAFT" } }),
        // In production = sent, and its Production Job Order is not closed; without one (cancelled) it must be sent again.
        db.salesOrderLine.findMany({
          where: { salesOrder: { status: "CONFIRMED" }, OR: [{ pjoId: null }, { pjo: { status: { not: "CLOSED" } } }] },
          orderBy: [{ deliveryDate: "asc" }, { salesOrder: { soNo: "asc" } }, { lineNo: "asc" }],
          select: {
            id: true, quantity: true, uom: true, deliveryDate: true, urgent: true,
            bom: { select: BOM_CODE },
            salesOrder: { select: { id: true, soNo: true, customer: { select: { name: true } } } },
            pjo: { select: { pjoNo: true, status: true, estimatedEnd: true } },
          },
        }),
      ]);
      const today = dayKey(now);
      const rows = lines.map((l) => {
        const day = dateColumnKey(l.deliveryDate);
        const made = l.pjo && l.pjo.status !== "CANCELLED" ? l.pjo : null;
        const state = !made ? "NOT_SENT" : day < today ? "OVERDUE" : made.estimatedEnd && dayKey(made.estimatedEnd) > day ? "LATE" : "ON_TIME";
        return {
          id: l.id, orderId: l.salesOrder.id, soNo: l.salesOrder.soNo, customer: l.salesOrder.customer.name, partCode: partCodeOf(l.bom),
          quantity: q(l.quantity), uom: l.uom, deliveryDate: day, urgent: l.urgent, pjoNo: made?.pjoNo ?? null,
          estimatedEnd: made?.estimatedEnd ? dayKey(made.estimatedEnd) : null, state,
        };
      });
      const count = (state: string) => rows.filter((x) => x.state === state).length;
      return { draft, open: rows.length, overdue: count("OVERDUE"), late: count("LATE"), notSent: count("NOT_SENT"), rows: rows.slice(0, ROWS) };
    };
    const deliveries = async () => {
      const [draft, issuedToday, rows] = await Promise.all([
        db.deliveryOrder.count({ where: { status: "DRAFT" } }),
        db.deliveryOrder.count({ where: { status: "ISSUED", issuedAt: { gte: dayRange(dayKey(now)).start } } }),
        db.deliveryOrder.findMany({ where: { status: "DRAFT" }, orderBy: { createdAt: "asc" }, take: ROWS, select: { id: true, doNo: true, customerName: true, deliveryDate: true, _count: { select: { cartons: true } } } }),
      ]);
      return { draft, issuedToday, rows: rows.map(({ _count, deliveryDate, ...x }) => ({ ...x, deliveryDate: deliveryDate && dateColumnKey(deliveryDate), cartons: _count.cartons })) };
    };
    const [quo, ord, del] = await Promise.all([can("sales.quotation.view") ? quotations() : undefined, can("sales.order.view") ? orders() : undefined, can("sales.delivery.view") ? deliveries() : undefined]);
    res.json(ok({ generatedAt: now, quotations: quo, orders: ord, deliveries: del }));
  });

  // ----- WMS ------------------------------------------------------------------
  r.get("/wms", requireAnyPermission("wms.view"), async (_req, res) => {
    const now = deps.now();
    const inStock = { onHandQty: { gt: 0 } };
    const kept = { status: "ACTIVE", destination: "STOCK" } as const;
    const [byStatus, prByStatus, available, qcHold, cartons, requests, prs] = await Promise.all([
      db.materialRequisition.groupBy({ by: ["wmsStatus"], where: { wmsStatus: { not: null } }, _count: true }),
      db.purchaseRequest.groupBy({ by: ["status"], _count: true }),
      db.demoStockLot.count({ where: { ...inStock, status: "AVAILABLE" } }),
      db.demoStockLot.count({ where: { ...inStock, status: "QC_HOLD" } }),
      db.shippingLabel.count({ where: kept }),
      db.materialRequisition.findMany({
        where: { wmsStatus: { in: ["REQUESTED", "SHORT", "WAITING"] } },
        select: { id: true, mrsNo: true, wmsStatus: true, createdAt: true, workOrder: { select: { pjo: { select: { pjoNo: true, requiredDate: true, bom: { select: BOM_CODE } } } } } },
      }),
      db.purchaseRequest.findMany({
        where: { status: { in: ["OPEN", "PARTIALLY_RECEIVED"] } },
        orderBy: { createdAt: "asc" },
        take: ROWS,
        select: { id: true, prNo: true, status: true, createdAt: true, mrs: { select: { mrsNo: true } }, lines: { orderBy: { lineNo: "asc" }, select: { qty: true, receivedQty: true, uom: true, material: { select: { code: true } } } } },
      }),
    ]);
    // The order needed first comes first; without a date it comes last.
    const far = dateColumn("9999-12-31").getTime();
    const due = (m: (typeof requests)[number]) => m.workOrder.pjo.requiredDate?.getTime() ?? far;
    const count = (s: string) => byStatus.find((x) => x.wmsStatus === s)?._count ?? 0;
    const prCount = (s: string) => prByStatus.find((x) => x.status === s)?._count ?? 0;
    res.json(
      ok({
        generatedAt: now,
        requests: {
          requested: count("REQUESTED"), short: count("SHORT"), waiting: count("WAITING"), ready: count("READY"),
          rows: requests
            .sort((a, b) => due(a) - due(b) || a.createdAt.getTime() - b.createdAt.getTime())
            .slice(0, ROWS)
            .map((m) => ({ id: m.id, mrsNo: m.mrsNo, status: m.wmsStatus, pjoNo: m.workOrder.pjo.pjoNo, partCode: partCodeOf(m.workOrder.pjo.bom), requiredDate: m.workOrder.pjo.requiredDate && dateColumnKey(m.workOrder.pjo.requiredDate) })),
        },
        stock: { available, qcHold, cartons },
        purchaseRequests: {
          open: prCount("OPEN"), partlyReceived: prCount("PARTIALLY_RECEIVED"),
          rows: prs.map((p) => ({
            id: p.id, prNo: p.prNo, status: p.status, mrsNo: p.mrs.mrsNo, createdAt: p.createdAt,
            waiting: p.lines.map((l) => ({ material: l.material.code, qty: D(l.qty).minus(l.receivedQty), uom: l.uom })).filter((l) => l.qty.gt(0)).map((l) => ({ ...l, qty: q(l.qty) })),
          })),
        },
      }),
    );
  });

  // ----- Configuration --------------------------------------------------------
  r.get("/configuration", requireAnyPermission("system.users.view", "system.roles.view", "system.audit.view", "system.documents.manage", "qc.label.view"), async (req, res) => {
    const can = (key: string) => requireUser(req).permissions.has(key);
    const now = deps.now();
    const users = async () => {
      const name = { select: { id: true, username: true, fullName: true }, orderBy: { username: "asc" } } as const;
      const [active, inactive, signedIn, noRole, locked] = await Promise.all([
        db.user.count({ where: { status: "ACTIVE" } }),
        db.user.count({ where: { status: "INACTIVE" } }),
        // The same test as sessionMiddleware.
        db.session.findMany({ where: { revokedAt: null, expiresAt: { gt: now }, lastSeenAt: { gte: new Date(now.getTime() - config.SESSION_IDLE_MINUTES * 60_000) }, user: { status: "ACTIVE" } }, distinct: ["userId"], select: { userId: true } }),
        // loadUserAccess(): only active roles give permissions.
        db.user.findMany({ where: { status: "ACTIVE", roles: { none: { role: { isActive: true } } } }, ...name }),
        // auth.routes.ts ACCOUNT_LOCKED
        db.user.findMany({ where: { status: "ACTIVE", lockedUntil: { gt: now } }, ...name }),
      ]);
      return { active, inactive, signedIn: signedIn.length, noRole, locked };
    };
    const roles = async () => {
      const rows = await db.role.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, _count: { select: { users: { where: { user: { status: "ACTIVE" } } } } } } });
      return rows.map((x) => ({ id: x.id, name: x.name, users: x._count.users }));
    };
    const seen = CONFIG_CHANGES.filter((c) => can(c.permission));
    const [u, ro, failedSignIns, documents, labels, changes] = await Promise.all([
      can("system.users.view") ? users() : undefined,
      can("system.roles.view") ? roles() : undefined,
      can("system.audit.view") ? db.auditLog.count({ where: { module: "auth", result: "DENIED", occurredAt: { gte: dayRange(dayKey(now)).start } } }) : undefined,
      can("system.documents.manage") ? db.documentTemplate.count({ where: { status: "ACTIVE" } }) : undefined,
      can("qc.label.view") ? db.labelTemplate.count({ where: { status: "ACTIVE" } }) : undefined,
      // Never the old and new values: those belong to the Audit Trail. Signing in and out is not a change.
      seen.length
        ? db.auditLog.findMany({
            where: { module: { not: "auth" }, entityType: { in: seen.flatMap((c) => [...c.entities]) }, result: "SUCCESS" },
            orderBy: { id: "desc" },
            take: ROWS,
            select: { id: true, occurredAt: true, userName: true, action: true, entityType: true, recordRef: true },
          })
        : undefined,
    ]);
    res.json(
      ok({
        generatedAt: now,
        users: u,
        roles: ro,
        failedSignIns,
        templates: documents === undefined && labels === undefined ? undefined : { documents, labels },
        changes: changes?.map(({ entityType, id, ...c }) => ({ ...c, id: id.toString(), page: seen.find((s) => (s.entities as readonly string[]).includes(entityType))!.page })),
      }),
    );
  });

  return r;
}
