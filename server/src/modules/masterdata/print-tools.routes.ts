import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { errors, type FieldIssue } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import type { Tx } from "../../lib/prisma";
import { userNames } from "../../lib/users";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { idempotent } from "../shopfloor/session.service";
import { checkLocationRef } from "./references.routes";
import { code, dec, measure, statusSchema, text, wholeNumber } from "./fields";
import { BOM_CODE, codeContains, partCodeOf } from "../bom/art-no";

/**
 * Print Tooling Master (mounted at /print-tools): plates, cylinders and screens
 * made for one artwork revision and colour, and anilox rollers (no artwork).
 * Pre-press verifies a tool against its artwork; changing the artwork revision
 * or the colour clears that. `toolState` is the one rule whether a tool fits a
 * Job Order. It informs; it does not block production (not confirmed yet).
 * Life: impressions are recorded per Job Order; reaching the limit only warns.
 */
const TYPES = ["PLATE", "CYLINDER", "SCREEN", "ANILOX"] as const;
const idOrNull = z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable().optional());
const shape = {
  description: z.string().trim().min(1, "Enter the description").max(255),
  artworkRevisionId: idOrNull,
  colourName: text(60),
  colourStandardId: idOrNull,
  lineCount: wholeNumber(1, 5000, "the line count"),
  cellVolume: measure(4, 2, "the cell volume"),
  repeatMm: measure(5, 3, "the repeat"),
  thicknessMm: measure(3, 3, "the thickness"),
  condition: z.enum(["GOOD", "WORN", "DAMAGED"]).optional(),
  location: text(60),
  supplierName: text(120),
  maxImpressions: wholeNumber(1, 2_000_000_000, "the impressions"),
  remarks: text(500),
};
const createSchema = z.object({ code: code(40, "tool no."), toolType: z.enum(TYPES, { message: "Choose the type" }), ...shape });
const updateSchema = z.object(shape).partial();

const include = {
  bom: { select: { id: true, ...BOM_CODE } },
  artworkRevision: { select: { id: true, revisionNo: true, labelDescription: true } },
  colourRevision: { select: { id: true, revisionNo: true, standard: { select: { id: true, code: true, name: true } } } },
} satisfies Prisma.PrintToolInclude;
type Row = Prisma.PrintToolGetPayload<{ include: typeof include }>;

export const toolState = (t: Pick<Row, "status" | "condition" | "verifiedAt" | "toolType" | "artworkRevisionId">, artworkRevisionId: string) =>
  t.status !== "ACTIVE" ? "RETIRED" : t.artworkRevisionId !== artworkRevisionId ? "OTHER_ARTWORK" : t.condition === "DAMAGED" ? "DAMAGED" : !t.verifiedAt ? "NOT_VERIFIED" : "READY";

