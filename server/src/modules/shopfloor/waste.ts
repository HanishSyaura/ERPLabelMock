import { z } from "zod";
import type { WasteType, WorkOrder } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import type { Tx } from "../../lib/prisma";
import { D, isQtyInput, q, ZERO, type Qty } from "../../lib/qty";
import { CONVERT_UNITS, type ConvertUnit } from "../bom/conversion";
import { cardConversion } from "../bom/product.service";

/**
 * Production waste by type and cause. The reject quantity of an output entry is
 * the sum of its waste lines, so a reject can't be recorded without saying why.
 *
 * Rules (assumptions to confirm with the client):
 * - Setup, running, splice and roll end waste are rejects. Running waste needs a
 *   defect from the Defect Master ("used in production"); for the other three
 *   the type itself is the cause and a defect is optional.
 * - Matrix and trim are planned by the die layout: recorded in the unit they
 *   were measured in, never counted as reject.
 * - Waste may be entered in the Job Order's unit or any unit the Master Card can
 *   convert. Converted pieces are rounded UP: a part label is never sellable.
 */
export const WASTE_TYPES: { code: WasteType; label: string; hint: string; planned: boolean; needsDefect: boolean }[] = [
  { code: "SETUP", label: "Setup", hint: "Make-ready before good labels", planned: false, needsDefect: false },
  { code: "RUNNING", label: "Running", hint: "Bad labels during the run", planned: false, needsDefect: true },
  { code: "SPLICE", label: "Splice", hint: "Cut out around a join", planned: false, needsDefect: false },
  { code: "ROLL_END", label: "Roll end", hint: "Left on the core", planned: false, needsDefect: false },
  { code: "MATRIX", label: "Matrix", hint: "Skeleton stripped after die cut", planned: true, needsDefect: false },
  { code: "TRIM", label: "Edge trim", hint: "Trimmed web edges", planned: true, needsDefect: false },
];
const TYPE = new Map(WASTE_TYPES.map((t) => [t.code, t]));
const WASTE_CODES = WASTE_TYPES.map((t) => t.code) as [WasteType, ...WasteType[]];

export const wasteLines = z
  .array(
    z.object({
      type: z.enum(WASTE_CODES, { message: "Choose the waste type" }),
      qty: z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)"),
      unit: z.string().trim().toUpperCase().min(1, "Choose the unit").max(10),
      defectCodeId: z.uuid().nullable().optional(),
      remark: z
        .string()
        .trim()
        .max(255)
        .nullable()
        .optional()
        .transform((v) => v || null),
    }),
  )
  .max(20, "At most 20 waste lines per entry")
  .default([]);
export type WasteLine = z.infer<typeof wasteLines>[number];

export interface PreparedWaste {
  type: WasteType;
  qty: Qty;
  unit: string;
  /** In the Job Order's unit; 0 for planned waste. */
  rejectQty: Qty;
  /** How a converted quantity was reached (null = entered in the Job Order's unit). */
  formula: string | null;
  defectCodeId: string | null;
  defectCode: string | null;
  remark: string | null;
}

const asConvertUnit = (uom: string): ConvertUnit | null => {
  const u = uom === "RM" ? "M" : uom;
  return (CONVERT_UNITS as readonly string[]).includes(u) ? (u as ConvertUnit) : null;
};

/**
 * Validate the lines and convert them to the Job Order's unit. `recorded` = the
 * lines of the entry being corrected: their defects stay valid even when switched
 * off since, and an unchanged measurement keeps the conversion it was recorded with.
 */
