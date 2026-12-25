import { Prisma, type MaterialTxnType, type MrsLine, type QcStatus, type ReasonCategory } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { D, maxQ, q, ZERO } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import { cardRequirement } from "../bom/product.service";
import { moveStock, releaseMrs, sendToWms } from "../wms/stock.service";
import { applyEpc, epcForMovement } from "./epc.service";
import type { Actor } from "./orders.service";

/**
 * Material Requisition Sheet (MRS) per Job Order and its material movements:
 * issue, additional issue, return, reject and scrap. Movements are
 * append-only transactions; the MRS line keeps running totals updated in the
 * same database transaction.
 *
 * Rules (defaults until the factory confirms otherwise, see DEVELOPMENT_PLAN):
 * - MRS lines come only from the BOM revision frozen on the released PJO.
 * - The suggested request is what the Master Card frozen on the PJO calculates
 *   (net + setup + running waste, bom/requirement.ts) less what is already
 *   requested; the planner may change it. The calculation is kept on the line.
 * - Normal issue is limited to the requested quantity. Anything more is an
 *   Additional Issue with a reason, allowed once the request is fully issued.
 * - Return, reject and scrap can't exceed what is still out on the line
 *   (issued + additional - returned - rejected - scrapped).
 * - A scanned EPC names the unit that moved and gives its lot (epc.service.ts).
 */

const TXN_SEQUENCE: Record<MaterialTxnType, string> = { ISSUE: "ISS", ADDITIONAL_ISSUE: "MAI", RETURN: "MRR", REJECT: "MRJ", SCRAP: "SCR" };
const TXN_LABEL: Record<MaterialTxnType, string> = { ISSUE: "Issue", ADDITIONAL_ISSUE: "Additional issue", RETURN: "Return", REJECT: "Reject", SCRAP: "Scrap" };
const ACTIVE_WO = ["PLANNED", "RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED"];

const audit = (tx: Tx, a: Actor, action: string, entityType: string, id: string, ref: string, extra: { previous?: unknown; next?: unknown; remarks?: string | null } = {}) =>
  recordAudit(tx, a.ctx, { module: "planning", action, entityType, entityId: id, recordRef: ref, ...extra });

export function lineBalances(l: Pick<MrsLine, "requestedQty" | "issuedQty" | "additionalQty" | "returnedQty" | "rejectedQty" | "scrappedQty">) {
  const issued = D(l.issuedQty);
  const additional = D(l.additionalQty);
  const out = issued.plus(additional).minus(D(l.returnedQty)).minus(D(l.rejectedQty)).minus(D(l.scrappedQty));
  return { remainingToIssue: maxQ(D(l.requestedQty).minus(issued), ZERO), onHand: maxQ(out, ZERO) };
}

export function lineView(l: MrsLine & { sonCode?: { sonCode: string } | null }) {
  const b = lineBalances(l);
  return {
    id: l.id,
    lineNo: l.lineNo,
    sonCode: l.sonCode?.sonCode ?? null,
    materialId: l.materialId,
    materialCode: l.materialCode,
    materialDescription: l.materialDescription,
    uom: l.uom,
    requested: q(l.requestedQty),
    /** Calculated need of the whole Job Order when the MRS was raised; null = entered by hand. */
    calculated: l.calcNetQty && l.calcSetupQty && l.calcRunningQty
      ? { net: q(l.calcNetQty), setup: q(l.calcSetupQty), running: q(l.calcRunningQty), total: q(D(l.calcNetQty).plus(D(l.calcSetupQty)).plus(D(l.calcRunningQty))) }
      : null,
    issued: q(l.issuedQty),
    additional: q(l.additionalQty),
    returned: q(l.returnedQty),
    rejected: q(l.rejectedQty),
    scrapped: q(l.scrappedQty),
    remainingToIssue: q(b.remainingToIssue),
    onHand: q(b.onHand),
  };
}

