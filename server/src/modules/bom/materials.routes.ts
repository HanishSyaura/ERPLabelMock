import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, changes, idParam, ok, pageMeta, params, query } from "../../lib/http";
import type { Tx } from "../../lib/prisma";
import { D, isQtyInput, q } from "../../lib/qty";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { code, dec, measure, statusSchema, text, wholeNumber } from "../masterdata/fields";
import { fileView } from "./files.routes";
import { createProduct, syncProductFromPart } from "./product.service";
import { uomCode } from "./uom";
import { checkUoms } from "../masterdata/references.routes";

/**
 * Product Master (table "materials", mounted at /materials): every item by its
 * Material Code, the code the WMS tracks. Raw materials have it as `code`; a
 * finished good's `code` is its Part Code and `materialCode` its Material Code –
 * raw materials, packaging, and finished labels. A finished-good part's
 * Artwork No. is its Part Code (one each); giving it one creates the record
 * that holds its Master Card revisions. Sections follow TBS: General,
 * Engineering, Shipping, UOM Conversion, Others.
 *
 * - Revision No. rises (with Date Revised) when the description,
 *   specification, unit or engineering / technical data change.
 * - Obsolete = deactivated: it can't be used for new Component Codes or IQC.
 * - Stock (quantities per location, reorder, DO hold) is kept in the WMS, not
 *   here (user request 2026-12-16). Old rows stay in the database, unused.
 * - Require IQC: an issue of this part needs a lot that passed IQC.
 */
const amount = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === null || String(v).trim() === "" ? null : String(v).trim()))
  .refine((v) => v == null || isQtyInput(v), "Enter a number (max 4 decimals)");
const pct = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === null || String(v).trim() === "" ? null : Number(v)))
  .refine((v) => v == null || (Number.isFinite(v) && v >= 0 && v <= 100), "Enter 0 to 100");

const specShape = {
  stockForm: z.enum(["ROLL", "SHEET", "FANFOLD", "UNIT"]).nullable().optional(),
  widthMm: measure(8, 2, "the width in mm"),
  lengthM: measure(10, 2, "the length in m"),
  thicknessMicron: measure(7, 1, "the thickness in µm"),
  gsm: measure(7, 1, "the gsm"),
  faceFinish: text(80),
  adhesive: text(80),
  liner: text(80),
  coreIdMm: measure(5, 1, "the core inner diameter in mm"),
  colour: text(60),
  system: text(40),
  supplierName: text(120),
  supplierPartNo: text(60),
  shelfLifeDays: wholeNumber(1, 3650, "the shelf life in days"),
  certifications: text(120),
};
const engineeringShape = {
  pcsPerRoll: amount,
  packQty: amount,
  cartonsPerPallet: wholeNumber(1, 100_000, "cartons per pallet"),
  materialType: text(60),
  measureHMm: measure(8, 2, "the height in mm"),
  measureWMm: measure(8, 2, "the width in mm"),
  measureLMm: measure(8, 2, "the length in mm"),
  decisionCost: amount,
  tariffCode: text(30),
};
const shippingShape = {
  leadTimeDays: wholeNumber(0, 3650, "the lead time in days"),
  overReceivePct: pct,
  customCode: text(30),
  obsolete: z.boolean().optional(),
  requireIqc: z.boolean().optional(),
  controlPoint: text(60),
};
const PART_TYPES = ["RAW_MATERIAL", "FINISHED_GOOD", "SEMI_FINISHED", "PACKAGING", "CONSUMABLE"] as const;
const baseShape = {
  description: z.string().trim().min(1, "Enter the description").max(255),
  uom: uomCode,
  partType: z.enum(PART_TYPES).optional(),
  bomId: z.uuid({ message: "Choose the Part Code" }).nullable().optional(),
  materialCode: z.preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), code(40, "material code").nullable().optional()),
  specification: text(1000),
  source: text(40),
  categoryId: z.uuid({ message: "Choose a category" }).nullable().optional(),
  groupId: z.uuid({ message: "Choose a group" }).nullable().optional(),
  imageFileId: z.uuid().nullable().optional(),
  remarks: text(500),
  ...specShape,
  ...engineeringShape,
  ...shippingShape,
};
/** A finished-good part with an Art No has the same code, so none is entered. */
const createSchema = z.object({ code: code(40, "part code").optional(), ...baseShape });
const updateSchema = z.object(baseShape).partial();
const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(100).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
  partType: z.enum(PART_TYPES).optional(),
  /** Tab of the Product Master: finished goods, or everything else. */
  list: z.enum(["materials", "finished"]).optional(),
  categoryId: z.uuid().optional(),
  groupId: z.uuid().optional(),
  sort: z.enum(["code:asc", "code:desc", "description:asc", "description:desc", "updatedAt:desc"]).default("code:asc"),
});

