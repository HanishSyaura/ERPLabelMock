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