/** MRS material of a Job Order for its handheld screen, with the lots the WMS booked (null = the WMS does not handle this MRS). */
export async function jobMaterial(db: DbOrTx, workOrderId: string) {
  const lines = await db.mrsLine.findMany({
    where: { mrs: { workOrderId, status: { not: "CANCELLED" } } },
    orderBy: [{ mrs: { mrsNo: "asc" } }, { lineNo: "asc" }],
    include: { mrs: { select: { mrsNo: true, wmsStatus: true } }, bookings: { orderBy: { lot: { receivedAt: "asc" } }, select: { qty: true, lot: { select: { lotRef: true } } } } },
  });
  return lines.map((l) => ({
    lineId: l.id,
    mrsId: l.mrsId,
    mrsNo: l.mrs.mrsNo,
    materialCode: l.materialCode,
    materialDescription: l.materialDescription,
    uom: l.uom,
    requested: q(l.requestedQty),
    issued: q(l.issuedQty),
    remainingToIssue: q(lineBalances(l).remainingToIssue),
    booked: l.mrs.wmsStatus ? l.bookings.map((b) => ({ lotRef: b.lot.lotRef, qty: q(b.qty) })) : null,
  }));
}

/** Up to the decimals of the unit (UoM Master); a unit not in the master keeps its decimals. */
export const roundUp = (v: Prisma.Decimal, decimals: number | undefined) => (decimals === undefined ? v : v.toDecimalPlaces(decimals, Prisma.Decimal.ROUND_UP));

/** Calculated material of a Job Order from the Master Card frozen on its order. */
const requirementOf = (db: DbOrTx, wo: { quantity: Prisma.Decimal; uom: string; pjo: { masterCardRevisionId: string | null } }) =>
  wo.pjo.masterCardRevisionId ? cardRequirement(db, wo.pjo.masterCardRevisionId, { qty: wo.quantity, uom: wo.uom }) : Promise.resolve(null);

/** BOM lines a new MRS can request for a Job Order, with what earlier MRS already requested. */
export async function mrsTemplate(db: DbOrTx, workOrderId: string) {
  const wo = await db.workOrder.findUnique({
    where: { id: workOrderId },
    include: { pjo: { include: { componentRevision: { include: { lines: { orderBy: { lineNo: "asc" }, include: { sonCode: true, material: true } } } } } } },
  });
  if (!wo) throw errors.notFound("Job Order");
  const requested = await db.mrsLine.groupBy({ by: ["sonCodeId"], where: { mrs: { workOrderId, status: { not: "CANCELLED" } } }, _sum: { requestedQty: true } });
  const already = new Map(requested.map((r) => [r.sonCodeId, D(r._sum.requestedQty)]));
  const need = await requirementOf(db, wo);
  // Decimals per unit (UoM Master): 0.4 core is asked as 1 core, never less than the need.
  const units = new Map((await db.unitOfMeasure.findMany({ select: { code: true, decimals: true } })).map((u) => [u.code, u.decimals]));
  const needOf = new Map(need?.lines.map((l) => [l.sonCode, l]) ?? []);
  return {
    workOrder: { id: wo.id, woNo: wo.woNo, status: wo.status, quantity: q(wo.quantity), uom: wo.uom },
    pjo: { id: wo.pjo.id, pjoNo: wo.pjo.pjoNo, status: wo.pjo.status, componentRevision: wo.pjo.componentRevision?.revisionNo ?? null },
    /** Master Card the need was calculated from; null = this order has no Master Card. */
    requirement: need ? { masterCard: need.masterCard, labels: need.labels, allowance: need.allowance } : null,
    lines:
      wo.pjo.componentRevision?.lines.map((l) => {
        const n = needOf.get(l.sonCode.sonCode);
        const requestedSoFar = already.get(l.sonCodeId) ?? ZERO;
        return {
          sonCodeId: l.sonCodeId,
          sonCode: l.sonCode.sonCode,
          materialId: l.materialId,
          materialCode: l.materialCode,
          materialDescription: l.materialDescription,
          bomQty: l.quantity ? q(l.quantity) : null,
          uom: l.uom ?? l.material.uom,
          alreadyRequested: q(requestedSoFar),
          need: n ? { qpaSource: n.qpaSource, net: n.net, setup: n.setup, running: n.running, total: n.total, formula: n.formula, missing: n.missing } : null,
          /** What is still to request; null = can't be calculated, enter it by hand. */
          suggestedQty: n?.total ? q(roundUp(maxQ(D(n.total).minus(requestedSoFar), ZERO), units.get(l.uom ?? l.material.uom))) : null,
        };
      }) ?? [],
  };
}

