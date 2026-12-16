import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, idParam, ok, params, query } from "../../lib/http";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { code, statusSchema, text, wholeNumber } from "./fields";

/**
 * Supporting references (mounted at /master-data): Unit of Measure, Customer, End User,
 * Supplier and Warehouse (+ storage locations). Dies stay in the Die Cut Master.
 * Every module picks from these lists (pickers); records already saved keep
 * the text they were saved with. Codes are immutable; rows are deactivated,
 * never deleted.
 */

type Status = "ACTIVE" | "INACTIVE";
type Row = { id: string; code: string; status: Status } & Record<string, unknown>;
/** The few delegate calls the generic handlers need (Prisma delegates satisfy them through a cast). */
interface Delegate {
  findUnique(a: { where: { id: string } | { code: string } }): Promise<Row | null>;
  findMany(a: object): Promise<Row[]>;
  create(a: { data: object }): Promise<Row>;
  update(a: { where: { id: string }; data: object }): Promise<Row>;
}

interface MasterDef {
  path: string;
  /** Prisma model accessor on a transaction / client. */
  model: (db: Tx) => unknown;
  label: string;
  entity: string;
  audit: string;
  create: z.ZodObject;
  /** Fields matched by ?q=. */
  search: string[];
  orderBy?: object;
  include?: object;
  manage: RequestHandler;
  /** Extra checks on the merged record, inside the transaction. */
  check?: (tx: Tx, merged: Record<string, unknown>, id: string | null) => Promise<void>;
  /** Input -> columns (e.g. "HH:MM" -> minutes). */
  toData?: (input: Record<string, unknown>) => Record<string, unknown>;
  view?: (row: Row) => object;
}

const email = z
  .string()
  .trim()
  .max(120)
  .optional()
  .nullable()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || v === undefined || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Enter a valid e-mail address");
const listSchema = z.object({ q: z.string().trim().max(60).optional(), status: z.enum(["ACTIVE", "INACTIVE"]).optional() });

const VIEW = requireAnyPermission(
  "bom.view",
  "planning.master.view",
  "planning.pjo.view",
  "planning.mrs.view",
  "shopfloor.output.view",
  "shopfloor.handheld",
  "qc.iqc.view",
  "qc.oqc.view",
);
const MANAGE_REFS = requirePermission("bom.material.manage");

export const UOM_KINDS = ["COUNT", "LENGTH", "AREA", "WEIGHT", "VOLUME", "PACK"] as const;
export const WAREHOUSE_KINDS = ["RAW_MATERIAL", "WIP", "FINISHED_GOODS", "QUARANTINE", "OTHER"] as const;

const MASTERS: MasterDef[] = [
  {
    path: "uoms",
    model: (db) => db.unitOfMeasure,
    label: "Unit",
    entity: "uom",
    audit: "UOM",
    manage: MANAGE_REFS,
    search: ["code", "name"],
    orderBy: [{ kind: "asc" }, { code: "asc" }],
    create: z.object({
      code: code(10, "unit code"),
      name: z.string().trim().min(1, "Enter the name").max(60),
      kind: z.enum(UOM_KINDS, { message: "Choose the kind" }).default("COUNT"),
      decimals: z.coerce.number().int("Whole number").min(0).max(4).default(0),
    }),
  },
  {
    path: "customers",
    model: (db) => db.customer,
    label: "Customer",
    entity: "customer",
    audit: "CUSTOMER",
    manage: MANAGE_REFS,
    search: ["code", "name", "shortName"],
    create: z.object({
      code: code(20, "customer code"),
      name: z.string().trim().min(1, "Enter the name").max(200),
      shortName: text(60),
      address: text(500),
      country: text(60),
      contactName: text(120),
      phone: text(40),
      email,
      paymentTerms: text(60),
      packingNote: text(500),
      salesMayApproveSample: z.preprocess((v) => (v === "true" ? true : v === "false" || v === "" ? false : v), z.boolean()).default(false),
      remarks: text(500),
    }),
  },
  {
    path: "end-users",
    model: (db) => db.endUser,
    label: "End user",
    entity: "end_user",
    audit: "END_USER",
    manage: MANAGE_REFS,
    search: ["code", "name", "industry"],
    include: { customer: { select: { id: true, code: true, name: true } } },
    create: z.object({
      code: code(20, "end user code"),
      name: z.string().trim().min(1, "Enter the name").max(120),
      customerId: z.uuid({ message: "Choose a customer" }).optional().nullable(),
      industry: text(60),
      requirements: text(500),
      remarks: text(500),
    }),
    check: async (tx, e, id) => {
      if (!e.customerId) return;
      const c = await tx.customer.findUnique({ where: { id: e.customerId as string } });
      if (!c) throw errors.validation([{ path: "customerId", message: "Customer not found" }]);
      // A new link must be to an active customer; an existing one may stay.
      if (c.status !== "ACTIVE" && (!id || (await tx.endUser.findUnique({ where: { id } }))?.customerId !== c.id)) {
        throw errors.validation([{ path: "customerId", message: `Customer ${c.code} is inactive` }]);
      }
    },
  },
  {
    path: "suppliers",
    model: (db) => db.supplier,
    label: "Supplier",
    entity: "supplier",
    audit: "SUPPLIER",
    manage: MANAGE_REFS,
    search: ["code", "name", "supplies"],
    create: z.object({
      code: code(20, "supplier code"),
      name: z.string().trim().min(1, "Enter the name").max(200),
      supplies: text(120),
      address: text(500),
      country: text(60),
      contactName: text(120),
      phone: text(40),
      email,
      leadTimeDays: wholeNumber(0, 365, "the lead time in days"),
      remarks: text(500),
    }),
  },
  {
    path: "warehouses",
    model: (db) => db.warehouse,
    label: "Warehouse",
    entity: "warehouse",
    audit: "WAREHOUSE",
    manage: MANAGE_REFS,
    search: ["code", "name"],
    include: { locations: { orderBy: { code: "asc" } } },
    create: z.object({
      code: code(20, "warehouse code"),
      name: z.string().trim().min(1, "Enter the name").max(80),
      kind: z.enum(WAREHOUSE_KINDS, { message: "Choose the kind" }).default("RAW_MATERIAL"),
      description: text(255),
    }),
  },
];

