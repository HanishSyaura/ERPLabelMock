import type { DemoStockLot, Prisma, QcStatus, WmsStatus } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { D, maxQ, q, ZERO, type Qty } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import type { Actor } from "../planning/orders.service";
import { logTransfer } from "../sales/transfer-log";

/**
 * Demo WMS (user request 2026-12-23): stock per lot, bookings per MRS line and
 * what is still short. It stands in for the real WMS until there is one.
 *
 * - An MRS is REQUESTED until the WMS checks its stock. Then every AVAILABLE
 *   lot in the line's own unit is booked, oldest first; units are never converted.
 * - A lot that needs IQC is on QC_HOLD and can't be booked before it passes.
 * - Stock that becomes free is booked at once for the MRS the WMS has already
 *   checked: priority first, then required date.
 * - An MRS the WMS handles is issued only from what is booked for it.
 * Call the writing functions in a READ COMMITTED transaction (SHOPFLOOR_TX).
 */
export const WMS_LABEL: Record<WmsStatus, string> = {
  REQUESTED: "Requested",
  SHORT: "Short of material",
  WAITING: "Waiting for material",
  READY: "Material ready",
  RELEASED: "Closed",
};
const PRIORITY = { LOW: 0, NORMAL: 1, HIGH: 2, URGENT: 3 } as const;

const minQ = (a: Qty, b: Qty) => (a.lessThan(b) ? a : b);
export const wmsAudit = (tx: Tx, a: Actor, action: string, entityType: string, id: string, ref: string, extra: { previous?: unknown; next?: unknown; remarks?: string | null } = {}) =>
  recordAudit(tx, a.ctx, { module: "wms", action, entityType, entityId: id, recordRef: ref, ...extra });

/** One writer at a time per material, always in the same order. */
export async function lockMaterials(tx: Tx, ids: string[]) {
  for (const id of [...new Set(ids)].sort()) await tx.$queryRaw`SELECT id FROM materials WHERE id = ${id} FOR UPDATE`;
}

/** What the WMS has, booked and ordered for each line of an MRS. */
export async function mrsCoverage(db: DbOrTx, mrsId: string) {
  const lines = await db.mrsLine.findMany({
    where: { mrsId },
    orderBy: { lineNo: "asc" },
    include: {
      material: { select: { requireIqc: true } },
      bookings: { include: { lot: { select: { lotRef: true, receivedAt: true } } } },
      requestLines: { where: { pr: { status: { not: "CANCELLED" } } }, select: { qty: true, receivedQty: true } },
    },
  });
  const lots = await db.demoStockLot.findMany({ where: { materialId: { in: lines.map((l) => l.materialId) }, onHandQty: { gt: 0 } }, include: { prLine: { select: { mrsLineId: true } } } });
  return lines.map((l) => {
    const toIssue = maxQ(D(l.requestedQty).minus(l.issuedQty), ZERO);
    const booked = l.bookings.reduce((s, b) => s.plus(b.qty), ZERO);
    const short = maxQ(toIssue.minus(booked), ZERO);
    const own = lots.filter((x) => x.materialId === l.materialId && x.uom === l.uom);
    const free = own.filter((x) => x.status === "AVAILABLE").reduce((s, x) => s.plus(D(x.onHandQty).minus(x.bookedQty)), ZERO);
    const onOrder = l.requestLines.reduce((s, r) => s.plus(maxQ(D(r.qty).minus(r.receivedQty), ZERO)), ZERO);
    const atIqc = own.filter((x) => x.status === "QC_HOLD" && x.prLine?.mrsLineId === l.id).reduce((s, x) => s.plus(x.onHandQty), ZERO);
    return {
      lineId: l.id,
      lineNo: l.lineNo,
      materialId: l.materialId,
      materialCode: l.materialCode,
      materialDescription: l.materialDescription,
      uom: l.uom,
      requireIqc: l.material.requireIqc,
      requested: D(l.requestedQty),
      issued: D(l.issuedQty),
      booked,
      lots: l.bookings.sort((x, y) => x.lot.receivedAt.getTime() - y.lot.receivedAt.getTime()).map((b) => ({ lotRef: b.lot.lotRef, qty: D(b.qty) })),
      /** Still to issue and not booked. */
      short,
      free,
      onOrder,
      atIqc,
      /** Short and not coming: this goes on a purchase request. */
      toOrder: maxQ(short.minus(onOrder).minus(atIqc), ZERO),
    };
  });
}
export type Coverage = Awaited<ReturnType<typeof mrsCoverage>>[number];