export interface MrsInput {
  workOrderId: string;
  remarks?: string | null;
  lines: { sonCodeId: string; requestedQty: string | number }[];
}

export async function createMrs(tx: Tx, a: Actor, input: MrsInput, now: Date) {
  await tx.$queryRaw`SELECT id FROM work_orders WHERE id = ${input.workOrderId} FOR UPDATE`;
  const wo = await tx.workOrder.findUnique({
    where: { id: input.workOrderId },
    include: { pjo: { include: { componentRevision: { include: { lines: { include: { material: true, sonCode: { select: { sonCode: true } } } } } } } } },
  });
  if (!wo) throw errors.notFound("Job Order");
  if (!ACTIVE_WO.includes(wo.status)) throw errors.rule("WO_NOT_ACTIVE", `${wo.woNo} is ${wo.status.toLowerCase().replace(/_/g, " ")}; material can't be requested for it.`);
  if (wo.pjo.status !== "RELEASED") throw errors.rule("PJO_NOT_RELEASED", `Release ${wo.pjo.pjoNo} first: the MRS uses the BOM revision frozen at release.`);
  const bomLines = wo.pjo.componentRevision?.lines ?? [];
  if (!bomLines.length) throw errors.rule("NO_COMPONENTS", `${wo.pjo.pjoNo} has no materials to request.`);
  if (!input.lines.length) throw errors.validation([{ path: "lines", message: "Request at least one material" }]);
  const bySon = new Map(bomLines.map((l) => [l.sonCodeId, l]));
  const seen = new Set<string>();
  input.lines.forEach((l, i) => {
    if (!bySon.has(l.sonCodeId)) throw errors.validation([{ path: `lines.${i}.sonCodeId`, message: "Choose a material from the frozen BOM revision" }]);
    if (seen.has(l.sonCodeId)) throw errors.validation([{ path: `lines.${i}.sonCodeId`, message: "Each BOM line once per MRS" }]);
    seen.add(l.sonCodeId);
  });
  const needOf = new Map((await requirementOf(tx, wo))?.lines.map((l) => [l.sonCode, l]) ?? []);
  const mrsNo = await nextNumber(tx, "MRS", now);
  const mrs = await tx.materialRequisition.create({
    data: {
      mrsNo,
      workOrderId: wo.id,
      remarks: input.remarks ?? null,
      createdById: a.user.id,
      updatedById: a.user.id,
      lines: {
        create: input.lines.map((l, i) => {
          const b = bySon.get(l.sonCodeId)!;
          const n = needOf.get(b.sonCode.sonCode);
          return {
            lineNo: i + 1,
            sonCodeId: b.sonCodeId,
            materialId: b.materialId,
            materialCode: b.materialCode,
            materialDescription: b.materialDescription,
            uom: b.uom ?? b.material.uom,
            requestedQty: D(l.requestedQty),
            ...(n?.total ? { calcNetQty: n.net, calcSetupQty: n.setup, calcRunningQty: n.running } : {}),
          };
        }),
      },
    },
  });
  await audit(tx, a, "MRS_CREATED", "material_requisition", mrs.id, mrsNo, {
    next: { woNo: wo.woNo, lines: input.lines.map((l) => ({ sonCode: bySon.get(l.sonCodeId)!.materialCode, requested: q(l.requestedQty) })) },
  });
  // One job per order: the WMS gets the request at once. Orders split into Job Orders send it by hand.
  if (!wo.pjo.splitJobs) await sendToWms(tx, a, mrs, now);
  return mrs;
}