export function referenceRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;

  for (const m of MASTERS) {
    const of = (x: Tx) => m.model(x) as Delegate;
    const view = (row: Row) => (m.view ? m.view(row) : row);
    const toData = (input: Record<string, unknown>) => (m.toData ? m.toData(input) : input);

    r.get(`/${m.path}`, VIEW, async (req, res) => {
      const f = query(req, listSchema);
      const rows = await of(db as unknown as Tx).findMany({
        where: { ...(f.status ? { status: f.status } : {}), ...(f.q ? { OR: m.search.map((s) => ({ [s]: { contains: f.q } })) } : {}) },
        orderBy: m.orderBy ?? { code: "asc" },
        ...(m.include ? { include: m.include } : {}),
      });
      res.json(ok(rows.map(view)));
    });

    r.post(`/${m.path}`, m.manage, async (req, res) => {
      const user = requireUser(req);
      const input = body(req, m.create) as Record<string, unknown> & { code: string };
      const row = await db.$transaction(async (tx) => {
        if (await of(tx).findUnique({ where: { code: input.code } })) throw errors.validation([{ path: "code", message: `This ${m.label.toLowerCase()} code already exists` }]);
        const data = toData(input);
        await m.check?.(tx, { ...data, status: "ACTIVE" }, null);
        const created = await of(tx).create({ data: { ...data, createdById: user.id, updatedById: user.id } });
        await recordAudit(tx, req.ctx, { module: "masterdata", action: `${m.audit}_CREATED`, entityType: m.entity, entityId: created.id, recordRef: created.code, next: input });
        return of(tx).findUnique({ where: { id: created.id }, ...(m.include ? { include: m.include } : {}) } as never);
      });
      res.status(201).json(ok(view(row!)));
    });

    r.patch(`/${m.path}/:id`, m.manage, async (req, res) => {
      const user = requireUser(req);
      const { id } = params(req, idParam);
      const input = body(req, m.create.omit({ code: true }).partial()) as Record<string, unknown>;
      const row = await db.$transaction(async (tx) => {
        const before = await of(tx).findUnique({ where: { id } });
        if (!before) throw errors.notFound(m.label);
        const data = Object.fromEntries(Object.entries(toData(input)).filter(([, v]) => v !== undefined));
        const change = diff(before, data);
        if (change.changed) {
          await m.check?.(tx, { ...before, ...data }, id);
          await of(tx).update({ where: { id }, data: { ...data, updatedById: user.id } });
          await recordAudit(tx, req.ctx, { module: "masterdata", action: `${m.audit}_UPDATED`, entityType: m.entity, entityId: id, recordRef: before.code, previous: change.previous, next: change.next });
        }
        return of(tx).findUnique({ where: { id }, ...(m.include ? { include: m.include } : {}) } as never);
      });
      res.json(ok(view(row!)));
    });

    r.put(`/${m.path}/:id/status`, m.manage, async (req, res) => {
      const user = requireUser(req);
      const { id } = params(req, idParam);
      const { status } = body(req, statusSchema);
      const row = await db.$transaction(async (tx) => {
        const before = await of(tx).findUnique({ where: { id } });
        if (!before) throw errors.notFound(m.label);
        if (before.status !== status) {
          if (status === "ACTIVE") await m.check?.(tx, { ...before, status }, id);
          await of(tx).update({ where: { id }, data: { status, updatedById: user.id } });
          await recordAudit(tx, req.ctx, {
            module: "masterdata", action: `${m.audit}_${status === "ACTIVE" ? "ACTIVATED" : "DEACTIVATED"}`, entityType: m.entity, entityId: id, recordRef: before.code,
            previous: { status: before.status }, next: { status },
          });
        }
        return of(tx).findUnique({ where: { id }, ...(m.include ? { include: m.include } : {}) } as never);
      });
      res.json(ok(view(row!)));
    });
  }

  // ----- Storage locations (inside a warehouse) --------------------------------
  const locationSchema = z.object({ code: code(30, "location code"), description: text(120) });
  r.post("/warehouses/:id/locations", MANAGE_REFS, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = body(req, locationSchema);
    const row = await db.$transaction(async (tx) => {
      const wh = await tx.warehouse.findUnique({ where: { id } });
      if (!wh) throw errors.notFound("Warehouse");
      if (await tx.storageLocation.findUnique({ where: { warehouseId_code: { warehouseId: id, code: input.code } } })) {
        throw errors.validation([{ path: "code", message: `${wh.code} already has location ${input.code}` }]);
      }
      const loc = await tx.storageLocation.create({ data: { ...input, warehouseId: id } });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "LOCATION_CREATED", entityType: "storage_location", entityId: loc.id, recordRef: `${wh.code}/${loc.code}`, next: input });
      await tx.warehouse.update({ where: { id }, data: { updatedById: user.id } });
      return loc;
    });
    res.status(201).json(ok(row));
  });
  r.patch("/locations/:id", MANAGE_REFS, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, locationSchema.omit({ code: true }).extend({ status: z.enum(["ACTIVE", "INACTIVE"]).optional() }));
    const row = await db.$transaction(async (tx) => {
      const before = await tx.storageLocation.findUnique({ where: { id }, include: { warehouse: true } });
      if (!before) throw errors.notFound("Location");
      const change = diff(before, input);
      if (!change.changed) return before;
      const loc = await tx.storageLocation.update({ where: { id }, data: input });
      await recordAudit(tx, req.ctx, { module: "masterdata", action: "LOCATION_UPDATED", entityType: "storage_location", entityId: id, recordRef: `${before.warehouse.code}/${before.code}`, previous: change.previous, next: change.next });
      return loc;
    });
    res.json(ok(row));
  });

  return r;
}

