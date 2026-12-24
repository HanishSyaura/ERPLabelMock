import { Router, type Request } from "express";
import { z } from "zod";
import { Prisma } from "../../generated/prisma/client";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, changes, ok, pageMeta, params, query } from "../../lib/http";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { DAY_KEY, dayRange } from "../../lib/day";
import { requireUser } from "../../middleware/context";
import { nameModified, normQty, type ComponentChanges } from "./bom.rules";
import { activeCustomer, codeContains, customerOfArtNo, partCodeOf, peekArtNo } from "./art-no";
import * as svc from "./bom.service";
import { duplicateWarnings } from "./duplicates";
import { fileView } from "./files.routes";
import { uomCode } from "./uom";
import { checkUoms } from "../masterdata/references.routes";

const bomParam = z.object({ id: z.uuid() });
const sonParam = z.object({ id: z.uuid(), sonId: z.uuid() });
const revParam = z.object({ id: z.uuid(), revisionNo: z.coerce.number().int().min(1) });

const note = z.string().trim().max(500).optional().nullable();
const description = z.string().trim().min(1, "Enter the label description").max(500, "At most 500 characters");
const quantity = z
  .union([z.number(), z.string().trim()])
  .optional()
  .nullable()
  .transform((v) => (v === "" || v === undefined ? null : v))
  .refine((v) => v === null || (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) < 1e14), "Enter a quantity greater than 0");
const uom = uomCode.optional().nullable();
const remarks = z.string().trim().max(500).optional().nullable();

/** What the artwork says about the label; null = not known. */
const sizeMm = z.number().positive("Enter a size greater than 0").max(100_000).refine((v) => Number(v.toFixed(3)) === v, "At most 3 decimals").nullable().optional();
const details = {
  materials: z
    .array(z.string().transform((v) => v.replace(/\s+/g, " ").trim()).pipe(z.string().max(200, "At most 200 characters")))
    .max(10, "At most 10 materials")
    .transform((list) => list.filter(Boolean))
    .optional(),
  colourCount: z.number().int("Enter a whole number").min(0, "Enter 0 to 20").max(20, "Enter 0 to 20").nullable().optional(),
  labelHeightMm: sizeMm,
  labelWidthMm: sizeMm,
  labelRound: z.boolean().optional(),
};

const createSchema = z.object({ ...details, fileId: z.uuid({ message: "Upload the artwork file first" }), labelDescription: description, customerCode: z.string({ message: "Choose the customer" }).trim().min(1, "Choose the customer").max(20), changeNote: note });
const artworkSchema = z
  .object({ ...details, fileId: z.uuid().optional(), labelDescription: description.optional(), changeNote: note, expectedArtworkRevNo: z.number().int().min(1).optional() })
  .refine((v) => v.fileId || v.labelDescription !== undefined || Object.keys(details).some((k) => v[k as keyof typeof details] !== undefined), "Nothing to change");
const restoreSchema = z.object({ revisionNo: z.number().int().min(1), changeNote: note, expectedRevNo: z.number().int().min(0).optional() });
const statusSchema = z.object({ status: z.enum(["ACTIVE", "INACTIVE"]), reason: note });
const lineSchema = z.object({ materialId: z.uuid({ message: "Choose a material" }), quantity, uom, remarks });
const addSchema = z.object({
  lines: z.array(lineSchema).min(1, "Add at least one component").max(100),
  allowDuplicate: z.boolean().optional(),
  changeNote: note,
  expectedComponentRevNo: z.number().int().min(0).optional(),
});
const editSchema = z.object({
  materialId: z.uuid().optional(),
  quantity,
  uom,
  remarks,
  allowDuplicate: z.boolean().optional(),
  changeNote: note,
  expectedComponentRevNo: z.number().int().min(0).optional(),
});
const removeSchema = z.object({ changeNote: note, expectedComponentRevNo: z.number().int().min(0).optional() });
const duplicateSchema = z.object({ fileId: z.uuid().optional(), labelDescription: z.string().max(500).optional(), excludeBomId: z.uuid().optional() });