/** The MRS of an order that is not split, made at its release from what the Master Card works out. */
export async function autoMrs(tx: Tx, a: Actor, workOrderId: string, remarks: string, now: Date) {
  const tpl = await mrsTemplate(tx, workOrderId);
  // A line that can't be worked out is left for the planner; the order's page names it.
  const lines = tpl.lines.filter((l) => l.suggestedQty && Number(l.suggestedQty) > 0).map((l) => ({ sonCodeId: l.sonCodeId, requestedQty: l.suggestedQty! }));
  return lines.length ? createMrs(tx, a, { workOrderId, remarks, lines }, now) : null;
}

/** An MRS that was not sent to the WMS when it was made. */
export async function requestFromWms(tx: Tx, a: Actor, id: string, now: Date) {
  const mrs = await lockMrs(tx, id);
  if (mrs.wmsStatus) throw errors.rule("MRS_SENT", `${mrs.mrsNo} was already sent to the WMS.`);
  if (mrs.status !== "OPEN" && mrs.status !== "PARTIALLY_ISSUED") throw errors.rule("MRS_CLOSED", `${mrs.mrsNo} has nothing left to request.`);
  await sendToWms(tx, a, mrs, now);
  await audit(tx, a, "MRS_SENT_TO_WMS", "material_requisition", id, mrs.mrsNo, { next: { wmsStatus: "REQUESTED" } });
}