/** Works the material status out again; a change is told to the MES. */
export async function refreshMrs(tx: Tx, a: Actor, mrsId: string, now: Date) {
  const mrs = await tx.materialRequisition.findUniqueOrThrow({ where: { id: mrsId }, select: { mrsNo: true, wmsStatus: true } });
  const lines = await mrsCoverage(tx, mrsId);
  const next: WmsStatus = lines.every((l) => l.short.isZero()) ? "READY" : lines.some((l) => l.toOrder.greaterThan(0)) ? "SHORT" : "WAITING";
  if (next === mrs.wmsStatus) return next;
  await tx.materialRequisition.update({ where: { id: mrsId }, data: { wmsStatus: next } });
  const detail = lines.filter((l) => l.short.greaterThan(0)).map((l) => `${l.materialCode}: ${q(l.short)} ${l.uom} short`).join(", ");
  await logTransfer(tx, a, { from: "WMS", to: "MES", message: WMS_LABEL[next], source: { type: "material_requisition", id: mrsId, ref: mrs.mrsNo }, detail: detail || null }, now);
  await wmsAudit(tx, a, "MRS_MATERIAL_STATUS", "material_requisition", mrsId, mrs.mrsNo, { previous: { wmsStatus: mrs.wmsStatus }, next: { wmsStatus: next } });
  return next;
}

/** Books free stock for the lines of one MRS, oldest lot first. The materials must be locked. */
async function bookMrs(tx: Tx, mrsId: string) {
  for (const l of await mrsCoverage(tx, mrsId)) {
    let need = l.short;
    if (!need.greaterThan(0) || !l.free.greaterThan(0)) continue;
    const lots = await tx.demoStockLot.findMany({ where: { materialId: l.materialId, uom: l.uom, status: "AVAILABLE", onHandQty: { gt: 0 } }, orderBy: [{ receivedAt: "asc" }, { lotRef: "asc" }] });
    for (const lot of lots) {
      const take = minQ(need, D(lot.onHandQty).minus(lot.bookedQty));
      if (!take.greaterThan(0)) continue;
      await tx.demoBooking.upsert({ where: { lotId_mrsLineId: { lotId: lot.id, mrsLineId: l.lineId } }, create: { lotId: lot.id, mrsLineId: l.lineId, qty: take }, update: { qty: { increment: take } } });
      await tx.demoStockLot.update({ where: { id: lot.id }, data: { bookedQty: { increment: take } } });
      need = need.minus(take);
      if (need.isZero()) break;
    }
  }
}

/** Free stock goes to the MRS the WMS has checked already. `first` = the MRS the material was bought for. */
export async function bookWaiting(tx: Tx, a: Actor, materialIds: string[], now: Date, first?: string) {
  if (!materialIds.length) return;
  await lockMaterials(tx, materialIds);
  const waiting = await tx.materialRequisition.findMany({
    where: { wmsStatus: { in: ["SHORT", "WAITING", "READY"] }, status: { in: ["OPEN", "PARTIALLY_ISSUED"] }, lines: { some: { materialId: { in: materialIds } } } },
    select: { id: true, createdAt: true, lines: { select: { materialId: true } }, workOrder: { select: { priority: true, pjo: { select: { requiredDate: true } } } } },
  });
  const due = (m: (typeof waiting)[number]) => m.workOrder.pjo.requiredDate?.getTime() ?? Number.MAX_SAFE_INTEGER;
  waiting.sort((x, y) => Number(y.id === first) - Number(x.id === first) || PRIORITY[y.workOrder.priority] - PRIORITY[x.workOrder.priority] || due(x) - due(y) || x.createdAt.getTime() - y.createdAt.getTime());
  for (const m of waiting) {
    await bookMrs(tx, m.id);
    await refreshMrs(tx, a, m.id, now);
  }
}

/** The MES asks the WMS for the material of an MRS. */
export async function sendToWms(tx: Tx, a: Actor, mrs: { id: string; mrsNo: string }, now: Date) {
  await tx.materialRequisition.update({ where: { id: mrs.id }, data: { wmsStatus: "REQUESTED" } });
  await logTransfer(tx, a, { from: "MES", to: "WMS", message: "Material requested", source: { type: "material_requisition", id: mrs.id, ref: mrs.mrsNo } }, now);
}

export async function lockRequest(tx: Tx, mrsId: string) {
  await tx.$queryRaw`SELECT id FROM material_requisitions WHERE id = ${mrsId} FOR UPDATE`;
  const mrs = await tx.materialRequisition.findUnique({ where: { id: mrsId }, include: { lines: { select: { materialId: true } } } });
  if (!mrs) throw errors.notFound("MRS");
  if (!mrs.wmsStatus) throw errors.rule("MRS_NOT_SENT", `${mrs.mrsNo} was not sent to the WMS.`);
  if (mrs.status === "CLOSED" || mrs.status === "CANCELLED" || mrs.wmsStatus === "RELEASED") throw errors.rule("MRS_CLOSED", `${mrs.mrsNo} is closed or cancelled.`);
  return mrs;
}

