import type { Prisma } from "../../generated/prisma/client";
import { dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors, type FieldIssue } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { Db, DbOrTx, Tx } from "../../lib/prisma";
import { D, q } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import { BOM_CODE, partCodeOf } from "../bom/art-no";
import { artworkDetails, measurementText } from "../bom/bom.service";
import type { CardSpec } from "../bom/product.service";
import type { DeliverySuggestion } from "../planning/estimate.service";
import { cancelPjo, createPjo, type Actor } from "../planning/orders.service";
import { price, priceOf, quotationRef, quotedPrices } from "./price";
import { logTransfer, transferLog } from "./transfer-log";

/**
 * Demo sales order (user request 2026-12-23): the label comes from its Part
 * Code and released Master Card, Sales enters the quantity. The delivery date is
 * production's (`suggestDelivery()`) or any later day; only an urgent customer
 * gets an earlier one, with a reason (user request 2026-12-24). One line = one Production Job Order, made as a draft when the order is sent.
 */
export interface SalesOrderInput {
  customerId: string;
  orderDate: Date;
  customerPoNo: string | null;
  remarks: string | null;
  lines: { bomId: string; quantity: string | number; deliveryDate: Date; urgent?: boolean; urgentReason?: string | null; unitPrice?: string | number | null }[];
}

const audit = (tx: Tx, a: Actor, x: { id: string; soNo: string }, action: string, extra: { previous?: unknown; next?: unknown; remarks?: string | null } = {}) =>
  recordAudit(tx, a.ctx, { module: "sales", action, entityType: "sales_order", entityId: x.id, recordRef: x.soNo, ...extra });