async function lockMrs(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM material_requisitions WHERE id = ${id} FOR UPDATE`;
  const mrs = await tx.materialRequisition.findUnique({ where: { id }, include: { workOrder: { include: { pjo: true } } } });
  if (!mrs) throw errors.notFound("MRS");
  return mrs;
}

export async function cancelMrs(tx: Tx, a: Actor, id: string, reason: string | null, now: Date) {
  const mrs = await lockMrs(tx, id);
  if (mrs.status === "CANCELLED" || mrs.status === "CLOSED") throw errors.rule("MRS_CLOSED", `${mrs.mrsNo} is already ${mrs.status.toLowerCase()}.`);
  if (await tx.materialTransaction.count({ where: { mrsId: id } })) throw errors.rule("MRS_HAS_MOVEMENTS", "Material has already moved on this MRS. Return what is unused instead of cancelling.");
  if (!reason) throw errors.validation([{ path: "reason", message: "Give the reason for cancelling" }]);
  await tx.materialRequisition.update({ where: { id }, data: { status: "CANCELLED", updatedById: a.user.id } });
  await audit(tx, a, "MRS_CANCELLED", "material_requisition", id, mrs.mrsNo, { previous: { status: mrs.status }, next: { status: "CANCELLED" }, remarks: reason });
  await releaseMrs(tx, a, id, `${mrs.mrsNo} cancelled: ${reason}`, now);
}

export interface MovementInput {
  qty: string | number;
  lotRef?: string | null;
  /** EPC of the unit, scanned. An EPC scanned into the lot field counts too. */
  epcNo?: string | null;
  /** WMS issue / return document no., keyed in. */
  wmsRef?: string | null;
  reasonCodeId?: string | null;
  machineId?: string | null;
  woProcessId?: string | null;
  remarks?: string | null;
}

const REASON_FOR: Partial<Record<MaterialTxnType, ReasonCategory>> = { ADDITIONAL_ISSUE: "ADDITIONAL_ISSUE", REJECT: "REJECT", SCRAP: "SCRAP" };

/** One material movement on an MRS line. Call inside `idempotent()`. */
export async function recordMovement(tx: Tx, a: Actor, type: MaterialTxnType, lineId: string, input: MovementInput, now: Date) {
  const pre = await tx.mrsLine.findUnique({ where: { id: lineId }, select: { mrsId: true } });
  if (!pre) throw errors.notFound("MRS line");
  const mrs = await lockMrs(tx, pre.mrsId);
  const line = await tx.mrsLine.findUniqueOrThrow({ where: { id: lineId } });
  const qty = D(input.qty);
  const wo = mrs.workOrder;
  if (mrs.status === "CLOSED" || mrs.status === "CANCELLED") throw errors.rule("MRS_CLOSED", `${mrs.mrsNo} is ${mrs.status.toLowerCase()}. No more material can move on it.`);
  const { remainingToIssue, onHand } = lineBalances(line);
  const epc = await epcForMovement(tx, type, line, input);
  // The lot of a scanned unit is the one the WMS stock and IQC are asked about.
  let lotRef = epc ? (epc.lotRef ?? epc.typedLot) : input.lotRef?.trim() || null;

  if (type === "ISSUE" || type === "ADDITIONAL_ISSUE") {
    if (wo.status === "ON_HOLD") throw errors.rule("WO_ON_HOLD", `${wo.woNo} is on hold: ${wo.holdReason ?? "no reason given"}. Release the hold before issuing.`);
    if (!ACTIVE_WO.includes(wo.status)) throw errors.rule("WO_NOT_ACTIVE", `${wo.woNo} is ${wo.status.toLowerCase().replace(/_/g, " ")}; material can't be issued to it.`);
  }
  if (type === "ISSUE") {
    if (remainingToIssue.isZero()) throw errors.rule("FULLY_ISSUED", `${line.materialCode} is fully issued on ${mrs.mrsNo}. Use MRS Additional Issued for more.`);
    if (qty.greaterThan(remainingToIssue)) {
      throw errors.validation([{ path: "qty", message: `Only ${q(remainingToIssue)} ${line.uom} remains to issue. Use MRS Additional Issued for more.` }]);
    }
  }
  if (type === "ADDITIONAL_ISSUE" && !remainingToIssue.isZero()) {
    throw errors.rule("ISSUE_FIRST", `Issue the remaining ${q(remainingToIssue)} ${line.uom} of the request first; additional issue is for material beyond the MRS.`);
  }
  if (type === "RETURN" || type === "REJECT" || type === "SCRAP") {
    if (onHand.isZero()) throw errors.rule("NOTHING_OUT", `No ${line.materialCode} is out on ${mrs.mrsNo} to ${TXN_LABEL[type].toLowerCase()}.`);
    if (qty.greaterThan(onHand)) throw errors.validation([{ path: "qty", message: `Only ${q(onHand)} ${line.uom} is out on this line (issued minus returned, rejected and scrapped).` }]);
  }

  let reason: { id: string; code: string } | null = null;
  const category = REASON_FOR[type];
  if (category) {
    if (!input.reasonCodeId) throw errors.validation([{ path: "reasonCodeId", message: "Choose a reason" }]);
    const r = await tx.reasonCode.findUnique({ where: { id: input.reasonCodeId } });
    if (!r || r.category !== category || r.status !== "ACTIVE") throw errors.validation([{ path: "reasonCodeId", message: "Choose an active reason for this movement" }]);
    reason = { id: r.id, code: r.code };
  }
  let processName: string | null = null;
  if (type === "SCRAP") {
    if (input.woProcessId) {
      const step = await tx.workOrderProcess.findUnique({ where: { id: input.woProcessId }, include: { process: true } });
      if (!step || step.workOrderId !== wo.id) throw errors.validation([{ path: "woProcessId", message: `Choose a process of ${wo.woNo}` }]);
      processName = step.process.name;
    }
    if (input.machineId && !(await tx.machine.findUnique({ where: { id: input.machineId } }))) throw errors.validation([{ path: "machineId", message: "Choose a machine" }]);
  }

  const warnings: string[] = [];
  const viaWms = mrs.wmsStatus && (type === "ISSUE" || type === "ADDITIONAL_ISSUE" || type === "RETURN");
  if (viaWms) lotRef = await moveStock(tx, a, mrs.mrsNo, line, type, qty, lotRef, now);
  if (type === "ISSUE" || type === "ADDITIONAL_ISSUE") {
    const notes = await checkIssueLot(tx, line.materialId, lotRef);
    // The lot is known in the WMS stock: that IQC never saw it is no typing mistake.
    if (!viaWms) warnings.push(...notes);
  }

  const txnNo = await nextNumber(tx, TXN_SEQUENCE[type], now);
  const txn = await tx.materialTransaction.create({
    data: {
      txnNo,
      type,
      mrsId: mrs.id,
      mrsLineId: line.id,
      workOrderId: wo.id,
      materialId: line.materialId,
      qty,
      uom: line.uom,
      lotRef,
      epcId: epc?.id ?? null,
      wmsRef: input.wmsRef ?? null,
      reasonCodeId: reason?.id ?? null,
      machineId: type === "SCRAP" ? (input.machineId ?? null) : null,
      woProcessId: type === "SCRAP" ? (input.woProcessId ?? null) : null,
      remarks: input.remarks ?? null,
      createdById: a.user.id,
      createdAt: now,
    },
  });
  const field: Record<MaterialTxnType, keyof Prisma.MrsLineUpdateInput> = { ISSUE: "issuedQty", ADDITIONAL_ISSUE: "additionalQty", RETURN: "returnedQty", REJECT: "rejectedQty", SCRAP: "scrappedQty" };
  const updated = await tx.mrsLine.update({ where: { id: line.id }, data: { [field[type]]: { increment: qty } } });
  if (epc) await applyEpc(tx, type, epc, qty);
  else if (type === "RETURN" && (await tx.materialTransaction.count({ where: { mrsLineId: line.id, epcId: { not: null }, type: { in: ["ISSUE", "ADDITIONAL_ISSUE"] } } })))
    warnings.push("This material was issued by EPC. Scan the EPC when returning it, or that unit stays issued.");
  if (type === "ISSUE" || type === "ADDITIONAL_ISSUE") await recomputeMrsStatus(tx, mrs.id, a.user.id);
  await audit(tx, a, `MATERIAL_${type}`, "material_requisition", mrs.id, `${mrs.mrsNo} / ${txnNo}`, {
    next: { woNo: wo.woNo, material: line.materialCode, qty: q(qty), uom: line.uom, lotRef, epcNo: epc?.epcNo ?? null, wmsRef: input.wmsRef ?? null, reason: reason?.code ?? null, process: processName },
    remarks: input.remarks ?? null,
  });
  return { txnNo: txn.txnNo, type, mrsNo: mrs.mrsNo, line: lineView(updated), epcNo: epc?.epcNo ?? null, warnings };
}

