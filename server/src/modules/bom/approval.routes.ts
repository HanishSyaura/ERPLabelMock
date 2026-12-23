import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { DAY_KEY, dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { nextNumber } from "../../lib/numbering";
import type { Tx } from "../../lib/prisma";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { text } from "../masterdata/fields";
import { BOM_CODE, partCodeOf } from "./art-no";

/** Customer approvals (mounted at /approvals). Rules: approval.service.ts. */
const KINDS = ["DIGITAL_PROOF", "PHYSICAL_PROOF", "COLOUR"] as const;
const idOrNull = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable());

export function approvalRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const MANAGE = requirePermission("bom.approval.manage");
  const include = {
    product: { select: { id: true, productCode: true, name: true } },
    artworkRevision: { select: { revisionNo: true, bom: { select: BOM_CODE } } },
    colourRevision: { select: { revisionNo: true, standard: { select: { id: true, code: true, name: true } } } },
  } satisfies Prisma.CustomerApprovalInclude;
  type Row = Prisma.CustomerApprovalGetPayload<{ include: typeof include }>;
  const view = (x: Row, names: Map<string, string>) => ({
    id: x.id,
    approvalNo: x.approvalNo,
    kind: x.kind,
    status: x.status,
    product: x.product,
    artwork: x.artworkRevision ? { fatherCode: partCodeOf(x.artworkRevision.bom), revisionNo: x.artworkRevision.revisionNo } : null,
    colour: x.colourRevision ? { ...x.colourRevision.standard, revisionNo: x.colourRevision.revisionNo } : null,
    customerName: x.customerName,
    sentAt: x.sentAt,
    sentBy: names.get(x.sentById) ?? null,
    sentNote: x.sentNote,
    decidedBy: x.decidedBy,
    decidedOn: x.decidedOn ? dateColumnKey(x.decidedOn) : null,
    reference: x.reference,
    decisionNote: x.decisionNote,
    recordedBy: x.recordedById ? (names.get(x.recordedById) ?? null) : null,
  });
  const lockWaiting = async (tx: Tx, id: string) => {
    await tx.$queryRaw`SELECT id FROM customer_approvals WHERE id = ${id} FOR UPDATE`;
    const x = await tx.customerApproval.findUnique({ where: { id }, include });
    if (!x) throw errors.notFound("Customer approval");
    if (x.status !== "WAITING") throw errors.rule("APPROVAL_DECIDED", `${x.approvalNo} is already ${x.status.toLowerCase()}. Send a new one if the answer changed.`);
    return x;
  };
  const subject = (x: Row) => (x.artworkRevision ? `${partCodeOf(x.artworkRevision.bom)} artwork Rev ${x.artworkRevision.revisionNo}` : `${x.colourRevision?.standard.code} Rev ${x.colourRevision?.revisionNo}`);

  r.get("/", requirePermission("bom.view"), async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), status: z.enum(["WAITING", "APPROVED", "REJECTED", "CANCELLED"]).optional(), kind: z.enum(KINDS).optional(), productId: z.uuid().optional() }));
    const where: Prisma.CustomerApprovalWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.kind ? { kind: f.kind } : {}),
      ...(f.productId ? { productId: f.productId } : {}),
      ...(f.q ? { OR: [{ approvalNo: { contains: f.q } }, { customerName: { contains: f.q } }, { reference: { contains: f.q } }, { product: { productCode: { contains: f.q } } }, { product: { name: { contains: f.q } } }, { colourRevision: { standard: { code: { contains: f.q } } } }] } : {}),
    };
    const [total, rows] = await Promise.all([db.customerApproval.count({ where }), db.customerApproval.findMany({ where, include, orderBy: [{ sentAt: "desc" }, { approvalNo: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    const names = await userNames(db, rows.flatMap((x) => [x.sentById, x.recordedById]));
    res.json(ok(rows.map((x) => view(x, names)), pageMeta(f.page, f.pageSize, total)));
  });

  r.post("/", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const input = body(req, z.object({ productId: z.uuid({ message: "Choose the label" }), kind: z.enum(KINDS, { message: "Choose what was sent" }), artworkRevisionId: idOrNull, colourStandardId: idOrNull, customerName: z.string().trim().min(1, "Enter the customer").max(200), sentNote: text(500) }));
    const created = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${input.productId} FOR UPDATE`;
      const p = await tx.product.findUnique({ where: { id: input.productId } });
      if (!p || p.status !== "ACTIVE") throw errors.validation([{ path: "productId", message: "Choose an active label" }]);
      let artworkRevisionId: string | null = null;
      let colourRevisionId: string | null = null;
      if (input.kind === "COLOUR") {
        const c = input.colourStandardId ? await tx.colourStandard.findUnique({ where: { id: input.colourStandardId }, include: { revisions: { orderBy: { revisionNo: "desc" }, take: 1 } } }) : null;
        if (!c || c.status !== "ACTIVE") throw errors.validation([{ path: "colourStandardId", message: "Choose an active colour standard" }]);
        colourRevisionId = c.revisions[0]!.id;
      } else {
        const a = input.artworkRevisionId ? await tx.bomArtworkRevision.findUnique({ where: { id: input.artworkRevisionId } }) : null;
        if (!a || a.bomId !== p.bomId) throw errors.validation([{ path: "artworkRevisionId", message: "Choose an artwork revision of this label" }]);
        artworkRevisionId = a.id;
      }
      const open = await tx.customerApproval.findFirst({ where: { productId: p.id, kind: input.kind, status: "WAITING", artworkRevisionId, colourRevisionId } });
      if (open) throw errors.rule("ALREADY_SENT", `${open.approvalNo} is still waiting for the same answer.`);
      const approvalNo = await nextNumber(tx, "APR", deps.now());
      const x = await tx.customerApproval.create({ data: { approvalNo, kind: input.kind, productId: p.id, artworkRevisionId, colourRevisionId, customerName: input.customerName, sentNote: input.sentNote, sentAt: deps.now(), sentById: user.id }, include });
      await recordAudit(tx, req.ctx, { module: "bom", action: "CUSTOMER_APPROVAL_SENT", entityType: "product", entityId: p.id, recordRef: `${p.productCode} · ${approvalNo}`, next: { kind: input.kind, subject: subject(x), customer: input.customerName }, remarks: input.sentNote });
      return { id: x.id, approvalNo };
    });
    res.status(201).json(ok(created));
  });

  /** The customer's answer, typed in by us: who answered, when, and where it can be found. */
  r.post("/:id/decision", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object({ decision: z.enum(["APPROVED", "REJECTED"], { message: "Choose the answer" }), decidedBy: z.string().trim().min(1, "Enter who answered at the customer").max(120), decidedOn: z.string().regex(DAY_KEY, "Enter the date"), reference: text(120), note: text(1000) }));
    if (input.decidedOn > dayKey(deps.now())) throw errors.validation([{ path: "decidedOn", message: "The date is in the future" }]);
    if (input.decision === "REJECTED" && !input.note) throw errors.validation([{ path: "note", message: "Write what the customer wants changed" }]);
    await db.$transaction(async (tx) => {
      const x = await lockWaiting(tx, id);
      if (input.decidedOn < dayKey(x.sentAt)) throw errors.validation([{ path: "decidedOn", message: "The answer can't be earlier than the day it was sent" }]);
      await tx.customerApproval.update({ where: { id }, data: { status: input.decision, decidedBy: input.decidedBy, decidedOn: dateColumn(input.decidedOn), reference: input.reference, decisionNote: input.note, recordedAt: deps.now(), recordedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "bom", action: `CUSTOMER_APPROVAL_${input.decision}`, entityType: "product", entityId: x.productId, recordRef: `${x.product.productCode} · ${x.approvalNo}`, next: { subject: subject(x), decidedBy: input.decidedBy, decidedOn: input.decidedOn, reference: input.reference }, remarks: input.note });
    });
    res.json(ok({ id, status: input.decision }));
  });

  r.post("/:id/cancel", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { reason } = body(req, z.object({ reason: z.string().trim().min(1, "Give the reason").max(500) }));
    await db.$transaction(async (tx) => {
      const x = await lockWaiting(tx, id);
      await tx.customerApproval.update({ where: { id }, data: { status: "CANCELLED", decisionNote: reason, recordedAt: deps.now(), recordedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "bom", action: "CUSTOMER_APPROVAL_CANCELLED", entityType: "product", entityId: x.productId, recordRef: `${x.product.productCode} · ${x.approvalNo}`, next: { subject: subject(x) }, remarks: reason });
    });
    res.json(ok({ id, status: "CANCELLED" }));
  });
  return r;
}