export function printToolRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("planning.master.view");
  const MANAGE = requirePermission("planning.master.manage");
  const view = (t: Row, names: Map<string, string>) => ({
    id: t.id,
    code: t.code,
    toolType: t.toolType,
    description: t.description,
    bom: t.bom && { id: t.bom.id, fatherCode: partCodeOf(t.bom) },
    artworkRevision: t.artworkRevision,
    colourName: t.colourName,
    colour: t.colourRevision ? { ...t.colourRevision.standard, revisionNo: t.colourRevision.revisionNo } : null,
    lineCount: t.lineCount,
    cellVolume: dec(t.cellVolume),
    repeatMm: dec(t.repeatMm),
    thicknessMm: dec(t.thicknessMm),
    condition: t.condition,
    location: t.location,
    supplierName: t.supplierName,
    verifiedAt: t.verifiedAt,
    verifiedBy: t.verifiedById ? (names.get(t.verifiedById) ?? null) : null,
    verificationNote: t.verificationNote,
    remarks: t.remarks,
    status: t.status,
    maxImpressions: t.maxImpressions,
    usedImpressions: t.usedImpressions,
    /** Used share of its life in %; null = no limit set. */
    lifePct: t.maxImpressions ? Number(((t.usedImpressions / t.maxImpressions) * 100).toFixed(1)) : null,
  });
  const one = async (id: string) => {
    const t = await db.printTool.findUnique({ where: { id }, include });
    if (!t) throw errors.notFound("Print tool");
    return view(t, await userNames(db, [t.verifiedById]));
  };
  const lock = async (tx: Tx, id: string) => {
    await tx.$queryRaw`SELECT id FROM print_tools WHERE id = ${id} FOR UPDATE`;
    const t = await tx.printTool.findUnique({ where: { id }, include });
    if (!t) throw errors.notFound("Print tool");
    return t;
  };
  /** Columns for the chosen artwork revision and colour standard. */
  const links = async (tx: Tx, input: { artworkRevisionId?: string | null; colourStandardId?: string | null }) => {
    const out: { bomId?: string | null; artworkRevisionId?: string | null; colourRevisionId?: string | null } = {};
    if (input.artworkRevisionId !== undefined) {
      const a = input.artworkRevisionId ? await tx.bomArtworkRevision.findUnique({ where: { id: input.artworkRevisionId } }) : null;
      if (input.artworkRevisionId && !a) throw errors.validation([{ path: "artworkRevisionId", message: "Choose an artwork revision" }]);
      out.bomId = a?.bomId ?? null;
      out.artworkRevisionId = a?.id ?? null;
    }
    if (input.colourStandardId !== undefined) {
      const s = input.colourStandardId ? await tx.colourStandard.findUnique({ where: { id: input.colourStandardId }, include: { revisions: { orderBy: { revisionNo: "desc" }, take: 1 } } }) : null;
      if (input.colourStandardId && !s) throw errors.validation([{ path: "colourStandardId", message: "Choose a colour standard" }]);
      out.colourRevisionId = s?.revisions[0]?.id ?? null;
    }
    return out;
  };
  const check = (t: { toolType: string; artworkRevisionId?: string | null; colourName?: string | null }) => {
    const issues: FieldIssue[] = [];
    if (t.toolType === "ANILOX") {
      if (t.artworkRevisionId) issues.push({ path: "artworkRevisionId", message: "An anilox roller isn't made for one artwork" });
    } else {
      if (!t.artworkRevisionId) issues.push({ path: "artworkRevisionId", message: "Choose the artwork it was made from" });
      if (!t.colourName) issues.push({ path: "colourName", message: "Enter the colour it prints" });
    }
    if (issues.length) throw errors.validation(issues);
  };

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), type: z.enum(TYPES).optional(), status: z.enum(["ACTIVE", "INACTIVE"]).optional() }));
    const where: Prisma.PrintToolWhereInput = {
      ...(f.type ? { toolType: f.type } : {}),
      ...(f.status ? { status: f.status } : {}),
      ...(f.q ? { OR: [{ code: { contains: f.q } }, { description: { contains: f.q } }, { colourName: { contains: f.q } }, { location: { contains: f.q } }, { bom: codeContains(f.q) }] } : {}),
    };
    const [total, rows] = await Promise.all([db.printTool.count({ where }), db.printTool.findMany({ where, include, orderBy: { code: "asc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    const names = await userNames(db, rows.map((t) => t.verifiedById));
    res.json(ok(rows.map((t) => view(t, names)), pageMeta(f.page, f.pageSize, total)));
  });

  /** Plates, cylinders and screens of a Job Order's artwork, and whether each one fits its frozen revision. */
  r.get("/for-work-order/:id", requireAnyPermission("planning.jo.view", "shopfloor.handheld"), async (req, res) => {
    const { id } = params(req, idParam);
    const wo = await db.workOrder.findUnique({ where: { id }, select: { pjo: { select: { bomId: true, artworkRevisionId: true } } } });
    if (!wo) throw errors.notFound("Job Order");
    const tools = await db.printTool.findMany({ where: { bomId: wo.pjo.bomId }, include, orderBy: [{ toolType: "asc" }, { code: "asc" }] });
    const names = await userNames(db, tools.map((t) => t.verifiedById));
    res.json(ok(tools.map((t) => ({ ...view(t, names), state: toolState(t, wo.pjo.artworkRevisionId) })).filter((t) => t.state !== "RETIRED")));
  });

  r.post("/", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { colourStandardId, ...input } = body(req, createSchema);
    check(input);
    const id = await db.$transaction(async (tx) => {
      input.location = (await checkLocationRef(tx, input.location)) ?? null;
      if (await tx.printTool.findUnique({ where: { code: input.code } })) throw errors.validation([{ path: "code", message: "This tool no. already exists" }]);
      const t = await tx.printTool.create({ data: { ...input, ...(await links(tx, { artworkRevisionId: input.artworkRevisionId ?? null, colourStandardId: colourStandardId ?? null })), createdById: user.id, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "PRINT_TOOL_CREATED", entityType: "print_tool", entityId: t.id, recordRef: t.code, next: input });
      return t.id;
    });
    res.status(201).json(ok(await one(id)));
  });

  r.patch("/:id", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const parsed = body(req, updateSchema);
    const sent = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in (req.body as object))) as typeof parsed;
    const { colourStandardId, ...rest } = sent;
    await db.$transaction(async (tx) => {
      const t = await lock(tx, id);
      rest.location = await checkLocationRef(tx, rest.location, "location", t.location);
      const sameColour = colourStandardId === undefined || colourStandardId === (t.colourRevision?.standard.id ?? null);
      const data = { ...rest, ...(await links(tx, { artworkRevisionId: rest.artworkRevisionId, colourStandardId: sameColour ? undefined : colourStandardId })) };
      const before = { ...t, cellVolume: dec(t.cellVolume), repeatMm: dec(t.repeatMm), thicknessMm: dec(t.thicknessMm) };
      check({ ...before, ...data });
      const change = diff(before as Record<string, unknown>, data);
      if (!change.changed) return;
      const recheck = ["artworkRevisionId", "colourName", "colourRevisionId"].some((k) => k in (change.next as object));
      await tx.printTool.update({ where: { id }, data: { ...data, ...(recheck ? { verifiedAt: null, verifiedById: null, verificationNote: null } : {}), updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "PRINT_TOOL_UPDATED", entityType: "print_tool", entityId: id, recordRef: t.code, previous: change.previous, next: { ...(change.next as object), ...(recheck && t.verifiedAt ? { verification: "cleared" } : {}) } });
    });
    res.json(ok(await one(id)));
  });

  r.post("/:id/verify", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { note } = body(req, z.object({ note: text(500) }));
    await db.$transaction(async (tx) => {
      const t = await lock(tx, id);
      if (t.status !== "ACTIVE") throw errors.rule("TOOL_RETIRED", `${t.code} is retired.`);
      if (t.condition === "DAMAGED") throw errors.rule("TOOL_DAMAGED", `${t.code} is damaged.`);
      await tx.printTool.update({ where: { id }, data: { verifiedAt: deps.now(), verifiedById: user.id, verificationNote: note } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "PRINT_TOOL_VERIFIED", entityType: "print_tool", entityId: id, recordRef: t.code, next: { artworkRevision: t.artworkRevision?.revisionNo ?? null }, remarks: note });
    });
    res.json(ok(await one(id)));
  });

  r.get("/:id/usages", requireAnyPermission("planning.master.view", "planning.jo.view"), async (req, res) => {
    const rows = await db.printToolUsage.findMany({ where: { toolId: params(req, idParam).id }, orderBy: { id: "desc" }, take: 100, include: { workOrder: { select: { id: true, woNo: true } } } });
    const names = await userNames(db, rows.map((u) => u.createdById));
    res.json(ok(rows.map((u) => ({ id: u.id.toString(), workOrder: u.workOrder, impressions: u.impressions, note: u.note, createdAt: u.createdAt, createdBy: names.get(u.createdById) ?? null }))));
  });
  /** Impressions run. A negative number corrects an earlier entry and needs a note. */
  r.post("/:id/usages", requireAnyPermission("planning.master.manage", "shopfloor.output.record"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object({ workOrderId: idOrNull, impressions: z.number({ message: "Enter the impressions" }).int("Whole numbers only").min(-2_000_000_000).max(2_000_000_000).refine((n) => n !== 0, "Enter the impressions"), note: text(255), clientTxnId: z.string().trim().min(8, "Missing transaction id").max(64) }));
    if (input.impressions < 0 && !input.note) throw errors.validation([{ path: "note", message: "Say what is corrected" }]);
    const result = await idempotent(db, { user, ctx: req.ctx }, input.clientTxnId, "TOOL_USAGE", async (tx) => {
      const t = await lock(tx, id);
      if (t.status !== "ACTIVE" && input.impressions > 0) throw errors.rule("TOOL_RETIRED", `${t.code} is retired.`);
      const wo = input.workOrderId ? await tx.workOrder.findUnique({ where: { id: input.workOrderId }, select: { id: true, woNo: true } }) : null;
      if (input.workOrderId && !wo) throw errors.validation([{ path: "workOrderId", message: "Choose the Job Order" }]);
      const used = t.usedImpressions + input.impressions;
      if (used < 0) throw errors.validation([{ path: "impressions", message: `Only ${t.usedImpressions} impressions are recorded on this tool` }]);
      if (used > 2_000_000_000) throw errors.validation([{ path: "impressions", message: "Too many impressions" }]);
      await tx.printToolUsage.create({ data: { toolId: id, workOrderId: wo?.id ?? null, impressions: input.impressions, note: input.note, createdAt: deps.now(), createdById: user.id } });
      await tx.printTool.update({ where: { id }, data: { usedImpressions: used } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "PRINT_TOOL_USED", entityType: "print_tool", entityId: id, recordRef: t.code, previous: { usedImpressions: t.usedImpressions }, next: { usedImpressions: used, woNo: wo?.woNo ?? null }, remarks: input.note });
      return { usedImpressions: used, maxImpressions: t.maxImpressions };
    });
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  r.put("/:id/status", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status, reason } = body(req, statusSchema.extend({ reason: text(255) }));
    if (status === "INACTIVE" && !reason) throw errors.validation([{ path: "reason", message: "Say why it is retired" }]);
    await db.$transaction(async (tx) => {
      const t = await lock(tx, id);
      if (t.status === status) return;
      await tx.printTool.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: status === "ACTIVE" ? "PRINT_TOOL_ACTIVATED" : "PRINT_TOOL_RETIRED", entityType: "print_tool", entityId: id, recordRef: t.code, previous: { status: t.status }, next: { status }, remarks: reason });
    });
    res.json(ok(await one(id)));
  });
  return r;
}
