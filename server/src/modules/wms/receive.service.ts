import type { DemoLotStatus } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { Tx } from "../../lib/prisma";
import { D, q } from "../../lib/qty";
import type { Actor } from "../planning/orders.service";
import { checkInIqc } from "../qc/inspection.service";
import { logTransfer } from "../sales/transfer-log";
import { bookWaiting, checkStock, lockMaterials, refreshMrs, wmsAudit } from "./stock.service";

/** Purchase requests of the demo WMS and material coming in. */

interface LotInput {
  materialId: string;
  lotRef: string;
  uom: string;
  qty: string | number;
}

/**
 * Puts a lot into stock. What IQC already said about the lot counts; a material
 * that requires IQC and was not seen there is checked in at IQC and held.
 */
async function receiveLot(tx: Tx, a: Actor, input: LotInput, pr: { lineId: string; prNo: string } | null, path: string, now: Date) {
  const wrong = (message: string) => errors.validation([{ path, message }]);
  const material = await tx.material.findUnique({ where: { id: input.materialId } });
  if (!material || (!pr && material.status !== "ACTIVE")) throw errors.validation([{ path: "materialId", message: "Choose an active material" }]);
  const seen = await tx.qcInspection.findMany({ where: { type: "IQC", materialId: material.id, lotRef: input.lotRef }, orderBy: { checkedInAt: "desc" }, select: { status: true, inspNo: true } });
  const passed = seen.some((s) => s.status === "PASSED" || s.status === "ACCEPTED");
  if (!passed && (seen[0]?.status === "REJECTED" || seen[0]?.status === "RETURNED")) throw wrong(`Lot ${input.lotRef} was rejected at IQC (${seen[0].inspNo}). Use another lot no.`);
  const existing = await tx.demoStockLot.findUnique({ where: { materialId_lotRef: { materialId: material.id, lotRef: input.lotRef } } });
  if (existing) {
    if (material.requireIqc || existing.status !== "AVAILABLE" || existing.uom !== input.uom) throw wrong(`Lot ${input.lotRef} of ${material.code} is already in stock. Use another lot no.`);
    await tx.demoStockLot.update({ where: { id: existing.id }, data: { receivedQty: { increment: D(input.qty) }, onHandQty: { increment: D(input.qty) } } });
    return { lotId: existing.id, status: existing.status, inspNo: null };
  }
  let status: DemoLotStatus = passed || (!seen.length && !material.requireIqc) ? "AVAILABLE" : "QC_HOLD";
  let inspNo = seen[0]?.inspNo ?? null;
  if (!seen.length && material.requireIqc) {
    inspNo = (await checkInIqc(tx, a, { materialId: material.id, lotRef: input.lotRef, qty: input.qty, uom: input.uom, purchaseOrderRef: pr?.prNo ?? null }, now)).inspNo;
    status = "QC_HOLD";
  }
  const lot = await tx.demoStockLot.create({ data: { materialId: material.id, lotRef: input.lotRef, uom: input.uom, status, receivedQty: D(input.qty), onHandQty: D(input.qty), prLineId: pr?.lineId ?? null, receivedAt: now, receivedById: a.user.id } });
  await wmsAudit(tx, a, "STOCK_RECEIVED", "stock_lot", lot.id, `${material.code} / ${input.lotRef}`, { next: { qty: q(input.qty), uom: input.uom, status, purchaseRequest: pr?.prNo ?? null, iqc: inspNo } });
  if (status === "QC_HOLD") await logTransfer(tx, a, { from: "WMS", to: "MES", message: "Lot sent to IQC", source: { type: "stock_lot", id: lot.id, ref: input.lotRef }, detail: [inspNo, material.code].filter(Boolean).join(", ") }, now);
  return { lotId: lot.id, status, inspNo };
}

/** Demo stock added by hand. */
export async function addStock(tx: Tx, a: Actor, input: LotInput, now: Date) {
  await lockMaterials(tx, [input.materialId]);
  const r = await receiveLot(tx, a, input, null, "lotRef", now);
  if (r.status === "AVAILABLE") await bookWaiting(tx, a, [input.materialId], now);
  return r;
}

