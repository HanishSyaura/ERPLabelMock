import type { DbOrTx } from "../../lib/prisma";

/**
 * Customer approval of what a label looks like: proofs (digital or physical)
 * of one artwork revision, and colours by colour standard revision. The latest
 * answer for a revision counts; a new revision needs a new approval. Products
 * with `requireApproval` can't release a Master Card without them.
 */
export type ApprovalState = "APPROVED" | "REJECTED" | "WAITING" | "NONE";
export interface SubjectApproval {
  state: ApprovalState;
  approvalNo: string | null;
}

export async function approvalStates(db: DbOrTx, productId: string) {
  const rows = await db.customerApproval.findMany({ where: { productId, status: { not: "CANCELLED" } }, orderBy: [{ recordedAt: "desc" }, { approvalNo: "desc" }], select: { approvalNo: true, status: true, artworkRevisionId: true, colourRevisionId: true } });
  const of = (match: (r: (typeof rows)[number]) => boolean): SubjectApproval => {
    const mine = rows.filter(match);
    const decided = mine.find((r) => r.status !== "WAITING");
    const waiting = mine.find((r) => r.status === "WAITING");
    const shown = decided?.status === "APPROVED" ? decided : (waiting ?? decided);
    return shown ? { state: shown.status as ApprovalState, approvalNo: shown.approvalNo } : { state: "NONE", approvalNo: null };
  };
  return { artwork: (id: string) => of((r) => r.artworkRevisionId === id), colour: (id: string) => of((r) => r.colourRevisionId === id) };
}
const TEXT: Record<ApprovalState, string> = { APPROVED: "approved", REJECTED: "rejected by the customer", WAITING: "waiting for the customer", NONE: "not sent to the customer yet" };

/** What the customer still has to approve, in words. */
export function approvalProblems(artwork: { revisionNo: number; approval: SubjectApproval }, colours: { name: string; code: string | null; approval: SubjectApproval | null }[]) {
  return [
    ...(artwork.approval.state === "APPROVED" ? [] : [`Customer approval: artwork Rev ${String(artwork.revisionNo).padStart(2, "0")} is ${TEXT[artwork.approval.state]}`]),
    ...colours.filter((c) => c.approval && c.approval.state !== "APPROVED").map((c) => `Customer approval: colour ${c.code} (${c.name}) is ${TEXT[c.approval!.state]}`),
  ];
}

/**
 * Released Master Cards whose colours are frozen on an older target than one
 * the customer has since approved (for example a sample variant made the new
 * target). Production keeps using the frozen target until a new card revision
 * is released, so the planner is told; nothing changes by itself.
 */
export async function cardsBehindApprovedColours(db: DbOrTx) {
  const approved = await db.customerApproval.findMany({
    where: { status: "APPROVED", kind: "COLOUR", colourRevisionId: { not: null } },
    select: { productId: true, recordedAt: true, colourRevision: { select: { id: true, revisionNo: true, standardId: true, standard: { select: { code: true } } } } },
  });
  if (!approved.length) return [];
  const cards = await db.masterCardRevision.findMany({
    where: { status: "RELEASED", productId: { in: [...new Set(approved.map((x) => x.productId))] } },
    select: { productId: true, revisionNo: true, spec: true, product: { select: { productCode: true } } },
  });
  const frozenNos = await db.colourStandardRevision.findMany({
    where: { id: { in: cards.flatMap((c) => ((c.spec ?? {}) as { colourSpec?: { standardRevisionId?: string | null }[] }).colourSpec?.flatMap((x) => (x.standardRevisionId ? [x.standardRevisionId] : [])) ?? []) } },
    select: { id: true, revisionNo: true, standardId: true },
  });
  const out = [];
  for (const card of cards) {
    const colours = ((card.spec ?? {}) as { colourSpec?: { name?: string; standardId?: string | null; standardRevisionId?: string | null }[] }).colourSpec ?? [];
    const behind = colours.flatMap((c) => {
      const frozen = frozenNos.find((r) => r.id === c.standardRevisionId);
      if (!frozen) return [];
      const newer = approved.filter((x) => x.productId === card.productId && x.colourRevision!.standardId === frozen.standardId && x.colourRevision!.revisionNo > frozen.revisionNo).sort((a, b) => b.colourRevision!.revisionNo - a.colourRevision!.revisionNo)[0];
      return newer ? [{ colour: c.name ?? newer.colourRevision!.standard.code, code: newer.colourRevision!.standard.code, frozenRevisionNo: frozen.revisionNo, approvedRevisionNo: newer.colourRevision!.revisionNo, approvedAt: newer.recordedAt }] : [];
    });
    if (behind.length) out.push({ productId: card.productId, productCode: card.product.productCode, cardRevisionNo: card.revisionNo, behind });
  }
  return out;
}
