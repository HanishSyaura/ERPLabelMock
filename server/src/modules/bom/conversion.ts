import { z } from "zod";
import { D, isQtyInput, q, type Qty } from "../../lib/qty";

/**
 * Unit conversion for one label: labels ↔ web metres ↔ m² ↔ finished rolls ↔ kg.
 * The only place these rules live; the web shows the result and the formula.
 * Nothing is guessed: a unit whose data is missing returns value null and says
 * what is needed. Results are exact to 4 decimals – never rounded to whole
 * labels here, so the caller decides (and records) any rounding.
 *
 * Rules (assumptions to confirm with the client):
 * - Metres = running metres of the FULL web, before slitting. Metres of a slit
 *   lane hold fewer labels and must not be converted with these rules.
 * - Labels per feed = the card's Actual UPS; feed length as in QPA.
 * - Rolls = finished rolls of "labels per roll" labels (not parent rolls).
 * - Kg = web area × gsm. The gsm in Part Master must be the total weight of
 *   the web (face + adhesive + liner) for a weighed roll to convert correctly.
 *   Ink, core and packaging weight are not included.
 */

export const CONVERT_UNITS = ["PCS", "M", "M2", "ROLL", "KG"] as const;
export type ConvertUnit = (typeof CONVERT_UNITS)[number];

/** Query of the conversion endpoints. */
export const conversionQuery = z.object({
  qty: z.string().trim().refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)"),
  unit: z.enum(CONVERT_UNITS, { message: "Choose labels, metres, m², rolls or kg" }),
  /** Web part whose width and gsm are used (default: the label stock). */
  sonCode: z.string().trim().max(30).optional(),
});

export interface ConversionFacts {
  feedLengthMm: number | null;
  actualUps: number | null;
  labelsPerRoll: number | null;
  /** Width and weight of the web being converted (one Component Code). */
  webWidthMm: number | null;
  gsm: number | null;
}

export interface ConvertedQty {
  unit: ConvertUnit;
  /** Canonical decimal string; null when it can't be calculated. */
  value: string | null;
  formula: string;
  /** What is missing (empty = calculated). */
  missing: string[];
}

const NAME: Record<ConvertUnit, string> = { PCS: "labels", M: "m", M2: "m²", ROLL: "rolls", KG: "kg" };

/** "1234.5" -> "1,234.5" without going through a float. */
const show = (v: Qty | number) => {
  const [int, dec] = q(v).split(".");
  return int!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dec ? `.${dec}` : "");
};

const positive = (n: number | null) => n !== null && n > 0;

/** Facts needed to go between labels and a unit. */
function needs(unit: ConvertUnit, f: ConversionFacts): string[] {
  const web = [...(positive(f.feedLengthMm) ? [] : ["feed length"]), ...(positive(f.actualUps) ? [] : ["actual UPS"])];
  switch (unit) {
    case "PCS":
      return [];
    case "ROLL":
      return positive(f.labelsPerRoll) ? [] : ["labels per roll"];
    case "M":
      return web;
    case "M2":
      return [...web, ...(positive(f.webWidthMm) ? [] : ["web width"])];
    case "KG":
      return [...web, ...(positive(f.webWidthMm) ? [] : ["web width"]), ...(positive(f.gsm) ? [] : ["gsm"])];
  }
}

/**
 * How many labels one unit holds, as a fraction num / den. Kept as a fraction
 * so a value converted there and back gives the same number.
 */
function labelsPerUnit(unit: ConvertUnit, f: ConversionFacts): { num: Qty; den: Qty } {
  const feed = D(f.feedLengthMm);
  const ups = D(f.actualUps);
  switch (unit) {
    case "PCS":
      return { num: D(1), den: D(1) };
    case "ROLL":
      return { num: D(f.labelsPerRoll), den: D(1) };
    case "M":
      return { num: ups.times(1_000), den: feed };
    case "M2":
      return { num: ups.times(1_000_000), den: feed.times(D(f.webWidthMm)) };
    case "KG":
      return { num: ups.times(1_000_000_000), den: feed.times(D(f.webWidthMm)).times(D(f.gsm)) };
  }
}

function toLabelsText(unit: ConvertUnit, qty: string, f: ConversionFacts): string {
  const feed = `÷ feed length ${show(f.feedLengthMm ?? 0)} mm × ${show(f.actualUps ?? 0)} UPS`;
  switch (unit) {
    case "PCS":
      return `${qty} labels`;
    case "ROLL":
      return `${qty} rolls × ${show(f.labelsPerRoll ?? 0)} labels per roll`;
    case "M":
      return `${qty} m × 1,000 ${feed}`;
    case "M2":
      return `${qty} m² × 1,000,000 ÷ width ${show(f.webWidthMm ?? 0)} mm ${feed}`;
    case "KG":
      return `${qty} kg × 1,000 ÷ ${show(f.gsm ?? 0)} gsm × 1,000,000 ÷ width ${show(f.webWidthMm ?? 0)} mm ${feed}`;
  }
}

