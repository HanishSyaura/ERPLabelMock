import { z } from "zod";
import type { MasterCardRevision, Prisma, Product } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { D, isQtyInput, q } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import { screenPreview } from "../masterdata/colour";
import { approvalProblems, approvalStates } from "./approval.service";
import { customerOfArtNo, withCurrentSonCodes } from "./art-no";
import { artworkDetails, type Actor, type ArtworkDetails } from "./bom.service";
import { fileView } from "./files.routes";
import { convertQuantity, CONVERT_UNITS, type ConvertUnit } from "./conversion";
import { dieSpec, qpaLines } from "./qpa";
import { allowanceProblems, allowanceSteps, materialNeed, type RequirementLine } from "./requirement";

/**
 * Master Card (owner record "product" = the finished-good part's card holder).
 *
 * The finished-good part lives in Part Master; its Artwork No. is exactly one
 * Part Code (confirmed rule). This record is created with that part and
 * keeps the Master Card revisions; its code / name / unit follow the part. A Master Card revision is the approved bundle that
 * production runs from: one specification + one artwork revision + one BOM
 * (component) revision + routing + tooling references. Drafts are edited;
 * released revisions are frozen (DB triggers) and only ever superseded.
 * Production Job Orders freeze the released revision they were created on.
 * A draft can be frozen for a sample (status SAMPLE): it can't change any more,
 * a sample Job Order runs from it, and it may be released as it is.
 */

const num = z.number().positive().max(100_000);
const int = z.number().int().positive().max(10_000_000);
const str = (max: number) => z.string().trim().max(max);
const mins = z.number().min(0).max(100_000);
const speed = z.number().min(0).max(1_000_000);
/** A rate such as m/min, so not a code of the Unit of Measure master. */
const speedUom = str(20);

/** Winding positions 1–8 (industry winding chart). */
export const WINDINGS = ["1", "2", "3", "4", "5", "6", "7", "8"] as const;

export const specSchema = z
  .object({
    labelWidthMm: num,
    labelHeightMm: num,
    shape: str(60),
    cornerRadiusMm: z.number().min(0).max(1000),
    across: int,
    gapAcrossMm: z.number().min(0).max(1000),
    gapAroundMm: z.number().min(0).max(1000),
    coreMm: num,
    labelsPerRoll: int,
    winding: z.enum(WINDINGS),
    maxRollDiameterMm: num,
    rollsPerCarton: int,
    printMethod: str(80),
    colours: str(200),
    varnish: str(120),
    finishing: str(200),
    dieRef: str(60),
    plateRef: str(60),
    customerRequirements: str(1000),
    // Header (TBS): customer and end user. Prepared / Approved By come from the draft and the release.
    customerCode: str(60),
    customerPartCode: str(80),
    endUser: str(120),
    // AFRF-CS
    afrfMaterial: str(2100), // several materials of an artwork, joined
    afrfColor: str(200),
    afrfDetail: str(500),
    packingInstruction: str(500),
    afrfForm: str(120),
    supplierCode: str(60),
    afrfRemark: str(500),
    printingDirection: str(120),
    specialInstruction: str(1000),
    // Die Cut Spec
    dieCutId: z.uuid(),
    feedLengthMm: num,
    sampleCount: z.number().int().min(0).max(100_000),
    feedUps: int,
    actualUps: int,
    // Material Spec: per Component Code dimensions and Manual QPA (BOM lines come from the Part Code revision).
    bomDetail: z
      .array(
        z.object({
          sonCode: str(30),
          widthMm: num.nullable().optional(),
          lengthMm: num.nullable().optional(),
          heightMm: num.nullable().optional(),
          manualQpa: z.number().positive().max(1_000_000).nullable().optional(),
          /** Routine step the part is first used in: its waste allowance counts from here. */
          usedFromSeq: z.number().int().min(1).max(100).nullable().optional(),
        }),
      )
      .max(100),
    // Process Detail: per routine step. Default machine, setup time and speed are what the card says (2026-12-22);
    // auto schedule still picks the machine within the category and uses the machine's own setup and speed.
    processDetail: z
      .array(
        z.object({
          seq: z.number().int().min(1).max(100),
          machineCategoryId: z.uuid().nullable().optional(),
          defaultMachineId: z.uuid().nullable().optional(),
          setupMins: mins.nullable().optional(),
          speed: speed.nullable().optional(),
          speedUom: speedUom.nullable().optional(),
          outputPerPress: z.number().min(0).max(10_000_000).nullable().optional(),
          noOfPrint: z.number().int().min(0).max(100).nullable().optional(),
          /** Waste allowance: metres of full web to set up, and % of the net quantity while running. */
          setupWasteM: z.number().min(0).max(100_000).refine(isQtyInput, "Max 4 decimals").nullable().optional(),
          runningWastePct: z.number().min(0, "Enter 0 to 100").max(100, "Enter 0 to 100").refine(isQtyInput, "Max 4 decimals").nullable().optional(),
        }),
      )
      .max(30),
    // Printing Machine block: up to three machines with one set of figures.
    printingMachines: z.array(z.object({ machineCategoryId: z.uuid().nullable().optional(), machineId: z.uuid().nullable().optional() })).max(3),
    printNoOfPrint: z.number().int().min(0).max(100),
    printSetupMins: mins,
    printOutputPerPress: z.number().min(0).max(10_000_000),
    printSpeed: speed,
    printSpeedUom: speedUom,
    /** Colours to print, in order. A draft follows its standards; release freezes their revision. */
    colourSpec: z
      .array(
        z.object({
          name: z.string().trim().min(1, "Enter the colour").max(60),
          standardId: z.uuid().nullable().optional(),
          standardRevisionId: z.uuid().nullable().optional(),
          anilox: str(60).optional(),
          remark: str(200).optional(),
        }),
      )
      .max(20),
  })
  .partial()
  .strict();
export type CardSpec = z.infer<typeof specSchema>;

/**
 * The Master Card format (user request 2026-12-22): only these entries are on
 * the card. Everything else in the schema is from older cards: released cards
 * keep it and the API still reads it, but a new draft starts without it.
 */
const FORMAT_KEYS = [
  "labelWidthMm", "labelHeightMm", "customerCode", "customerPartCode", "endUser",
  "afrfMaterial", "packingInstruction", "afrfForm", "afrfColor", "supplierCode", "afrfDetail", "afrfRemark", "winding", "specialInstruction",
  "dieCutId", "sampleCount", "feedLengthMm", "feedUps", "actualUps",
  "printNoOfPrint", "printSetupMins", "printOutputPerPress", "printSpeed", "printSpeedUom",
] as const satisfies readonly (keyof CardSpec)[];
/** Not on the card: owned by Part Master (pcs per roll, rolls per pack), kept with the revision for QPA, conversion and labels. */
const PACKING_KEYS = ["labelsPerRoll", "rollsPerCarton"] as const satisfies readonly (keyof CardSpec)[];
const DEFAULT_SAMPLE_COUNT = 300;

