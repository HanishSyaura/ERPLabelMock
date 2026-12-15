import { Router } from "express";
import { z } from "zod";
import type { ColourStandard, ColourStandardRevision, Prisma } from "../../generated/prisma/client";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import type { Tx } from "../../lib/prisma";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { compareColour, screenPreview } from "./colour";
import { code, dec, statusSchema, text } from "./fields";

/**
 * Colour Standard Master (mounted at /colour-standards): the colour a customer
 * agreed to, as an L*a*b* target with the conditions it was measured under, the
 * substrate it was measured on and the ΔE2000 tolerance.
 *
 * The target and its conditions are a revision: changing any of them adds one
 * with a reason and the earlier revisions stay exactly as they were (DB
 * triggers), because a target without its history can't prove anything. Name,
 * customer and remarks belong to the standard and are simply edited.
 * Codes are immutable; standards are retired, never deleted.
 */

const ILLUMINANTS = ["D50", "D65", "A", "C", "F2", "F7", "F11"] as const;
const OBSERVERS = ["2", "10"] as const;
const GEOMETRIES = ["45_0", "SPHERE_SPIN", "SPHERE_SPEX"] as const;
const MODES = ["M0", "M1", "M2", "M3"] as const;
const BACKINGS = ["WHITE", "BLACK", "SELF"] as const;

/** Signed L*a*b* coordinate, at most 2 decimals. */
const coordinate = (min: number, max: number, label: string) =>
  z.union([z.number(), z.string()], { message: `Enter ${label}` }).transform((v, ctx) => {
    const s = String(v).trim();
    const n = Number(s);
    if (!/^-?\d{1,3}(\.\d{1,2})?$/.test(s) || n < min || n > max) {
      ctx.addIssue({ code: "custom", message: s === "" ? `Enter ${label}` : `${label} is from ${min} to ${max} (max 2 decimals)` });
      return z.NEVER;
    }
    return n === 0 ? 0 : n;
  });
export const labShape = { labL: coordinate(0, 100, "L*"), labA: coordinate(-128, 127, "a*"), labB: coordinate(-128, 127, "b*") };

/** Optional choice; "" = not recorded. */
const choice = <const T extends readonly [string, ...string[]]>(values: T, message: string) =>
  z.preprocess((v) => (v === "" || v === undefined ? null : v), z.enum(values, { message }).nullable());

const targetShape = {
  ...labShape,
  tolerance: z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((v, ctx) => {
      const s = String(v ?? "").trim();
      if (!s) return null;
      if (!/^\d{1,2}(\.\d{1,2})?$/.test(s) || Number(s) <= 0) {
        ctx.addIssue({ code: "custom", message: "Enter a ΔE greater than 0 (max 2 decimals), or leave it empty" });
        return z.NEVER;
      }
      return Number(s);
    }),
  illuminant: z.enum(ILLUMINANTS, { message: "Choose the illuminant" }),
  observer: z.enum(OBSERVERS, { message: "Choose the observer angle" }),
  geometry: choice(GEOMETRIES, "Choose the geometry"),
  measureMode: choice(MODES, "Choose the measurement mode"),
  backing: choice(BACKINGS, "Choose the backing"),
  instrument: text(120),
  targetSource: text(160),
  substrateId: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid("Choose a part").nullable()),
};
const headShape = {
  name: z.string().trim().min(1, "Enter the name").max(120),
  reference: text(120),
  customerName: text(120),
  remarks: text(500),
};
const createSchema = z.object({ code: code(40, "colour code"), ...headShape, ...targetShape });
const revisionSchema = z.object({
  ...targetShape,
  /** Revision the user was looking at: refused when someone revised it meanwhile. */
  expectedRevision: z.number().int().min(1),
  changeNote: z.string({ message: "Say why the target changes" }).trim().min(3, "Say why the target changes").max(500),
});
const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(60).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});
type Target = Omit<z.infer<z.ZodObject<typeof targetShape>>, "substrateId"> & { substrateId: string | null };

