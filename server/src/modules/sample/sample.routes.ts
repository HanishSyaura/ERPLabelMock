import { autoSchedule } from "../planning/auto-schedule.service";
import type { Request } from "express";
import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { DAY_KEY, dateColumnKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, changes, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { D, isQtyInput, q } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { uomCode } from "../bom/uom";
import { checkUoms } from "../masterdata/references.routes";
import { text } from "../masterdata/fields";
import type { Actor } from "../planning/orders.service";
import { compareColour } from "../masterdata/colour";
import type { CardSpec } from "../bom/product.service";
import * as svc from "./sample.service";

/** Sample requests and their rounds (mounted at /samples). Rules: sample.service.ts. */
const qty = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)");
const day = z.string().regex(DAY_KEY, "Enter the date");
const idOrNull = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable());
const priority = z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]);
const requestShape = {
  source: z.enum(svc.SOURCES, { message: "Choose who asks" }),
  reason: z.enum(svc.REASONS, { message: "Choose why" }),
  sampleType: z.enum(svc.TYPES, { message: "Choose the sample type" }),
  productId: idOrNull,
  description: z.string().trim().min(1, "Describe the sample").max(300),
  customerName: text(200),
  customerRef: text(120),
  quantity: qty,
  uom: uomCode,
  requiredDate: z.preprocess((v) => (v === "" || v === undefined ? null : v), day.nullable()),
  priority: priority.default("NORMAL"),
  requirements: text(2000),
};