const pick = <T extends object>(o: T, keys: readonly (keyof T)[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]])) as Partial<T>;

/** What a new draft takes over from an earlier revision. */
export function formatSpec(spec: CardSpec): CardSpec {
  // Cards before 2026-12-08 kept the printing figures on each machine row; the block has one set.
  const old = (spec.printingMachines?.[0] ?? {}) as { noOfPrint?: number; setupMins?: number; outputPerPress?: number; speed?: number };
  return cleanSpec({
    printNoOfPrint: old.noOfPrint,
    printSetupMins: old.setupMins,
    printOutputPerPress: old.outputPerPress,
    printSpeed: old.speed,
    sampleCount: DEFAULT_SAMPLE_COUNT,
    ...pick(spec, [...FORMAT_KEYS, ...PACKING_KEYS]),
    bomDetail: (spec.bomDetail ?? []).filter((b) => b.manualQpa != null).map((b) => ({ sonCode: b.sonCode, manualQpa: b.manualQpa })),
    processDetail: (spec.processDetail ?? []).map((x) => ({ seq: x.seq, ...pick(x, ["machineCategoryId", "defaultMachineId", "setupMins", "outputPerPress", "noOfPrint", "speed", "speedUom"]) })),
    printingMachines: (spec.printingMachines ?? []).slice(0, 3).map((m) => pick(m, ["machineCategoryId", "machineId"])),
  });
}

type PartPacking = { pcsPerRoll: Prisma.Decimal | null; packQty: Prisma.Decimal | null };
const PACKING = { pcsPerRoll: true, packQty: true } as const;
/** A draft follows Part Master for the labels per roll and rolls per carton; once frozen, a card keeps its own. */
const withPacking = (spec: CardSpec, status: MasterCardRevision["status"], part: PartPacking): CardSpec =>
  status !== "DRAFT" ? spec : { ...spec, ...(part.pcsPerRoll?.gt(0) ? { labelsPerRoll: Number(part.pcsPerRoll) } : {}), ...(part.packQty?.gt(0) ? { rollsPerCarton: Number(part.packQty) } : {}) };

const REQUIRED: { key: keyof CardSpec; label: string }[] = [
  { key: "labelWidthMm", label: "Label width" },
  { key: "labelHeightMm", label: "Label height" },
  { key: "customerCode", label: "Customer code" },
  { key: "endUser", label: "End user" },
  { key: "winding", label: "Printing direction" },
];

/** Drop empty strings so "cleared" fields are absent, not "". */
function cleanSpec(spec: CardSpec): CardSpec {
  return Object.fromEntries(Object.entries(spec).filter(([, v]) => v !== "" && v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0))) as CardSpec;
}

/** The die, categories and machines named in the spec must be in use; a step's category and machine must be able to do its process. */
async function checkSpecRefs(tx: Tx, spec: CardSpec, routineId: string | null) {
  const issues: { path: string; message: string }[] = [];
  if (spec.dieCutId) {
    const d = await tx.dieCut.findUnique({ where: { id: spec.dieCutId } });
    if (!d || d.status !== "ACTIVE") issues.push({ path: "spec.dieCutId", message: "Choose a die that is in use" });
  }
  const standardIds = (spec.colourSpec ?? []).flatMap((c) => (c.standardId ? [c.standardId] : []));
  if (standardIds.length) {
    const active = new Set((await tx.colourStandard.findMany({ where: { id: { in: standardIds }, status: "ACTIVE" }, select: { id: true } })).map((s) => s.id));
    (spec.colourSpec ?? []).forEach((c, i) => {
      if (c.standardId && !active.has(c.standardId)) issues.push({ path: `spec.colourSpec.${i}.standardId`, message: "Choose an active colour standard" });
    });
  }
  const rows = spec.processDetail ?? [];
  const printing = spec.printingMachines ?? [];
  const ids = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const catIds = ids([...rows, ...printing].map((x) => x.machineCategoryId));
  const machineIds = ids([...rows.map((x) => x.defaultMachineId), ...printing.map((x) => x.machineId)]);
  const cats = new Map((catIds.length ? await tx.machineCategory.findMany({ where: { id: { in: catIds } }, include: { processes: true } }) : []).map((c) => [c.id, c]));
  const machines = new Map((machineIds.length ? await tx.machine.findMany({ where: { id: { in: machineIds } }, include: { category: { include: { processes: true } } } }) : []).map((m) => [m.id, m]));
  const steps = new Map((routineId && (cats.size || machines.size) ? await tx.routineStep.findMany({ where: { routineId }, include: { process: true } }) : []).map((s) => [s.seq, s]));
  type Step = { processId: string; process: { name: string } } | undefined;
  const checkCategory = (id: string | null | undefined, path: string, step: Step) => {
    if (!id) return;
    const cat = cats.get(id);
    if (!cat || cat.status !== "ACTIVE") issues.push({ path, message: "Choose a machine category that is in use" });
    else if (step && !cat.processes.some((x) => x.processId === step.processId)) issues.push({ path, message: `Machines in ${cat.code} can't do ${step.process.name}` });
  };
  const checkMachine = (id: string | null | undefined, categoryId: string | null | undefined, path: string, step: Step) => {
    if (!id) return;
    const m = machines.get(id);
    if (!m || !m.isActive) issues.push({ path, message: "Choose a machine that is in use" });
    else if (categoryId && m.categoryId !== categoryId) issues.push({ path, message: `${m.code} is not in that machine category` });
    else if (step && !m.category.processes.some((x) => x.processId === step.processId)) issues.push({ path, message: `${m.code} can't do ${step.process.name}` });
  };
  rows.forEach((x, i) => {
    checkCategory(x.machineCategoryId, `spec.processDetail.${i}.machineCategoryId`, steps.get(x.seq));
    checkMachine(x.defaultMachineId, x.machineCategoryId, `spec.processDetail.${i}.defaultMachineId`, steps.get(x.seq));
  });
  printing.forEach((x, i) => {
    checkCategory(x.machineCategoryId, `spec.printingMachines.${i}.machineCategoryId`, undefined);
    checkMachine(x.machineId, x.machineCategoryId, `spec.printingMachines.${i}.machineId`, undefined);
  });
  if (issues.length) throw errors.validation(issues);
}

