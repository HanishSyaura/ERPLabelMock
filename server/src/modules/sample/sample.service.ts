import type { Prisma, SampleRequest, SampleRound } from "../../generated/prisma/client";
import { dateColumn, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { D, q } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import type { CardSpec } from "../bom/product.service";
import { activeCustomer, partCodeOf } from "../bom/art-no";
import { createFatherCode } from "../bom/bom.service";
import { createDraft, createProduct, freezeForSample, updateDraft } from "../bom/product.service";
import { createSamplePjo, createWorkOrder, releaseWorkOrder, type Actor } from "../planning/orders.service";
import { createMrs, mrsTemplate } from "../planning/material.service";

/**
 * Sample management. A request (what is wanted, for whom) is accepted or
 * declined; then one round at a time: a Master Card revision frozen for the
 * sample (or released) is made into a sample Job Order that runs through the
 * normal shop floor and QC, is approved inside, sent to the customer and
 * answered. An approved round is the golden sample of its card revision and
 * closes the request; a failed or rejected one needs a new round, usually on
 * a new card revision. Every step is recorded once.
 */

export const SOURCES = ["CUSTOMER", "INTERNAL"] as const;
export const REASONS = ["NEW_PRODUCT", "ARTWORK_REVISION", "COLOUR_MATCHING", "MATERIAL_CHANGE", "RFID", "OTHER"] as const;
export const TYPES = ["ARTWORK", "COLOUR_PROOF", "MATERIAL", "PRINTING", "FINISHING", "DIE_CUT", "ADHESIVE", "PRE_PRODUCTION", "RFID_FUNCTION", "RFID_ENCODING"] as const;
/** What the customer judged; one line each at most. */
export const ASPECTS = ["ARTWORK", "COLOUR", "MATERIAL", "PRINTING", "DIE_CUT", "FINISHING", "ADHESIVE", "RFID"] as const;
export type Aspect = (typeof ASPECTS)[number];

/** Rounds that still wait for something; a request has at most one. */
export const OPEN_ROUND = ["IN_PRODUCTION", "INTERNAL_PASSED", "SENT"] as const;

const audit = (tx: Tx, a: Actor, r: Pick<SampleRequest, "id" | "requestNo">, action: string, extra: { previous?: unknown; next?: unknown; remarks?: string | null } = {}) =>
  recordAudit(tx, a.ctx, { module: "sample", action, entityType: "sample_request", entityId: r.id, recordRef: r.requestNo, ...extra });

async function lockRequest(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM sample_requests WHERE id = ${id} FOR UPDATE`;
  const r = await tx.sampleRequest.findUnique({ where: { id } });
  if (!r) throw errors.notFound("Sample request");
  return r;
}
async function lockRound(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM sample_rounds WHERE id = ${id} FOR UPDATE`;
  const round = await tx.sampleRound.findUnique({ where: { id } });
  if (!round) throw errors.notFound("Sample round");
  const request = await lockRequest(tx, round.requestId);
  return { round, request };
}
const roundRef = (r: Pick<SampleRequest, "requestNo">, round: Pick<SampleRound, "roundNo">) => `${r.requestNo} round ${round.roundNo}`;
const must = (round: SampleRound, status: SampleRound["status"], what: string) => {
  if (round.status !== status) throw errors.rule("ROUND_STATUS", `Round ${round.roundNo} is ${round.status.toLowerCase().replaceAll("_", " ")}: ${what}.`);
};
const notFuture = (key: string, now: Date, path: string) => {
  if (key > dayKey(now)) throw errors.validation([{ path, message: "The date is in the future" }]);
};

/** Good output of the last route step of the sample Job Order = samples made. */
export async function samplesMade(db: DbOrTx, workOrderId: string) {
  const last = await db.workOrderProcess.findFirst({ where: { workOrderId }, orderBy: { seq: "desc" }, select: { goodQty: true } });
  return D(last?.goodQty);
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface RequestInput {
  source: (typeof SOURCES)[number];
  reason: (typeof REASONS)[number];
  sampleType: (typeof TYPES)[number];
  productId: string | null;
  description: string;
  customerName: string | null;
  customerRef: string | null;
  quantity: string | number;
  uom: string;
  requiredDate: string | null;
  priority: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  requirements: string | null;
}

async function checkRequest(tx: Tx, input: Partial<RequestInput>, source: RequestInput["source"]) {
  if (source === "CUSTOMER" && input.customerName !== undefined && !input.customerName) throw errors.validation([{ path: "customerName", message: "Enter the customer" }]);
  if (input.productId) {
    const p = await tx.product.findUnique({ where: { id: input.productId } });
    if (!p || p.status !== "ACTIVE") throw errors.validation([{ path: "productId", message: "Choose an active label (finished-good part with a Part Code)" }]);
  }
}
const requestData = (input: Partial<RequestInput>) => ({
  ...input,
  ...(input.quantity !== undefined ? { quantity: D(input.quantity) } : {}),
  ...(input.requiredDate !== undefined ? { requiredDate: input.requiredDate ? dateColumn(input.requiredDate) : null } : {}),
});

export async function createRequest(tx: Tx, a: Actor, input: RequestInput, now: Date) {
  await checkRequest(tx, input, input.source);
  const requestNo = await nextNumber(tx, "SMP", now);
  const r = await tx.sampleRequest.create({ data: { ...requestData(input), quantity: D(input.quantity), requestNo, createdById: a.user.id, updatedById: a.user.id } as Prisma.SampleRequestUncheckedCreateInput });
  await audit(tx, a, r, "SAMPLE_REQUESTED", { next: { source: input.source, reason: input.reason, sampleType: input.sampleType, quantity: q(input.quantity), uom: input.uom, customer: input.customerName } });
  return r;
}

/** Details may change until the request is closed; the label not once a round was made. */
export async function updateRequest(tx: Tx, a: Actor, id: string, input: Partial<RequestInput>) {
  const r = await lockRequest(tx, id);
  if (r.status !== "REQUESTED" && r.status !== "ACCEPTED") throw errors.rule("REQUEST_CLOSED", `${r.requestNo} is ${r.status.toLowerCase()} and can't change.`);
  if (input.productId !== undefined && input.productId !== r.productId && (await tx.sampleRound.count({ where: { requestId: id } })))
    throw errors.rule("REQUEST_HAS_ROUNDS", "The label can't change once a sample round was made.");
  const source = input.source ?? r.source;
  await checkRequest(tx, { ...input, customerName: input.customerName !== undefined ? input.customerName : r.customerName }, source);
  const updated = await tx.sampleRequest.update({ where: { id }, data: { ...requestData(input), updatedById: a.user.id } as Prisma.SampleRequestUncheckedUpdateInput });
  await audit(tx, a, r, "SAMPLE_REQUEST_UPDATED", { next: { ...input, quantity: input.quantity !== undefined ? q(input.quantity) : undefined } });
  return updated;
}

export async function decideRequest(tx: Tx, a: Actor, id: string, decision: "ACCEPTED" | "DECLINED", note: string | null, now: Date) {
  const r = await lockRequest(tx, id);
  if (r.status !== "REQUESTED") throw errors.rule("REQUEST_DECIDED", `${r.requestNo} is already ${r.status.toLowerCase()}.`);
  if (decision === "DECLINED" && !note) throw errors.validation([{ path: "note", message: "Say why it is declined" }]);
  await tx.sampleRequest.update({ where: { id }, data: { status: decision, decidedAt: now, decidedById: a.user.id, decisionNote: note, ...(decision === "DECLINED" ? { closedAt: now, closedById: a.user.id } : {}), updatedById: a.user.id } });
  await audit(tx, a, r, `SAMPLE_REQUEST_${decision}`, { previous: { status: r.status }, next: { status: decision }, remarks: note });
}

/** Closes a request without an approved sample. */
export async function cancelRequest(tx: Tx, a: Actor, id: string, reason: string, now: Date) {
  const r = await lockRequest(tx, id);
  if (r.status !== "REQUESTED" && r.status !== "ACCEPTED") throw errors.rule("REQUEST_CLOSED", `${r.requestNo} is already ${r.status.toLowerCase()}.`);
  const open = await tx.sampleRound.findFirst({ where: { requestId: id, status: { in: [...OPEN_ROUND] } } });
  if (open) throw errors.rule("ROUND_OPEN", `Round ${open.roundNo} is still open. Cancel it first.`);
  await tx.sampleRequest.update({ where: { id }, data: { status: "CANCELLED", closedAt: now, closedById: a.user.id, closeReason: reason, updatedById: a.user.id } });
  await audit(tx, a, r, "SAMPLE_REQUEST_CANCELLED", { previous: { status: r.status }, remarks: reason });
}

// ---------------------------------------------------------------------------
// Rounds
// ---------------------------------------------------------------------------

export interface RoundInput {
  cardId: string;
  quantity: string | number;
  plannedDate: Date | null;
  note: string | null;
  /** Colour variants printed on the sample card (one Job Order). Planned only. */
  plannedVariants: number | null;
}

/** The request's customer in the Customer Master (active, by name or code), if there. */
export const customerOf = (tx: Tx, name: string | null) => (name ? tx.customer.findFirst({ where: { status: "ACTIVE", OR: [{ name }, { code: name }] } }) : Promise.resolve(null));

/**
 * A new round: the chosen card revision of the request's label (a draft is
 * frozen for the sample now, a sample or released revision is used as it is),
 * made into a sample order and a released Job Order with the card's route.
 */
export async function startRound(tx: Tx, a: Actor, requestId: string, input: RoundInput, now: Date) {
  const r = await lockRequest(tx, requestId);
  if (r.status !== "ACCEPTED") throw errors.rule("REQUEST_NOT_ACCEPTED", r.status === "REQUESTED" ? `${r.requestNo} has not been accepted yet.` : `${r.requestNo} is ${r.status.toLowerCase()}.`);
  if (!r.productId) throw errors.rule("REQUEST_NO_LABEL", "Choose the label (finished-good part with its Master Card) on the request first.");
  const open = await tx.sampleRound.findFirst({ where: { requestId, status: { in: [...OPEN_ROUND] } } });
  if (open) throw errors.rule("ROUND_OPEN", `Round ${open.roundNo} is still open.`);
  const card = await tx.masterCardRevision.findUnique({ where: { id: input.cardId } });
  if (!card || card.productId !== r.productId) throw errors.validation([{ path: "cardId", message: "Choose a Master Card revision of this label" }]);
  const roundNo = (await tx.sampleRound.count({ where: { requestId } })) + 1;
  const ref = roundRef(r, { roundNo });
  if (card.status === "DRAFT") await freezeForSample(tx, a, card.productId, card.id, ref);
  else if (card.status === "SUPERSEDED") throw errors.validation([{ path: "cardId", message: `Rev ${card.revisionNo} is superseded. Choose the current revision or a new draft.` }]);
  const pjo = await createSamplePjo(tx, a, card.id, { orderQty: input.quantity, uom: r.uom, requiredDate: r.requiredDate, priority: r.priority, customerRef: r.customerName, productRef: r.requestNo, remarks: `Sample ${ref}` }, now);
  const wo = await createWorkOrder(tx, a, { pjoId: pjo.id, quantity: input.quantity, plannedDate: input.plannedDate, remarks: `Sample ${ref}` }, now);
  await releaseWorkOrder(tx, a, wo.id, now);
  const mrs = await sampleMrs(tx, a, wo.id, ref, now);
  const round = await tx.sampleRound.create({ data: { requestId, roundNo, cardRevisionId: card.id, pjoId: pjo.id, workOrderId: wo.id, quantity: D(input.quantity), uom: r.uom, note: input.note, plannedVariants: input.plannedVariants, startedAt: now, startedById: a.user.id } });
  await audit(tx, a, r, "SAMPLE_ROUND_STARTED", { next: { round: roundNo, cardRevision: card.revisionNo, frozen: card.status === "DRAFT", pjoNo: pjo.pjoNo, woNo: wo.woNo, mrsNo: mrs?.mrsNo ?? null, quantity: q(input.quantity), uom: r.uom, ...(input.plannedVariants ? { plannedVariants: input.plannedVariants } : {}) }, remarks: input.note });
  return { round, pjo, wo, mrs };
}

/**
 * The sample Job Order gets its MRS at once, with what the Master Card works out
 * (need + waste allowance, rounded up per unit). Lines that can't be worked out
 * are left out; none at all = no MRS (the planner makes one by hand).
 */
async function sampleMrs(tx: Tx, a: Actor, workOrderId: string, ref: string, now: Date) {
  const tpl = await mrsTemplate(tx, workOrderId);
  const lines = tpl.lines.filter((l) => l.suggestedQty && Number(l.suggestedQty) > 0).map((l) => ({ sonCodeId: l.sonCodeId, requestedQty: l.suggestedQty! }));
  if (!lines.length) return null;
  return createMrs(tx, a, { workOrderId, remarks: `Sample ${ref}: worked out from the Master Card`, lines }, now);
}

/** Internal approval: the sample is good enough to leave (customer request) or is the approved sample (internal request). */
export async function internalDecision(tx: Tx, a: Actor, roundId: string, decision: "PASS" | "FAIL", note: string | null, now: Date) {
  const { round, request } = await lockRound(tx, roundId);
  must(round, "IN_PRODUCTION", "the internal decision is already recorded");
  if (decision === "FAIL" && !note) throw errors.validation([{ path: "note", message: "Say what is wrong with the sample" }]);
  const made = await samplesMade(tx, round.workOrderId);
  if (decision === "PASS" && made.lte(0)) throw errors.rule("NO_SAMPLE_MADE", "No sample has been made yet: the last process of the sample Job Order has no good output.");
  if (decision === "PASS") {
    // Judge the sample once it is off the machine, and say why when fewer were made than planned.
    const running = await tx.productionSession.findFirst({ where: { workOrderId: round.workOrderId, status: "RUNNING" }, select: { machine: { select: { code: true } } } });
    if (running) throw errors.rule("SAMPLE_STILL_RUNNING", `The sample Job Order is still running on ${running.machine.code}. Check Out first, then judge the sample.`);
    if (made.lt(round.quantity) && !note) throw errors.validation([{ path: "note", message: `Only ${q(made)} of ${q(round.quantity)} ${round.uom} were made. Say why it can still pass.` }]);
  }
  const approved = decision === "PASS" && request.source === "INTERNAL";
  const status = decision === "FAIL" ? "INTERNAL_FAILED" : approved ? "APPROVED" : "INTERNAL_PASSED";
  await tx.sampleRound.update({ where: { id: round.id }, data: { status, internalAt: now, internalById: a.user.id, internalNote: note, ...(approved ? { golden: true } : {}) } });
  if (approved) await tx.sampleRequest.update({ where: { id: request.id }, data: { status: "APPROVED", closedAt: now, closedById: a.user.id, updatedById: a.user.id } });
  await audit(tx, a, request, decision === "PASS" ? "SAMPLE_INTERNAL_PASSED" : "SAMPLE_INTERNAL_FAILED", { next: { round: round.roundNo, made: q(made), ...(approved ? { golden: true } : {}) }, remarks: note });
  return status;
}

export interface DispatchInput {
  sentQty: string | number;
  sentVia: string;
  trackingNo: string | null;
  note: string | null;
}

export async function dispatch(tx: Tx, a: Actor, roundId: string, input: DispatchInput, now: Date) {
  const { round, request } = await lockRound(tx, roundId);
  must(round, "INTERNAL_PASSED", "only a sample approved inside can be sent");
  const made = await samplesMade(tx, round.workOrderId);
  if (D(input.sentQty).gt(made)) throw errors.validation([{ path: "sentQty", message: `Only ${q(made)} ${round.uom} were made` }]);
  await tx.sampleRound.update({ where: { id: round.id }, data: { status: "SENT", sentAt: now, sentById: a.user.id, sentQty: D(input.sentQty), sentVia: input.sentVia, trackingNo: input.trackingNo, sentNote: input.note } });
  await audit(tx, a, request, "SAMPLE_SENT", { next: { round: round.roundNo, quantity: q(input.sentQty), via: input.sentVia, trackingNo: input.trackingNo, customer: request.customerName }, remarks: input.note });
}

/** The customer confirmed they received it (once). */
export async function received(tx: Tx, a: Actor, roundId: string, input: { receivedOn: string; receivedBy: string }, now: Date) {
  const { round, request } = await lockRound(tx, roundId);
  if (round.status !== "SENT" && round.status !== "APPROVED" && round.status !== "REJECTED") throw errors.rule("ROUND_STATUS", `Round ${round.roundNo} was not sent.`);
  if (!round.sentAt) throw errors.rule("ROUND_STATUS", `Round ${round.roundNo} was not sent.`);
  if (round.receivedOn) throw errors.rule("ALREADY_RECEIVED", "The receipt is already recorded.");
  notFuture(input.receivedOn, now, "receivedOn");
  if (input.receivedOn < dayKey(round.sentAt)) throw errors.validation([{ path: "receivedOn", message: "It can't arrive before it was sent" }]);
  await tx.sampleRound.update({ where: { id: round.id }, data: { receivedOn: dateColumn(input.receivedOn), receivedBy: input.receivedBy } });
  await audit(tx, a, request, "SAMPLE_RECEIVED", { next: { round: round.roundNo, ...input } });
}

export const APPROVERS = ["CUSTOMER", "SALES_ON_BEHALF"] as const;

export interface DecisionInput {
  decision: "APPROVED" | "REJECTED";
  /** Customer = decidedBy names the person there; sales = salesUserId decided with the customer's leave (authorityRef). */
  approverType: (typeof APPROVERS)[number];
  decidedBy: string | null;
  salesUserId: string | null;
  authorityRef: string | null;
  /** Photo, signed sample card, e-mail … (uploads of this user). */
  evidenceFileIds: string[];
  /** Colour variant chosen (required to approve a round with variants). */
  chosenVariant: string | null;
  decidedOn: string;
  reference: string | null;
  feedback: string | null;
  evaluation: { aspect: Aspect; ok: boolean; comment: string | null }[];
}

/**
 * The customer's answer. Approved = golden sample of the card revision, the
 * request is closed, and the artwork and colours of that revision count as
 * approved by the customer (Customer Approval rows, unless already approved).
 */
export async function customerDecision(tx: Tx, a: Actor, roundId: string, input: DecisionInput, now: Date) {
  const { round, request } = await lockRound(tx, roundId);
  must(round, "SENT", "only a sample that was sent can be answered");
  notFuture(input.decidedOn, now, "decidedOn");
  if (input.decidedOn < dayKey(round.sentAt!)) throw errors.validation([{ path: "decidedOn", message: "The answer can't be earlier than the day it was sent" }]);
  if (input.decision === "REJECTED" && !input.feedback) throw errors.validation([{ path: "feedback", message: "Write what the customer wants changed" }]);
  let decidedBy = input.decidedBy;
  if (input.approverType === "SALES_ON_BEHALF") {
    const sales = input.salesUserId ? await tx.user.findUnique({ where: { id: input.salesUserId } }) : null;
    // Only a customer who lets sales decide (flag in the Customer Master).
    const customer = await customerOf(tx, request.customerName);
    if (!customer?.salesMayApproveSample) throw errors.validation([{ path: "approverType", message: customer ? `${customer.name} has not let sales confirm samples (Customer Master)` : `${request.customerName ?? "This customer"} is not in the Customer Master, so sales can't confirm for them` }]);
    if (!sales || sales.status !== "ACTIVE") throw errors.validation([{ path: "salesUserId", message: "Choose the sales person who decided" }]);
    decidedBy = sales.fullName;
  } else if (!decidedBy) throw errors.validation([{ path: "decidedBy", message: "Enter who answered at the customer" }]);
  const variants = await tx.sampleVariant.findMany({ where: { roundId: round.id } });
  const chosen = input.chosenVariant ? variants.find((v) => v.code === input.chosenVariant!.trim().toUpperCase()) : undefined;
  if (input.chosenVariant && !chosen) throw errors.validation([{ path: "chosenVariant", message: variants.length ? "Choose one of the variants of this round" : "This round has no colour variants" }]);
  if (input.decision === "APPROVED" && variants.length && !chosen) throw errors.validation([{ path: "chosenVariant", message: "Choose the variant the customer approved" }]);
  const evidence = [];
  for (const [i, id] of input.evidenceFileIds.entries()) evidence.push(await claimFile(tx, a, id, `evidenceFileIds.${i}`, now));
  for (const f of evidence) await tx.sampleFile.create({ data: { requestId: request.id, roundId: round.id, fileId: f.id, kind: "EVIDENCE", note: `Answer to round ${round.roundNo}`, createdAt: now, createdById: a.user.id } });
  const seen = new Set<string>();
  input.evaluation.forEach((e, i) => {
    if (seen.has(e.aspect)) throw errors.validation([{ path: `evaluation.${i}.aspect`, message: "This aspect is already judged" }]);
    seen.add(e.aspect);
  });
  const approved = input.decision === "APPROVED";
  await tx.sampleRound.update({
    where: { id: round.id },
    data: {
      status: input.decision, decidedBy, approverType: input.approverType, salesUserId: input.approverType === "SALES_ON_BEHALF" ? input.salesUserId : null, authorityRef: input.approverType === "SALES_ON_BEHALF" ? input.authorityRef : null, chosenVariant: chosen?.code ?? null,
      decidedOn: dateColumn(input.decidedOn), reference: input.reference, feedback: input.feedback, evaluation: input.evaluation as Prisma.InputJsonValue, recordedAt: now, recordedById: a.user.id, golden: approved,
    },
  });
  const recorded: string[] = [];
  if (approved) {
    await tx.sampleRequest.update({ where: { id: request.id }, data: { status: "APPROVED", closedAt: now, closedById: a.user.id, updatedById: a.user.id } });
    recorded.push(...(await approvalsFromSample(tx, a, request, round, { ...input, decidedBy: decidedBy! }, chosen ?? null, now)));
  }
  await audit(tx, a, request, approved ? "SAMPLE_APPROVED" : "SAMPLE_REJECTED", { next: { round: round.roundNo, approverType: input.approverType, decidedBy, ...(input.approverType === "SALES_ON_BEHALF" ? { authorityRef: input.authorityRef } : {}), decidedOn: input.decidedOn, reference: input.reference, evaluation: input.evaluation, ...(chosen ? { chosenVariant: chosen.code } : {}), ...(evidence.length ? { evidence: evidence.map((f) => f.originalName) } : {}), ...(recorded.length ? { customerApprovals: recorded } : {}) }, remarks: input.feedback });
  return recorded;
}

/** Approved sample: its artwork and colour revisions are approved by the customer, if not already. */
async function approvalsFromSample(tx: Tx, a: Actor, request: SampleRequest, round: SampleRound, input: DecisionInput & { decidedBy: string }, chosen: { code: string; readings: Prisma.JsonValue } | null, now: Date) {
  const card = await tx.masterCardRevision.findUniqueOrThrow({ where: { id: round.cardRevisionId }, include: { product: true } });
  // A chosen colour variant: its measured colours are the approved targets (new standard revisions).
  const adopted = chosen ? await adoptVariant(tx, a, roundRef(request, round), card, chosen, now) : new Map<string, string>();
  const colourRevs = [...new Set(((card.spec ?? {}) as CardSpec).colourSpec?.flatMap((c) => (c.standardRevisionId ? [adopted.get(c.standardRevisionId) ?? c.standardRevisionId] : [])) ?? [])];
  const subjects = [{ kind: "PHYSICAL_PROOF" as const, artworkRevisionId: card.artworkRevisionId, colourRevisionId: null }, ...colourRevs.map((id) => ({ kind: "COLOUR" as const, artworkRevisionId: null, colourRevisionId: id }))];
  const done = await tx.customerApproval.findMany({ where: { productId: card.productId, status: "APPROVED", OR: [{ artworkRevisionId: card.artworkRevisionId }, ...(colourRevs.length ? [{ colourRevisionId: { in: colourRevs } }] : [])] }, select: { artworkRevisionId: true, colourRevisionId: true } });
  const out: string[] = [];
  for (const s of subjects) {
    if (done.some((d) => (s.artworkRevisionId && d.artworkRevisionId === s.artworkRevisionId) || (s.colourRevisionId && d.colourRevisionId === s.colourRevisionId))) continue;
    const approvalNo = await nextNumber(tx, "APR", now);
    await tx.customerApproval.create({
      data: {
        approvalNo, kind: s.kind, status: "APPROVED", productId: card.productId, artworkRevisionId: s.artworkRevisionId, colourRevisionId: s.colourRevisionId,
        customerName: request.customerName ?? card.product.customerName ?? "Customer", sentAt: round.sentAt!, sentById: round.sentById!, sentNote: `Sample ${roundRef(request, round)}${chosen ? ` variant ${chosen.code}` : ""}`,
        decidedBy: input.decidedBy, decidedOn: dateColumn(input.decidedOn), reference: input.reference ?? roundRef(request, round), decisionNote: input.feedback, recordedAt: now, recordedById: a.user.id,
      },
    });
    out.push(approvalNo);
  }
  if (out.length) await recordAudit(tx, a.ctx, { module: "bom", action: "CUSTOMER_APPROVAL_APPROVED", entityType: "product", entityId: card.productId, recordRef: `${card.product.productCode} · ${out.join(", ")}`, next: { fromSample: roundRef(request, round), approvals: out } });
  return out;
}

/** Stops a round that is still open. Its Job Order stays as it is (cancel it there if nothing more is made). */
export async function cancelRound(tx: Tx, a: Actor, roundId: string, reason: string, now: Date) {
  const { round, request } = await lockRound(tx, roundId);
  if (!(OPEN_ROUND as readonly string[]).includes(round.status)) throw errors.rule("ROUND_STATUS", `Round ${round.roundNo} is already ${round.status.toLowerCase().replaceAll("_", " ")}.`);
  await tx.sampleRound.update({ where: { id: round.id }, data: { status: "CANCELLED", cancelledAt: now, cancelReason: reason } });
  await audit(tx, a, request, "SAMPLE_ROUND_CANCELLED", { previous: { round: round.roundNo, status: round.status }, remarks: reason });
}

// ---------------------------------------------------------------------------
// Where a request stands
// ---------------------------------------------------------------------------

export type Stage = "WAITING_APPROVAL" | "DEVELOPMENT" | "PRODUCTION" | "INTERNAL_CHECK" | "READY_TO_SEND" | "WITH_CUSTOMER" | "NEW_ROUND" | "APPROVED" | "DECLINED" | "CANCELLED";

/** One word for where the request stands, from its status and its latest round. */
export function stageOf(status: SampleRequest["status"], latest: { status: SampleRound["status"]; made: Prisma.Decimal } | null): Stage {
  if (status === "REQUESTED") return "WAITING_APPROVAL";
  if (status !== "ACCEPTED") return status;
  if (!latest) return "DEVELOPMENT";
  switch (latest.status) {
    case "IN_PRODUCTION":
      return latest.made.gt(0) ? "INTERNAL_CHECK" : "PRODUCTION";
    case "INTERNAL_PASSED":
      return "READY_TO_SEND";
    case "SENT":
      return "WITH_CUSTOMER";
    default:
      return "NEW_ROUND";
  }
}

// ---------------------------------------------------------------------------
// Files from the customer and evidence of their answer
// ---------------------------------------------------------------------------

export const FILE_KINDS = ["CUSTOMER_ARTWORK", "CUSTOMER_SAMPLE", "EVIDENCE", "OTHER"] as const;

/** An upload of this user becomes part of the sample (so others may see it). */
async function claimFile(tx: Tx, a: Actor, fileId: string, path: string, now: Date) {
  const f = await tx.storedFile.findUnique({ where: { id: fileId } });
  if (!f) throw errors.validation([{ path, message: "Upload the file first" }]);
  if (f.attachedAt) throw errors.validation([{ path, message: "This upload is already kept with another record. Upload the file again." }]);
  if (f.uploadedById !== a.user.id) throw errors.forbidden("You can only use files you uploaded.");
  await tx.storedFile.update({ where: { id: f.id }, data: { attachedAt: now } });
  return f;
}

export interface FileInput {
  fileId: string;
  kind: (typeof FILE_KINDS)[number];
  roundId: string | null;
  note: string | null;
}

/** Keeps a file with the request (draft artwork, photo of the customer's sample) or with one of its rounds. */
export async function addFile(tx: Tx, a: Actor, requestId: string, input: FileInput, now: Date) {
  const r = await lockRequest(tx, requestId);
  if (input.roundId) {
    const round = await tx.sampleRound.findUnique({ where: { id: input.roundId } });
    if (!round || round.requestId !== r.id) throw errors.validation([{ path: "roundId", message: "Choose a round of this request" }]);
  }
  const f = await claimFile(tx, a, input.fileId, "fileId", now);
  const row = await tx.sampleFile.create({ data: { requestId: r.id, roundId: input.roundId, fileId: f.id, kind: input.kind, note: input.note, createdAt: now, createdById: a.user.id } });
  await audit(tx, a, r, "SAMPLE_FILE_ADDED", { next: { kind: input.kind, file: f.originalName, sha256: f.sha256, round: input.roundId }, remarks: input.note });
  return row;
}

// ---------------------------------------------------------------------------
// A new label from the request (customer's artwork → Part Code → part → card)
// ---------------------------------------------------------------------------

export interface SetupInput {
  fileId: string;
  labelDescription: string;
  customerCode: string | null;
}

/**
 * For a new product: the artwork we will print becomes a Part Code, the
 * finished-good part gets it as Artwork No. (which creates the Master Card
 * holder), a first draft is opened with the customer code when the customer
 * is in the Customer Master, and the request points at the new label.
 */
export async function setupLabel(tx: Tx, a: Actor, requestId: string, input: SetupInput, now: Date) {
  const r = await lockRequest(tx, requestId);
  if (r.status !== "REQUESTED" && r.status !== "ACCEPTED") throw errors.rule("REQUEST_CLOSED", `${r.requestNo} is ${r.status.toLowerCase()}.`);
  if (r.productId) throw errors.rule("REQUEST_HAS_LABEL", `${r.requestNo} already has its label.`);
  const customer = input.customerCode ? await activeCustomer(tx, input.customerCode) : await customerOf(tx, r.customerName);
  if (!customer) throw errors.validation([{ path: "customerCode", message: "Choose the customer: the Art No starts with the customer code" }]);
  const description = input.labelDescription.trim();
  const bom = await createFatherCode(tx, a, { fileId: input.fileId, labelDescription: description, customerCode: customer.code, changeNote: `Sample ${r.requestNo}` }, now);
  // Part Code = Art No.
  const code = partCodeOf(bom);
  const part = await tx.material.create({ data: { code, description, uom: r.uom, partType: "FINISHED_GOOD", bomId: bom.id, source: "Manufactured", createdById: a.user.id, updatedById: a.user.id } });
  await recordAudit(tx, a.ctx, { module: "masterdata", action: "PART_CREATED", entityType: "material", entityId: part.id, recordRef: code, next: { code, description, uom: r.uom, partType: "FINISHED_GOOD", fatherCode: partCodeOf(bom), fromSample: r.requestNo } });
  const product = await createProduct(tx, a, { productCode: code, name: description, uom: r.uom, bomId: bom.id, partId: part.id });
  const card = await createDraft(tx, a, product.id);
  await updateDraft(tx, a, product.id, card.id, { spec: { customerCode: customer.code } as CardSpec, changeNote: `From sample request ${r.requestNo}` });
  await tx.sampleRequest.update({ where: { id: r.id }, data: { productId: product.id, updatedById: a.user.id } });
  await audit(tx, a, r, "SAMPLE_LABEL_SET_UP", { next: { partCode: code, fatherCode: partCodeOf(bom), cardRevision: card.revisionNo, customerCode: customer.code } });
  return { productId: product.id, partCode: code, fatherCode: partCodeOf(bom), cardId: card.id };
}

// ---------------------------------------------------------------------------
// Colour variants (a sample card with several shades)
// ---------------------------------------------------------------------------

export interface VariantReading {
  index: number;
  labL: number;
  labA: number;
  labB: number;
}
export interface VariantInput {
  code: string;
  description: string | null;
  readings: VariantReading[];
}

/** A variant printed on the round's sample, measured per colour of its card. Recorded before the customer answers. */
export async function addVariant(tx: Tx, a: Actor, roundId: string, input: VariantInput, now: Date) {
  const { round, request } = await lockRound(tx, roundId);
  if (!(OPEN_ROUND as readonly string[]).includes(round.status)) throw errors.rule("ROUND_STATUS", `Round ${round.roundNo} is ${round.status.toLowerCase().replaceAll("_", " ")}: variants are recorded before the customer answers.`);
  const code = input.code.trim().toUpperCase();
  if (await tx.sampleVariant.findUnique({ where: { roundId_code: { roundId: round.id, code } } })) throw errors.validation([{ path: "code", message: `Variant ${code} is already recorded` }]);
  const card = await tx.masterCardRevision.findUniqueOrThrow({ where: { id: round.cardRevisionId } });
  const colours = ((card.spec ?? {}) as CardSpec).colourSpec ?? [];
  if (!colours.length) throw errors.rule("CARD_NO_COLOURS", `Master Card Rev ${card.revisionNo} names no colours, so there is nothing to measure.`);
  const seen = new Set<number>();
  input.readings.forEach((x, i) => {
    if (x.index >= colours.length) throw errors.validation([{ path: `readings.${i}.index`, message: "Choose a colour of the card" }]);
    if (seen.has(x.index)) throw errors.validation([{ path: `readings.${i}.index`, message: "This colour is already measured" }]);
    seen.add(x.index);
  });
  const v = await tx.sampleVariant.create({ data: { roundId: round.id, code, description: input.description, readings: input.readings as unknown as Prisma.InputJsonValue, createdAt: now, createdById: a.user.id } });
  await audit(tx, a, request, "SAMPLE_VARIANT_ADDED", { next: { round: round.roundNo, code, readings: input.readings.map((x) => ({ colour: colours[x.index]!.name, l: x.labL, a: x.labA, b: x.labB })) }, remarks: input.description });
  return v;
}

/**
 * The chosen variant's measured colours become the targets: a new revision of
 * each colour standard (conditions and tolerance from its current revision),
 * unless the reading equals the current target. Returns the revision now
 * approved for each standard of the card.
 */
async function adoptVariant(tx: Tx, a: Actor, ref: string, card: { spec: Prisma.JsonValue }, variant: { code: string; readings: Prisma.JsonValue }, now: Date) {
  const colours = ((card.spec ?? {}) as CardSpec).colourSpec ?? [];
  const adopted = new Map<string, string>(); // frozen revision id → revision approved
  for (const x of (variant.readings ?? []) as unknown as VariantReading[]) {
    const c = colours[x.index];
    if (!c?.standardId || !c.standardRevisionId) continue;
    await tx.$queryRaw`SELECT id FROM colour_standards WHERE id = ${c.standardId} FOR UPDATE`;
    const s = await tx.colourStandard.findUniqueOrThrow({ where: { id: c.standardId } });
    if (s.status !== "ACTIVE") throw errors.rule("COLOUR_STANDARD_RETIRED", `${s.code} is retired. Reactivate it before the chosen variant can become its target.`);
    const current = await tx.colourStandardRevision.findUniqueOrThrow({ where: { standardId_revisionNo: { standardId: s.id, revisionNo: s.currentRevNo } } });
    if (D(current.labL).eq(x.labL) && D(current.labA).eq(x.labA) && D(current.labB).eq(x.labB)) {
      adopted.set(c.standardRevisionId, current.id);
      continue;
    }
    const { id: _id, createdAt: _c, createdById: _b, revisionNo: _r, changeNote: _n, targetSource: _t, ...keep } = current;
    const revisionNo = s.currentRevNo + 1;
    const rev = await tx.colourStandardRevision.create({
      data: { ...keep, labL: D(x.labL), labA: D(x.labA), labB: D(x.labB), revisionNo, targetSource: `Sample ${ref} variant ${variant.code}`.slice(0, 160), changeNote: `Customer chose variant ${variant.code} of sample ${ref}`.slice(0, 500), createdAt: now, createdById: a.user.id },
    });
    await tx.colourStandard.update({ where: { id: s.id }, data: { currentRevNo: revisionNo, updatedById: a.user.id } });
    await recordAudit(tx, a.ctx, { module: "masterdata", action: "COLOUR_STANDARD_REVISED", entityType: "colour_standard", entityId: s.id, recordRef: s.code, previous: { revisionNo: s.currentRevNo, labL: Number(current.labL), labA: Number(current.labA), labB: Number(current.labB) }, next: { revisionNo, labL: x.labL, labA: x.labA, labB: x.labB }, remarks: `Customer chose variant ${variant.code} of sample ${ref}` });
    adopted.set(c.standardRevisionId, rev.id);
  }
  return adopted;
}