const revisionView = (r: ColourStandardRevision) => {
  const target = { l: Number(r.labL), a: Number(r.labA), b: Number(r.labB) };
  return {
    id: r.id,
    revisionNo: r.revisionNo,
    labL: dec(r.labL)!,
    labA: dec(r.labA)!,
    labB: dec(r.labB)!,
    tolerance: dec(r.tolerance),
    illuminant: r.illuminant,
    observer: r.observer,
    geometry: r.geometry,
    measureMode: r.measureMode,
    backing: r.backing,
    instrument: r.instrument,
    targetSource: r.targetSource,
    substrate: r.substrateId ? { id: r.substrateId, code: r.substrateCode, description: r.substrateDescription } : null,
    changeNote: r.changeNote,
    createdAt: r.createdAt,
    preview: screenPreview(target),
  };
};
const headView = (s: ColourStandard) => ({ id: s.id, code: s.code, name: s.name, reference: s.reference, customerName: s.customerName, remarks: s.remarks, status: s.status, currentRevNo: s.currentRevNo, updatedAt: s.updatedAt });

/** Columns of a revision; the substrate's code and name are frozen with it. */
async function targetData(tx: Tx, input: Target, keepSubstrate: string | null = null) {
  const { substrateId, ...rest } = input;
  if (!substrateId) return { ...rest, substrateId: null, substrateCode: null, substrateDescription: null };
  const part = await tx.material.findUnique({ where: { id: substrateId } });
  if (!part || part.partType === "FINISHED_GOOD" || (part.status !== "ACTIVE" && part.id !== keepSubstrate)) throw errors.validation([{ path: "substrateId", message: "Choose an active material from Part Master" }]);
  return { ...rest, substrateId: part.id, substrateCode: part.code, substrateDescription: part.description };
}