const LINE_INCLUDE = { orderBy: { lineNo: "asc" as const }, include: { sonCode: { select: { sonCode: true } }, material: { select: { uom: true, widthMm: true, measureLMm: true, measureHMm: true, gsm: true, category: { select: { kind: true } } } } } } as const;
type QpaSourceLine = { sonCode: { sonCode: string }; materialCode: string; materialDescription: string; quantity: Prisma.Decimal | null; uom: string | null; material: { uom: string; widthMm: Prisma.Decimal | null; measureLMm: Prisma.Decimal | null; measureHMm: Prisma.Decimal | null; category: { kind: string } | null } };

/** Material Spec + Die Cut Spec of a card: QPA per Component Code with the formulas. */
export function materialSpec(spec: CardSpec, lines: QpaSourceLine[], die: { across: number; around: number; repeatMm: Prisma.Decimal | null } | null) {
  const d = dieSpec({ feedLengthMm: spec.feedLengthMm ?? null, feedUps: spec.feedUps ?? null, actualUps: spec.actualUps ?? null, die: die ? { across: die.across, around: die.around, repeatMm: die.repeatMm ? Number(die.repeatMm) : null } : null });
  const detail = new Map((withCurrentSonCodes(spec, lines.map((l) => l.sonCode.sonCode)).bomDetail ?? []).map((b) => [b.sonCode, b]));
  const qpa = qpaLines(
    lines.map((l) => {
      const b = detail.get(l.sonCode.sonCode);
      return {
        sonCode: l.sonCode.sonCode,
        materialCode: l.materialCode,
        materialDescription: l.materialDescription,
        uom: l.uom ?? l.material.uom,
        kind: l.material.category?.kind ?? null,
        bomQty: l.quantity ? Number(l.quantity) : null,
        partWidthMm: l.material.widthMm ? Number(l.material.widthMm) : null,
        widthMm: b?.widthMm ?? null,
        // Shown on the card only: no quantity is worked out from them.
        lengthMm: b?.lengthMm ?? (l.material.measureLMm ? Number(l.material.measureLMm) : null),
        heightMm: b?.heightMm ?? (l.material.measureHMm ? Number(l.material.measureHMm) : null),
        manualQpa: b?.manualQpa ?? null,
      };
    }),
    { feedLengthMm: d.feedLengthMm, actualUps: d.actualUps },
    { labelsPerRoll: spec.labelsPerRoll ?? null, rollsPerCarton: spec.rollsPerCarton ?? null },
  );
  return { die: d, lines: qpa };
}

/** Part kinds that run through the press as a web. */
const WEB_KINDS = new Set(["LABEL_STOCK", "FILM", "PAPER", "LAMINATE", "FOIL"]);
const WEB_UOMS = new Set(["M", "RM", "M2"]);

const isWebPart = (kind: string | null, uom: string) => (kind ? WEB_KINDS.has(kind) : WEB_UOMS.has(uom.toUpperCase()));

/** The lines of a card as the material requirement needs them. */
function requirementLines(spec: CardSpec, lines: QpaSourceLine[], qpa: ReturnType<typeof materialSpec>["lines"]): RequirementLine[] {
  const from = new Map((withCurrentSonCodes(spec, lines.map((l) => l.sonCode.sonCode)).bomDetail ?? []).map((b) => [b.sonCode, b.usedFromSeq ?? null]));
  return qpa.map((l, i) => ({ sonCode: l.sonCode, uom: l.uom, qpa: l.qpa, isWeb: isWebPart(lines[i]!.material.category?.kind ?? null, l.uom), widthMm: l.widthMm, usedFromSeq: from.get(l.sonCode) ?? null }));
}

/**
 * What a quantity needs of every Component Code on one Master Card revision: net,
 * setup and running waste, total. A quantity in another unit is first turned
 * into labels with the card's own data.
 */
export async function cardRequirement(db: DbOrTx, cardId: string, input: { qty: string | number | Prisma.Decimal; uom: string }) {
  const card = await db.masterCardRevision.findUnique({
    where: { id: cardId },
    include: {
      product: { select: { productCode: true, part: { select: PACKING } } },
      componentRevision: { select: { lines: LINE_INCLUDE } },
      routine: { select: { steps: { orderBy: { seq: "asc" }, select: { seq: true, process: { select: { name: true } } } } } },
    },
  });
  if (!card) throw errors.notFound("Master Card revision");
  const spec = withPacking((card.spec ?? {}) as CardSpec, card.status, card.product.part);
  const die = spec.dieCutId ? await db.dieCut.findUnique({ where: { id: spec.dieCutId } }) : null;
  const lines = card.componentRevision?.lines ?? [];
  const material = materialSpec(spec, lines, die);
  const uom = input.uom.toUpperCase() === "RM" ? "M" : input.uom.toUpperCase();
  let labels: { value: string | null; missing: string[] } = { value: null, missing: [`a conversion from ${uom} to labels`] };
  if (uom === "PCS") labels = { value: q(input.qty), missing: [] };
  else if ((CONVERT_UNITS as readonly string[]).includes(uom)) {
    const r = (await cardConversion(db, cardId, { qty: q(input.qty), unit: uom as ConvertUnit })).results.find((x) => x.unit === "PCS")!;
    labels = { value: r.value, missing: r.missing };
  }
  const steps = allowanceSteps(spec.processDetail);
  const nameOf = new Map((card.routine?.steps ?? []).map((s) => [s.seq, s.process.name]));
  return {
    masterCard: { productCode: card.product.productCode, revisionNo: card.revisionNo, status: card.status },
    qty: q(input.qty),
    uom: input.uom,
    labels: labels.value,
    allowance: steps.map((s) => ({ seq: s.seq, process: nameOf.get(s.seq) ?? null, setupWasteM: q(s.setupWasteM), runningWastePct: q(s.runningWastePct) })),
    lines: requirementLines(spec, lines, material.lines).map((l, i) => ({
      sonCode: l.sonCode,
      materialCode: material.lines[i]!.materialCode,
      materialDescription: material.lines[i]!.materialDescription,
      uom: l.uom,
      qpa: l.qpa,
      /** BOM = the BOM quantity taken as per label; its basis is not confirmed by the factory. */
      qpaSource: material.lines[i]!.source,
      ...materialNeed(l, { value: labels.value === null ? null : D(labels.value), missing: labels.missing }, steps, material.die),
    })),
  };
}

/**
 * Convert a quantity with one Master Card revision's own data (die, UPS,
 * labels per roll) and the width / gsm of one of its web parts. Default web:
 * the first label stock, else the first web part.
 */
