import type { Db } from "../../lib/prisma";
import { q } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { BOM_CODE, partCodeOf } from "../bom/art-no";

/**
 * Traceability both ways: a material lot, ink batch or shipping label leads to
 * its Job Orders (so does a roll), and a Job Order shows everything that went in and came out.
 * Lots are what was typed or scanned at issue; nothing is guessed.
 */
const MAX_JOBS = 50;

export async function trace(db: Db, code: string) {
  const [roll, wo, pjo, label, batch, insp, issued, inBatches, iqc, epc] = await Promise.all([
    db.productionRoll.findUnique({ where: { rollNo: code }, select: { workOrderId: true } }),
    db.workOrder.findUnique({ where: { woNo: code }, select: { id: true } }),
    db.productionJobOrder.findUnique({ where: { pjoNo: code }, select: { workOrders: { select: { id: true } } } }),
    db.shippingLabel.findUnique({ where: { labelNo: code }, select: { inspection: { select: { workOrderId: true } } } }),
    db.inkBatch.findUnique({ where: { batchNo: code }, select: { id: true } }),
    db.qcInspection.findUnique({ where: { inspNo: code }, select: { workOrderId: true, lotRef: true } }),
    db.materialTransaction.findMany({ where: { lotRef: code }, select: { workOrderId: true }, distinct: ["workOrderId"] }),
    db.inkBatchComponent.findMany({ where: { lotRef: code }, select: { batchId: true } }),
    db.qcInspection.findMany({ where: { type: "IQC", lotRef: code }, orderBy: { checkedInAt: "desc" }, select: { id: true, inspNo: true, status: true, supplierName: true, qty: true, uom: true, checkedInAt: true, material: { select: { code: true, description: true } } } }),
    db.epcTag.findUnique({ where: { epcNo: code }, select: { transactions: { select: { workOrderId: true } } } }),
  ]);
  const batchIds = [...(batch ? [batch.id] : []), ...inBatches.map((b) => b.batchId)];
  const inked = batchIds.length ? await db.inkBatchTransaction.findMany({ where: { batchId: { in: batchIds }, workOrderId: { not: null } }, select: { workOrderId: true }, distinct: ["workOrderId"] }) : [];
  // An IQC number leads on to the jobs that got its lot.
  const viaIqc = insp?.lotRef ? await db.materialTransaction.findMany({ where: { lotRef: insp.lotRef }, select: { workOrderId: true }, distinct: ["workOrderId"] }) : [];
  const found = [roll && "Roll", epc && "EPC", wo && "Job Order", pjo && "Production Job Order", label && "Shipping label", batch && "Ink batch", insp && "Inspection", (issued.length || iqc.length || inBatches.length) && "Material lot"].filter((x): x is string => !!x);
  const ids = [...new Set([roll?.workOrderId, wo?.id, ...(pjo?.workOrders.map((w) => w.id) ?? []), label?.inspection.workOrderId, insp?.workOrderId, ...issued.map((x) => x.workOrderId), ...(epc?.transactions.map((x) => x.workOrderId) ?? []), ...viaIqc.map((x) => x.workOrderId), ...inked.map((x) => x.workOrderId)].filter((x): x is string => !!x))];
  const jobs = await Promise.all(ids.slice(0, MAX_JOBS).map((id) => jobTrace(db, id)));
  return { code, found, lots: iqc.map((l) => ({ ...l, qty: q(l.qty) })), jobs: jobs.sort((a, b) => a.woNo.localeCompare(b.woNo)), totalJobs: ids.length };
}