async function lockOrder(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${id} FOR UPDATE`;
  const x = await tx.salesOrder.findUnique({ where: { id }, include: { customer: true, lines: { orderBy: { lineNo: "asc" }, include: { bom: { select: BOM_CODE }, pjo: true } } } });
  if (!x) throw errors.notFound("Sales order");
  return x;
}

const LABEL_INCLUDE = {
  artworkRevisions: { orderBy: { revisionNo: "desc" as const }, take: 1 },
  product: {
    select: {
      id: true, productCode: true, uom: true, status: true,
      part: { select: { pcsPerRoll: true, packQty: true } },
      cards: { where: { status: "RELEASED" as const }, select: { revisionNo: true, spec: true, routine: { select: { name: true } }, artworkRevision: true } },
    },
  },
} satisfies Prisma.BomInclude;

/** Labels of a customer with what a sales order takes from the released Master Card, and the quoted prices. */
export async function customerLabels(db: DbOrTx, customerId: string, bomIds?: string[]) {
  const customer = await db.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw errors.notFound("Customer");
  const boms = await db.bom.findMany({
    where: bomIds ? { id: { in: bomIds } } : { status: "ACTIVE", OR: [{ fatherCode: { startsWith: `${customer.code}-` } }, { product: { is: { productCode: { startsWith: `${customer.code}-` } } } }, { quotationItems: { some: { quotation: { customerId, status: "ISSUED" } } } }] },
    orderBy: { fatherCode: "asc" },
    include: LABEL_INCLUDE,
  });
  return Promise.all(
    boms.map(async (b) => {
      const card = b.product?.cards[0];
      const spec = (card?.spec ?? {}) as CardSpec;
      const art = card?.artworkRevision ?? b.artworkRevisions[0]!;
      const d = artworkDetails(art);
      const h = spec.labelHeightMm ?? d.labelHeightMm;
      const w = spec.labelWidthMm ?? d.labelWidthMm;
      const uom = b.product?.uom ?? null;
      const quoted = uom ? await quotedPrices(db, customerId, b.id, uom, spec.afrfForm) : null;
      return {
        bomId: b.id,
        partCode: partCodeOf(b),
        labelDescription: art.labelDescription,
        uom,
        measurement: measurementText({ labelHeightMm: h ?? null, labelWidthMm: w ?? null, labelRound: art.labelRound && h === w }),
        // An older Part Code has no materials of its own: the released card says what the label is made of.
        materials: d.materials.length || !spec.afrfMaterial ? d.materials : [spec.afrfMaterial],
        colourCount: d.colourCount,
        /** null = not released yet: it can't be ordered. */
        masterCard: card && b.product!.status === "ACTIVE" ? { productId: b.product!.id, revisionNo: card.revisionNo, form: spec.afrfForm ?? null, packing: spec.packingInstruction ?? null, routine: card.routine?.name ?? null, pcsPerRoll: b.product!.part.pcsPerRoll ? q(b.product!.part.pcsPerRoll) : null } : null,
        quotation: quoted ? { id: quoted.quotation.id, ref: quotationRef(quoted.quotation), prices: quoted.prices.map((t) => ({ moq: q(t.moq), unitPrice: price(t.unitPrice) })) } : null,
        quoted,
      };
    }),
  );
}

const day = (key: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(dateColumn(key));

async function lineRows(tx: Tx, input: SalesOrderInput, ready: DeliverySuggestion[], now: Date) {
  const labels = new Map((await customerLabels(tx, input.customerId, input.lines.map((l) => l.bomId))).map((l) => [l.bomId, l]));
  const issues: FieldIssue[] = [];
  const rows = input.lines.map((l, i) => {
    const label = labels.get(l.bomId);
    if (!label?.masterCard) {
      issues.push({ path: `lines.${i}.bomId`, message: label ? `${label.partCode} has no released Master Card yet` : "Choose a Part Code" });
      return null!;
    }
    const s = ready[i]!;
    const asked = dateColumnKey(l.deliveryDate);
    if (l.urgent) {
      if (!l.urgentReason) issues.push({ path: `lines.${i}.urgentReason`, message: "Enter why the customer needs it earlier" });
      if (asked < dayKey(now)) issues.push({ path: `lines.${i}.deliveryDate`, message: "This day has passed" });
    } else if (!s.date) issues.push({ path: `lines.${i}.deliveryDate`, message: `Production can't work out a date. ${s.note}` });
    else if (asked < s.date) issues.push({ path: `lines.${i}.deliveryDate`, message: `Production is ready on ${day(s.date)} at the earliest. For an earlier date, tick that the customer is urgent` });
    const quoted = priceOf(label.quoted, l.quantity);
    const typed = l.unitPrice === undefined || l.unitPrice === null || l.unitPrice === "" ? null : l.unitPrice;
    if (typed === null && !quoted) {
      const lowest = label.quotation?.prices[0]?.moq;
      issues.push({ path: `lines.${i}.unitPrice`, message: lowest ? `Below the lowest quoted MOQ (${lowest}): enter the price` : "No issued quotation for this Part Code: enter the price" });
      return null!;
    }
    const same = quoted && (typed === null || D(typed).equals(D(quoted.unitPrice)));
    return { lineNo: i + 1, bomId: l.bomId, quantity: D(l.quantity), uom: label.uom!, deliveryDate: l.deliveryDate, suggestedDate: s.date ? dateColumn(s.date) : null, urgent: !!l.urgent, urgentReason: l.urgent ? (l.urgentReason ?? null) : null, unitPrice: D(same ? quoted.unitPrice : typed), priceSource: same ? quoted.source : null };
  });
  if (issues.length) throw errors.validation(issues);
  return rows;
}

async function header(tx: Tx, input: SalesOrderInput) {
  const c = await tx.customer.findUnique({ where: { id: input.customerId } });
  if (!c || c.status !== "ACTIVE") throw errors.validation([{ path: "customerId", message: "Choose an active customer" }]);
  return { customerId: c.id, orderDate: input.orderDate, customerPoNo: input.customerPoNo, remarks: input.remarks };
}

const urgentLines = (lines: { lineNo: number; urgent: boolean; deliveryDate: Date; suggestedDate: Date | null; urgentReason: string | null }[]) =>
  lines.filter((l) => l.urgent).map((l) => ({ line: l.lineNo, customerDate: dateColumnKey(l.deliveryDate), productionDate: l.suggestedDate && dateColumnKey(l.suggestedDate), reason: l.urgentReason }));

export async function createSalesOrder(tx: Tx, a: Actor, input: SalesOrderInput, ready: DeliverySuggestion[], now: Date) {
  const data = await header(tx, input);
  const lines = await lineRows(tx, input, ready, now);
  const x = await tx.salesOrder.create({ data: { ...data, soNo: await nextNumber(tx, "SO", now), createdById: a.user.id, updatedById: a.user.id, lines: { create: lines } } });
  await audit(tx, a, x, "SALES_ORDER_CREATED", { next: { lines: lines.length, urgent: urgentLines(lines) } });
  return x;
}

