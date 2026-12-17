import { D, q, ZERO, type Qty } from "../../lib/qty";
import { errors } from "../../lib/errors";
import type { DbOrTx } from "../../lib/prisma";
import { cardRequirement } from "../bom/product.service";

/**
 * Yield and reconciliation of one Job Order (end-user review 2026-12-17).
 * The one place that balances quantities from start to finish; nothing stored.
 *
 * Process: every step is in the Job Order's unit. Input of a step = good output
 * of the step before; once the step is completed, input − good − reject is not
 * accounted for (a missing quantity, or output recorded on the wrong step).
 * Yield = good ÷ (good + reject). Planned waste (matrix, trim) is listed in its
 * own unit and never balanced against labels.
 *
 * Material: per Component Code, used = issued + additional − returned − rejected
 * − scrapped; expected = the Master Card need (net + allowance) for the final
 * good output, from the card frozen on the order (requirement.ts). Variance =
 * used − expected. A part without a calculation has no expected / variance.
 *
 * Warning: `Process.unaccountedWarnPct` (optional, none shipped) marks a
 * completed step whose unaccounted quantity is above that % of its input.
 */
const pct = (part: Qty, whole: Qty) => (whole.isZero() ? null : q(part.div(whole).times(100).toDecimalPlaces(2)));