/** The WMS checks its stock for an MRS and books what it has. */
export async function checkStock(tx: Tx, a: Actor, mrsId: string, now: Date) {
  const mrs = await lockRequest(tx, mrsId);
  await lockMaterials(tx, mrs.lines.map((l) => l.materialId));
  await bookMrs(tx, mrsId);
  const status = await refreshMrs(tx, a, mrsId, now);
  const lines = await mrsCoverage(tx, mrsId);
  await wmsAudit(tx, a, "STOCK_CHECKED", "material_requisition", mrsId, mrs.mrsNo, { next: { status, lines: lines.map((l) => ({ material: l.materialCode, booked: q(l.booked), short: q(l.short), uom: l.uom })) } });
  return { status, lines };
}

/** The MRS needs nothing more: its bookings and open purchase requests are given back. */
export async function releaseMrs(tx: Tx, a: Actor, mrsId: string, why: string, now: Date) {
  const mrs = await tx.materialRequisition.findUniqueOrThrow({ where: { id: mrsId }, select: { mrsNo: true, wmsStatus: true, lines: { select: { materialId: true } } } });
  if (!mrs.wmsStatus || mrs.wmsStatus === "RELEASED") return;
  const materials = mrs.lines.map((l) => l.materialId);
  await lockMaterials(tx, materials);
  for (const b of await tx.demoBooking.findMany({ where: { mrsLine: { mrsId } } })) {
    await tx.demoStockLot.update({ where: { id: b.lotId }, data: { bookedQty: { decrement: b.qty } } });
    await tx.demoBooking.delete({ where: { id: b.id } });
  }
  for (const pr of await tx.purchaseRequest.findMany({ where: { mrsId, status: { in: ["OPEN", "PARTIALLY_RECEIVED"] } } })) {
    await tx.purchaseRequest.update({ where: { id: pr.id }, data: { status: "CANCELLED", cancelReason: why.slice(0, 500), updatedById: a.user.id } });
    await wmsAudit(tx, a, "PR_CANCELLED", "purchase_request", pr.id, pr.prNo, { previous: { status: pr.status }, next: { status: "CANCELLED" }, remarks: why });
  }
  await tx.materialRequisition.update({ where: { id: mrsId }, data: { wmsStatus: "RELEASED" } });
  await logTransfer(tx, a, { from: "MES", to: "WMS", message: "Request closed", source: { type: "material_requisition", id: mrsId, ref: mrs.mrsNo }, detail: why }, now);
  await bookWaiting(tx, a, materials, now);
}

type MovingLine = { id: string; materialId: string; materialCode: string; uom: string };
const takeOut = (tx: Tx, lot: Pick<DemoStockLot, "id">, qty: Qty, booked: boolean) =>
  tx.demoStockLot.update({ where: { id: lot.id }, data: { onHandQty: { decrement: qty }, ...(booked ? { bookedQty: { decrement: qty } } : {}) } });

/**
 * Material of an MRS the WMS handles leaves or comes back to the stock. Returns
 * the lot that moved: one that isn't named is filled in when only one fits.
 */