const RELEASED_LOT: QcStatus[] = ["PASSED", "ACCEPTED"];
const LOT_STATE: Record<QcStatus, string> = {
  IN_INSPECTION: "is still in IQC inspection",
  PENDING_DISPOSITION: "failed IQC and waits for a disposition",
  REWORK: "is being reworked after IQC",
  REJECTED: "was rejected at IQC",
  RETURNED: "was returned to the supplier",
  PASSED: "passed IQC",
  ACCEPTED: "was accepted at IQC",
};

/**
 * The lot an issue names, against IQC. Part Master "Require IQC": only a lot
 * that passed (or was accepted) may be issued. Any part: a lot IQC holds or
 * turned away is never issued (Check In = QC hold); a lot IQC never saw is
 * issued with a warning, so a typing mistake is seen at once.
 */
export async function checkIssueLot(tx: Tx, materialId: string, lotRef: string | null | undefined): Promise<string[]> {
  const part = await tx.material.findUniqueOrThrow({ where: { id: materialId }, select: { requireIqc: true, code: true } });
  const lot = lotRef?.trim();
  if (!lot) {
    if (part.requireIqc) throw errors.validation([{ path: "lotRef", message: `${part.code} requires IQC: enter the lot / roll no. that passed IQC` }]);
    return [];
  }
  const seen = await tx.qcInspection.findMany({ where: { type: "IQC", materialId, lotRef: lot }, orderBy: { checkedInAt: "desc" }, select: { inspNo: true, status: true } });
  if (seen.some((i) => RELEASED_LOT.includes(i.status))) return [];
  if (seen.length) throw errors.rule("LOT_NOT_RELEASED", `Lot ${lot} of ${part.code} ${LOT_STATE[seen[0]!.status]} (${seen[0]!.inspNo}). It can't be issued.`);
  if (part.requireIqc) throw errors.rule("LOT_NOT_RELEASED", `Lot ${lot} of ${part.code} hasn't passed IQC. Check it in and out at IQC first.`);
  return [`Lot ${lot} of ${part.code} was never received at IQC. Check the lot / roll no. on the label.`];
}

