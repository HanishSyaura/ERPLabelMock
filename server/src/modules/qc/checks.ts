import { z } from "zod";
import { errors, type FieldIssue } from "../../lib/errors";
import { text } from "../masterdata/fields";
import type { TemplateItem } from "./masters.routes";

/** Answers to the checks of a template, the same for in-process inspections and set-up sheets. */
export const answersSchema = z.array(z.object({ index: z.number().int().min(0).max(100), pass: z.boolean().nullable().optional(), value: z.number({ message: "Enter a number" }).nullable().optional(), note: text(255) })).max(60).default([]);
export type Answer = z.infer<typeof answersSchema>[number];
export type AnsweredCheck = TemplateItem & { pass: boolean | null; value: number | null };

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