export async function jobReconciliation(db: DbOrTx, workOrderId: string) {
  const wo = await db.workOrder.findUnique({
    where: { id: workOrderId },
    include: {
      pjo: { select: { masterCardRevisionId: true } },
      processes: { orderBy: { seq: "asc" }, include: { process: { select: { name: true, unaccountedWarnPct: true } } } },
    },
  });
  if (!wo) throw errors.notFound("Job Order");

  const waste = await db.productionWaste.groupBy({
    by: ["woProcessId", "wasteType", "unit"],
    where: { woProcessId: { in: wo.processes.map((p) => p.id) }, wasteType: { in: ["MATRIX", "TRIM"] } },
    _sum: { qty: true },
  });

  const steps = wo.processes.map((p, i) => {
    const previous = i > 0 ? wo.processes[i - 1]! : null;
    const good = D(p.goodQty);
    const reject = D(p.rejectQty);
    const input = previous ? D(previous.goodQty).plus(D(p.extraAllowedQty)) : null;
    const completed = p.status === "COMPLETED";
    const rest = input ? input.minus(good).minus(reject) : null;
    const unaccounted = completed && rest ? rest : null;
    const warnPct = p.process.unaccountedWarnPct;
    const unaccountedPct = unaccounted && input ? pct(unaccounted.abs(), input) : null;
    return {
      seq: p.seq,
      process: p.process.name,
      status: p.status,
      input: input ? q(input) : null,
      good: q(good),
      reject: q(reject),
      yieldPct: pct(good, good.plus(reject)),
      /** Still to be processed (step not completed). */
      waiting: !completed && rest ? q(rest) : null,
      unaccounted: unaccounted ? q(unaccounted) : null,
      unaccountedPct,
      warnPct: warnPct ? q(warnPct) : null,
      warn: unaccounted !== null && !unaccounted.isZero() && warnPct !== null && unaccountedPct !== null && D(unaccountedPct).greaterThan(warnPct),
      plannedWaste: waste.filter((w) => w.woProcessId === p.id).map((w) => ({ type: w.wasteType, qty: q(D(w._sum.qty)), unit: w.unit })),
    };
  });

  const first = wo.processes[0];
  const last = wo.processes[wo.processes.length - 1];
  const finalGood = last ? D(last.goodQty) : ZERO;
  const started = first ? D(first.goodQty).plus(D(first.rejectQty)) : ZERO;

  const lines = await db.mrsLine.findMany({ where: { mrs: { workOrderId, status: { not: "CANCELLED" } } }, include: { sonCode: { select: { sonCode: true } } }, orderBy: { lineNo: "asc" } });
  const need = wo.pjo.masterCardRevisionId && finalGood.greaterThan(0) ? await cardRequirement(db, wo.pjo.masterCardRevisionId, { qty: finalGood, uom: wo.uom }) : null;
  const needOf = new Map(need?.lines.map((l) => [l.sonCode, l]) ?? []);
  const byPart = new Map<string, { sonCode: string | null; materialCode: string; materialDescription: string; uom: string; issued: Qty; returned: Qty; rejected: Qty; scrapped: Qty }>();
  for (const l of lines) {
    const k = `${l.sonCode?.sonCode ?? l.materialCode}|${l.uom}`;
    const row = byPart.get(k) ?? { sonCode: l.sonCode?.sonCode ?? null, materialCode: l.materialCode, materialDescription: l.materialDescription, uom: l.uom, issued: ZERO, returned: ZERO, rejected: ZERO, scrapped: ZERO };
    row.issued = row.issued.plus(D(l.issuedQty)).plus(D(l.additionalQty));
    row.returned = row.returned.plus(D(l.returnedQty));
    row.rejected = row.rejected.plus(D(l.rejectedQty));
    row.scrapped = row.scrapped.plus(D(l.scrappedQty));
    byPart.set(k, row);
  }
  const material = [...byPart.values()].map((m) => {
    const used = m.issued.minus(m.returned).minus(m.rejected).minus(m.scrapped);
    const n = m.sonCode ? needOf.get(m.sonCode) : undefined;
    const expected = n?.total && n.uom === m.uom ? D(n.total) : null;
    const variance = expected ? used.minus(expected) : null;
    return {
      sonCode: m.sonCode,
      materialCode: m.materialCode,
      materialDescription: m.materialDescription,
      uom: m.uom,
      issued: q(m.issued),
      returned: q(m.returned),
      rejected: q(m.rejected),
      scrapped: q(m.scrapped),
      used: q(used),
      expected: expected ? q(expected) : null,
      variance: variance ? q(variance) : null,
      variancePct: variance && expected ? pct(variance, expected) : null,
      missing: expected ? [] : !finalGood.greaterThan(0) ? ["good output of the last process"] : !n ? ["a Master Card calculation for this part"] : n.missing.length ? n.missing : [`the need in ${m.uom}`],
    };
  });

  return {
    workOrder: { id: wo.id, woNo: wo.woNo, status: wo.status, quantity: q(wo.quantity), uom: wo.uom },
    summary: {
      target: q(wo.quantity),
      started: q(started),
      finalGood: q(finalGood),
      reject: q(wo.processes.reduce((s, p) => s.plus(D(p.rejectQty)), ZERO)),
      unaccounted: q(steps.reduce((s, x) => (x.unaccounted ? s.plus(D(x.unaccounted)) : s), ZERO)),
      /** Final good ÷ what the first process made (good + reject). */
      overallYieldPct: pct(finalGood, started),
      achievementPct: pct(finalGood, D(wo.quantity)),
    },
    steps,
    material,
    formulas: {
      unaccounted: "Input (good of the previous process + extra authorised) − good − reject, once the process is completed",
      yield: "Good ÷ (good + reject)",
      overallYield: "Final good ÷ (good + reject of the first process)",
      materialUsed: "Issued + additional − returned − rejected − scrapped",
      expected: "Master Card need (net + set-up + running allowance) for the final good output",
    },
  };
}

/** Completed steps of open Job Orders whose unaccounted quantity is above the process's warning %. */
export async function unaccountedWarnings(db: DbOrTx) {
  const steps = await db.workOrderProcess.findMany({
    where: { status: "COMPLETED", process: { unaccountedWarnPct: { not: null } }, workOrder: { status: { notIn: ["CANCELLED"] }, pjo: { status: { not: "CLOSED" } } } },
    select: { workOrderId: true },
    distinct: ["workOrderId"],
    take: 100,
  });
  const out: { workOrderId: string; woNo: string; seq: number; process: string; unaccounted: string; unaccountedPct: string; uom: string }[] = [];
  for (const s of steps) {
    const r = await jobReconciliation(db, s.workOrderId);
    for (const x of r.steps) if (x.warn) out.push({ workOrderId: r.workOrder.id, woNo: r.workOrder.woNo, seq: x.seq, process: x.process, unaccounted: x.unaccounted!, unaccountedPct: x.unaccountedPct!, uom: r.workOrder.uom });
  }
  return out;
}