const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
  /** with / without = linked to a product or not; ready = released, unreleased = never released, draft = has a draft. */
  product: z.enum(["with", "without", "ready", "unreleased", "draft"]).optional(),
  /** Customer code of the Customer Master. */
  customer: z.string().trim().max(20).optional(),
  partCode: z.string().trim().max(40).optional(),
  label: z.string().trim().max(100).optional(),
  /** Material Code or description, or Component Code. */
  material: z.string().trim().max(100).optional(),
  endUser: z.string().trim().max(100).optional(),
  uom: z.string().trim().max(10).optional(),
  artworkRev: z.coerce.number().int().min(1).max(100_000).optional(),
  updatedFrom: z.string().regex(DAY_KEY, "Enter a date").optional(),
  updatedTo: z.string().regex(DAY_KEY, "Enter a date").optional(),
  sort: z
    .enum(["fatherCode:asc", "fatherCode:desc", "labelDescription:asc", "labelDescription:desc", "updatedAt:asc", "updatedAt:desc"])
    .default("updatedAt:desc"),
});

const CARD_FILTER = {
  with: { isNot: null },
  without: { is: null },
  ready: { is: { currentCardRevNo: { gt: 0 } } },
  unreleased: { is: { currentCardRevNo: 0 } },
  draft: { is: { cards: { some: { status: "DRAFT" } } } },
} satisfies Record<string, Prisma.BomWhereInput["product"]>;

