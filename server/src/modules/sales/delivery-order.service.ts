import type { Prisma, ShippingLabel } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { Db, Tx } from "../../lib/prisma";
import { D, q, ZERO } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import { BOM_CODE, codeContains, partCodeOf } from "../bom/art-no";
import type { Actor } from "../planning/orders.service";
import { logTransfer, transferLog } from "./transfer-log";

/**
 * Where a labelled carton goes (user request 2026-12-24): kept in stock at the
 * demo WMS, or delivered directly on a draft delivery order of the demo Sales.
 * Finished goods in stock are the ACTIVE labels with destination STOCK; no
 * second quantity is kept. Call the writing functions in SHOPFLOOR_TX.
 */
export type Destination = "STOCK" | "DELIVERY";
export interface Lot {
  id: string;
  inspNo: string;
  uom: string;
  partCode: string;
  pjo: { id: string; pjoNo: string; customerPoRef: string | null; requiredDate: Date | null };
  /** For an order without a sales order. */
  customerName: string | null;
}
type Carton = Pick<ShippingLabel, "id" | "labelNo" | "qty" | "uom">;

const audit = (tx: Tx, a: Actor, x: { id: string; doNo: string }, action: string, extra: { previous?: unknown; next?: unknown; remarks?: string | null } = {}) =>
  recordAudit(tx, a.ctx, { module: "sales", action, entityType: "delivery_order", entityId: x.id, recordRef: x.doNo, ...extra });
const cartonText = (n: number) => `${n} carton${n === 1 ? "" : "s"}`;
const contents = (cartons: Carton[], uom: string) => `${cartonText(cartons.length)}, ${q(cartons.reduce((s, c) => s.plus(c.qty), ZERO))} ${uom}`;

