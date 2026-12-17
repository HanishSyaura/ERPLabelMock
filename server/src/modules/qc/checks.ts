import { z } from "zod";
import { errors, type FieldIssue } from "../../lib/errors";
import type { DbOrTx } from "../../lib/prisma";
import type { CardSpec } from "../bom/product.service";
import { text } from "../masterdata/fields";
import type { TemplateItem } from "./masters.routes";

/** Answers to the checks of a template, the same for in-process inspections and set-up sheets. */
export const answersSchema = z.array(z.object({ index: z.number().int().min(0).max(100), pass: z.boolean().nullable().optional(), value: z.number({ message: "Enter a number" }).nullable().optional(), note: text(255) })).max(60).default([]);
export type Answer = z.infer<typeof answersSchema>[number];
export type AnsweredCheck = TemplateItem & { pass: boolean | null; value: number | null };

/**
 * Master Card fields a measurement may take its target from (the card frozen
 * on the Job Order). Limits = card value − tolMinus … card value + tolPlus;
 * a tolerance left out = no limit on that side.
 */
export const CARD_TARGETS = {
  labelWidthMm: { label: "Label width", unit: "mm" },
  labelHeightMm: { label: "Label height", unit: "mm" },
  cornerRadiusMm: { label: "Corner radius", unit: "mm" },
  gapAcrossMm: { label: "Gap across", unit: "mm" },
  gapAroundMm: { label: "Gap around", unit: "mm" },
  coreMm: { label: "Core", unit: "mm" },
  maxRollDiameterMm: { label: "Max. roll diameter", unit: "mm" },
  labelsPerRoll: { label: "Labels per roll", unit: "pcs" },
} as const satisfies Record<string, { label: string; unit: string }>;
export type CardTarget = keyof typeof CARD_TARGETS;
export const CARD_TARGET_KEYS = Object.keys(CARD_TARGETS) as [CardTarget, ...CardTarget[]];

const round = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * The template's checks with the targets taken from a Master Card. Without a
 * card, or when the card has no value, the check keeps no limits and is
 * recorded without a verdict (the target says why). Never guesses a value.
 */
export function withCardTargets(items: TemplateItem[], spec: CardSpec | null): TemplateItem[] {
  return items.map((c) => {
    if (c.kind !== "MEASURE" || !c.cardField) return c;
    const field = CARD_TARGETS[c.cardField];
    const value = spec?.[c.cardField];
    if (typeof value !== "number") return { ...c, min: null, max: null, target: spec ? `Master Card has no ${field.label.toLowerCase()}` : `${field.label} from the Master Card (no card on this job)` };
    return {
      ...c,
      min: c.tolMinus == null ? null : round(value - c.tolMinus),
      max: c.tolPlus == null ? null : round(value + c.tolPlus),
      target: `${value} (Master Card ${field.label.toLowerCase()})`,
      unit: c.unit ?? field.unit,
    };
  });
}

/** The Master Card spec frozen on a Job Order (null when its order has no card). */
export async function jobCardSpec(db: DbOrTx, workOrderId: string): Promise<CardSpec | null> {
  const wo = await db.workOrder.findUnique({ where: { id: workOrderId }, select: { pjo: { select: { masterCardRevision: { select: { spec: true } } } } } });
  return (wo?.pjo.masterCardRevision?.spec as CardSpec | undefined) ?? null;
}

/** The checks with their answers. A measurement without limits is recorded but not judged. */
export function answerChecks(items: TemplateItem[], results: Answer[]): AnsweredCheck[] {
  const issues: FieldIssue[] = [];
  const answers = new Map(results.map((r) => [r.index, r]));
  const checks = items.map((c, i) => {
    const r = answers.get(i);
    const value = c.kind === "MEASURE" ? (r?.value ?? null) : null;
    const pass = c.kind === "MEASURE" ? (value === null || (c.min == null && c.max == null) ? null : (c.min == null || value >= c.min) && (c.max == null || value <= c.max)) : (r?.pass ?? null);
    if (c.required && pass === null && value === null) issues.push({ path: `results.${i}`, message: `Record "${c.label}"` });
    return { ...c, pass, value, note: r?.note ?? null };
  });
  if (issues.length) throw errors.validation(issues);
  return checks;
}