export async function cardConversion(db: DbOrTx, cardId: string, input: { qty: string | number; unit: ConvertUnit; sonCode?: string | null }) {
  const card = await db.masterCardRevision.findUnique({
    where: { id: cardId },
    include: { product: { select: { productCode: true, part: { select: PACKING } } }, componentRevision: { select: { lines: LINE_INCLUDE } } },
  });
  if (!card) throw errors.notFound("Master Card revision");
  const spec = withPacking((card.spec ?? {}) as CardSpec, card.status, card.product.part);
  const die = spec.dieCutId ? await db.dieCut.findUnique({ where: { id: spec.dieCutId } }) : null;
  const lines = card.componentRevision?.lines ?? [];
  const material = materialSpec(spec, lines, die);
  const webs = lines.flatMap((l, i) => {
    const line = material.lines[i]!;
    const kind = l.material.category?.kind ?? null;
    if (!isWebPart(kind, line.uom)) return [];
    return [{ sonCode: line.sonCode, materialCode: line.materialCode, materialDescription: line.materialDescription, kind, widthMm: line.widthMm, gsm: l.material.gsm ? Number(l.material.gsm) : null }];
  });
  const web = input.sonCode ? webs.find((w) => w.sonCode === input.sonCode) : (webs.find((w) => w.kind === "LABEL_STOCK") ?? webs[0] ?? null);
  if (web === undefined) throw errors.validation([{ path: "sonCode", message: "Choose a web part (label stock, film, paper, laminate or foil) of this Master Card" }]);
  const basis = { feedLengthMm: material.die.feedLengthMm, actualUps: material.die.actualUps, labelsPerRoll: spec.labelsPerRoll ?? null };
  return {
    masterCard: { productCode: card.product.productCode, revisionNo: card.revisionNo, status: card.status },
    basis,
    webs,
    sonCode: web?.sonCode ?? null,
    qty: q(input.qty),
    unit: input.unit,
    results: convertQuantity(input.qty, input.unit, { ...basis, webWidthMm: web?.widthMm ?? null, gsm: web?.gsm ?? null }),
  };
}

/** Why a card can't be released (empty = releasable). */
export function releaseProblems(spec: CardSpec, card: Pick<MasterCardRevision, "componentRevisionId">) {
  const problems = REQUIRED.filter((r) => spec[r.key] === undefined).map((r) => `${r.label} is required`);
  if (!card.componentRevisionId) problems.push("The Part Code has no component list (Component Codes) yet");
  return problems;
}
const qpaProblems = (lines: { sonCode: string; source: string }[]) => lines.filter((l) => l.source === "MISSING").map((l) => `QPA missing for ${l.sonCode} (enter a Manual QPA)`);
/** A core or carton is shared by a roll of labels: without the pcs per roll its BOM quantity would count for every label. */
const packingProblems = (spec: CardSpec, lines: QpaSourceLine[], qpa: ReturnType<typeof materialSpec>["lines"]) =>
  spec.labelsPerRoll ? [] : qpa.filter((l, i) => l.source === "BOM" && ["CORE", "PACKAGING"].includes(lines[i]!.material.category?.kind ?? "")).map((l) => `QPA of ${l.sonCode} needs the pcs per roll in Part Master, or a Manual QPA`);
/** Every reason a draft can't be released yet, with its waste allowance. */
const draftProblems = (spec: CardSpec, card: Pick<MasterCardRevision, "componentRevisionId">, lines: QpaSourceLine[], m: ReturnType<typeof materialSpec>, routineSeqs: number[] | null) => [
  ...releaseProblems(spec, card),
  ...qpaProblems(m.lines),
  ...packingProblems(spec, lines, m.lines),
  ...allowanceProblems(spec.processDetail, requirementLines(spec, lines, m.lines), m.die, routineSeqs),
];

/** Standards of the colours on some cards: the frozen revision once released, else the current one. */
async function colourLookup(db: DbOrTx, specs: CardSpec[]) {
  const ids = [...new Set(specs.flatMap((s) => (s.colourSpec ?? []).flatMap((c) => (c.standardId ? [c.standardId] : []))))];
  const rows = ids.length ? await db.colourStandard.findMany({ where: { id: { in: ids } }, include: { revisions: { orderBy: { revisionNo: "desc" } } } }) : [];
  const byId = new Map(rows.map((s) => [s.id, s]));
  return (spec: CardSpec, frozen: boolean) =>
    (spec.colourSpec ?? []).map((c) => {
      const s = c.standardId ? byId.get(c.standardId) : undefined;
      const rev = s ? (frozen ? (s.revisions.find((r) => r.id === c.standardRevisionId) ?? null) : s.revisions[0]!) : null;
      return {
        name: c.name,
        anilox: c.anilox || null,
        remark: c.remark || null,
        standard: s && rev ? { id: s.id, code: s.code, name: s.name, active: s.status === "ACTIVE", revisionId: rev.id, revisionNo: rev.revisionNo, current: rev.revisionNo === s.currentRevNo, tolerance: rev.tolerance === null ? null : q(rev.tolerance), preview: screenPreview({ l: Number(rev.labL), a: Number(rev.labA), b: Number(rev.labB) }) } : null,
      };
    });
}
type CardColour = ReturnType<Awaited<ReturnType<typeof colourLookup>>>[number];
const retiredColours = (colours: CardColour[]) => colours.filter((c) => c.standard && !c.standard.active).map((c) => `Colour ${c.name}: standard ${c.standard!.code} is not in use any more`);
type Approvals = Awaited<ReturnType<typeof approvalStates>>;
/** What the customer has not approved yet for this artwork and these colours. */
const approvalGaps = (a: Approvals, artwork: { id: string; revisionNo: number }, colours: CardColour[]) =>
  approvalProblems({ revisionNo: artwork.revisionNo, approval: a.artwork(artwork.id) }, colours.map((c) => ({ name: c.name, code: c.standard?.code ?? null, approval: c.standard ? a.colour(c.standard.revisionId) : null })));

/** Card revisions with an approved (golden) sample. */
const goldenCards = async (db: DbOrTx, productId: string) =>
  new Set((await db.sampleRound.findMany({ where: { golden: true, cardRevision: { productId } }, select: { cardRevisionId: true } })).map((r) => r.cardRevisionId));
/** Why a revision can't be released for want of an approved sample (only when the label needs one). */
export const sampleProblems = (card: Pick<MasterCardRevision, "id" | "revisionNo" | "status">, golden: Set<string>) =>
  golden.has(card.id) ? [] : [card.status === "DRAFT" ? `Approved sample: Rev ${String(card.revisionNo).padStart(2, "0")} has no sample yet (make one from a Sample Request)` : `Approved sample: no sample of Rev ${String(card.revisionNo).padStart(2, "0")} was approved yet`];
/** Statuses a card revision can be released from. */
const RELEASABLE = ["DRAFT", "SAMPLE"] as const;

