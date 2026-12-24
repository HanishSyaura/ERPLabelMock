import { D, q, ZERO, type Qty } from "../../lib/qty";

/**
 * Material a Job Order needs: net (QPA × labels) + setup waste + running waste.
 * The only place this is calculated; the web and the MRS show the result with
 * its formula.
 *
 * The allowance is set per process on the Master Card (Process Detail): setup
 * metres of web, and running waste %. No card has one until the factory enters
 * it, and a card without one gives exactly QPA × labels, as before.
 *
 * Rules (assumptions to confirm with the client):
 * - A part is wasted by the process it is first used in and every later one
 *   ("used from process" on the Material Spec). Not set: a web part (label
 *   stock, film, paper, laminate, foil) counts from the first process; any other
 *   part (ink, core, carton) gets no allowance until its process is chosen.
 * - Setup metres are full web before slitting and are needed once per Job Order.
 *   A web part takes the metres themselves (× its width for m²); another part is
 *   the labels on those metres × QPA.
 * - Running waste % is a percentage of the net quantity, and the percentages of
 *   the processes are added together (not compounded). Setup is not increased by it.
 * - Each figure is rounded up to 4 decimals, so the parts always add up to the total.
 */

export interface AllowanceStep {
  seq: number;
  setupWasteM: number;
  runningWastePct: number;
}

export interface RequirementLine {
  sonCode: string;
  /** Names the line in messages. */
  materialCode: string;
  uom: string;
  qpa: number | null;
  /** Runs through the press as a web. */
  isWeb: boolean;
  widthMm: number | null;
  usedFromSeq: number | null;
}

export interface MaterialNeed {
  net: string | null;
  setup: string | null;
  running: string | null;
  /** net + setup + running; null when any of them can't be calculated. */
  total: string | null;
  formula: string;
  /** What is missing (empty = calculated). */
  missing: string[];
}

const fmt = (v: Qty | number) => {
  const [int, dec] = D(v).toDecimalPlaces(8).toFixed().split(".");
  return int!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dec ? `.${dec}` : "");
};
const ROUND_UP = 0;
const up4 = (v: Qty) => v.toDecimalPlaces(4, ROUND_UP);

/** Process rows that carry an allowance. */
export const allowanceSteps = (rows: { seq: number; setupWasteM?: number | null; runningWastePct?: number | null }[] | undefined): AllowanceStep[] =>
  (rows ?? []).map((r) => ({ seq: r.seq, setupWasteM: r.setupWasteM ?? 0, runningWastePct: r.runningWastePct ?? 0 })).filter((r) => r.setupWasteM > 0 || r.runningWastePct > 0);

/** The allowance that applies to one part: everything from the process it is used in. */
function allowanceFor(l: Pick<RequirementLine, "isWeb" | "usedFromSeq">, steps: AllowanceStep[]) {
  const own = l.usedFromSeq !== null ? steps.filter((s) => s.seq >= l.usedFromSeq!) : l.isWeb ? steps : [];
  return {
    setupM: own.reduce((s, x) => s.plus(D(x.setupWasteM)), ZERO),
    runningPct: own.reduce((s, x) => s.plus(D(x.runningWastePct)), ZERO),
  };
}

/** Setup metres in the part's own unit. */
function setupQty(l: RequirementLine, metres: Qty, die: { feedLengthMm: number | null; actualUps: number | null }): { value: Qty | null; formula: string; missing: string[] } {
  if (metres.isZero()) return { value: ZERO, formula: "", missing: [] };
  const uom = l.uom.toUpperCase();
  if (l.isWeb && (uom === "M" || uom === "RM")) return { value: metres, formula: `${fmt(metres)} m`, missing: [] };
  if (l.isWeb && uom === "M2") {
    if (!l.widthMm) return { value: null, formula: "", missing: ["web width"] };
    return { value: metres.times(D(l.widthMm)).div(1_000), formula: `${fmt(metres)} m × width ${fmt(l.widthMm)} mm ÷ 1,000`, missing: [] };
  }
  const missing = [...(die.feedLengthMm ? [] : ["feed length"]), ...(die.actualUps ? [] : ["actual UPS"]), ...(l.qpa === null ? ["QPA"] : [])];
  if (missing.length) return { value: null, formula: "", missing };
  return {
    value: metres.times(1_000).times(D(die.actualUps)).times(D(l.qpa)).div(D(die.feedLengthMm)),
    formula: `${fmt(metres)} m × 1,000 ÷ feed length ${fmt(die.feedLengthMm!)} mm × ${fmt(die.actualUps!)} UPS × QPA ${fmt(l.qpa!)}`,
    missing: [],
  };
}

/** `labels` null = the Job Order quantity can't be turned into labels. */
export function materialNeed(l: RequirementLine, labels: { value: Qty | null; missing: string[] }, steps: AllowanceStep[], die: { feedLengthMm: number | null; actualUps: number | null }): MaterialNeed {
  const a = allowanceFor(l, steps);
  const setup = setupQty(l, a.setupM, die);
  const missing = [...new Set([...labels.missing, ...(l.qpa === null ? ["QPA"] : []), ...setup.missing])];
  const net = labels.value && l.qpa !== null ? up4(labels.value.times(D(l.qpa))) : null;
  const running = net && labels.value ? up4(labels.value.times(D(l.qpa)).times(a.runningPct).div(100)) : null;
  const set = setup.value ? up4(setup.value) : null;
  const total = net && running && set && !missing.length ? net.plus(set).plus(running) : null;
  const formula = missing.length
    ? `Needs ${missing.join(", ")}`
    : [
        `Net ${fmt(labels.value!)} labels × QPA ${fmt(l.qpa!)} = ${fmt(net!)}`,
        ...(a.setupM.isZero() ? [] : [`setup ${setup.formula} = ${fmt(set!)}`]),
        ...(a.runningPct.isZero() ? [] : [`running ${fmt(a.runningPct)}% of net = ${fmt(running!)}`]),
        ...(a.setupM.isZero() && a.runningPct.isZero() ? [] : [`total ${fmt(total!)} ${l.uom}`]),
      ].join("; ");
  return { net: net && q(net), setup: set && q(set), running: running && q(running), total: total && q(total), formula, missing };
}

/** Why a card with an allowance can't be released: an MRS must never be left half calculated. */
export function allowanceProblems(
  rows: { seq: number; setupWasteM?: number | null; runningWastePct?: number | null }[] | undefined,
  lines: RequirementLine[],
  die: { feedLengthMm: number | null; actualUps: number | null },
  routineSeqs: number[] | null,
): string[] {
  const steps = allowanceSteps(rows);
  const known = new Set(routineSeqs ?? []);
  const problems: string[] = [];
  if (steps.length && !routineSeqs) problems.push("Choose a routine: the waste allowance is per process");
  if (routineSeqs) {
    for (const s of steps) if (!known.has(s.seq)) problems.push(`Waste allowance is set for step ${s.seq}, which is not in the routine`);
  }
  for (const l of lines) {
    if (l.usedFromSeq !== null && !known.has(l.usedFromSeq)) problems.push(`${l.materialCode} is used from step ${l.usedFromSeq}, which is not in the routine`);
    const missing = setupQty(l, allowanceFor(l, steps).setupM, die).missing.filter((m) => m !== "QPA");
    if (missing.length) problems.push(`Setup waste of ${l.materialCode} needs the ${missing.join(" and ")}`);
  }
  return problems;
}