function fromLabelsText(unit: ConvertUnit, labels: string, f: ConversionFacts): string {
  const web = `${labels} labels ÷ ${show(f.actualUps ?? 0)} UPS × feed length ${show(f.feedLengthMm ?? 0)} mm`;
  switch (unit) {
    case "PCS":
      return `${labels} labels`;
    case "ROLL":
      return `${labels} labels ÷ ${show(f.labelsPerRoll ?? 0)} labels per roll`;
    case "M":
      return `${web} ÷ 1,000`;
    case "M2":
      return `${web} × width ${show(f.webWidthMm ?? 0)} mm ÷ 1,000,000`;
    case "KG":
      return `${web} × width ${show(f.webWidthMm ?? 0)} mm ÷ 1,000,000 × ${show(f.gsm ?? 0)} gsm ÷ 1,000`;
  }
}

/**
 * Metres, m² and kg all measure the same web, so between them only its width
 * and gsm matter – no feed length or UPS.
 */
const WEB_UNITS = new Set<ConvertUnit>(["M", "M2", "KG"]);
const webNeeds = (unit: ConvertUnit, f: ConversionFacts) => [...(unit === "M" || positive(f.webWidthMm) ? [] : ["web width"]), ...(unit !== "KG" || positive(f.gsm) ? [] : ["gsm"])];

/** Metres of web in one unit, as num / den. */
function metresPerUnit(unit: ConvertUnit, f: ConversionFacts): { num: Qty; den: Qty } {
  if (unit === "M2") return { num: D(1_000), den: D(f.webWidthMm) };
  if (unit === "KG") return { num: D(1_000_000), den: D(f.webWidthMm).times(D(f.gsm)) };
  return { num: D(1), den: D(1) };
}

function webText(from: ConvertUnit, unit: ConvertUnit, qty: string, f: ConversionFacts): string {
  const width = `width ${show(f.webWidthMm ?? 0)} mm`;
  const gsm = `${show(f.gsm ?? 0)} gsm`;
  const area = { M: `${qty} m × ${width} ÷ 1,000`, M2: `${qty} m²`, KG: `${qty} kg × 1,000 ÷ ${gsm}` }[from as "M" | "M2" | "KG"];
  return unit === "M2" ? area : unit === "KG" ? `${area} × ${gsm} ÷ 1,000` : `${area} × 1,000 ÷ ${width}`;
}

const missingText = (missing: string[]) => `Needs ${missing.join(", ")}`;

/** Convert a quantity to every unit. The entered unit is returned unchanged. */
export function convertQuantity(qty: string | number | Qty, from: ConvertUnit, f: ConversionFacts): ConvertedQty[] {
  const entered = D(qty);
  const missingFrom = needs(from, f);
  return CONVERT_UNITS.map((unit): ConvertedQty => {
    if (unit === from) return { unit, value: q(entered), formula: "Entered quantity", missing: [] };
    const web = WEB_UNITS.has(from) && WEB_UNITS.has(unit);
    const missing = [...new Set(web ? [...webNeeds(from, f), ...webNeeds(unit, f)] : [...missingFrom, ...needs(unit, f)])];
    if (missing.length) return { unit, value: null, formula: missingText(missing), missing };
    const per = web ? metresPerUnit : labelsPerUnit;
    const a = per(from, f);
    const b = per(unit, f);
    // qty × size of `from` ÷ size of `unit` (in labels, or metres of web), dividing once at the end.
    const value = entered.times(a.num).times(b.den).div(a.den.times(b.num));
    if (web) return { unit, value: q(value), formula: `${webText(from, unit, show(entered), f)} = ${show(value)} ${NAME[unit]}`, missing: [] };
    const labels = entered.times(a.num).div(a.den);
    const formula =
      unit === "PCS"
        ? toLabelsText(from, show(entered), f)
        : from === "PCS"
          ? fromLabelsText(unit, show(entered), f)
          : `${toLabelsText(from, show(entered), f)} = ${show(labels)} labels; ${fromLabelsText(unit, show(labels), f)}`;
    return { unit, value: q(value), formula: `${formula} = ${show(value)} ${NAME[unit]}`, missing: [] };
  });
}