const audit = (tx: Tx, a: Actor, p: { id: string; productCode: string }, action: string, extra: { previous?: unknown; next?: unknown; remarks?: string | null } = {}) =>
  recordAudit(tx, a.ctx, { module: "bom", action, entityType: "product", entityId: p.id, recordRef: p.productCode, ...extra });

async function lockProduct(tx: Tx, id: string): Promise<Product> {
  await tx.$queryRaw`SELECT id FROM products WHERE id = ${id} FOR UPDATE`;
  const p = await tx.product.findUnique({ where: { id } });
  if (!p) throw errors.notFound("Product");
  return p;
}

async function draftOf(tx: Tx, product: Product, cardId: string) {
  const card = await tx.masterCardRevision.findUnique({ where: { id: cardId } });
  if (!card || card.productId !== product.id) throw errors.notFound("Master Card revision");
  if (card.status !== "DRAFT") throw errors.rule("CARD_NOT_DRAFT", `Master Card Rev ${card.revisionNo} is ${card.status.toLowerCase()} and can't change. Start a new draft instead.`);
  return card;
}

/** Current artwork and component revisions of a Part Code. */
async function currentRevisions(tx: DbOrTx, bomId: string) {
  const bom = await tx.bom.findUniqueOrThrow({ where: { id: bomId } });
  const artwork = await tx.bomArtworkRevision.findUniqueOrThrow({ where: { bomId_revisionNo: { bomId, revisionNo: bom.currentArtworkRevNo } } });
  const component = bom.currentComponentRevNo
    ? await tx.bomComponentRevision.findUniqueOrThrow({ where: { bomId_revisionNo: { bomId, revisionNo: bom.currentComponentRevNo } } })
    : null;
  return { bom, artwork, artworkRevisionId: artwork.id, componentRevisionId: component?.id ?? null };
}

// ---------------------------------------------------------------------------
// Product
// ---------------------------------------------------------------------------

export interface ProductInput {
  productCode: string;
  name: string;
  uom: string;
  bomId: string;
  partId: string;
}

/** Called when a finished-good part gets its Part Code. */
export async function createProduct(tx: Tx, a: Actor, input: ProductInput) {
  const productCode = input.productCode.trim().toUpperCase();
  if (await tx.product.findUnique({ where: { productCode } })) throw errors.validation([{ path: "code", message: `${productCode} already has a Master Card record` }]);
  await tx.$queryRaw`SELECT id FROM boms WHERE id = ${input.bomId} FOR UPDATE`;
  const bom = await tx.bom.findUnique({ where: { id: input.bomId }, include: { product: true } });
  if (!bom) throw errors.validation([{ path: "bomId", message: "Choose a Part Code" }]);
  if (bom.status !== "ACTIVE") throw errors.validation([{ path: "bomId", message: `${bom.fatherCode} is inactive` }]);
  if (bom.product) throw errors.validation([{ path: "bomId", message: `${bom.fatherCode} already belongs to part ${bom.product.productCode}. One Part Code belongs to one finished-good part.` }]);
  const product = await tx.product.create({
    data: {
      productCode,
      name: input.name,
      uom: input.uom,
      bomId: bom.id,
      partId: input.partId,
      createdById: a.user.id,
      updatedById: a.user.id,
    },
  });
  await audit(tx, a, product, "PRODUCT_CREATED", { next: { productCode, name: input.name, fatherCode: bom.fatherCode, uom: input.uom } });
  return product;
}

/** Keep the card holder in step with its part (name, unit, status). */
export async function syncProductFromPart(tx: Tx, partId: string, part: { description: string; uom: string; status: "ACTIVE" | "INACTIVE" }, userId: string) {
  const p = await tx.product.findUnique({ where: { partId } });
  if (!p || (p.name === part.description && p.uom === part.uom && p.status === part.status)) return;
  await tx.product.update({ where: { id: p.id }, data: { name: part.description, uom: part.uom, status: part.status, updatedById: userId } });
}

// ---------------------------------------------------------------------------
// Master Card revisions
// ---------------------------------------------------------------------------

/** The artwork's details as entries of the card: Mate, Color ("4C") and Measurement. */
const artworkSpec = (d: ArtworkDetails) => ({ afrfMaterial: d.materials.join(" + ") || null, afrfColor: d.colourCount ? `${d.colourCount}C` : null, labelHeightMm: d.labelHeightMm, labelWidthMm: d.labelWidthMm });

/** New draft: spec and routine from the latest released card, current Part Code revisions. */
export async function createDraft(tx: Tx, a: Actor, productId: string) {
  const p = await lockProduct(tx, productId);
  if (p.status !== "ACTIVE") throw errors.rule("PRODUCT_INACTIVE", `${p.productCode} is inactive.`);
  const existing = await tx.masterCardRevision.findFirst({ where: { productId, status: "DRAFT" } });
  if (existing) throw errors.rule("DRAFT_EXISTS", `Master Card Rev ${existing.revisionNo} is already a draft. Edit or discard it first.`);
  const [released, max, revs] = await Promise.all([
    // The latest released or sample revision: a new draft carries on from a sample that wasn't released yet.
    tx.masterCardRevision.findFirst({ where: { productId, status: { in: ["RELEASED", "SAMPLE"] } }, orderBy: { revisionNo: "desc" } }),
    tx.masterCardRevision.aggregate({ where: { productId }, _max: { revisionNo: true } }),
    currentRevisions(tx, p.bomId),
  ]);
  if (revs.bom.status !== "ACTIVE") throw errors.rule("BOM_INACTIVE", `Part Code ${revs.bom.fatherCode} is inactive.`);
  const revisionNo = (max._max.revisionNo ?? 0) + 1;
  // The first card starts with the customer its Art No was made for, and with what its artwork says.
  const first = released ? {} : { customerCode: await customerOfArtNo(tx, revs.bom.fatherCode), ...artworkSpec(artworkDetails(revs.artwork)) };
  const card = await tx.masterCardRevision.create({
    data: {
      productId,
      revisionNo,
      artworkRevisionId: revs.artworkRevisionId,
      componentRevisionId: revs.componentRevisionId,
      routineId: released?.routineId ?? null,
      spec: formatSpec((released?.spec ?? first) as CardSpec) as Prisma.InputJsonValue,
      createdById: a.user.id,
    },
  });
  await audit(tx, a, p, "MASTER_CARD_DRAFTED", { next: { revisionNo, basedOn: released ? `Rev ${released.revisionNo}` : null } });
  return card;
}

export interface DraftInput {
  spec?: CardSpec;
  routineId?: string | null;
  changeNote?: string | null;
  refreshRevisions?: boolean;
}