async function jobTrace(db: Db, id: string) {
  const w = await db.workOrder.findUniqueOrThrow({
    where: { id },
    include: {
      pjo: { select: { id: true, pjoNo: true, customerRef: true, bom: { select: BOM_CODE }, artworkRevision: { select: { revisionNo: true, labelDescription: true } }, product: { select: { customerName: true } }, masterCardRevision: { select: { revisionNo: true } } } },
      sessions: { orderBy: { checkInAt: "asc" }, include: { machine: { select: { code: true } }, woProcess: { select: { process: { select: { name: true } } } } } },
      inkUsages: { orderBy: { id: "asc" }, include: { batch: { select: { batchNo: true, name: true, uom: true, components: { select: { materialCode: true, lotRef: true }, orderBy: { lineNo: "asc" } } } } } },
      processInspections: { orderBy: { inspectedAt: "asc" }, select: { id: true, inspNo: true, kind: true, result: true, inspectedAt: true } },
      inspections: { orderBy: { checkedInAt: "asc" }, select: { id: true, inspNo: true, status: true, qty: true, uom: true, checkedInAt: true, labels: { orderBy: { labelNo: "asc" }, select: { labelNo: true, status: true } } } },
      rolls: { orderBy: { rollNo: "asc" }, include: { woProcess: { select: { process: { select: { name: true } } } }, parents: { select: { parent: { select: { rollNo: true } } } } } },
      ncrs: { orderBy: { raisedAt: "asc" }, select: { id: true, ncrNo: true, title: true, status: true } },
    },
  });
  const moves = await db.materialTransaction.findMany({ where: { workOrderId: id }, orderBy: { id: "asc" }, include: { material: { select: { code: true, description: true } }, epc: { select: { epcNo: true } } } });
  const lots = new Map<string, { epcs: string[]; code: string; description: string; lotRef: string | null; uom: string; materialId: string; issued: number; back: number }>();
  for (const m of moves) {
    const key = `${m.materialId}|${m.lotRef ?? ""}|${m.uom}`;
    const g = lots.get(key) ?? { epcs: [], code: m.material.code, description: m.material.description, lotRef: m.lotRef, uom: m.uom, materialId: m.materialId, issued: 0, back: 0 };
    if (m.type === "ISSUE" || m.type === "ADDITIONAL_ISSUE") g.issued += Number(m.qty);
    else g.back += Number(m.qty);
    if (m.epc && !g.epcs.includes(m.epc.epcNo)) g.epcs.push(m.epc.epcNo);
    lots.set(key, g);
  }
  const refs = [...lots.values()].flatMap((l) => (l.lotRef ? [l.lotRef] : []));
  const iqc = refs.length ? await db.qcInspection.findMany({ where: { type: "IQC", lotRef: { in: refs } }, orderBy: { checkedInAt: "desc" }, select: { inspNo: true, status: true, materialId: true, lotRef: true } }) : [];
  const names = await userNames(db, w.sessions.map((s) => s.operatorId));
  const inks = new Map<string, { batchNo: string; name: string; uom: string; used: number; components: { materialCode: string; lotRef: string | null }[] }>();
  for (const t of w.inkUsages) {
    const g = inks.get(t.batchId) ?? { batchNo: t.batch.batchNo, name: t.batch.name, uom: t.batch.uom, used: 0, components: t.batch.components };
    g.used += (t.type === "RETURN" ? -1 : 1) * Number(t.qty);
    inks.set(t.batchId, g);
  }
  return {
    id: w.id,
    woNo: w.woNo,
    status: w.status,
    quantity: q(w.quantity),
    uom: w.uom,
    pjo: { id: w.pjo.id, pjoNo: w.pjo.pjoNo },
    customer: w.pjo.product?.customerName ?? null,
    customerRef: w.pjo.customerRef,
    fatherCode: partCodeOf(w.pjo.bom),
    labelDescription: w.pjo.artworkRevision.labelDescription,
    artworkRevision: w.pjo.artworkRevision.revisionNo,
    masterCardRevision: w.pjo.masterCardRevision?.revisionNo ?? null,
    materials: [...lots.values()].map(({ materialId, issued, back, ...l }) => ({ ...l, issued: q(issued.toFixed(4)), back: q(back.toFixed(4)), iqc: iqc.find((x) => x.lotRef === l.lotRef && x.materialId === materialId) ?? null })),
    inks: [...inks.values()].map((i) => ({ ...i, used: q(i.used.toFixed(4)) })),
    sessions: w.sessions.map((s) => ({ id: s.id, sessionNo: s.sessionNo, process: s.woProcess.process.name, machine: s.machine.code, operator: names.get(s.operatorId) ?? null, checkInAt: s.checkInAt, checkOutAt: s.checkOutAt, good: q(s.goodQty), reject: q(s.rejectQty) })),
    processInspections: w.processInspections,
    oqc: w.inspections.map(({ labels, qty, ...i }) => ({ ...i, qty: q(qty), labels })),
    rolls: w.rolls.map((x) => ({ id: x.id, rollNo: x.rollNo, process: x.woProcess.process.name, qty: q(x.qty), uom: x.uom, location: x.location, status: x.status, from: x.parents.map((l) => l.parent.rollNo).sort() })),
    ncrs: w.ncrs,
  };
}