/** Books what is there now and asks Purchase for the rest, and only the rest. */
export async function raisePr(tx: Tx, a: Actor, mrsId: string, now: Date) {
  const { lines } = await checkStock(tx, a, mrsId, now);
  const short = lines.filter((l) => l.toOrder.greaterThan(0));
  if (!short.length) throw errors.rule("NOTHING_SHORT", "Nothing is short: it is booked, on order or waiting for IQC.");
  const mrs = await tx.materialRequisition.findUniqueOrThrow({ where: { id: mrsId }, select: { mrsNo: true } });
  const prNo = await nextNumber(tx, "PR", now);
  const pr = await tx.purchaseRequest.create({
    data: {
      prNo,
      mrsId,
      createdAt: now,
      createdById: a.user.id,
      updatedById: a.user.id,
      lines: { create: short.map((l, i) => ({ lineNo: i + 1, mrsLineId: l.lineId, materialId: l.materialId, uom: l.uom, qty: l.toOrder })) },
    },
  });
  const detail = short.map((l) => `${l.materialCode}: ${q(l.toOrder)} ${l.uom}`).join(", ");
  await wmsAudit(tx, a, "PR_RAISED", "purchase_request", pr.id, prNo, { next: { mrsNo: mrs.mrsNo, lines: detail } });
  await logTransfer(tx, a, { from: "WMS", to: "PURCHASE", message: "Purchase request raised", source: { type: "material_requisition", id: mrsId, ref: mrs.mrsNo }, target: { type: "purchase_request", id: pr.id, ref: prNo }, detail }, now);
  await refreshMrs(tx, a, mrsId, now);
  return pr;
}

async function lockPr(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM purchase_requests WHERE id = ${id} FOR UPDATE`;
  const pr = await tx.purchaseRequest.findUnique({ where: { id }, include: { lines: true, mrs: { select: { id: true, mrsNo: true } } } });
  if (!pr) throw errors.notFound("Purchase request");
  if (pr.status === "RECEIVED" || pr.status === "CANCELLED") throw errors.rule("PR_CLOSED", `${pr.prNo} is already ${pr.status.toLowerCase()}.`);
  return pr;
}

/** The supplier delivered. More than asked for is taken too: rolls come whole. */
export async function receivePr(tx: Tx, a: Actor, id: string, input: { lines: { lineId: string; qty: string | number; lotRef: string }[] }, now: Date) {
  const pr = await lockPr(tx, id);
  await lockMaterials(tx, pr.lines.map((l) => l.materialId));
  const lots = [];
  for (const [i, x] of input.lines.entries()) {
    const line = pr.lines.find((l) => l.id === x.lineId);
    if (!line) throw errors.validation([{ path: `lines.${i}.lineId`, message: `Choose a line of ${pr.prNo}` }]);
    lots.push(await receiveLot(tx, a, { materialId: line.materialId, uom: line.uom, qty: x.qty, lotRef: x.lotRef }, { lineId: line.id, prNo: pr.prNo }, `lines.${i}.lotRef`, now));
    await tx.purchaseRequestLine.update({ where: { id: line.id }, data: { receivedQty: { increment: D(x.qty) } } });
  }
  const after = await tx.purchaseRequestLine.findMany({ where: { prId: id } });
  const status = after.every((l) => D(l.receivedQty).greaterThanOrEqualTo(l.qty)) ? "RECEIVED" : "PARTIALLY_RECEIVED";
  await tx.purchaseRequest.update({ where: { id }, data: { status, updatedById: a.user.id } });
  await wmsAudit(tx, a, "PR_RECEIVED", "purchase_request", id, pr.prNo, { previous: { status: pr.status }, next: { status, lots: input.lines.map((l) => ({ lotRef: l.lotRef, qty: q(l.qty) })) } });
  await logTransfer(tx, a, { from: "PURCHASE", to: "WMS", message: status === "RECEIVED" ? "Material received" : "Part of the material received", source: { type: "purchase_request", id, ref: pr.prNo }, target: { type: "material_requisition", id: pr.mrs.id, ref: pr.mrs.mrsNo }, detail: input.lines.map((l) => `lot ${l.lotRef}`).join(", ") }, now);
  await bookWaiting(tx, a, pr.lines.map((l) => l.materialId), now, pr.mrs.id);
  return { status, atIqc: lots.filter((l) => l.status === "QC_HOLD").map((l) => l.inspNo) };
}

export async function cancelPr(tx: Tx, a: Actor, id: string, reason: string | null, now: Date) {
  const pr = await lockPr(tx, id);
  if (!reason) throw errors.validation([{ path: "reason", message: "Give the reason for cancelling" }]);
  await tx.purchaseRequest.update({ where: { id }, data: { status: "CANCELLED", cancelReason: reason, updatedById: a.user.id } });
  await wmsAudit(tx, a, "PR_CANCELLED", "purchase_request", id, pr.prNo, { previous: { status: pr.status }, next: { status: "CANCELLED" }, remarks: reason });
  await logTransfer(tx, a, { from: "WMS", to: "PURCHASE", message: "Purchase request cancelled", source: { type: "material_requisition", id: pr.mrs.id, ref: pr.mrs.mrsNo }, target: { type: "purchase_request", id, ref: pr.prNo }, detail: reason }, now);
  await refreshMrs(tx, a, pr.mrs.id, now);
}