export async function updateDraft(tx: Tx, a: Actor, productId: string, cardId: string, input: DraftInput) {
  const p = await lockProduct(tx, productId);
  const card = await draftOf(tx, p, cardId);
  const data: Prisma.MasterCardRevisionUncheckedUpdateInput = {};
  const changed: Record<string, unknown> = {};
  if (input.spec) {
    // The form doesn't send the packing figures: keep the ones the draft holds.
    const spec = cleanSpec({ ...pick((card.spec ?? {}) as CardSpec, PACKING_KEYS), ...input.spec });
    await checkSpecRefs(tx, spec, input.routineId === undefined ? card.routineId : input.routineId);
    data.spec = spec as Prisma.InputJsonValue;
    changed.spec = data.spec;
  }
  if (input.routineId !== undefined) {
    if (input.routineId) {
      const rt = await tx.routine.findUnique({ where: { id: input.routineId } });
      if (!rt || rt.status !== "ACTIVE") throw errors.validation([{ path: "routineId", message: "Choose an active routine" }]);
    }
    data.routineId = input.routineId;
    changed.routineId = input.routineId;
  }
  if (input.changeNote !== undefined) data.changeNote = input.changeNote;
  if (input.refreshRevisions) {
    const revs = await currentRevisions(tx, p.bomId);
    data.artworkRevisionId = revs.artworkRevisionId;
    data.componentRevisionId = revs.componentRevisionId;
    changed.refreshedRevisions = true;
  }
  const updated = await tx.masterCardRevision.update({ where: { id: card.id }, data });
  if (Object.keys(changed).length) await audit(tx, a, p, "MASTER_CARD_DRAFT_UPDATED", { next: { revisionNo: card.revisionNo, ...changed } });
  return updated;
}

/** Whether this label needs the customer's approval, and an approved sample, before a Master Card is released. */
export async function setReleaseRules(tx: Tx, a: Actor, productId: string, rules: { requireApproval?: boolean; requireSample?: boolean }) {
  const p = await lockProduct(tx, productId);
  const next = { requireApproval: rules.requireApproval ?? p.requireApproval, requireSample: rules.requireSample ?? p.requireSample };
  if (next.requireApproval === p.requireApproval && next.requireSample === p.requireSample) return;
  await tx.product.update({ where: { id: productId }, data: { ...next, updatedById: a.user.id } });
  await audit(tx, a, p, "APPROVAL_RULE_CHANGED", { previous: { requireApproval: p.requireApproval, requireSample: p.requireSample }, next });
}

/** The draft's checks (what release would check, without the customer's answers), as a list. */
async function cardChecks(tx: Tx, card: MasterCardRevision) {
  const { part } = await tx.product.findUniqueOrThrow({ where: { id: card.productId }, select: { part: { select: PACKING } } });
  const spec = withPacking((card.spec ?? {}) as CardSpec, card.status, part);
  const steps = card.routineId ? await tx.routineStep.findMany({ where: { routineId: card.routineId }, select: { seq: true } }) : null;
  const comp = card.componentRevisionId ? await tx.bomComponentRevision.findUnique({ where: { id: card.componentRevisionId }, include: { lines: LINE_INCLUDE } }) : null;
  const die = spec.dieCutId ? await tx.dieCut.findUnique({ where: { id: spec.dieCutId } }) : null;
  const problems = draftProblems(spec, card, comp?.lines ?? [], materialSpec(spec, comp?.lines ?? [], die), steps?.map((s) => s.seq) ?? null);
  const colours = (await colourLookup(tx, [spec]))(spec, card.status !== "DRAFT");
  problems.push(...retiredColours(colours));
  return { spec, comp, problems, colours };
}
/** The colour standard revisions as they are now, written into the spec (release or sample freeze). */
const frozenSpec = (spec: CardSpec, colours: CardColour[]) => (spec.colourSpec ? { ...spec, colourSpec: spec.colourSpec.map((c, i) => ({ ...c, standardRevisionId: colours[i]!.standard?.revisionId ?? null })) } : spec);

/**
 * Freezes a complete draft for a sample: same checks as a release except the
 * customer's answers, colours fixed to their current standard revision. From
 * now on the revision can't change; a change = a new draft (based on it).
 */
export async function freezeForSample(tx: Tx, a: Actor, productId: string, cardId: string, sampleRef: string) {
  const p = await lockProduct(tx, productId);
  const card = await draftOf(tx, p, cardId);
  if (p.status !== "ACTIVE") throw errors.rule("PRODUCT_INACTIVE", `${p.productCode} is inactive.`);
  const { spec, problems, colours } = await cardChecks(tx, card);
  if (problems.length) throw errors.rule("CARD_INCOMPLETE", `Master Card Rev ${card.revisionNo} can't be used for a sample: ${problems.join("; ")}.`, { problems });
  const frozen = await tx.masterCardRevision.update({ where: { id: card.id }, data: { status: "SAMPLE", spec: frozenSpec(spec, colours) as Prisma.InputJsonValue } });
  await audit(tx, a, p, "MASTER_CARD_FROZEN_FOR_SAMPLE", { next: { revisionNo: card.revisionNo, sample: sampleRef } });
  return frozen;
}

/** The card revision a sample Job Order runs from: frozen for a sample, or released. */
export async function sampleCardSnapshot(db: DbOrTx, cardId: string) {
  const card = await db.masterCardRevision.findUnique({ where: { id: cardId }, include: { product: true } });
  if (!card) throw errors.notFound("Master Card revision");
  if (card.status !== "SAMPLE" && card.status !== "RELEASED") throw errors.rule("CARD_NOT_FROZEN", `Master Card Rev ${card.revisionNo} is ${card.status.toLowerCase()}: a sample runs from a revision frozen for it or released.`);
  const { product, ...rest } = card;
  return { product, card: rest };
}

