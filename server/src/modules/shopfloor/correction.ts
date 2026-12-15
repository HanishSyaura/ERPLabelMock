import { errors } from "../../lib/errors";
import type { Tx } from "../../lib/prisma";
import { D, q, type Qty } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import { oqcAvailability } from "../qc/inspection.service";
import type { Actor } from "./session.service";
import { processQuantities, WORKABLE_WO } from "./state";
import { prepareWaste, wasteAudit, type PreparedWaste, type WasteLine } from "./waste";

/**
 * Supervisor correction of a recorded output entry. The entry is never edited:
 * the correction writes a REVERSAL row (its exact negative) and a CORRECTION
 * row with the right figures, or only the reversal when nothing was produced.
 *
 * Rules:
 * - Both rows keep the entry's machine, operator and production time, so output
 *   per day / machine / operator becomes right for when it was produced. Who
 *   corrected it, when and why is on the correction (assumption to confirm).
 * - An entry is corrected once; a wrong correction is corrected through its own row.
 * - The Job Order must still be open. Good output can't drop below what the next
 *   process already used or what was already offered to OQC, and an increase
 *   can't exceed the authorised quantity.
 */
const lineKey = (l: { type: string; qty: Qty | string; unit: string; defectCodeId?: string | null; remark?: string | null }) => [l.type, q(l.qty), l.unit, l.defectCodeId ?? "", l.remark ?? ""].join("|");