export function sampleRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("sample.view");
  const SETUP = [requirePermission("sample.manage"), requirePermission("bom.create"), requirePermission("bom.material.manage")];
  const MANAGE = requirePermission("sample.manage");
  const APPROVE = requirePermission("sample.approve");
  const ACCEPT = requirePermission("sample.accept");
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });

  const roundInclude = {
    cardRevision: { select: { id: true, revisionNo: true, status: true, spec: true } },
    variants: { orderBy: { code: "asc" } },
    pjo: { select: { id: true, pjoNo: true, status: true } },
    workOrder: { select: { id: true, woNo: true, status: true, processes: { orderBy: { seq: "asc" }, select: { seq: true, goodQty: true, rejectQty: true, status: true, process: { select: { name: true } } } } } },
  } satisfies Prisma.SampleRoundInclude;
  type RoundRow = Prisma.SampleRoundGetPayload<{ include: typeof roundInclude }>;
  const made = (x: RoundRow) => D(x.workOrder.processes.at(-1)?.goodQty);
  const listInclude = {
    product: { select: { id: true, productCode: true, name: true } },
    rounds: { orderBy: { roundNo: "desc" }, take: 1, include: roundInclude },
    _count: { select: { rounds: true } },
  } satisfies Prisma.SampleRequestInclude;
  type ListRow = Prisma.SampleRequestGetPayload<{ include: typeof listInclude }>;
  const head = (x: ListRow) => {
    const latest = x.rounds[0] ?? null;
    return {
      id: x.id,
      requestNo: x.requestNo,
      source: x.source,
      reason: x.reason,
      sampleType: x.sampleType,
      product: x.product,
      description: x.description,
      customerName: x.customerName,
      customerRef: x.customerRef,
      quantity: q(x.quantity),
      uom: x.uom,
      requiredDate: x.requiredDate ? dateColumnKey(x.requiredDate) : null,
      priority: x.priority,
      status: x.status,
      stage: svc.stageOf(x.status, latest ? { status: latest.status, made: made(latest) } : null),
      roundCount: x._count.rounds,
      latestRound: latest ? { roundNo: latest.roundNo, status: latest.status, woNo: latest.workOrder.woNo } : null,
      createdAt: x.createdAt,
    };
  };

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(25),
      q: z.string().trim().max(60).optional(),
      status: z.enum(["REQUESTED", "ACCEPTED", "DECLINED", "APPROVED", "CANCELLED", "OPEN"]).optional(),
      source: z.enum(svc.SOURCES).optional(),
      sampleType: z.enum(svc.TYPES).optional(),
      productId: z.uuid().optional(),
    }));
    const where: Prisma.SampleRequestWhereInput = {
      ...(f.status === "OPEN" ? { status: { in: ["REQUESTED", "ACCEPTED"] } } : f.status ? { status: f.status } : {}),
      ...(f.source ? { source: f.source } : {}),
      ...(f.sampleType ? { sampleType: f.sampleType } : {}),
      ...(f.productId ? { productId: f.productId } : {}),
      ...(f.q ? { OR: [{ requestNo: { contains: f.q } }, { description: { contains: f.q } }, { customerName: { contains: f.q } }, { customerRef: { contains: f.q } }, { product: { productCode: { contains: f.q } } }, { product: { name: { contains: f.q } } }] } : {}),
    };
    const [total, rows] = await Promise.all([db.sampleRequest.count({ where }), db.sampleRequest.findMany({ where, include: listInclude, orderBy: [{ createdAt: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    res.json(ok(rows.map(head), pageMeta(f.page, f.pageSize, total)));
  });

  /** Who may confirm a sample for the customer: active users allowed to record sample answers. */
  r.get("/people", VIEW, async (_req, res) => {
    const rows = await db.user.findMany({ where: { status: "ACTIVE", roles: { some: { role: { permissions: { some: { permissionKey: "sample.manage" } } } } } }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true } });
    res.json(ok(rows));
  });

  r.get("/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const x = await db.sampleRequest.findUnique({ where: { id }, include: { ...listInclude, rounds: { orderBy: { roundNo: "desc" }, include: roundInclude }, files: { orderBy: { createdAt: "asc" }, include: { file: true } } } });
    if (!x) throw errors.notFound("Sample request");
    const woIds = x.rounds.map((o) => o.workOrderId);
    const [inspections, inProcess, cards] = await Promise.all([
      db.qcInspection.findMany({ where: { workOrderId: { in: woIds } }, orderBy: { createdAt: "asc" }, select: { id: true, inspNo: true, type: true, status: true, result: true, workOrderId: true } }),
      db.processInspection.findMany({ where: { workOrderId: { in: woIds } }, orderBy: { inspectedAt: "asc" }, select: { id: true, inspNo: true, kind: true, result: true, workOrderId: true } }),
      x.productId ? db.masterCardRevision.findMany({ where: { productId: x.productId, status: { in: ["DRAFT", "SAMPLE", "RELEASED"] } }, orderBy: { revisionNo: "desc" }, select: { id: true, revisionNo: true, status: true } }) : [],
    ]);
    const names = await userNames(db, [x.createdById, x.decidedById, x.closedById, ...x.rounds.flatMap((o) => [o.startedById, o.internalById, o.sentById, o.recordedById, o.salesUserId]), ...x.files.map((f) => f.createdById)]);
    // Variants are judged against the colour standard revisions frozen on the round's card.
    const revIds = x.rounds.flatMap((o) => ((o.cardRevision.spec ?? {}) as CardSpec).colourSpec?.flatMap((c) => (c.standardRevisionId ? [c.standardRevisionId] : [])) ?? []);
    const revs = new Map((revIds.length ? await db.colourStandardRevision.findMany({ where: { id: { in: revIds } }, include: { standard: { select: { code: true } } } }) : []).map((v) => [v.id, v]));
    const variantView = (o: (typeof x.rounds)[number]) => {
      const colours = ((o.cardRevision.spec ?? {}) as CardSpec).colourSpec ?? [];
      return o.variants.map((v) => ({
        code: v.code,
        description: v.description,
        chosen: o.chosenVariant === v.code,
        readings: ((v.readings ?? []) as unknown as svc.VariantReading[]).map((m) => {
          const c = colours[m.index];
          const std = c?.standardRevisionId ? revs.get(c.standardRevisionId) : undefined;
          return {
            index: m.index, colour: c?.name ?? null, labL: m.labL, labA: m.labA, labB: m.labB,
            standard: std ? { code: std.standard.code, revisionNo: std.revisionNo } : null,
            compare: std ? compareColour({ l: Number(std.labL), a: Number(std.labA), b: Number(std.labB) }, { l: m.labL, a: m.labA, b: m.labB }, std.tolerance === null ? null : Number(std.tolerance)) : null,
          };
        }),
      }));
    };
    const fileView = (f: (typeof x.files)[number]) => ({ id: f.id, fileId: f.fileId, kind: f.kind, roundId: f.roundId, note: f.note, name: f.file.originalName, previewKind: f.file.previewKind, hasThumbnail: !!f.file.thumbnailKey, createdAt: f.createdAt, createdBy: who(f.createdById) });
    const who = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    const customer = await svc.customerOf(db, x.customerName);
    res.json(ok({
      ...head(x),
      requirements: x.requirements,
      customer: customer ? { id: customer.id, code: customer.code, name: customer.name, salesMayApproveSample: customer.salesMayApproveSample } : null,
      files: x.files.filter((f) => !f.roundId).map(fileView),
      createdBy: who(x.createdById),
      decidedAt: x.decidedAt,
      decidedBy: who(x.decidedById),
      decisionNote: x.decisionNote,
      closedAt: x.closedAt,
      closedBy: who(x.closedById),
      closeReason: x.closeReason,
      /** Card revisions a new round can use (a draft is frozen for the sample). */
      cards,
      rounds: x.rounds.map((o) => ({
        id: o.id,
        roundNo: o.roundNo,
        status: o.status,
        golden: o.golden,
        card: { id: o.cardRevision.id, revisionNo: o.cardRevision.revisionNo, status: o.cardRevision.status, colours: (((o.cardRevision.spec ?? {}) as CardSpec).colourSpec ?? []).map((c, index) => ({ index, name: c.name })) },
        plannedVariants: o.plannedVariants,
        variants: variantView(o),
        files: x.files.filter((f) => f.roundId === o.id).map(fileView),
        pjo: o.pjo,
        workOrder: { id: o.workOrder.id, woNo: o.workOrder.woNo, status: o.workOrder.status, steps: o.workOrder.processes.map((p) => ({ seq: p.seq, process: p.process.name, status: p.status, goodQty: q(p.goodQty), rejectQty: q(p.rejectQty) })) },
        quantity: q(o.quantity),
        made: q(made(o)),
        uom: o.uom,
        note: o.note,
        startedAt: o.startedAt,
        startedBy: who(o.startedById),
        inspections: inspections.filter((i) => i.workOrderId === o.workOrderId).map(({ workOrderId: _w, ...i }) => i),
        processInspections: inProcess.filter((i) => i.workOrderId === o.workOrderId).map(({ workOrderId: _w, ...i }) => i),
        internal: o.internalAt ? { at: o.internalAt, by: who(o.internalById), note: o.internalNote, passed: o.status !== "INTERNAL_FAILED" } : null,
        sent: o.sentAt ? { at: o.sentAt, by: who(o.sentById), quantity: q(o.sentQty!), via: o.sentVia, trackingNo: o.trackingNo, note: o.sentNote, receivedOn: o.receivedOn ? dateColumnKey(o.receivedOn) : null, receivedBy: o.receivedBy } : null,
        answer: o.recordedAt ? { decision: o.status, approverType: o.approverType ?? "CUSTOMER", salesUser: who(o.salesUserId), authorityRef: o.authorityRef, chosenVariant: o.chosenVariant, decidedBy: o.decidedBy, decidedOn: o.decidedOn ? dateColumnKey(o.decidedOn) : null, reference: o.reference, feedback: o.feedback, evaluation: o.evaluation, recordedBy: who(o.recordedById), recordedAt: o.recordedAt } : null,
        cancelled: o.cancelledAt ? { at: o.cancelledAt, reason: o.cancelReason } : null,
      })),
    }));
  });

  r.get("/:id/history", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const rows = await db.auditLog.findMany({ where: { entityType: "sample_request", entityId: id }, orderBy: { id: "desc" }, take: 200 });
    res.json(ok(rows.map((x) => ({ id: x.id.toString(), occurredAt: x.occurredAt, userName: x.userName, action: x.action, next: x.next, remarks: x.remarks }))));
  });

  r.post("/", MANAGE, async (req, res) => {
    const input = body(req, z.object(requestShape));
    await checkUoms(db, [{ path: "uom", uom: input.uom }]);
    const created = await db.$transaction((tx) => svc.createRequest(tx, actor(req), input, deps.now()));
    res.status(201).json(ok({ id: created.id, requestNo: created.requestNo }));
  });

  r.patch("/:id", MANAGE, async (req, res) => {
    const { id } = params(req, idParam);
    const input = changes(req, z.object(requestShape).partial());
    await checkUoms(db, [{ path: "uom", uom: input.uom }], { allowInactive: true });
    await db.$transaction((tx) => svc.updateRequest(tx, actor(req), id, input));
    res.json(ok({ id }));
  });

  r.post("/:id/decision", ACCEPT, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ decision: z.enum(["ACCEPTED", "DECLINED"], { message: "Choose the decision" }), note: text(1000) }));
    await db.$transaction((tx) => svc.decideRequest(tx, actor(req), id, input.decision, input.note, deps.now()));
    res.json(ok({ id, status: input.decision }));
  });

  r.post("/:id/cancel", MANAGE, async (req, res) => {
    const { id } = params(req, idParam);
    const { reason } = body(req, z.object({ reason: z.string().trim().min(1, "Give the reason").max(1000) }));
    await db.$transaction((tx) => svc.cancelRequest(tx, actor(req), id, reason, deps.now()));
    await autoSchedule(deps, req);
    res.json(ok({ id, status: "CANCELLED" }));
  });

  r.post("/:id/rounds", MANAGE, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ cardId: z.uuid({ message: "Choose the Master Card revision" }), quantity: qty, plannedDate: z.coerce.date().optional().nullable().transform((v) => v ?? null), note: text(1000), plannedVariants: z.coerce.number().int("Whole number").min(0).max(20).optional().nullable().transform((v) => v || null) }));
    const out = await db.$transaction((tx) => svc.startRound(tx, actor(req), id, input, deps.now()));
    await autoSchedule(deps, req);
    res.status(201).json(ok({ id: out.round.id, roundNo: out.round.roundNo, pjoNo: out.pjo.pjoNo, woNo: out.wo.woNo, workOrderId: out.wo.id }));
  });

  const roundId = z.object({ roundId: z.uuid() });
  r.post("/rounds/:roundId/internal", APPROVE, async (req, res) => {
    const { roundId: id } = params(req, roundId);
    const input = body(req, z.object({ decision: z.enum(["PASS", "FAIL"], { message: "Choose pass or fail" }), note: text(1000) }));
    const status = await db.$transaction((tx) => svc.internalDecision(tx, actor(req), id, input.decision, input.note, deps.now()));
    res.json(ok({ id, status }));
  });

  r.post("/rounds/:roundId/dispatch", MANAGE, async (req, res) => {
    const { roundId: id } = params(req, roundId);
    const input = body(req, z.object({ sentQty: qty, sentVia: z.string().trim().min(1, "Say how it was sent (courier, by hand …)").max(120), trackingNo: text(120), note: text(500) }));
    await db.$transaction((tx) => svc.dispatch(tx, actor(req), id, input, deps.now()));
    res.json(ok({ id, status: "SENT" }));
  });

  r.post("/rounds/:roundId/received", MANAGE, async (req, res) => {
    const { roundId: id } = params(req, roundId);
    const input = body(req, z.object({ receivedOn: day, receivedBy: z.string().trim().min(1, "Enter who received it").max(120) }));
    await db.$transaction((tx) => svc.received(tx, actor(req), id, input, deps.now()));
    res.json(ok({ id }));
  });

  r.post("/rounds/:roundId/decision", MANAGE, async (req, res) => {
    const { roundId: id } = params(req, roundId);
    const input = body(req, z.object({
      decision: z.enum(["APPROVED", "REJECTED"], { message: "Choose the answer" }),
      approverType: z.enum(svc.APPROVERS).default("CUSTOMER"),
      decidedBy: text(120),
      salesUserId: idOrNull.default(null),
      authorityRef: text(200),
      evidenceFileIds: z.array(z.uuid()).max(10).default([]),
      chosenVariant: text(10),
      decidedOn: day,
      reference: text(120),
      feedback: text(2000),
      evaluation: z.array(z.object({ aspect: z.enum(svc.ASPECTS), ok: z.boolean(), comment: text(500) })).max(svc.ASPECTS.length).default([]),
    }));
    const approvals = await db.$transaction((tx) => svc.customerDecision(tx, actor(req), id, input, deps.now()));
    res.json(ok({ id, status: input.decision, customerApprovals: approvals }));
  });

  r.post("/:id/files", MANAGE, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ fileId: z.uuid({ message: "Upload the file first" }), kind: z.enum(svc.FILE_KINDS, { message: "Choose what the file is" }), roundId: idOrNull.default(null), note: text(300) }));
    const row = await db.$transaction((tx) => svc.addFile(tx, actor(req), id, input, deps.now()));
    res.status(201).json(ok({ id: row.id }));
  });

  r.post("/:id/setup-label", ...SETUP, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({
      fileId: z.uuid({ message: "Upload the artwork we will print" }),
      labelDescription: z.string().trim().min(1, "Describe the label").max(300),
      /** Empty = the customer of the request. */
      customerCode: text(20),
    }));
    const out = await db.$transaction((tx) => svc.setupLabel(tx, actor(req), id, input, deps.now()));
    res.status(201).json(ok(out));
  });

  r.post("/rounds/:roundId/variants", MANAGE, async (req, res) => {
    const { roundId: id } = params(req, roundId);
    const lab = (min: number, max: number, name: string) => z.number({ message: `Enter ${name}` }).min(min, `${name} is ${min} to ${max}`).max(max, `${name} is ${min} to ${max}`);
    const input = body(req, z.object({
      code: z.string().trim().min(1, "Name the variant (A, B …)").max(10),
      description: text(300),
      readings: z.array(z.object({ index: z.number().int().min(0), labL: lab(0, 100, "L*"), labA: lab(-128, 127, "a*"), labB: lab(-128, 127, "b*") })).min(1, "Measure at least one colour").max(20),
    }));
    const v = await db.$transaction((tx) => svc.addVariant(tx, actor(req), id, input, deps.now()));
    res.status(201).json(ok({ id: v.id, code: v.code }));
  });

  r.post("/rounds/:roundId/cancel", MANAGE, async (req, res) => {
    const { roundId: id } = params(req, roundId);
    const { reason } = body(req, z.object({ reason: z.string().trim().min(1, "Give the reason").max(500) }));
    await db.$transaction((tx) => svc.cancelRound(tx, actor(req), id, reason, deps.now()));
    await autoSchedule(deps, req);
    res.json(ok({ id, status: "CANCELLED" }));
  });
  return r;
}