export async function updateSalesOrder(tx: Tx, a: Actor, id: string, input: SalesOrderInput, ready: DeliverySuggestion[], now: Date) {
  const x = await lockOrder(tx, id);
  if (x.status !== "DRAFT") throw errors.rule("SALES_ORDER_NOT_DRAFT", "This sales order was sent to production and can't be edited.");
  const data = await header(tx, input);
  const lines = await lineRows(tx, input, ready, now);
  await tx.salesOrderLine.deleteMany({ where: { salesOrderId: id } });
  await tx.salesOrder.update({ where: { id }, data: { ...data, updatedById: a.user.id, lines: { create: lines } } });
  await audit(tx, a, x, "SALES_ORDER_UPDATED", { next: { lines: lines.length, urgent: urgentLines(lines) } });
}

/** Lines of a draft as production is asked about them again when it is sent. */
export const linesToSend = (db: Db, id: string) => db.salesOrderLine.findMany({ where: { salesOrderId: id, salesOrder: { status: "DRAFT" } }, orderBy: { lineNo: "asc" }, select: { lineNo: true, bomId: true, quantity: true } });

/** Send to production: a draft Production Job Order for every line that has none (or whose order was cancelled). */
export async function sendToProduction(tx: Tx, a: Actor, id: string, ready: Map<number, DeliverySuggestion>, now: Date) {
  const x = await lockOrder(tx, id);
  if (x.status === "CANCELLED") throw errors.rule("SALES_ORDER_CANCELLED", "This sales order is cancelled.");
  const waiting = x.lines.filter((l) => !l.pjo || l.pjo.status === "CANCELLED");
  if (!waiting.length) throw errors.rule("NOTHING_TO_SEND", "Every line already has its Production Job Order.");
  // Other orders may have come in since the draft was saved. A line of an order already sent can't be edited, so it keeps its date.
  if (x.status === "DRAFT") {
    const late = waiting.flatMap((l) => {
      const s = l.urgent ? null : ready.get(l.lineNo);
      return s && (!s.date || s.date > dateColumnKey(l.deliveryDate)) ? [s.date ? `line ${l.lineNo} is now ready on ${day(s.date)}` : `line ${l.lineNo}: ${s.note}`] : [];
    });
    if (late.length) throw errors.rule("DELIVERY_DATE_MOVED", `Production can't keep the delivery date any more: ${late.join("; ")}. Edit the order to take the new date.`);
  }
  const made: { id: string; pjoNo: string }[] = [];
  for (const l of waiting) {
    const pjo = await createPjo(tx, a, { bomId: l.bomId, orderQty: q(l.quantity), uom: l.uom, requiredDate: l.deliveryDate, ...(l.urgent ? { priority: "URGENT" as const } : {}), customerRef: x.customer.name.slice(0, 120), salesOrderRef: x.soNo, customerPoRef: x.customerPoNo, remarks: x.remarks }, now);
    await tx.salesOrderLine.update({ where: { id: l.id }, data: { pjoId: pjo.id } });
    await logTransfer(tx, a, { from: "SALES", to: "MES", message: "Sales order to Production Job Order", source: { type: "sales_order", id: x.id, ref: x.soNo }, target: { type: "production_job_order", id: pjo.id, ref: pjo.pjoNo }, detail: `Line ${l.lineNo}: ${partCodeOf(l.bom)}, ${q(l.quantity)} ${l.uom}${l.urgent ? `. Urgent, delivery ${day(dateColumnKey(l.deliveryDate))}: ${l.urgentReason}` : ""}` }, now);
    made.push({ id: pjo.id, pjoNo: pjo.pjoNo });
  }
  await tx.salesOrder.update({ where: { id }, data: { status: "CONFIRMED", confirmedAt: x.confirmedAt ?? now, updatedById: a.user.id } });
  await audit(tx, a, x, "SALES_ORDER_SENT", { previous: { status: x.status }, next: { status: "CONFIRMED", productionJobOrders: made.map((m) => m.pjoNo) } });
  return made;
}