async function lockStandard(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM colour_standards WHERE id = ${id} FOR UPDATE`;
  const s = await tx.colourStandard.findUnique({ where: { id } });
  if (!s) throw errors.notFound("Colour standard");
  return s;
}

const COMPARED = ["labL", "labA", "labB", "tolerance", "illuminant", "observer", "geometry", "measureMode", "backing", "instrument", "targetSource", "substrateId"] as const;
const NUMERIC = new Set<string>(["labL", "labA", "labB", "tolerance"]);
const plain = (r: Record<string, unknown>) => Object.fromEntries(COMPARED.map((k) => [k, r[k] === null || r[k] === undefined ? null : NUMERIC.has(k) ? Number(r[k]) : r[k]]));

export function colourStandardRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("qc.colour.view");
  const MANAGE = requirePermission("qc.colour.manage");

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, listSchema);
    const where: Prisma.ColourStandardWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.q ? { OR: [{ code: { contains: f.q } }, { name: { contains: f.q } }, { reference: { contains: f.q } }, { customerName: { contains: f.q } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      db.colourStandard.count({ where }),
      db.colourStandard.findMany({ where, orderBy: { code: "asc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { revisions: { orderBy: { revisionNo: "desc" }, take: 1 } } }),
    ]);
    res.json(ok(rows.map((s) => ({ ...headView(s), current: revisionView(s.revisions[0]!) })), pageMeta(f.page, f.pageSize, total)));
  });

  r.get("/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const s = await db.colourStandard.findUnique({ where: { id }, include: { revisions: { orderBy: { revisionNo: "desc" } } } });
    if (!s) throw errors.notFound("Colour standard");
    const users = await db.user.findMany({ where: { id: { in: [...new Set(s.revisions.map((x) => x.createdById))] } }, select: { id: true, fullName: true } });
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));
    const revisions = s.revisions.map((x) => ({ ...revisionView(x), createdBy: nameOf.get(x.createdById) ?? null }));
    res.json(ok({ ...headView(s), current: revisions[0]!, revisions }));
  });

  /** ΔE2000 of a reading against one revision (default: the current one). Nothing is stored. */
  r.get("/:id/compare", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const f = query(req, z.object({ ...labShape, revisionNo: z.coerce.number().int().min(1).optional() }));
    const s = await db.colourStandard.findUnique({ where: { id }, include: { revisions: { orderBy: { revisionNo: "desc" }, take: 1, ...(f.revisionNo ? { where: { revisionNo: f.revisionNo } } : {}) } } });
    if (!s?.revisions[0]) throw errors.notFound("Colour standard revision");
    const v = s.revisions[0];
    const sample = { l: f.labL, a: f.labA, b: f.labB };
    res.json(
      ok({
        code: s.code,
        revisionNo: v.revisionNo,
        ...compareColour({ l: Number(v.labL), a: Number(v.labA), b: Number(v.labB) }, sample, v.tolerance === null ? null : Number(v.tolerance)),
        preview: screenPreview(sample),
      }),
    );
  });

  r.post("/", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { code: newCode, name, reference, customerName, remarks, ...target } = body(req, createSchema);
    const row = await db.$transaction(async (tx) => {
      if (await tx.colourStandard.findUnique({ where: { code: newCode } })) throw errors.validation([{ path: "code", message: "This colour code already exists" }]);
      const data = await targetData(tx, target);
      const s = await tx.colourStandard.create({
        data: { code: newCode, name, reference, customerName, remarks, currentRevNo: 1, createdById: user.id, updatedById: user.id, revisions: { create: { ...data, revisionNo: 1, createdById: user.id, createdAt: deps.now() } } },
      });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "COLOUR_STANDARD_CREATED", entityType: "colour_standard", entityId: s.id, recordRef: s.code, next: { name, reference, customerName, remarks, ...plain(data) } });
      return s;
    });
    res.status(201).json(ok(headView(row)));
  });

  /** Name, reference, customer, remarks: not part of the target, so no new revision. */
  r.patch("/:id", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const parsed = body(req, z.object(headShape).partial());
    // Optional text turns an absent field into null: keep only what was sent.
    const input = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in (req.body as object))) as typeof parsed;
    const row = await db.$transaction(async (tx) => {
      const before = await lockStandard(tx, id);
      const change = diff(before as Record<string, unknown>, input);
      if (!change.changed) return before;
      const s = await tx.colourStandard.update({ where: { id }, data: { ...input, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "COLOUR_STANDARD_UPDATED", entityType: "colour_standard", entityId: id, recordRef: s.code, previous: change.previous, next: change.next });
      return s;
    });
    res.json(ok(headView(row)));
  });

  r.post("/:id/revisions", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { expectedRevision, changeNote, ...target } = body(req, revisionSchema);
    const row = await db.$transaction(async (tx) => {
      const s = await lockStandard(tx, id);
      if (s.status !== "ACTIVE") throw errors.rule("COLOUR_STANDARD_RETIRED", `${s.code} is retired. Reactivate it before changing its target.`);
      if (s.currentRevNo !== expectedRevision) throw errors.conflict(`${s.code} was revised by someone else (now Rev ${s.currentRevNo}). Reload and check the target first.`);
      const before = await tx.colourStandardRevision.findUniqueOrThrow({ where: { standardId_revisionNo: { standardId: id, revisionNo: s.currentRevNo } } });
      const data = await targetData(tx, target, before.substrateId);
      const change = diff(plain(before), plain(data));
      if (!change.changed) throw errors.rule("NO_CHANGE", `Nothing differs from Rev ${s.currentRevNo}.`);
      const revisionNo = s.currentRevNo + 1;
      await tx.colourStandardRevision.create({ data: { ...data, standardId: id, revisionNo, changeNote, createdById: user.id, createdAt: deps.now() } });
      const updated = await tx.colourStandard.update({ where: { id }, data: { currentRevNo: revisionNo, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "COLOUR_STANDARD_REVISED", entityType: "colour_standard", entityId: id, recordRef: s.code, previous: { revisionNo: s.currentRevNo, ...change.previous }, next: { revisionNo, ...change.next }, remarks: changeNote });
      return updated;
    });
    res.status(201).json(ok(headView(row)));
  });

  r.put("/:id/status", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status, reason } = body(req, statusSchema.extend({ reason: text(255) }));
    if (status === "INACTIVE" && !reason) throw errors.validation([{ path: "reason", message: "Say why the colour standard is retired" }]);
    const row = await db.$transaction(async (tx) => {
      const before = await lockStandard(tx, id);
      if (before.status === status) return before;
      const s = await tx.colourStandard.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: status === "ACTIVE" ? "COLOUR_STANDARD_ACTIVATED" : "COLOUR_STANDARD_RETIRED", entityType: "colour_standard", entityId: id, recordRef: s.code, previous: { status: before.status }, next: { status }, remarks: reason });
      return s;
    });
    res.json(ok(headView(row)));
  });

  return r;
}