/** Changes to these raise the part's Revision No. */
const REVISION_KEYS = ["description", "specification", "uom", ...Object.keys(specShape), ...Object.keys(engineeringShape)];
const DECIMALS = ["widthMm", "lengthM", "thicknessMicron", "gsm", "coreIdMm", "pcsPerRoll", "packQty", "measureHMm", "measureWMm", "measureLMm", "decisionCost", "overReceivePct"] as const;

const PART_INCLUDE = {
  category: { select: { id: true, code: true, name: true, kind: true, status: true } },
  group: { select: { id: true, code: true, name: true, status: true } },
  bom: { select: { id: true, fatherCode: true, labelDescription: true } },
  product: { select: { id: true, currentCardRevNo: true, customerName: true } },
  image: true,
} as const;
type PartRow = Prisma.MaterialGetPayload<{ include: typeof PART_INCLUDE }>;

type Dec = { toString(): string } | null;
/** Decimals as canonical strings ("80.00" -> "80") so audit diffs compare cleanly. */
function plain<T extends Record<string, unknown>>(m: T) {
  const out: Record<string, unknown> = { ...m };
  for (const k of DECIMALS) if (k in out) out[k] = k === "overReceivePct" ? (out[k] == null ? null : Number((out[k] as Dec)!.toString())) : dec(out[k] as Dec);
  return out;
}
const partView = (m: PartRow, names: Map<string, string> = new Map()) => {
  // Stock columns (reorder level / qty, max qty) belong to the WMS: not shown.
  const { image, reorderLevel: _rl, reorderQty: _rq, maxQty: _mq, nmiNo: _old, ...rest } = m;
  return {
    ...plain(rest),
    materialCode: m.partType === "FINISHED_GOOD" ? m.materialCode : m.code,
    image: image ? fileView(image) : null,
    updatedBy: m.updatedById ? (names.get(m.updatedById) ?? null) : null,
    obsoleteBy: m.obsoleteById ? (names.get(m.obsoleteById) ?? null) : null,
  };
};

/** The group must sit in the category; a newly chosen category or group must be active. */
async function checkClassification(tx: Tx, next: { categoryId: string | null; groupId: string | null }, current?: { categoryId: string | null; groupId: string | null }) {
  if (next.groupId && !next.categoryId) throw errors.validation([{ path: "categoryId", message: "Choose the category of this group" }]);
  if (next.categoryId && next.categoryId !== current?.categoryId) {
    const c = await tx.partCategory.findUnique({ where: { id: next.categoryId } });
    if (!c || c.status !== "ACTIVE") throw errors.validation([{ path: "categoryId", message: "Choose an active category" }]);
  }
  if (next.groupId) {
    const g = await tx.partGroup.findUnique({ where: { id: next.groupId } });
    if (!g || g.categoryId !== next.categoryId) throw errors.validation([{ path: "groupId", message: "This group belongs to another category" }]);
    if (g.status !== "ACTIVE" && next.groupId !== current?.groupId) throw errors.validation([{ path: "groupId", message: "Choose an active group" }]);
  }
}

/** A Material Code names one item: it is no other item's Material Code or code. */
async function checkMaterialCode(tx: Tx, id: string | null, partType: string, materialCode: string | null | undefined) {
  if (!materialCode) return;
  if (partType !== "FINISHED_GOOD") throw errors.validation([{ path: "materialCode", message: "Only a finished good has a separate Material Code" }]);
  const other = await tx.material.findFirst({ where: { ...(id ? { id: { not: id } } : {}), OR: [{ materialCode }, { code: materialCode }] }, select: { code: true } });
  if (other) throw errors.validation([{ path: "materialCode", message: `Material Code ${materialCode} is already used by ${other.code}` }]);
}

/** One Part Code is the Artwork No. of one finished-good part. */
async function checkArtwork(tx: Tx, id: string | null, bomId: string | null | undefined) {
  if (!bomId) return;
  const bom = await tx.bom.findUnique({ where: { id: bomId }, include: { finishedPart: { select: { id: true, code: true } } } });
  if (!bom) throw errors.validation([{ path: "bomId", message: "Choose a Part Code" }]);
  if (bom.status !== "ACTIVE") throw errors.validation([{ path: "bomId", message: `${bom.fatherCode} is inactive` }]);
  if (bom.finishedPart && bom.finishedPart.id !== id) throw errors.validation([{ path: "bomId", message: `${bom.fatherCode} already belongs to part ${bom.finishedPart.code}. One Part Code belongs to one finished-good part.` }]);
}