export async function correctOutput(tx: Tx, a: Actor, outputId: bigint, input: { goodQty: string | number; waste: WasteLine[]; reason: string }, now: Date) {
  const found = await tx.productionOutput.findUnique({ where: { id: outputId }, include: { session: { select: { workOrderId: true } } } });
  if (!found) throw errors.notFound("Output entry");
  const workOrderId = found.session.workOrderId;

  // Lock this step, then the next one (its output depends on ours), then the Job Order (completion, OQC Check In).
  const ids = await tx.workOrderProcess.findMany({ where: { workOrderId }, orderBy: { seq: "asc" }, select: { id: true } });
  const at = ids.findIndex((s) => s.id === found.woProcessId);
  for (const s of ids.slice(at, at + 2)) await tx.$queryRaw`SELECT id FROM work_order_processes WHERE id = ${s.id} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM work_orders WHERE id = ${workOrderId} FOR UPDATE`;

  const entry = await tx.productionOutput.findUniqueOrThrow({
    where: { id: outputId },
    include: { correctedBy: true, session: true, waste: { orderBy: { id: "asc" }, include: { defectCode: { select: { code: true } } } } },
  });
  if (entry.kind === "REVERSAL") throw errors.rule("NOT_CORRECTABLE", "This row cancels another entry. Correct the entry that stands instead.");
  if (entry.correctedBy) throw errors.rule("ALREADY_CORRECTED", "This entry was already corrected. Reload the page and correct the new entry.");
  const wo = await tx.workOrder.findUniqueOrThrow({ where: { id: workOrderId } });
  if (!WORKABLE_WO.has(wo.status) && wo.status !== "ON_HOLD") throw errors.rule("WO_CLOSED", `${wo.woNo} is ${wo.status.toLowerCase()}. Its output can't be corrected any more.`);

  const before: PreparedWaste[] = entry.waste.map((w) => ({ type: w.wasteType, qty: D(w.qty), unit: w.unit, rejectQty: D(w.rejectQty), formula: w.formula, defectCodeId: w.defectCodeId, defectCode: w.defectCode?.code ?? null, remark: w.remark }));
  const good = D(input.goodQty);
  const { lines: waste, reject } = await prepareWaste(tx, wo, input.waste, before);
  const oldGood = D(entry.goodQty);
  const oldReject = D(entry.rejectQty);
  const sameWaste = before.map(lineKey).sort().join("\n") === waste.map(lineKey).sort().join("\n");
  if (good.equals(oldGood) && reject.equals(oldReject) && sameWaste) throw errors.rule("NOTHING_CHANGED", "The figures are the same as the recorded ones.");

  const addGood = good.minus(oldGood);
  const addReject = reject.minus(oldReject);
  const steps = await tx.workOrderProcess.findMany({ where: { workOrderId }, orderBy: { seq: "asc" } });
  const idx = steps.findIndex((s) => s.id === entry.woProcessId);
  const step = steps[idx]!;
  const next = steps[idx + 1];
  const qty = processQuantities(wo, steps, step);
  const newGood = qty.good.plus(addGood);
  const newUsed = qty.previous ? newGood.plus(qty.reject).plus(addReject) : newGood;
  const grows = qty.previous ? addGood.plus(addReject).greaterThan(0) : addGood.greaterThan(0);
  if (grows && newUsed.greaterThan(qty.authorized)) {
    throw errors.rule("QTY_EXCEEDS_AUTHORIZED", `${qty.previous ? "Good + reject" : "Good output"} of this process would be ${q(newUsed)} ${wo.uom}; only ${q(qty.authorized)} is ${qty.previous ? "received from the previous process or authorised" : "authorised"}.`);
  }
  if (addGood.isNegative()) {
    if (next) {
      const floor = D(next.goodQty).plus(D(next.rejectQty)).minus(D(next.extraAllowedQty));
      if (newGood.lessThan(floor)) throw errors.rule("USED_BY_NEXT", `The next process already used ${q(floor)} ${wo.uom} of this output, so the good total can't drop to ${q(newGood)}. Correct the next process first.`);
    } else {
      const { offered } = await oqcAvailability(tx, workOrderId);
      if (newGood.lessThan(offered)) throw errors.rule("USED_BY_OQC", `${q(offered)} ${wo.uom} of this output was already offered to OQC, so the good total can't drop to ${q(newGood)}.`);
    }
  }

  const correction = await tx.productionCorrection.create({ data: { outputId, reason: input.reason, correctedById: a.user.id, correctedAt: now } });
  const write = async (kind: "REVERSAL" | "CORRECTION", g: Qty, r: Qty, lines: PreparedWaste[]) => {
    const row = await tx.productionOutput.create({
      data: {
        sessionId: entry.sessionId,
        woProcessId: entry.woProcessId,
        machineId: entry.machineId,
        operatorId: entry.operatorId,
        kind,
        goodQty: g,
        rejectQty: r,
        recordedAt: entry.recordedAt,
        deviceId: a.ctx.deviceId,
        correctionId: correction.id,
      },
    });
    if (lines.length) {
      await tx.productionWaste.createMany({
        data: lines.map((l) => ({
          outputId: row.id,
          sessionId: entry.sessionId,
          woProcessId: entry.woProcessId,
          machineId: entry.machineId,
          wasteType: l.type,
          defectCodeId: l.defectCodeId,
          qty: l.qty,
          unit: l.unit,
          rejectQty: l.rejectQty,
          formula: l.formula,
          remark: l.remark,
          recordedAt: entry.recordedAt,
        })),
      });
    }
  };
  await write("REVERSAL", oldGood.negated(), oldReject.negated(), before.map((l) => ({ ...l, qty: l.qty.negated(), rejectQty: l.rejectQty.negated() })));
  if (!good.isZero() || waste.length) await write("CORRECTION", good, reject, waste);

  const change = { goodQty: { increment: addGood }, rejectQty: { increment: addReject } };
  const session = await tx.productionSession.update({ where: { id: entry.sessionId }, data: change });
  await tx.workOrderProcess.update({ where: { id: step.id }, data: change });
  await recordAudit(tx, a.ctx, {
    module: "shopfloor",
    action: "OUTPUT_CORRECTED",
    entityType: "production_session",
    entityId: session.id,
    recordRef: `${session.sessionNo} · ${wo.woNo}`,
    previous: { good: q(oldGood), reject: q(oldReject), waste: wasteAudit(before) },
    next: { good: q(good), reject: q(reject), waste: wasteAudit(waste), sessionGood: q(session.goodQty), sessionReject: q(session.rejectQty), processGood: q(newGood) },
    remarks: input.reason,
  });
  return { sessionNo: session.sessionNo, good: q(good), reject: q(reject), sessionGood: q(session.goodQty), sessionReject: q(session.rejectQty), processGood: q(newGood) };
}
