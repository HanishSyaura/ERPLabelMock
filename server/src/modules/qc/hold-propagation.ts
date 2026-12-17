import type { Tx } from "../../lib/prisma";
import type { DbOrTx } from "../../lib/prisma";
import { recordAudit } from "../audit/audit.service";
import type { Actor } from "../shopfloor/session.service";

/**
 * Quality hold propagation (end-user review 2026-12-17). The one place where a
 * QC decision moves to the things that came out of the inspected lot.
 *
 * OQC: when a lot fails (waiting for a disposition), every OPEN roll its Job
 * Order's last process made goes on HOLD, marked with the inspection
 * (`heldByInspectionId`): nothing of the job moves while QC decides. Assumption:
 * an OQC lot is not tied to particular rolls, so all open finished rolls of the
 * job are held. The rolls come back (RELEASED) only when the lot is accepted
 * (USE_AS_IS) or its reinspection after rework passes / is accepted; REJECT
 * keeps them held for the supervisor. A roll held by hand is never touched.
 *
 * IQC: a lot that is failed, rejected or returned after it was already issued
 * is listed with the open Job Orders it went to (`heldLotsInProduction`, a
 * notification). Holding those jobs stays a person's decision.
 */
export async function holdRollsForOqc(tx: Tx, a: Actor, insp: { id: string; inspNo: string; workOrderId: string | null }, now: Date) {
  if (!insp.workOrderId) return 0;
  const last = await tx.workOrderProcess.findFirst({ where: { workOrderId: insp.workOrderId }, orderBy: { seq: "desc" }, select: { id: true } });
  if (!last) return 0;
  const rolls = await tx.productionRoll.findMany({ where: { workOrderId: insp.workOrderId, woProcessId: last.id, status: "OPEN" }, select: { id: true, rollNo: true } });
  for (const r of rolls) {
    await tx.productionRoll.update({ where: { id: r.id }, data: { status: "HOLD", heldByInspectionId: insp.id, events: { create: { type: "HELD", note: `QC hold: ${insp.inspNo} failed`, createdAt: now, createdById: a.user.id } } } });
  }
  if (rolls.length) await recordAudit(tx, a.ctx, { module: "qc", action: "QC_HOLD_ROLLS", entityType: "qc_inspection", entityId: insp.id, recordRef: insp.inspNo, next: { held: rolls.map((r) => r.rollNo) } });
  return rolls.length;
}

/** Rolls held by this inspection or the one it reinspects come back when the lot is good. */
export async function releaseRollsForOqc(tx: Tx, a: Actor, insp: { id: string; inspNo: string; reinspectionOfId: string | null }, now: Date) {
  const ids = [insp.id, ...(insp.reinspectionOfId ? [insp.reinspectionOfId] : [])];
  const rolls = await tx.productionRoll.findMany({ where: { heldByInspectionId: { in: ids }, status: "HOLD" }, select: { id: true, rollNo: true } });
  for (const r of rolls) {
    await tx.productionRoll.update({ where: { id: r.id }, data: { status: "OPEN", heldByInspectionId: null, events: { create: { type: "RELEASED", note: `QC release: ${insp.inspNo}`, createdAt: now, createdById: a.user.id } } } });
  }
  if (rolls.length) await recordAudit(tx, a.ctx, { module: "qc", action: "QC_RELEASE_ROLLS", entityType: "qc_inspection", entityId: insp.id, recordRef: insp.inspNo, next: { released: rolls.map((r) => r.rollNo) } });
  return rolls.length;
}

/** IQC lots no longer good that were already issued to Job Orders still open. */
export async function heldLotsInProduction(db: DbOrTx) {
  const bad = await db.qcInspection.findMany({ where: { type: "IQC", status: { in: ["PENDING_DISPOSITION", "REJECTED", "RETURNED"] }, lotRef: { not: null } }, orderBy: { checkedInAt: "desc" }, take: 100, select: { id: true, inspNo: true, status: true, lotRef: true, materialId: true, material: { select: { code: true } } } });
  const out: { inspectionId: string; inspNo: string; status: string; lotRef: string; material: string; jobs: { id: string; woNo: string }[] }[] = [];
  for (const i of bad) {
    const tx = await db.materialTransaction.findMany({ where: { materialId: i.materialId!, lotRef: i.lotRef!, type: { in: ["ISSUE", "ADDITIONAL_ISSUE"] } }, distinct: ["workOrderId"], select: { workOrderId: true } });
    if (!tx.length) continue;
    const jobs = await db.workOrder.findMany({ where: { id: { in: tx.map((t) => t.workOrderId) }, status: { notIn: ["COMPLETED", "CANCELLED"] } }, select: { id: true, woNo: true }, orderBy: { woNo: "asc" } });
    if (!jobs.length) continue;
    out.push({ inspectionId: i.id, inspNo: i.inspNo, status: i.status, lotRef: i.lotRef!, material: i.material?.code ?? "", jobs });
  }
  return out;
}