/**
 * Unit codes must exist in the Unit of Measure master. New values must be
 * active (a record may keep the inactive unit it already has: `previous`, or
 * `allowInactive` on edits).
 */
export async function checkUoms(db: DbOrTx, entries: { path: string; uom: string | null | undefined; previous?: string | null }[], opts: { allowInactive?: boolean } = {}) {
  const wanted = entries.filter((e) => e.uom);
  if (!wanted.length) return;
  const rows = await db.unitOfMeasure.findMany({ where: { code: { in: wanted.map((e) => e.uom!.toUpperCase()) } } });
  const issues = wanted.flatMap((e) => {
    const u = rows.find((x) => x.code === e.uom!.toUpperCase());
    if (!u) return [{ path: e.path, message: `Unit ${e.uom} is not in the Unit of Measure master` }];
    if (u.status !== "ACTIVE" && !opts.allowInactive && u.code !== e.previous) return [{ path: e.path, message: `Unit ${u.code} is inactive` }];
    return [];
  });
  if (issues.length) throw errors.validation(issues);
}

/**
 * Location Qty rows name a warehouse and a location from the Warehouse master.
 * New rows (or a row moved to another place) need both to exist and be active.
 */
export async function checkStorage(db: DbOrTx, warehouseCode: string, locationCode: string) {
  const wh = await db.warehouse.findUnique({ where: { code: warehouseCode.toUpperCase() }, include: { locations: { where: { code: locationCode.toUpperCase() } } } });
  if (!wh) throw errors.validation([{ path: "warehouseCode", message: `Warehouse ${warehouseCode} is not in the Warehouse master` }]);
  if (wh.status !== "ACTIVE") throw errors.validation([{ path: "warehouseCode", message: `Warehouse ${wh.code} is inactive` }]);
  const loc = wh.locations[0];
  if (!loc) throw errors.validation([{ path: "locationCode", message: `${wh.code} has no location ${locationCode}` }]);
  if (loc.status !== "ACTIVE") throw errors.validation([{ path: "locationCode", message: `Location ${wh.code}/${loc.code} is inactive` }]);
}

/**
 * One-field location of a die, print tool, ink batch or roll: "WAREHOUSE/LOCATION"
 * from the Warehouse master, active. Empty = no location. A value equal to
 * `previous` is kept as it is, so records typed before the master stay valid
 * until somebody changes them. Returns the stored form (upper case).
 */
export async function checkLocationRef(db: DbOrTx, value: string | null | undefined, path = "location", previous?: string | null) {
  if (value === undefined) return undefined;
  if (!value) return null;
  if (value === previous) return value;
  const [wh, loc, ...rest] = value.split("/").map((x) => x.trim().toUpperCase());
  if (!wh || !loc || rest.length) throw errors.validation([{ path, message: "Choose a location from the Warehouse Master" }]);
  const row = await db.storageLocation.findFirst({ where: { code: loc, warehouse: { code: wh } }, include: { warehouse: true } });
  if (!row) throw errors.validation([{ path, message: `${wh}/${loc} is not in the Warehouse Master` }]);
  if (row.warehouse.status !== "ACTIVE" || row.status !== "ACTIVE") throw errors.validation([{ path, message: `Location ${wh}/${loc} is inactive` }]);
  return `${wh}/${loc}`;
}