async function lockDelivery(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM delivery_orders WHERE id = ${id} FOR UPDATE`;
  const x = await tx.deliveryOrder.findUnique({ where: { id } });
  if (!x) throw errors.notFound("Delivery order");
  return x;
}
async function lockDraft(tx: Tx, id: string) {
  const x = await lockDelivery(tx, id);
  if (x.status !== "DRAFT") throw errors.rule("DELIVERY_NOT_DRAFT", `${x.doNo} is already ${x.status.toLowerCase()}.`);
  return x;
}

/** The open draft of the sales order (or of the order without one); a new one when there is none. */
async function draftFor(tx: Tx, a: Actor, lot: Lot, now: Date) {
  // One label run at a time per Production Job Order, then per sales order, so two runs never make two drafts.
  await tx.$queryRaw`SELECT id FROM production_job_orders WHERE id = ${lot.pjo.id} FOR UPDATE`;
  const line = await tx.salesOrderLine.findUnique({ where: { pjoId: lot.pjo.id }, include: { salesOrder: { include: { customer: true } } } });
  const so = line?.salesOrder;
  if (so) await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${so.id} FOR UPDATE`;
  const key = so ? { salesOrderId: so.id } : { pjoId: lot.pjo.id };
  const open = await tx.deliveryOrder.findFirst({ where: { ...key, status: "DRAFT" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (open) {
    const x = await lockDelivery(tx, open.id);
    if (x.status === "DRAFT") return x;
  }
  const c = so?.customer;
  const x = await tx.deliveryOrder.create({
    data: {
      ...key,
      doNo: await nextNumber(tx, "DO", now),
      customerName: c?.name ?? lot.customerName,
      customerPoNo: so ? so.customerPoNo : lot.pjo.customerPoRef,
      deliveryDate: line?.deliveryDate ?? lot.pjo.requiredDate,
      address: c?.address ?? null,
      attn: c?.contactName ?? null,
      tel: c?.phone ?? null,
      createdAt: now,
      createdById: a.user.id,
      updatedById: a.user.id,
    },
  });
  await audit(tx, a, x, "DELIVERY_DRAFTED", { next: { salesOrder: so?.soNo ?? null, pjoNo: lot.pjo.pjoNo } });
  if (so) await logTransfer(tx, a, { from: "MES", to: "SALES", message: "Draft delivery order made", source: { type: "sales_order", id: so.id, ref: so.soNo }, target: { type: "delivery_order", id: x.id, ref: x.doNo }, detail: `${lot.pjo.pjoNo}, ${lot.inspNo}` }, now);
  return x;
}

/** Sends new cartons where the user chose. Returns the delivery order they are on, or null for stock. */
export async function sendCartons(tx: Tx, a: Actor, destination: Destination, lot: Lot, cartons: Carton[], now: Date) {
  const source = { type: "qc_inspection", id: lot.id, ref: lot.inspNo };
  const detail = `${lot.partCode}: ${contents(cartons, lot.uom)}`;
  if (destination === "STOCK") {
    await logTransfer(tx, a, { from: "MES", to: "WMS", message: "Finished goods to stock", source, detail }, now);
    return null;
  }
  const x = await draftFor(tx, a, lot, now);
  await tx.shippingLabel.updateMany({ where: { id: { in: cartons.map((c) => c.id) } }, data: { deliveryOrderId: x.id } });
  await logTransfer(tx, a, { from: "MES", to: "SALES", message: "Cartons for direct delivery", source, target: { type: "delivery_order", id: x.id, ref: x.doNo }, detail }, now);
  return { id: x.id, doNo: x.doNo };
}

/** A label is made void: its carton leaves the stock or the draft delivery order. Refused once that is issued. */
export async function takeBack(tx: Tx, a: Actor, label: Carton & Pick<ShippingLabel, "destination" | "deliveryOrderId">, lot: { id: string; inspNo: string }, now: Date) {
  if (!label.destination) return;
  const source = { type: "qc_inspection", id: lot.id, ref: lot.inspNo };
  const detail = `${label.labelNo}, ${q(label.qty)} ${label.uom}`;
  if (!label.deliveryOrderId) return void (await logTransfer(tx, a, { from: "MES", to: "WMS", message: "Label void: carton out of stock", source, detail }, now));
  const x = await lockDelivery(tx, label.deliveryOrderId);
  if (x.status !== "DRAFT") throw errors.rule("CARTON_DELIVERED", `${label.labelNo} is on ${x.doNo}, which is already issued.`);
  await tx.shippingLabel.update({ where: { id: label.id }, data: { deliveryOrderId: null } });
  await logTransfer(tx, a, { from: "MES", to: "SALES", message: "Label void: carton off the delivery order", source, target: { type: "delivery_order", id: x.id, ref: x.doNo }, detail }, now);
}

export interface DeliveryInput {
  deliveryDate: Date | null;
  address: string | null;
  attn: string | null;
  tel: string | null;
  remarks: string | null;
}
export async function updateDelivery(tx: Tx, a: Actor, id: string, input: Partial<DeliveryInput>) {
  const x = await lockDraft(tx, id);
  await tx.deliveryOrder.update({ where: { id }, data: { ...input, updatedById: a.user.id } });
  await audit(tx, a, x, "DELIVERY_UPDATED", { previous: { deliveryDate: x.deliveryDate, address: x.address, attn: x.attn, tel: x.tel, remarks: x.remarks }, next: input });
}

export async function issueDelivery(tx: Tx, a: Actor, id: string, now: Date) {
  const x = await lockDraft(tx, id);
  const cartons = await tx.shippingLabel.count({ where: { deliveryOrderId: id, status: "ACTIVE" } });
  if (!cartons) throw errors.rule("DELIVERY_EMPTY", `${x.doNo} has no cartons. Cancel it, or label cartons for direct delivery first.`);
  await tx.deliveryOrder.update({ where: { id }, data: { status: "ISSUED", issuedAt: now, issuedById: a.user.id, updatedById: a.user.id } });
  await audit(tx, a, x, "DELIVERY_ISSUED", { previous: { status: "DRAFT" }, next: { status: "ISSUED", cartons } });
}

/** The cartons exist and are labelled, so they are kept in stock. */
export async function cancelDelivery(tx: Tx, a: Actor, id: string, reason: string | null, now: Date) {
  const x = await lockDraft(tx, id);
  if (!reason) throw errors.validation([{ path: "reason", message: "Give the reason for cancelling" }]);
  const { count } = await tx.shippingLabel.updateMany({ where: { deliveryOrderId: id, status: "ACTIVE" }, data: { destination: "STOCK", deliveryOrderId: null } });
  await tx.deliveryOrder.update({ where: { id }, data: { status: "CANCELLED", cancelReason: reason, updatedById: a.user.id } });
  await audit(tx, a, x, "DELIVERY_CANCELLED", { previous: { status: "DRAFT" }, next: { status: "CANCELLED", cartonsToStock: count }, remarks: reason });
  if (count) await logTransfer(tx, a, { from: "SALES", to: "WMS", message: "Delivery cancelled: cartons to stock", source: { type: "delivery_order", id, ref: x.doNo }, detail: cartonText(count) }, now);
  return { cartonsToStock: count };
}

// ----- read ---------------------------------------------------------------

const LOT = { select: { id: true, inspNo: true, workOrder: { select: { pjo: { select: { id: true, pjoNo: true, orderQty: true, uom: true, bom: { select: BOM_CODE }, artworkRevision: { select: { labelDescription: true } } } } } } } } satisfies Prisma.QcInspectionDefaultArgs;
const REFS = { salesOrder: { select: { id: true, soNo: true } }, pjo: { select: { id: true, pjoNo: true } } } as const;

export async function listDeliveries(db: Db, f: { page: number; pageSize: number; q?: string; status?: Prisma.DeliveryOrderWhereInput["status"] }) {
  const where: Prisma.DeliveryOrderWhereInput = {
    ...(f.status ? { status: f.status } : {}),
    ...(f.q ? { OR: [{ doNo: { contains: f.q } }, { customerName: { contains: f.q } }, { customerPoNo: { contains: f.q } }, { salesOrder: { soNo: { contains: f.q } } }, { cartons: { some: { inspection: { workOrder: { pjo: { OR: [{ pjoNo: { contains: f.q } }, { bom: codeContains(f.q) }] } } } } } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    db.deliveryOrder.count({ where }),
    db.deliveryOrder.findMany({ where, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { ...REFS, cartons: { select: { inspection: LOT } } } }),
  ]);
  return {
    total,
    rows: rows.map(({ cartons, ...x }) => ({
      id: x.id, doNo: x.doNo, status: x.status, customerName: x.customerName, customerPoNo: x.customerPoNo, deliveryDate: x.deliveryDate, soNo: x.salesOrder?.soNo ?? null,
      partCodes: [...new Set(cartons.map((c) => partCodeOf(c.inspection.workOrder!.pjo.bom)))],
      cartons: cartons.length,
      createdAt: x.createdAt,
    })),
  };
}

export async function deliveryView(db: Db, id: string) {
  const x = await db.deliveryOrder.findUnique({ where: { id }, include: { ...REFS, cartons: { orderBy: { labelNo: "asc" }, select: { labelNo: true, qty: true, uom: true, inspection: LOT } } } });
  if (!x) throw errors.notFound("Delivery order");
  const users = await db.user.findMany({ where: { id: { in: [x.createdById, ...(x.issuedById ? [x.issuedById] : [])] } }, select: { id: true, fullName: true } });
  const name = (u: string | null) => users.find((y) => y.id === u)?.fullName ?? null;
  // One line per OQC lot, so units and labels are never added together.
  const lots = new Map<string, (typeof x.cartons)[number][]>();
  for (const c of x.cartons) lots.set(c.inspection.id, [...(lots.get(c.inspection.id) ?? []), c]);
  const { cartons: _c, createdById, issuedById, updatedById: _u, ...head } = x;
  return {
    ...head,
    createdBy: name(createdById),
    issuedBy: name(issuedById),
    lines: [...lots.values()].map((cs) => {
      const { workOrder, ...lot } = cs[0]!.inspection;
      const pjo = workOrder!.pjo;
      return { lot, pjo: { id: pjo.id, pjoNo: pjo.pjoNo }, partCode: partCodeOf(pjo.bom), labelDescription: pjo.artworkRevision.labelDescription, ordered: q(pjo.orderQty), orderedUom: pjo.uom, qty: q(cs.reduce((s, c) => s.plus(D(c.qty)), ZERO)), uom: cs[0]!.uom, cartons: cs.map((c) => ({ labelNo: c.labelNo, qty: q(c.qty) })) };
    }),
    log: await transferLog(db, id),
  };
}

/** Finished goods in the demo WMS: labelled cartons kept in stock, per OQC lot. */
export async function finishedStock(db: Db, f: { page: number; pageSize: number; q?: string }) {
  const kept = { status: "ACTIVE", destination: "STOCK" } satisfies Prisma.ShippingLabelWhereInput;
  const where: Prisma.QcInspectionWhereInput = {
    labels: { some: kept },
    ...(f.q ? { OR: [{ inspNo: { contains: f.q } }, { workOrder: { pjo: { OR: [{ pjoNo: { contains: f.q } }, { customerRef: { contains: f.q } }, { bom: codeContains(f.q) }] } } }, { labels: { some: { ...kept, labelNo: { contains: f.q } } } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    db.qcInspection.count({ where }),
    db.qcInspection.findMany({ where, orderBy: { inspNo: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { labels: { where: kept, orderBy: { labelNo: "asc" }, select: { labelNo: true, qty: true, createdAt: true } }, workOrder: { select: { pjo: { select: { id: true, pjoNo: true, customerRef: true, product: { select: { customerName: true } }, bom: { select: BOM_CODE }, artworkRevision: { select: { labelDescription: true } } } } } } } }),
  ]);
  return {
    total,
    rows: rows.map((x) => {
      const pjo = x.workOrder!.pjo;
      return { id: x.id, inspNo: x.inspNo, partCode: partCodeOf(pjo.bom), labelDescription: pjo.artworkRevision.labelDescription, customerName: pjo.product?.customerName ?? pjo.customerRef, pjoNo: pjo.pjoNo, cartons: x.labels.length, firstLabel: x.labels[0]!.labelNo, lastLabel: x.labels.at(-1)!.labelNo, qty: q(x.labels.reduce((s, l) => s.plus(D(l.qty)), ZERO)), uom: x.uom };
    }),
  };
}