/** Cancels the order with its draft Production Job Orders; refused once the planner released one. */
export async function cancelSalesOrder(tx: Tx, a: Actor, id: string, reason: string | null, now: Date) {
  const x = await lockOrder(tx, id);
  if (x.status === "CANCELLED") throw errors.rule("SALES_ORDER_CANCELLED", "This sales order is already cancelled.");
  const released = x.lines.filter((l) => l.pjo && l.pjo.status !== "DRAFT" && l.pjo.status !== "CANCELLED");
  if (released.length) throw errors.rule("PJO_RELEASED", `${released.map((l) => l.pjo!.pjoNo).join(", ")} was released. The planner must cancel it first.`);
  for (const l of x.lines) if (l.pjo?.status === "DRAFT") await cancelPjo(tx, a, l.pjo.id, `${x.soNo} cancelled${reason ? `: ${reason}` : ""}`, now);
  await tx.salesOrder.update({ where: { id }, data: { status: "CANCELLED", updatedById: a.user.id } });
  await audit(tx, a, x, "SALES_ORDER_CANCELLED", { previous: { status: x.status }, next: { status: "CANCELLED" }, remarks: reason });
}

// ----- read ---------------------------------------------------------------

export async function listSalesOrders(db: Db, f: { page: number; pageSize: number; q?: string; status?: Prisma.SalesOrderWhereInput["status"] }) {
  const where: Prisma.SalesOrderWhereInput = {
    ...(f.status ? { status: f.status } : {}),
    ...(f.q ? { OR: [{ soNo: { contains: f.q } }, { customerPoNo: { contains: f.q } }, { customer: { name: { contains: f.q } } }, { lines: { some: { bom: { fatherCode: { contains: f.q } } } } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    db.salesOrder.count({ where }),
    db.salesOrder.findMany({ where, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { customer: { select: { name: true } }, lines: { orderBy: { lineNo: "asc" }, select: { deliveryDate: true, bom: { select: BOM_CODE }, pjo: { select: { pjoNo: true } } } } } }),
  ]);
  return {
    total,
    rows: rows.map((x) => ({
      id: x.id, soNo: x.soNo, status: x.status, orderDate: x.orderDate, customerName: x.customer.name, customerPoNo: x.customerPoNo,
      partCodes: [...new Set(x.lines.map((l) => partCodeOf(l.bom)))],
      pjoNos: x.lines.flatMap((l) => (l.pjo ? [l.pjo.pjoNo] : [])),
      nextDelivery: x.lines.length ? new Date(Math.min(...x.lines.map((l) => l.deliveryDate.getTime()))) : null,
    })),
  };
}

export async function salesOrderView(db: Db, id: string) {
  const x = await db.salesOrder.findUnique({ where: { id }, include: { customer: { select: { code: true, name: true } }, deliveryOrders: { orderBy: { doNo: "asc" }, select: { id: true, doNo: true, status: true, deliveryDate: true, _count: { select: { cartons: true } } } }, lines: { orderBy: { lineNo: "asc" }, include: { pjo: { include: { workOrders: { select: { status: true } } } } } } } });
  if (!x) throw errors.notFound("Sales order");
  const labels = new Map((await customerLabels(db, x.customerId, x.lines.map((l) => l.bomId))).map(({ quoted: _q, ...l }) => [l.bomId, l]));
  const { lines, customer, deliveryOrders, ...head } = x;
  return {
    ...head,
    customerCode: customer.code,
    customerName: customer.name,
    deliveryOrders: deliveryOrders.map(({ _count, ...d }) => ({ ...d, cartons: _count.cartons })),
    lines: lines.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      bomId: l.bomId,
      quantity: q(l.quantity),
      uom: l.uom,
      deliveryDate: l.deliveryDate,
      suggestedDate: l.suggestedDate,
      urgent: l.urgent,
      urgentReason: l.urgentReason,
      unitPrice: price(l.unitPrice),
      amount: D(l.unitPrice).times(D(l.quantity)).toDecimalPlaces(2).toFixed(2),
      priceSource: l.priceSource,
      label: labels.get(l.bomId)!,
      pjo: l.pjo ? { id: l.pjo.id, pjoNo: l.pjo.pjoNo, status: l.pjo.status, jobStatus: l.pjo.splitJobs ? null : (l.pjo.workOrders[0]?.status ?? null), estimatedStart: l.pjo.estimatedStart, estimatedEnd: l.pjo.estimatedEnd, estimateNote: l.pjo.estimateNote } : null,
    })),
    log: await transferLog(db, id),
  };
}