export async function releaseCard(tx: Tx, a: Actor, productId: string, cardId: string, now: Date) {
  const p = await lockProduct(tx, productId);
  const card = await tx.masterCardRevision.findUnique({ where: { id: cardId } });
  if (!card || card.productId !== p.id) throw errors.notFound("Master Card revision");
  if (!(RELEASABLE as readonly string[]).includes(card.status)) throw errors.rule("CARD_NOT_DRAFT", `Master Card Rev ${card.revisionNo} is ${card.status.toLowerCase()} and can't be released. Start a new draft instead.`);
  if (p.status !== "ACTIVE") throw errors.rule("PRODUCT_INACTIVE", `${p.productCode} is inactive.`);
  const { spec, comp, problems, colours } = await cardChecks(tx, card);
  const art = await tx.bomArtworkRevision.findUniqueOrThrow({ where: { id: card.artworkRevisionId } });
  const gaps = approvalGaps(await approvalStates(tx, p.id), art, colours);
  if (p.requireApproval) problems.push(...gaps);
  if (p.requireSample) problems.push(...sampleProblems(card, await goldenCards(tx, p.id)));
  if (problems.length) throw errors.rule("CARD_INCOMPLETE", `Master Card Rev ${card.revisionNo} can't be released: ${problems.join("; ")}.`, { problems });
  const previous = await tx.masterCardRevision.findFirst({ where: { productId, status: "RELEASED" } });
  // The released revision and older sample revisions are replaced; newer drafts and samples stay.
  await tx.masterCardRevision.updateMany({ where: { productId, revisionNo: { lt: card.revisionNo }, status: { in: ["RELEASED", "SAMPLE"] } }, data: { status: "SUPERSEDED", supersededAt: now } });
  if (previous && previous.revisionNo > card.revisionNo) await tx.masterCardRevision.update({ where: { id: previous.id }, data: { status: "SUPERSEDED", supersededAt: now } });
  // A sample revision already holds its colour revisions (frozen when the sample was made).
  await tx.masterCardRevision.update({ where: { id: card.id }, data: { status: "RELEASED", releasedAt: now, releasedById: a.user.id, ...(card.status === "DRAFT" ? { spec: frozenSpec(spec, colours) as Prisma.InputJsonValue } : {}) } });
  // The released card's header is the customer reference the shop floor and labels use.
  // A customer code from the Customer master gives the customer's name.
  const customer = spec.customerCode ? await tx.customer.findUnique({ where: { code: spec.customerCode.toUpperCase() } }) : null;
  await tx.product.update({
    where: { id: productId },
    data: {
      currentCardRevNo: card.revisionNo,
      ...(spec.customerCode !== undefined ? { customerName: customer?.name ?? spec.customerCode } : {}),
      ...(spec.customerPartCode !== undefined ? { customerPartNo: spec.customerPartCode } : {}),
      updatedById: a.user.id,
    },
  });
  await audit(tx, a, p, "MASTER_CARD_RELEASED", {
    previous: previous ? { revisionNo: previous.revisionNo } : undefined,
    next: { revisionNo: card.revisionNo, artworkRevision: art.revisionNo, componentRevision: comp?.revisionNo ?? null, ...(gaps.length ? { releasedWithout: gaps } : {}) },
    remarks: card.changeNote,
  });
  return { revisionNo: card.revisionNo, superseded: previous?.revisionNo ?? null };
}

export async function discardDraft(tx: Tx, a: Actor, productId: string, cardId: string) {
  const p = await lockProduct(tx, productId);
  const card = await draftOf(tx, p, cardId);
  await tx.masterCardRevision.delete({ where: { id: card.id } });
  await audit(tx, a, p, "MASTER_CARD_DRAFT_DISCARDED", { previous: { revisionNo: card.revisionNo } });
}

// ---------------------------------------------------------------------------
// What a Production Job Order freezes
// ---------------------------------------------------------------------------

/**
 * For a Part Code that belongs to a product: the product's released Master
 * Card (refuses when there is none). For a Part Code without a product:
 * null, and the caller uses the Part Code's current revisions.
 */
