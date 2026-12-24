import { errors } from "../../lib/errors";
import type { DbOrTx } from "../../lib/prisma";
import { withCurrentSonCodes } from "./art-no";
import { diffLines, nameModified, normQty, type LineState } from "./bom.rules";

/**
 * Compare two Master Card revisions of one product (end-user review
 * 2026-12-17): artwork, Component Codes, routine and every spec field that
 * differs. Nothing stored; the revisions themselves never change.
 *
 * Spec fields are compared as flat paths (`processDetail.2.runningWastePct`);
 * lists of objects with a `seq` (process detail) or `name` (colours) are
 * matched by it, so a step moved in the list is not reported as all changed.
 */
type Scalar = string | number | boolean | null;
export interface SpecChange {
  path: string;
  before: Scalar;
  after: Scalar;
}

const keyOf = (x: unknown, i: number): string => {
  if (x && typeof x === "object" && !Array.isArray(x)) {
    const o = x as Record<string, unknown>;
    if (o.seq !== undefined && o.seq !== null) return `seq ${String(o.seq)}`;
    if (typeof o.sonCode === "string") return o.sonCode;
    if (typeof o.name === "string" && o.name) return o.name;
  }
  return String(i);
};

export function flattenSpec(value: unknown, prefix = "", out = new Map<string, Scalar>()): Map<string, Scalar> {
  if (value === undefined) return out;
  if (value === null || typeof value !== "object") {
    if (prefix) out.set(prefix, value as Scalar);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((x, i) => flattenSpec(x, prefix ? `${prefix}.${keyOf(x, i)}` : keyOf(x, i), out));
    return out;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) flattenSpec(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

/** Changed paths between two spec objects; blank and missing count as the same. */
export function diffSpec(before: unknown, after: unknown): SpecChange[] {
  const a = flattenSpec(before);
  const b = flattenSpec(after);
  const blank = (v: Scalar | undefined) => (v === undefined || v === null || v === "" ? null : v);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  return paths.filter((p) => String(blank(a.get(p))) !== String(blank(b.get(p)))).map((p) => ({ path: p, before: blank(a.get(p)), after: blank(b.get(p)) }));
}

async function cardLines(db: DbOrTx, componentRevisionId: string | null): Promise<LineState[]> {
  if (!componentRevisionId) return [];
  const rev = await db.bomComponentRevision.findUniqueOrThrow({ where: { id: componentRevisionId }, include: { lines: { include: { sonCode: true }, orderBy: { lineNo: "asc" } } } });
  return rev.lines.map((l) => ({ sonCodeId: l.sonCodeId, sonCode: l.sonCode.sonCode, materialId: l.materialId, materialCode: l.materialCode, materialDescription: l.materialDescription, quantity: normQty(l.quantity), uom: l.uom, remarks: l.remarks }));
}

export async function compareCards(db: DbOrTx, productId: string, fromId: string, toId: string) {
  const include = { artworkRevision: { select: { revisionNo: true, labelDescription: true } }, componentRevision: { select: { revisionNo: true } }, routine: { select: { code: true, name: true } } } as const;
  const [from, to] = await Promise.all([db.masterCardRevision.findUnique({ where: { id: fromId }, include }), db.masterCardRevision.findUnique({ where: { id: toId }, include })]);
  if (!from || !to || from.productId !== productId || to.productId !== productId) throw errors.notFound("Master Card revision");
  const head = (c: NonNullable<typeof from>) => ({
    id: c.id,
    revisionNo: c.revisionNo,
    status: c.status,
    changeNote: c.changeNote,
    releasedAt: c.releasedAt,
    artwork: { revisionNo: c.artworkRevision.revisionNo, labelDescription: c.artworkRevision.labelDescription },
    componentRevisionNo: c.componentRevision?.revisionNo ?? null,
    routine: c.routine ? `${c.routine.code} ${c.routine.name}` : null,
  });
  const a = head(from);
  const b = head(to);
  const header: SpecChange[] = [];
  const same = (p: string, x: Scalar, y: Scalar) => x !== y && header.push({ path: p, before: x, after: y });
  same("artwork", a.artwork.revisionNo, b.artwork.revisionNo);
  same("labelDescription", a.artwork.labelDescription, b.artwork.labelDescription);
  same("componentRevision", a.componentRevisionNo, b.componentRevisionNo);
  same("routine", a.routine, b.routine);
  const [fromLines, toLines] = [await cardLines(db, from.componentRevisionId), await cardLines(db, to.componentRevisionId)];
  const specOf = (spec: unknown, lines: LineState[]) => withCurrentSonCodes((spec ?? {}) as { bomDetail?: { sonCode: string }[] }, lines.map((l) => l.sonCode));
  // Material Spec rows are matched by Component Code and named by their Material Code.
  const materialOf = new Map([...fromLines, ...toLines].map((l) => [l.sonCode, l.materialCode]));
  const named = (path: string) => path.split(".").map((x) => materialOf.get(x) ?? x).join(".");
  return {
    from: a,
    to: b,
    header,
    components: from.componentRevisionId === to.componentRevisionId ? { added: [], modified: [], removed: [] } : nameModified(diffLines(fromLines, toLines), toLines),
    spec: diffSpec(specOf(from.spec, fromLines), specOf(to.spec, toLines)).filter((c) => !c.path.endsWith(".sonCode")).map((c) => ({ ...c, path: named(c.path) })),
  };
}