export function bomRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const actor = (req: Request): svc.Actor => ({ user: requireUser(req), ctx: req.ctx });

  /** Names for created_by / updated_by ids. */
  async function userNames(ids: (string | null | undefined)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  /** Labels of a customer: the Art No starts with its code; an older code belongs to it by the name on its card. */
  async function ofCustomer(code: string): Promise<Prisma.BomWhereInput> {
    const c = await db.customer.findUnique({ where: { code: code.toUpperCase() } });
    if (!c) return { id: { in: [] } };
    // "A" must not find the labels of customer "A-B".
    const longer = await db.customer.findMany({ where: { code: { startsWith: `${c.code}-` } }, select: { code: true } });
    return {
      OR: [{ fatherCode: { startsWith: `${c.code}-` } }, { product: { is: { customerName: c.name } } }],
      NOT: longer.map((l) => ({ fatherCode: { startsWith: `${l.code}-` } })),
    };
  }

  /** End user on the card of each product: the released revision, or the newest one when none is released. */
  async function endUsers(productIds?: string[]) {
    if (productIds && !productIds.length) return new Map<string, string>();
    const rows = await db.$queryRaw<{ productId: string; endUser: string | null }[]>`
      SELECT c.product_id AS productId, JSON_UNQUOTE(JSON_EXTRACT(c.spec, '$.endUser')) AS endUser
      FROM master_card_revisions c JOIN products p ON p.id = c.product_id
      WHERE c.revision_no = IF(p.current_card_rev_no > 0, p.current_card_rev_no, (SELECT MAX(x.revision_no) FROM master_card_revisions x WHERE x.product_id = p.id))
      ${productIds ? Prisma.sql`AND c.product_id IN (${Prisma.join(productIds)})` : Prisma.empty}`;
    // A JSON null reads as the word "null".
    return new Map(rows.flatMap((r) => (r.endUser && r.endUser !== "null" ? [[r.productId, r.endUser] as const] : [])));
  }
  const withEndUser = async (term: string) => [...(await endUsers())].filter(([, name]) => name.toLowerCase().includes(term.toLowerCase())).map(([id]) => id);

  // ----- list ---------------------------------------------------------------
  r.get("/", requirePermission("bom.view"), async (req, res) => {
    const q = query(req, listSchema);
    const [field, dir] = q.sort.split(":") as ["fatherCode" | "labelDescription" | "updatedAt", "asc" | "desc"];
    const where: Prisma.BomWhereInput = {
      AND: [
        ...(q.customer ? [await ofCustomer(q.customer)] : []),
        ...(q.partCode ? [codeContains(q.partCode)] : []),
        ...(q.label ? [{ OR: [{ labelDescription: { contains: q.label } }, { product: { is: { name: { contains: q.label } } } }] }] : []),
        ...(q.material ? [{ sonCodes: { some: { status: "ACTIVE" as const, OR: [{ sonCode: { contains: q.material } }, { material: { is: { OR: [{ code: { contains: q.material } }, { description: { contains: q.material } }] } } }] } } }] : []),
        // Inactive as the list shows it: the Part Code or its finished good.
        ...(q.status === "INACTIVE" ? [{ OR: [{ status: "INACTIVE" as const }, { product: { is: { status: "INACTIVE" as const } } }] }] : []),
        ...(q.status === "ACTIVE" ? [{ status: "ACTIVE" as const }, { OR: [{ product: { is: null } }, { product: { is: { status: "ACTIVE" as const } } }] }] : []),
        ...(q.endUser ? [{ product: { is: { id: { in: await withEndUser(q.endUser) } } } }] : []),
        ...(q.uom ? [{ product: { is: { uom: q.uom } } }] : []),
        ...(q.product ? [{ product: CARD_FILTER[q.product] }] : []),
      ],
      ...(q.artworkRev ? { currentArtworkRevNo: q.artworkRev } : {}),
      ...(q.updatedFrom || q.updatedTo ? { updatedAt: { ...(q.updatedFrom ? { gte: dayRange(q.updatedFrom).start } : {}), ...(q.updatedTo ? { lt: dayRange(q.updatedTo).end } : {}) } } : {}),
      ...(q.q
        ? {
            OR: [
              { fatherCode: { contains: q.q } },
              { labelDescription: { contains: q.q } },
              { product: { is: { OR: [{ productCode: { contains: q.q } }, { name: { contains: q.q } }, { customerName: { contains: q.q } }, { customerPartNo: { contains: q.q } }] } } },
              { sonCodes: { some: { status: "ACTIVE", OR: [{ sonCode: { contains: q.q } }, { material: { code: { contains: q.q } } }] } } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      db.bom.count({ where }),
      db.bom.findMany({
        where,
        orderBy: { [field]: dir },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { product: { select: { id: true, productCode: true, name: true, customerName: true, uom: true, status: true, currentCardRevNo: true, cards: { where: { status: "DRAFT" }, select: { revisionNo: true } } } } },
      }),
    ]);
    const ids = rows.map((b) => b.id);
    const [artworks, sons, customers, endUserOf, names] = await Promise.all([
      rows.length
        ? db.bomArtworkRevision.findMany({
            where: { OR: rows.map((b) => ({ bomId: b.id, revisionNo: b.currentArtworkRevNo })) },
            include: { file: true },
          })
        : [],
      db.bomSonCode.findMany({ where: { bomId: { in: ids }, status: "ACTIVE" }, orderBy: { sonCode: "asc" }, select: { bomId: true, sonCode: true, material: { select: { code: true, description: true } } } }),
      db.customer.findMany({ select: { code: true, name: true } }),
      endUsers(rows.flatMap((b) => (b.product ? [b.product.id] : []))),
      userNames(rows.map((b) => b.updatedById)),
    ]);
    const artworkOf = new Map(artworks.map((a) => [a.bomId, a]));
    // Longest code first: "A-B-00001" belongs to customer "A-B", not "A".
    customers.sort((a, b) => b.code.length - a.code.length);
    res.json(
      ok(
        rows.map((b) => {
          const art = artworkOf.get(b.id);
          const used = sons.filter((s) => s.bomId === b.id);
          return {
            id: b.id,
            fatherCode: partCodeOf(b),
            labelDescription: b.labelDescription,
            status: b.status,
            artworkRevision: b.currentArtworkRevNo,
            componentRevision: b.currentComponentRevNo,
            customerName: b.product?.customerName ?? customers.find((c) => b.fatherCode.startsWith(`${c.code}-`))?.name ?? null,
            sonCount: used.length,
            materials: used.map((s) => ({ sonCode: s.sonCode, code: s.material.code, description: s.material.description })),
            artworkFile: art ? fileView(art.file) : null,
            updatedAt: b.updatedAt,
            updatedBy: names.get(b.updatedById) ?? null,
            product: b.product
              ? {
                  id: b.product.id,
                  productCode: b.product.productCode,
                  name: b.product.name,
                  customerName: b.product.customerName,
                  uom: b.product.uom,
                  endUser: endUserOf.get(b.product.id) ?? null,
                  status: b.product.status,
                  currentCardRevNo: b.product.currentCardRevNo,
                  draftRevNo: b.product.cards[0]?.revisionNo ?? null,
                }
              : null,
          };
        }),
        pageMeta(q.page, q.pageSize, total),
      ),
    );
  });

  r.post("/duplicate-check", requireAnyPermission("bom.create", "bom.edit", "bom.artwork.upload"), async (req, res) => {
    const input = body(req, duplicateSchema);
    res.json(ok(await duplicateWarnings(db, input)));
  });

  /** The Part Code a new label of this customer would get now (shown in the form; the number is taken on save). */
  r.get("/next-part-code", requirePermission("bom.create"), async (req, res) => {
    const { customerCode } = query(req, z.object({ customerCode: z.string().trim().min(1).max(20) }));
    res.json(ok({ partCode: await peekArtNo(db, (await activeCustomer(db, customerCode)).code) }));
  });

  // ----- detail ---------------------------------------------------------------
  r.get("/:id", requirePermission("bom.view"), async (req, res) => {
    const { id } = params(req, bomParam);
    const bom = await db.bom.findUnique({ where: { id }, include: { product: { select: { id: true, productCode: true, partId: true, currentCardRevNo: true } } } });
    if (!bom) throw errors.notFound("Part Code");
    const [artwork, lines, sonCodes, componentRev] = await Promise.all([
      db.bomArtworkRevision.findUniqueOrThrow({ where: { bomId_revisionNo: { bomId: id, revisionNo: bom.currentArtworkRevNo } }, include: { file: true } }),
      svc.currentLines(db, bom),
      db.bomSonCode.findMany({ where: { bomId: id }, include: { material: { select: { status: true, uom: true } } } }),
      bom.currentComponentRevNo
        ? db.bomComponentRevision.findUnique({ where: { bomId_revisionNo: { bomId: id, revisionNo: bom.currentComponentRevNo } } })
        : null,
    ]);
    const names = await userNames([bom.createdById, bom.updatedById, artwork.createdById, componentRev?.createdById]);
    const sonById = new Map(sonCodes.map((s) => [s.id, s]));
    res.json(
      ok({
        id: bom.id,
        fatherCode: partCodeOf(bom),
        /** The customer the code was made for; null for the older BOM-000001 codes. */
        customerCode: await customerOfArtNo(db, bom.fatherCode),
        status: bom.status,
        labelDescription: bom.labelDescription,
        createdAt: bom.createdAt,
        createdBy: names.get(bom.createdById) ?? null,
        updatedAt: bom.updatedAt,
        updatedBy: names.get(bom.updatedById) ?? null,
        artwork: {
          revisionNo: artwork.revisionNo,
          ...svc.artworkDetails(artwork),
          changeType: artwork.changeType,
          createdAt: artwork.createdAt,
          createdBy: names.get(artwork.createdById) ?? null,
          file: fileView(artwork.file),
        },
        componentRevision: componentRev
          ? { revisionNo: componentRev.revisionNo, createdAt: componentRev.createdAt, createdBy: names.get(componentRev.createdById) ?? null }
          : null,
        components: lines.map((l) => {
          const son = sonById.get(l.sonCodeId);
          return { ...l, status: son?.status ?? "ACTIVE", materialActive: son?.material.status === "ACTIVE" };
        }),
        removedSonCount: sonCodes.filter((s) => s.status === "REMOVED").length,
        /** The finished-good part whose Master Card this Part Code carries. */
        finishedPart: bom.product ? { productId: bom.product.id, partId: bom.product.partId, code: bom.product.productCode, currentCardRevNo: bom.product.currentCardRevNo } : null,
      }),
    );
  });

  r.get("/:id/artwork-revisions", requirePermission("bom.view"), async (req, res) => {
    const { id } = params(req, bomParam);
    const revs = await db.bomArtworkRevision.findMany({ where: { bomId: id }, orderBy: { revisionNo: "desc" }, include: { file: true } });
    const names = await userNames(revs.map((r) => r.createdById));
    res.json(
      ok(
        revs.map((r) => ({
          id: r.id,
          revisionNo: r.revisionNo,
          labelDescription: r.labelDescription,
          ...svc.artworkDetails(r),
          changeType: r.changeType,
          changeNote: r.changeNote,
          restoredFromRevisionNo: r.restoredFromRevisionNo,
          createdAt: r.createdAt,
          createdBy: names.get(r.createdById) ?? null,
          file: fileView(r.file),
        })),
      ),
    );
  });

  r.get("/:id/component-revisions", requirePermission("bom.view"), async (req, res) => {
    const { id } = params(req, bomParam);
    const revs = await db.bomComponentRevision.findMany({
      where: { bomId: id },
      orderBy: { revisionNo: "desc" },
      include: { lines: { select: { materialCode: true, sonCode: { select: { sonCode: true } } } } },
    });
    const names = await userNames(revs.map((r) => r.createdById));
    res.json(
      ok(
        revs.map((r) => ({
          revisionNo: r.revisionNo,
          changeType: r.changeType,
          changes: nameModified(r.changes as unknown as ComponentChanges, r.lines.map((l) => ({ sonCode: l.sonCode.sonCode, materialCode: l.materialCode }))),
          changeNote: r.changeNote,
          restoredFromRevisionNo: r.restoredFromRevisionNo,
          lineCount: r.lines.length,
          createdAt: r.createdAt,
          createdBy: names.get(r.createdById) ?? null,
        })),
      ),
    );
  });

  /** Full component list of one revision (as it was). */
  r.get("/:id/component-revisions/:revisionNo", requirePermission("bom.view"), async (req, res) => {
    const { id, revisionNo } = params(req, revParam);
    const rev = await db.bomComponentRevision.findUnique({
      where: { bomId_revisionNo: { bomId: id, revisionNo } },
      include: { lines: { include: { sonCode: { select: { sonCode: true } } }, orderBy: { lineNo: "asc" } } },
    });
    if (!rev) throw errors.notFound(`Component revision ${revisionNo}`);
    res.json(
      ok({
        revisionNo: rev.revisionNo,
        lines: rev.lines.map((l) => ({
          sonCode: l.sonCode.sonCode,
          materialCode: l.materialCode,
          materialDescription: l.materialDescription,
          quantity: normQty(l.quantity),
          uom: l.uom,
          remarks: l.remarks,
        })),
      }),
    );
  });

  /** BOM audit history (artwork, Component Codes, status). */
  r.get("/:id/history", requirePermission("bom.view"), async (req, res) => {
    const { id } = params(req, bomParam);
    const rows = await db.auditLog.findMany({ where: { entityType: "bom", entityId: id }, orderBy: { id: "desc" }, take: 200 });
    res.json(
      ok(rows.map((r) => ({ id: r.id.toString(), occurredAt: r.occurredAt, userName: r.userName, action: r.action, previous: r.previous, next: r.next, remarks: r.remarks }))),
    );
  });

  /** What a Production Job Order freezes at release (used from Phase 3). */
  r.get("/:id/production-snapshot", requirePermission("bom.view"), async (req, res) => {
    const { id } = params(req, bomParam);
    res.json(ok(await svc.productionSnapshot(db, id)));
  });

  // ----- writes ---------------------------------------------------------------
  r.post("/", requirePermission("bom.create"), async (req, res) => {
    const input = body(req, createSchema);
    const bom = await db.$transaction((tx) => svc.createFatherCode(tx, actor(req), input, deps.now()));
    res.status(201).json(ok({ id: bom.id, fatherCode: bom.fatherCode }));
  });

  r.patch("/:id/artwork", requireAnyPermission("bom.edit", "bom.artwork.upload"), async (req, res) => {
    const { id } = params(req, bomParam);
    const input = body(req, artworkSchema);
    const result = await db.$transaction((tx) => svc.reviseArtwork(tx, actor(req), id, input, deps.now()));
    res.json(ok({ changed: result.changed, artworkRevision: result.bom.currentArtworkRevNo }));
  });

  r.post("/:id/artwork-revisions/restore", requirePermission("bom.artwork.revise"), async (req, res) => {
    const { id } = params(req, bomParam);
    const input = body(req, restoreSchema);
    const bom = await db.$transaction((tx) =>
      svc.restoreArtwork(tx, actor(req), id, { revisionNo: input.revisionNo, changeNote: input.changeNote, expectedArtworkRevNo: input.expectedRevNo }),
    );
    res.json(ok({ artworkRevision: bom.currentArtworkRevNo }));
  });

  r.put("/:id/status", requirePermission("bom.status"), async (req, res) => {
    const { id } = params(req, bomParam);
    const input = body(req, statusSchema);
    const bom = await db.$transaction((tx) => svc.setStatus(tx, actor(req), id, input.status, input.reason));
    res.json(ok({ status: bom.status }));
  });

  r.post("/:id/son-codes", requirePermission("bom.son.add"), async (req, res) => {
    const { id } = params(req, bomParam);
    const input = body(req, addSchema);
    await checkUoms(db, input.lines.map((l, i) => ({ path: `lines.${i}.uom`, uom: l.uom })));
    const result = await db.$transaction((tx) => svc.addSonCodes(tx, actor(req), id, input));
    res.status(201).json(ok(result));
  });

  r.patch("/:id/son-codes/:sonId", requirePermission("bom.son.edit"), async (req, res) => {
    const { id, sonId } = params(req, sonParam);
    const input = changes(req, editSchema);
    await checkUoms(db, [{ path: "uom", uom: input.uom }], { allowInactive: true });
    const result = await db.$transaction((tx) => svc.editSonCode(tx, actor(req), id, sonId, input));
    res.json(ok(result));
  });

  r.post("/:id/son-codes/:sonId/remove", requirePermission("bom.son.remove"), async (req, res) => {
    const { id, sonId } = params(req, sonParam);
    const input = body(req, removeSchema);
    const result = await db.$transaction((tx) => svc.removeSonCode(tx, actor(req), id, sonId, input, deps.now()));
    res.json(ok(result));
  });

  r.post("/:id/component-revisions/restore", requirePermission("bom.revision.manage"), async (req, res) => {
    const { id } = params(req, bomParam);
    const input = body(req, restoreSchema);
    const result = await db.$transaction((tx) =>
      svc.restoreComponentRevision(tx, actor(req), id, { revisionNo: input.revisionNo, changeNote: input.changeNote, expectedComponentRevNo: input.expectedRevNo }, deps.now()),
    );
    res.json(ok(result));
  });

  return r;
}