export async function cardSnapshot(db: DbOrTx, bomId: string) {
  const product = await db.product.findUnique({ where: { bomId } });
  if (!product) return null;
  if (product.status !== "ACTIVE") throw errors.rule("PRODUCT_INACTIVE", `Product ${product.productCode} is inactive and can't be used for new production.`);
  const card = await db.masterCardRevision.findFirst({ where: { productId: product.id, status: "RELEASED" } });
  if (!card) throw errors.rule("NO_RELEASED_CARD", `Release the Master Card of product ${product.productCode} first: production runs from the released Master Card.`);
  return { product, card };
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

const CARD_INCLUDE = {
  artworkRevision: { select: { id: true, revisionNo: true, labelDescription: true, file: true } },
  componentRevision: { select: { revisionNo: true, lines: LINE_INCLUDE } },
  routine: { select: { id: true, code: true, name: true, steps: { orderBy: { seq: "asc" as const }, include: { process: { select: { id: true, name: true } } } } } },
} as const;

type CardRow = Prisma.MasterCardRevisionGetPayload<{ include: typeof CARD_INCLUDE }>;

type DieRow = { id: string; code: string; description: string; across: number; around: number; repeatMm: Prisma.Decimal | null; labelWidthMm: Prisma.Decimal; labelHeightMm: Prisma.Decimal };

/** Machine categories named on the cards, with their active machines and rates (for the printed Process Detail). */
async function stepCategories(db: DbOrTx, specs: CardSpec[]) {
  const ids = [...new Set(specs.flatMap((s) => (s.processDetail ?? []).flatMap((p) => (p.machineCategoryId ? [p.machineCategoryId] : []))))];
  if (!ids.length) return new Map<string, never>();
  const rows = await db.machineCategory.findMany({
    where: { id: { in: ids } },
    select: { id: true, code: true, name: true, machines: { where: { isActive: true }, orderBy: { code: "asc" }, select: { code: true, processRates: { select: { processId: true, setupMinutes: true, rate: true, rateUom: true, ratePer: true } } } } },
  });
  return new Map(rows.map((r) => [r.id, r]));
}
type StepCategories = Awaited<ReturnType<typeof stepCategories>>;

/** The card names a category only: `machines` are those that can run the step today, not a choice. */
function stepMachines(categories: StepCategories, spec: CardSpec, seq: number, processId: string) {
  const id = spec.processDetail?.find((x) => x.seq === seq)?.machineCategoryId;
  const cat = id ? categories.get(id) : undefined;
  return {
    machineCategory: cat ? { code: cat.code, name: cat.name } : null,
    machines: (cat?.machines ?? []).map((m) => {
      const r = m.processRates.find((x) => x.processId === processId);
      return { code: m.code, rate: r ? { setupMinutes: r.setupMinutes, rate: q(r.rate), rateUom: r.rateUom, ratePer: r.ratePer } : null };
    }),
  };
}

function cardView(c: CardRow, names: Map<string, string>, current: { artworkRevNo: number; componentRevNo: number }, dies: Map<string, DieRow>, look: Awaited<ReturnType<typeof colourLookup>>, approvals: Approvals, rules: { requireApproval: boolean; requireSample: boolean }, golden: Set<string>, part: PartPacking, categories: StepCategories) {
  const spec = withPacking(withCurrentSonCodes((c.spec ?? {}) as CardSpec, (c.componentRevision?.lines ?? []).map((l) => l.sonCode.sonCode)), c.status, part);
  const die = spec.dieCutId ? (dies.get(spec.dieCutId) ?? null) : null;
  const material = materialSpec(spec, c.componentRevision?.lines ?? [], die);
  const colours = look(spec, c.status !== "DRAFT");
  const gaps = approvalGaps(approvals, c.artworkRevision, colours);
  return {
    id: c.id,
    revisionNo: c.revisionNo,
    status: c.status,
    spec,
    changeNote: c.changeNote,
    colours: colours.map((x) => ({ ...x, approval: x.standard ? approvals.colour(x.standard.revisionId) : null })),
    /** What the customer has not approved; blocks the release only when the label needs it. */
    approvalGaps: gaps,
    artwork: { id: c.artworkRevision.id, approval: approvals.artwork(c.artworkRevision.id), revisionNo: c.artworkRevision.revisionNo, labelDescription: c.artworkRevision.labelDescription, file: fileView(c.artworkRevision.file), current: c.artworkRevision.revisionNo === current.artworkRevNo },
    component: c.componentRevision
      ? {
          revisionNo: c.componentRevision.revisionNo,
          current: c.componentRevision.revisionNo === current.componentRevNo,
          lines: c.componentRevision.lines.map((l) => ({ sonCode: l.sonCode.sonCode, materialCode: l.materialCode, materialDescription: l.materialDescription, quantity: l.quantity ? q(l.quantity) : null, uom: l.uom })),
        }
      : null,
    routine: c.routine
      ? { id: c.routine.id, code: c.routine.code, name: c.routine.name, steps: c.routine.steps.map((s) => s.process.name), stepDetail: c.routine.steps.map((s) => ({ seq: s.seq, processId: s.process.id, process: s.process.name, ...stepMachines(categories, spec, s.seq, s.process.id) })) }
      : null,
    die: die ? { id: die.id, code: die.code, description: die.description, across: die.across, around: die.around, repeatMm: die.repeatMm ? q(die.repeatMm) : null, labelWidthMm: q(die.labelWidthMm), labelHeightMm: q(die.labelHeightMm) } : null,
    dieSpec: material.die,
    qpa: material.lines,
    releaseProblems: (RELEASABLE as readonly string[]).includes(c.status)
      ? [...draftProblems(spec, c, c.componentRevision?.lines ?? [], material, c.routine?.steps.map((s) => s.seq) ?? null), ...retiredColours(colours), ...(rules.requireApproval ? gaps : []), ...(rules.requireSample ? sampleProblems(c, golden) : [])]
      : [],
    /** A sample of this revision was approved (golden sample). */
    goldenSample: golden.has(c.id),
    createdBy: names.get(c.createdById) ?? null,
    createdAt: c.createdAt,
    releasedBy: c.releasedById ? (names.get(c.releasedById) ?? null) : null,
    releasedAt: c.releasedAt,
    supersededAt: c.supersededAt,
  };
}

export async function productDetail(db: DbOrTx, id: string) {
  const p = await db.product.findUnique({
    where: { id },
    include: {
      part: { select: { id: true, code: true, nmiNo: true, description: true, ...PACKING, cartonsPerPallet: true } },
      bom: { select: { id: true, fatherCode: true, status: true, labelDescription: true, currentArtworkRevNo: true, currentComponentRevNo: true } },
      cards: { orderBy: { revisionNo: "desc" }, include: CARD_INCLUDE },
      productionJobOrders: { orderBy: { createdAt: "desc" }, take: 100, select: { id: true, pjoNo: true, kind: true, status: true, orderQty: true, uom: true, requiredDate: true, masterCardRevision: { select: { revisionNo: true } } } },
    },
  });
  if (!p) throw errors.notFound("Product");
  const userIds = [...new Set(p.cards.flatMap((c) => [c.createdById, c.releasedById]).filter((x): x is string => !!x))];
  const names = new Map((await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const current = { artworkRevNo: p.bom.currentArtworkRevNo, componentRevNo: p.bom.currentComponentRevNo };
  const dieIds = [...new Set(p.cards.map((c) => (c.spec as CardSpec | null)?.dieCutId).filter((x): x is string => !!x))];
  const dies = new Map((dieIds.length ? await db.dieCut.findMany({ where: { id: { in: dieIds } } }) : []).map((d) => [d.id, d]));
  const look = await colourLookup(db, p.cards.map((c) => (c.spec ?? {}) as CardSpec));
  const approvals = await approvalStates(db, p.id);
  const golden = await goldenCards(db, p.id);
  const categories = await stepCategories(db, p.cards.map((c) => (c.spec ?? {}) as CardSpec));
  const cards = p.cards.map((c) => cardView(c, names, current, dies, look, approvals, p, golden, p.part, categories));
  const released = cards.find((c) => c.status === "RELEASED") ?? null;
  const draft = cards.find((c) => c.status === "DRAFT") ?? null;
  /** Revisions frozen for a sample and not released (newest first). */
  const samples = cards.filter((c) => c.status === "SAMPLE");
  const thumb = released?.artwork.file ?? draft?.artwork.file ?? cards[0]?.artwork.file ?? null;
  return {
    id: p.id,
    productCode: p.productCode,
    name: p.name,
    part: { ...p.part, pcsPerRoll: p.part.pcsPerRoll ? q(p.part.pcsPerRoll) : null, packQty: p.part.packQty ? q(p.part.packQty) : null },
    customerName: p.customerName,
    customerPartNo: p.customerPartNo,
    uom: p.uom,
    status: p.status,
    remarks: p.remarks,
    requireApproval: p.requireApproval,
    requireSample: p.requireSample,
    currentCardRevNo: p.currentCardRevNo,
    createdAt: p.createdAt,
    fatherCode: { ...p.bom, fatherCode: p.productCode, newerThanReleased: !!released && (!released.artwork.current || (released.component ? !released.component.current : p.bom.currentComponentRevNo > 0)) },
    artworkFile: thumb,
    released,
    draft,
    samples,
    cards: cards.map((c) => ({ id: c.id, revisionNo: c.revisionNo, status: c.status, goldenSample: c.goldenSample, artworkRevision: c.artwork.revisionNo, componentRevision: c.component?.revisionNo ?? null, changeNote: c.changeNote, releasedAt: c.releasedAt, releasedBy: c.releasedBy, supersededAt: c.supersededAt, createdAt: c.createdAt })),
    orders: p.productionJobOrders.map((o) => ({ id: o.id, pjoNo: o.pjoNo, kind: o.kind, status: o.status, orderQty: q(o.orderQty), uom: o.uom, requiredDate: o.requiredDate, cardRevisionNo: o.masterCardRevision?.revisionNo ?? null })),
  };
}