/** IQC lots of a part, newest first, for the lot field of an issue. */
export async function iqcLots(tx: DbOrTx, materialId: string) {
  const rows = await tx.qcInspection.findMany({
    where: { type: "IQC", materialId, lotRef: { not: null } },
    orderBy: { checkedInAt: "desc" },
    take: 50,
    select: { inspNo: true, lotRef: true, status: true, qty: true, uom: true, checkedInAt: true, supplierName: true },
  });
  return rows.map((r) => ({ lotRef: r.lotRef!, inspectionNo: r.inspNo, status: r.status, issuable: RELEASED_LOT.includes(r.status), qty: q(r.qty), uom: r.uom, receivedAt: r.checkedInAt, supplier: r.supplierName }));
}

async function recomputeMrsStatus(tx: Tx, mrsId: string, userId: string) {
  const lines = await tx.mrsLine.findMany({ where: { mrsId } });
  const all = lines.every((l) => D(l.issuedQty).greaterThanOrEqualTo(D(l.requestedQty)));
  const any = lines.some((l) => D(l.issuedQty).greaterThan(0));
  await tx.materialRequisition.update({ where: { id: mrsId }, data: { status: all ? "ISSUED" : any ? "PARTIALLY_ISSUED" : "OPEN", updatedById: userId } });
}

// ---------------------------------------------------------------------------
// Reason codes
// ---------------------------------------------------------------------------

export async function createReason(tx: Tx, a: Actor, input: { category: ReasonCategory; code: string; description: string }) {
  const code = input.code.trim().toUpperCase();
  if (await tx.reasonCode.findUnique({ where: { category_code: { category: input.category, code } } })) {
    throw errors.validation([{ path: "code", message: `${code} already exists for this movement type` }]);
  }
  const r = await tx.reasonCode.create({ data: { category: input.category, code, description: input.description, createdById: a.user.id, updatedById: a.user.id } });
  await audit(tx, a, "REASON_CREATED", "reason_code", r.id, `${input.category} / ${code}`, { next: { description: input.description } });
  return r;
}

export async function updateReason(tx: Tx, a: Actor, id: string, input: { description?: string; status?: "ACTIVE" | "INACTIVE" }) {
  const r = await tx.reasonCode.findUnique({ where: { id } });
  if (!r) throw errors.notFound("Reason");
  const updated = await tx.reasonCode.update({ where: { id }, data: { ...input, updatedById: a.user.id } });
  await audit(tx, a, "REASON_UPDATED", "reason_code", id, `${r.category} / ${r.code}`, { previous: { description: r.description, status: r.status }, next: input });
  return updated;
}