export async function moveStock(tx: Tx, a: Actor, mrsNo: string, line: MovingLine, type: "ISSUE" | "ADDITIONAL_ISSUE" | "RETURN", qty: Qty, lotRef: string | null, now: Date): Promise<string> {
  await lockMaterials(tx, [line.materialId]);
  const wrong = (path: string, message: string) => errors.validation([{ path, message }]);
  if (type === "ISSUE") {
    const bookings = await tx.demoBooking.findMany({ where: { mrsLineId: line.id }, include: { lot: true }, orderBy: { lot: { receivedAt: "asc" } } });
    if (!bookings.length) throw errors.rule("NOT_BOOKED", `The WMS has no ${line.materialCode} booked for ${mrsNo} yet.`);
    const list = bookings.map((b) => `${b.lot.lotRef} (${q(b.qty)} ${line.uom})`).join(", ");
    if (!lotRef && bookings.length > 1) throw wrong("lotRef", `Choose the lot. Booked: ${list}`);
    const b = lotRef ? bookings.find((x) => x.lot.lotRef === lotRef) : bookings[0];
    if (!b) throw wrong("lotRef", `This lot is not booked for ${mrsNo}. Booked: ${list}`);
    if (qty.greaterThan(b.qty)) throw wrong("qty", `Only ${q(b.qty)} ${line.uom} of lot ${b.lot.lotRef} is booked for ${mrsNo}`);
    await takeOut(tx, b.lot, qty, true);
    if (qty.equals(b.qty)) await tx.demoBooking.delete({ where: { id: b.id } });
    else await tx.demoBooking.update({ where: { id: b.id }, data: { qty: { decrement: qty } } });
    return b.lot.lotRef;
  }
  if (type === "ADDITIONAL_ISSUE") {
    const lots = await tx.demoStockLot.findMany({ where: { materialId: line.materialId, uom: line.uom, status: "AVAILABLE", ...(lotRef ? { lotRef } : {}) }, orderBy: [{ receivedAt: "asc" }, { lotRef: "asc" }] });
    const lot = lots.find((x) => D(x.onHandQty).minus(x.bookedQty).greaterThanOrEqualTo(qty));
    if (!lot) throw errors.rule("NOT_IN_STOCK", lotRef ? `Lot ${lotRef} does not have ${q(qty)} ${line.uom} of ${line.materialCode} free in the WMS.` : `The WMS has no lot with ${q(qty)} ${line.uom} of ${line.materialCode} free.`);
    await takeOut(tx, lot, qty, false);
    return lot.lotRef;
  }
  // Return: only to a lot this line got material from, and never more than it got.
  const out = new Map<string, Qty>();
  for (const t of await tx.materialTransaction.findMany({ where: { mrsLineId: line.id, lotRef: { not: null }, type: { in: ["ISSUE", "ADDITIONAL_ISSUE", "RETURN"] } } }))
    out.set(t.lotRef!, (out.get(t.lotRef!) ?? ZERO).plus(t.type === "RETURN" ? D(t.qty).negated() : t.qty));
  const lots = [...out].filter(([, v]) => v.greaterThan(0));
  const list = lots.map(([ref, v]) => `${ref} (${q(v)} ${line.uom})`).join(", ");
  if (!lotRef && lots.length !== 1) throw wrong("lotRef", `Choose the lot that comes back. Issued: ${list || "no lot"}`);
  const hit = lotRef ? lots.find(([ref]) => ref === lotRef) : lots[0];
  if (!hit) throw wrong("lotRef", `This lot was not issued on ${mrsNo}. Issued: ${list || "no lot"}`);
  if (qty.greaterThan(hit[1])) throw wrong("qty", `Only ${q(hit[1])} ${line.uom} of lot ${hit[0]} was issued`);
  await tx.demoStockLot.updateMany({ where: { materialId: line.materialId, lotRef: hit[0] }, data: { onHandQty: { increment: qty } } });
  await bookWaiting(tx, a, [line.materialId], now);
  return hit[0];
}

/** IQC decided on a lot the WMS holds: it can be booked now, or never. */
export async function iqcDecided(tx: Tx, a: Actor, insp: { inspNo: string; materialId: string | null; lotRef: string | null }, status: QcStatus, rejectQty: Prisma.Decimal | null, now: Date) {
  if (!insp.materialId || !insp.lotRef) return;
  await lockMaterials(tx, [insp.materialId]);
  const lot = await tx.demoStockLot.findUnique({ where: { materialId_lotRef: { materialId: insp.materialId, lotRef: insp.lotRef } }, include: { prLine: { select: { pr: { select: { mrs: { select: { id: true, mrsNo: true } } } } } } } });
  if (!lot) return;
  const passed = status === "PASSED" || status === "ACCEPTED";
  const next = passed ? "AVAILABLE" : status === "REJECTED" || status === "RETURNED" ? "REJECTED" : "QC_HOLD";
  if (!passed)
    for (const b of await tx.demoBooking.findMany({ where: { lotId: lot.id } })) await tx.demoBooking.delete({ where: { id: b.id } });
  // Rejected pieces of a lot that passed never become stock.
  const lost = status === "PASSED" && lot.status === "QC_HOLD" ? minQ(D(rejectQty), D(lot.onHandQty)) : ZERO;
  await tx.demoStockLot.update({ where: { id: lot.id }, data: { status: next, onHandQty: { decrement: lost }, ...(passed ? {} : { bookedQty: 0 }) } });
  const mrs = lot.prLine?.pr.mrs;
  await logTransfer(tx, a, { from: "MES", to: "WMS", message: passed ? "Lot passed IQC" : next === "REJECTED" ? "Lot rejected at IQC" : "Lot failed IQC, waits for a decision", source: { type: "stock_lot", id: lot.id, ref: lot.lotRef }, target: mrs ? { type: "material_requisition", id: mrs.id, ref: mrs.mrsNo } : undefined, detail: insp.inspNo }, now);
  await bookWaiting(tx, a, [insp.materialId], now, mrs?.id);
}