/** The Part Code: the Art No when the part has one, else the code entered. */
async function partCodeOf(tx: Tx, bomId: string | null | undefined, entered: string | undefined) {
  const bom = bomId ? await tx.bom.findUnique({ where: { id: bomId }, select: { fatherCode: true } }) : null;
  if (bom) {
    if (entered && entered !== bom.fatherCode) throw errors.validation([{ path: "code", message: `The Part Code is the same as the Art No: ${bom.fatherCode}` }]);
    return bom.fatherCode;
  }
  if (!entered) throw errors.validation([{ path: "code", message: "Enter the part code" }]);
  return entered;
}

async function attachImage(tx: Tx, fileId: string | null | undefined, now: Date) {
  if (!fileId) return;
  const f = await tx.storedFile.findUnique({ where: { id: fileId } });
  if (!f || f.previewKind !== "image") throw errors.validation([{ path: "imageFileId", message: "Upload an image (PNG / JPG)" }]);
  if (!f.attachedAt) await tx.storedFile.update({ where: { id: fileId }, data: { attachedAt: now } });
}

export function materialRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;

  async function names(ids: (string | null | undefined)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  /** Active units for pickers (the Unit of Measure master). */
  r.get("/uoms", requirePermission("bom.view"), async (_req, res) => {
    const rows = await db.unitOfMeasure.findMany({ where: { status: "ACTIVE" }, orderBy: [{ kind: "asc" }, { code: "asc" }] });
    res.json(ok(rows.map((u) => ({ code: u.code, label: u.name, kind: u.kind, decimals: u.decimals }))));
  });

  r.get("/", requirePermission("bom.view"), async (req, res) => {
    const q0 = query(req, listSchema);
    const [field, dir] = q0.sort.split(":") as [string, "asc" | "desc"];
    const where: Prisma.MaterialWhereInput = {
      ...(q0.status ? { status: q0.status } : {}),
      AND: [q0.partType ? { partType: q0.partType } : {}, q0.list ? { partType: q0.list === "finished" ? "FINISHED_GOOD" : { not: "FINISHED_GOOD" } } : {}],
      ...(q0.categoryId ? { categoryId: q0.categoryId } : {}),
      ...(q0.groupId ? { groupId: q0.groupId } : {}),
      ...(q0.q
        ? { OR: [{ code: { contains: q0.q } }, { materialCode: { contains: q0.q } }, { description: { contains: q0.q } }, { supplierPartNo: { contains: q0.q } }, { supplierName: { contains: q0.q } }, { bom: { fatherCode: { contains: q0.q } } }] }
        : {}),
    };
    const [total, rows] = await Promise.all([
      db.material.count({ where }),
      db.material.findMany({ where, orderBy: { [field]: dir }, skip: (q0.page - 1) * q0.pageSize, take: q0.pageSize, include: PART_INCLUDE }),
    ]);
    const usage = await db.bomSonCode.groupBy({ by: ["materialId"], where: { materialId: { in: rows.map((m) => m.id) }, status: "ACTIVE" }, _count: { _all: true } });
    const usedBy = new Map(usage.map((u) => [u.materialId, u._count._all]));
    const who = await names(rows.flatMap((m) => [m.updatedById, m.obsoleteById]));
    res.json(
      ok(
        rows.map((m) => ({
          ...partView(m, who),
          activeSonCodes: usedBy.get(m.id) ?? 0,
        })),
        pageMeta(q0.page, q0.pageSize, total),
      ),
    );
  });

  /** Picker: active parts (not finished goods) matching code or description, codes first. */
  r.get("/lookup", requirePermission("bom.view"), async (req, res) => {
    const { q: term } = query(req, z.object({ q: z.string().trim().max(60).default("") }));
    const rows = await db.material.findMany({
      where: { status: "ACTIVE", partType: { not: "FINISHED_GOOD" }, ...(term ? { OR: [{ code: { startsWith: term } }, { code: { contains: term } }, { description: { contains: term } }] } : {}) },
      orderBy: { code: "asc" },
      take: 20,
      select: { id: true, code: true, description: true, uom: true, category: { select: { name: true } } },
    });
    const up = term.toUpperCase();
    rows.sort((a, b) => Number(!a.code.startsWith(up)) - Number(!b.code.startsWith(up)));
    res.json(ok(rows.map((m) => ({ ...m, category: m.category?.name ?? null }))));
  });

  r.get("/:id", requirePermission("bom.view"), async (req, res) => {
    const { id } = params(req, idParam);
    const m = await db.material.findUnique({
      where: { id },
      include: { ...PART_INCLUDE, uomConversions: { orderBy: { uom: "asc" } } },
    });
    if (!m) throw errors.notFound("Part");
    const { uomConversions, ...rest } = m;
    const who = await names([m.updatedById, m.obsoleteById]);
    const sonCodes = await db.bomSonCode.count({ where: { materialId: id, status: "ACTIVE" } });
    res.json(
      ok({
        ...partView(rest, who),
        activeSonCodes: sonCodes,
        uomConversions: uomConversions.map((c) => ({ id: c.id, uom: c.uom, factor: D(c.factor).toString(), remark: c.remark })),
      }),
    );
  });

  r.post("/", requirePermission("bom.material.manage"), async (req, res) => {
    const user = requireUser(req);
    const input = body(req, createSchema);
    const now = deps.now();
    const part = await db.$transaction(async (tx) => {
      const partType = input.partType ?? "RAW_MATERIAL";
      if (input.bomId && partType !== "FINISHED_GOOD") throw errors.validation([{ path: "bomId", message: "Only finished-good parts have an Artwork No." }]);
      await checkUoms(tx, [{ path: "uom", uom: input.uom }]);
      await checkClassification(tx, { categoryId: input.categoryId ?? null, groupId: input.groupId ?? null });
      await checkMaterialCode(tx, null, partType, input.materialCode);
      await checkArtwork(tx, null, input.bomId);
      const code = await partCodeOf(tx, input.bomId, input.code);
      if (await tx.material.findFirst({ where: { OR: [{ code }, { materialCode: code }] }, select: { id: true } })) throw errors.validation([{ path: "code", message: "This code already exists" }]);
      await attachImage(tx, input.imageFileId, now);
      const { obsolete, ...data } = input;
      const m = await tx.material.create({
        data: { ...data, code, partType, obsolete: obsolete ?? false, ...(obsolete ? { obsoleteAt: now, obsoleteById: user.id, status: "INACTIVE" as const } : {}), createdById: user.id, updatedById: user.id },
      });
      if (m.bomId) await createProduct(tx, { user, ctx: req.ctx }, { productCode: m.code, name: m.description, uom: m.uom, bomId: m.bomId, partId: m.id });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "PART_CREATED", entityType: "material", entityId: m.id, recordRef: m.code, next: { ...input, code } });
      return partView(await tx.material.findUniqueOrThrow({ where: { id: m.id }, include: PART_INCLUDE }));
    });
    res.status(201).json(ok(part));
  });

  r.patch("/:id", requirePermission("bom.material.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = changes(req, updateSchema);
    const now = deps.now();
    const part = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM materials WHERE id = ${id} FOR UPDATE`;
      const row = await tx.material.findUnique({ where: { id }, include: { product: true } });
      if (!row) throw errors.notFound("Part");
      const { product, ...rest } = row;
      const before = plain(rest);
      const partType = input.partType ?? row.partType;
      if (input.uom !== undefined) await checkUoms(tx, [{ path: "uom", uom: input.uom, previous: row.uom }]);
      if (product && input.partType && input.partType !== "FINISHED_GOOD") throw errors.validation([{ path: "partType", message: "This part has a Master Card; it stays a finished good" }]);
      if (input.bomId !== undefined && input.bomId !== row.bomId) {
        if (product) throw errors.validation([{ path: "bomId", message: "The Artwork No. can't change once the Master Card exists" }]);
        if (input.bomId && partType !== "FINISHED_GOOD") throw errors.validation([{ path: "bomId", message: "Only finished-good parts have an Artwork No." }]);
        await checkArtwork(tx, id, input.bomId);
      }
      const categoryId = input.categoryId !== undefined ? input.categoryId : row.categoryId;
      if (input.categoryId !== undefined && input.groupId === undefined && categoryId !== row.categoryId && row.groupId) input.groupId = null;
      const groupId = input.groupId !== undefined ? input.groupId : row.groupId;
      await checkClassification(tx, { categoryId, groupId }, row);
      if (partType !== "FINISHED_GOOD" && row.materialCode) input.materialCode = null;
      await checkMaterialCode(tx, id, partType, input.materialCode);
      if (input.imageFileId !== undefined && input.imageFileId !== row.imageFileId) await attachImage(tx, input.imageFileId, now);
      const change = diff(before, input as Record<string, unknown>);
      if (change.changed) {
        const revised = Object.keys(change.next).some((k) => REVISION_KEYS.includes(k));
        const data: Prisma.MaterialUncheckedUpdateInput = { ...(input as Prisma.MaterialUncheckedUpdateInput), updatedById: user.id };
        if (revised) Object.assign(data, { revisionNo: row.revisionNo + 1, revisedAt: now });
        if (input.obsolete === true && !row.obsolete) Object.assign(data, { obsoleteAt: now, obsoleteById: user.id, status: "INACTIVE" });
        if (input.obsolete === false && row.obsolete) Object.assign(data, { obsoleteAt: null, obsoleteById: null, status: "ACTIVE" });
        // A finished good that gets its Art No takes it as its Part Code.
        if (input.bomId && input.bomId !== row.bomId) {
          const next = await partCodeOf(tx, input.bomId, undefined);
          if (next !== row.code) {
            if (await tx.material.findUnique({ where: { code: next } })) throw errors.validation([{ path: "bomId", message: `Part ${next} already exists` }]);
            data.code = next;
            Object.assign(change.previous, { code: row.code });
            Object.assign(change.next, { code: next });
          }
        }
        const m = await tx.material.update({ where: { id }, data });
        if (!product && m.bomId) await createProduct(tx, { user, ctx: req.ctx }, { productCode: m.code, name: m.description, uom: m.uom, bomId: m.bomId, partId: m.id });
        else await syncProductFromPart(tx, id, m, user.id);
        await recordAudit(tx, req.ctx, {
          module: "masterdata", action: "PART_UPDATED", entityType: "material", entityId: id, recordRef: row.code, previous: change.previous, next: change.next,
          remarks: revised ? `Part revision ${row.revisionNo + 1}. Existing BOM revisions keep the description they were saved with.` : null,
        });
      }
      return partView(await tx.material.findUniqueOrThrow({ where: { id }, include: PART_INCLUDE }));
    });
    res.json(ok(part));
  });

  r.put("/:id/status", requirePermission("bom.material.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status } = body(req, statusSchema);
    const part = await db.$transaction(async (tx) => {
      const before = await tx.material.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Part");
      if (before.status !== status) {
        const m = await tx.material.update({ where: { id }, data: { status, updatedById: user.id, ...(status === "ACTIVE" ? { obsolete: false, obsoleteAt: null, obsoleteById: null } : {}) } });
        await syncProductFromPart(tx, id, m, user.id);
        await recordAudit(tx, req.ctx, {
          module: "masterdata", action: status === "ACTIVE" ? "PART_ACTIVATED" : "PART_DEACTIVATED", entityType: "material", entityId: id, recordRef: before.code,
          previous: { status: before.status }, next: { status },
        });
      }
      return partView(await tx.material.findUniqueOrThrow({ where: { id }, include: PART_INCLUDE }));
    });
    res.json(ok(part));
  });

  // ----- UOM Conversion (replace the set) -----------------------------------------
  r.put("/:id/uom-conversions", requirePermission("bom.material.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const { items } = body(
      req,
      z.object({
        items: z
          .array(
            z.object({
              uom: uomCode,
              factor: z.union([z.number(), z.string()]).refine((v) => /^\d{1,12}(\.\d{1,6})?$/.test(String(v).trim()) && Number(v) > 0, "Enter a factor greater than 0 (max 6 decimals)"),
              remark: text(120),
            }),
          )
          .max(20),
      }),
    );
    await db.$transaction(async (tx) => {
      const part = await tx.material.findUnique({ where: { id }, include: { uomConversions: true } });
      if (!part) throw errors.notFound("Part");
      await checkUoms(tx, items.map((it, i) => ({ path: `items.${i}.uom`, uom: it.uom, previous: part.uomConversions.find((c) => c.uom === it.uom)?.uom })));
      const seen = new Set<string>();
      items.forEach((it, i) => {
        if (it.uom === part.uom) throw errors.validation([{ path: `items.${i}.uom`, message: `${part.uom} is the part's own unit` }]);
        if (seen.has(it.uom)) throw errors.validation([{ path: `items.${i}.uom`, message: `${it.uom} is listed twice` }]);
        seen.add(it.uom);
      });
      const prev = part.uomConversions.map((c) => `1 ${c.uom} = ${D(c.factor).toString()} ${part.uom}`);
      await tx.partUomConversion.deleteMany({ where: { partId: id } });
      if (items.length) await tx.partUomConversion.createMany({ data: items.map((it) => ({ partId: id, uom: it.uom, factor: D(it.factor), remark: it.remark ?? null })) });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "PART_UOM_CONVERSIONS_SET", entityType: "material", entityId: id, recordRef: part.code, previous: { conversions: prev }, next: { conversions: items.map((it) => `1 ${it.uom} = ${D(it.factor).toString()} ${part.uom}`) } });
    });
    res.json(ok({ saved: true }));
  });

  return r;
}