export async function prepareWaste(tx: Tx, wo: Pick<WorkOrder, "pjoId" | "uom">, lines: WasteLine[], recorded: PreparedWaste[] = []): Promise<{ lines: PreparedWaste[]; reject: Qty }> {
  if (!lines.length) return { lines: [], reject: ZERO };
  const ids = [...new Set(lines.map((l) => l.defectCodeId).filter((x): x is string => !!x))];
  const defects = new Map((await tx.defectCode.findMany({ where: { id: { in: ids } } })).map((d) => [d.id, d]));
  const woUom = wo.uom.toUpperCase();
  const issues: { path: string; message: string }[] = [];
  const out: PreparedWaste[] = [];
  let cardId: string | null | undefined;

  for (const [i, l] of lines.entries()) {
    const type = TYPE.get(l.type)!;
    const defect = l.defectCodeId ? defects.get(l.defectCodeId) : null;
    const kept = recorded.some((x) => x.defectCodeId && x.defectCodeId === l.defectCodeId);
    if (l.defectCodeId && !kept && (!defect || defect.status !== "ACTIVE" || !defect.appliesProduction)) {
      issues.push({ path: `waste.${i}.defectCodeId`, message: "Choose an active production defect" });
    } else if (type.needsDefect && !defect) {
      // Without any production defect set up, production must not stop: a note is the cause.
      const any = await tx.defectCode.count({ where: { status: "ACTIVE", appliesProduction: true } });
      if (any) issues.push({ path: `waste.${i}.defectCodeId`, message: `Choose the defect for ${type.label.toLowerCase()} waste` });
      else if (!l.remark) issues.push({ path: `waste.${i}.remark`, message: "Describe the defect: the Defect Master has no production defects yet" });
    }

    const qty = D(l.qty);
    const same = l.unit === woUom || (asConvertUnit(l.unit) !== null && asConvertUnit(l.unit) === asConvertUnit(woUom));
    const from = asConvertUnit(l.unit);
    let rejectQty = ZERO;
    let formula: string | null = null;
    const measured = recorded.find((x) => x.type === l.type && x.unit === l.unit && x.qty.equals(qty));
    if (measured) {
      rejectQty = measured.rejectQty;
      formula = measured.formula;
    } else if (!same && !from) {
      issues.push({ path: `waste.${i}.unit`, message: `Enter the waste in ${wo.uom}, or in labels, metres, m², rolls or kg` });
    } else if (type.planned) {
      // Kept in its own unit; no conversion, no reject.
    } else if (same) {
      rejectQty = qty;
    } else {
      const to = asConvertUnit(woUom);
      if (cardId === undefined) cardId = (await tx.productionJobOrder.findUniqueOrThrow({ where: { id: wo.pjoId }, select: { masterCardRevisionId: true } })).masterCardRevisionId;
      const r = to && cardId ? (await cardConversion(tx, cardId, { qty: l.qty, unit: from! })).results.find((x) => x.unit === to) : null;
      if (!r || r.value === null) {
        const why = !cardId ? "this order has no Master Card" : r ? `the Master Card has no ${r.missing.join(", ")}` : `this order is counted in ${wo.uom}`;
        issues.push({ path: `waste.${i}.unit`, message: `Can't convert ${l.unit} to ${wo.uom}: ${why}. Enter the waste in ${wo.uom}.` });
      } else {
        const exact = D(r.value);
        rejectQty = to === "PCS" ? exact.ceil() : exact;
        formula = rejectQty.equals(exact) ? r.formula : `${r.formula}, rounded up to ${q(rejectQty)}`;
        if (rejectQty.isZero()) issues.push({ path: `waste.${i}.qty`, message: `${q(qty)} ${l.unit} is less than 0.0001 ${wo.uom}` });
      }
    }
    out.push({ type: l.type, qty, unit: l.unit, rejectQty, formula, defectCodeId: defect?.id ?? null, defectCode: defect?.code ?? null, remark: l.remark });
  }
  if (issues.length) throw errors.validation(issues);
  return { lines: out, reject: out.reduce((s, l) => s.plus(l.rejectQty), ZERO) };
}

/**
 * A stated reject must equal what the waste lines explain. The field is optional;
 * it exists so an older client's reject is refused, never silently dropped.
 */
export function checkStatedReject(stated: string | number | null | undefined, explained: Qty, uom: string) {
  if (stated === null || stated === undefined) return;
  const s = D(stated);
  if (s.equals(explained)) return;
  throw errors.validation([
    {
      path: "waste",
      message: s.greaterThan(explained) ? `Say what caused the reject: ${q(s.minus(explained))} ${uom} has no waste type` : `The waste lines add up to ${q(explained)} ${uom}, more than the reject of ${q(s)} ${uom}`,
    },
  ]);
}

export const wasteAudit = (lines: PreparedWaste[]) => lines.map((l) => ({ type: l.type, qty: q(l.qty), unit: l.unit, reject: q(l.rejectQty), ...(l.defectCode ? { defect: l.defectCode } : {}), ...(l.remark ? { remark: l.remark } : {}) }));
