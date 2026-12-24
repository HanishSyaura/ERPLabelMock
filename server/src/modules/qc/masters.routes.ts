import { Router } from "express";
import { Prisma } from "../../generated/prisma/client";
import { z } from "zod";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, changes, idParam, ok, params, query } from "../../lib/http";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { diff, recordAudit } from "../audit/audit.service";
import { code, statusSchema, text } from "../masterdata/fields";
import { CARD_TARGET_KEYS, jobCardSpec, withCardTargets } from "./checks";
import { LABEL_TYPES, SCAN_FIELD, labelOptionsSchema, labelTemplateIssues } from "./label-fields";

/**
 * QC masters (mounted at /qc): Defect Master, Inspection Templates and
 * Shipping Label templates. Codes are immutable; records are deactivated,
 * never deleted. Inspections copy template items at Check In and labels freeze
 * their printed values, so editing a template never changes history.
 */
export const DEFECT_CATEGORIES = ["PRINT", "COLOUR", "REGISTRATION", "DIE_CUT", "MATERIAL", "ADHESIVE", "LAMINATION", "SLITTING", "WINDING", "CONTAMINATION", "PACKAGING", "OTHER"] as const;

const templateItem = z
  .object({
    label: z.string().trim().min(1, "Enter the check").max(120),
    kind: z.enum(["PASS_FAIL", "MEASURE"]),
    target: text(60),
    min: z.number().nullable().optional(),
    max: z.number().nullable().optional(),
    unit: text(20),
    required: z.boolean().default(true),
    /** Target from this field of the job's Master Card (see CARD_TARGETS); min / max then come from the tolerances. */
    cardField: z.enum(CARD_TARGET_KEYS).nullable().optional(),
    tolMinus: z.number().min(0, "Tolerance can't be negative").nullable().optional(),
    tolPlus: z.number().min(0, "Tolerance can't be negative").nullable().optional(),
  })
  .superRefine((it, ctx) => {
    if (it.min != null && it.max != null && it.min > it.max) ctx.addIssue({ code: "custom", path: ["max"], message: "Maximum must be at least the minimum" });
    if (it.cardField && it.kind !== "MEASURE") ctx.addIssue({ code: "custom", path: ["cardField"], message: "Only a measurement takes its target from the Master Card" });
  });
export type TemplateItem = z.infer<typeof templateItem>;
/** An accept number belongs to a lot inspection (IQC / OQC), never to in-process or set-up checks. */
function acceptOnlyLots(type: string, acceptRejectQty: number | null | undefined) {
  if (acceptRejectQty != null && type !== "IQC" && type !== "OQC") throw errors.validation([{ path: "acceptRejectQty", message: "Only IQC and OQC templates have an accept number" }]);
}
/** Inspections judge every measurement; a set-up sheet or parameter list may just record one. */
function needLimits(type: string, items: TemplateItem[] | undefined) {
  const issues =
    type === "SETUP" || type === "PARAMETERS"
      ? []
      : (items ?? []).flatMap((it, i) =>
          it.kind !== "MEASURE"
            ? []
            : it.cardField
              ? it.tolMinus == null && it.tolPlus == null
                ? [{ path: `items.${i}.tolPlus`, message: "A Master Card target needs a tolerance (− or +)" }]
                : []
              : it.min == null && it.max == null
                ? [{ path: `items.${i}.min`, message: "A measurement needs a minimum or maximum" }]
                : [],
        );
  if (issues.length) throw errors.validation(issues);
}

const defectSchema = z.object({
  code: code(20, "defect code"),
  name: z.string().trim().min(1, "Enter the name").max(80),
  category: z.enum(DEFECT_CATEGORIES, { message: "Choose a category" }),
  severity: z.enum(["MINOR", "MAJOR", "CRITICAL"]).default("MAJOR"),
  appliesIqc: z.boolean().default(true),
  appliesOqc: z.boolean().default(true),
  /** Offered on the handheld as the cause of running waste. */
  appliesProduction: z.boolean().default(true),
  description: text(255),
});
const inspTemplateSchema = z.object({
  code: code(20, "template code"),
  name: z.string().trim().min(1, "Enter the name").max(80),
  type: z.enum(["IQC", "OQC", "IPQC", "SETUP", "PARAMETERS"]),
  partCategoryId: z.uuid().nullable().optional(),
  items: z.array(templateItem).min(1, "Add at least one check").max(40),
  /** IQC / OQC accept number: up to this reject qty the lot still passes. Empty = any reject fails. */
  acceptRejectQty: z.number().min(0, "Can't be negative").max(1_000_000).nullable().optional(),
});
const labelTemplateSchema = z.object({
  code: code(20, "template code"),
  name: z.string().trim().min(1, "Enter the name").max(80),
  type: z.enum(LABEL_TYPES).default("SHIPPING"),
  widthMm: z.coerce.number().int().min(20, "At least 20 mm").max(300),
  heightMm: z.coerce.number().int().min(15, "At least 15 mm").max(300),
  fields: z.array(z.string().max(30)).min(1, "Choose at least one field").max(30),
  barcode: z.enum(["CODE128", "QR", "NONE"]).default("CODE128"),
  barcodeField: z.string().max(30).optional(),
  options: labelOptionsSchema.nullable().optional(),
  isDefault: z.boolean().default(false),
});

/** Patch: only what is sent changes (no defaults filled in); code and type stay. */
const labelTemplatePatchSchema = z
  .object({
    name: labelTemplateSchema.shape.name,
    widthMm: labelTemplateSchema.shape.widthMm,
    heightMm: labelTemplateSchema.shape.heightMm,
    fields: labelTemplateSchema.shape.fields,
    barcode: z.enum(["CODE128", "QR", "NONE"]),
    barcodeField: z.string().max(30),
    options: labelOptionsSchema.nullable(),
    isDefault: z.boolean(),
  })
  .partial();

export function qcMasterRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;

  // ----- Defect Master -------------------------------------------------------
  r.get("/defects", requireAnyPermission("qc.defect.view", "qc.iqc.inspect", "qc.oqc.inspect"), async (req, res) => {
    const f = query(req, z.object({ status: z.enum(["ACTIVE", "INACTIVE"]).optional(), type: z.enum(["IQC", "OQC"]).optional() }));
    const rows = await db.defectCode.findMany({
      where: { ...(f.status ? { status: f.status } : {}), ...(f.type === "IQC" ? { appliesIqc: true } : f.type === "OQC" ? { appliesOqc: true } : {}) },
      orderBy: [{ category: "asc" }, { code: "asc" }],
      include: { _count: { select: { findings: true } } },
    });
    res.json(ok(rows.map(({ _count, ...d }) => ({ ...d, findingCount: _count.findings }))));
  });
  r.post("/defects", requirePermission("qc.defect.manage"), async (req, res) => {
    const user = requireUser(req);
    const input = body(req, defectSchema);
    if (!input.appliesIqc && !input.appliesOqc && !input.appliesProduction) throw errors.validation([{ path: "appliesIqc", message: "Choose IQC, OQC or production" }]);
    const row = await db.$transaction(async (tx) => {
      if (await tx.defectCode.findUnique({ where: { code: input.code } })) throw errors.validation([{ path: "code", message: "This defect code already exists" }]);
      const d = await tx.defectCode.create({ data: { ...input, createdById: user.id, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "DEFECT_CREATED", entityType: "defect_code", entityId: d.id, recordRef: d.code, next: input });
      return d;
    });
    res.status(201).json(ok(row));
  });
  r.patch("/defects/:id", requirePermission("qc.defect.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = changes(req, defectSchema.omit({ code: true }).partial());
    const row = await db.$transaction(async (tx) => {
      const before = await tx.defectCode.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Defect");
      if ((input.appliesIqc ?? before.appliesIqc) === false && (input.appliesOqc ?? before.appliesOqc) === false && (input.appliesProduction ?? before.appliesProduction) === false) throw errors.validation([{ path: "appliesIqc", message: "Choose IQC, OQC or production" }]);
      const change = diff(before, input);
      if (!change.changed) return before;
      const d = await tx.defectCode.update({ where: { id }, data: { ...input, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "DEFECT_UPDATED", entityType: "defect_code", entityId: id, recordRef: d.code, previous: change.previous, next: change.next });
      return d;
    });
    res.json(ok(row));
  });
  r.put("/defects/:id/status", requirePermission("qc.defect.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status } = body(req, statusSchema);
    const row = await db.$transaction(async (tx) => {
      const before = await tx.defectCode.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Defect");
      if (before.status === status) return before;
      const d = await tx.defectCode.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: status === "ACTIVE" ? "DEFECT_ACTIVATED" : "DEFECT_DEACTIVATED", entityType: "defect_code", entityId: id, recordRef: d.code, previous: { status: before.status }, next: { status } });
      return d;
    });
    res.json(ok(row));
  });

  // ----- Inspection templates -----------------------------------------------
  r.get("/inspection-templates", requireAnyPermission("qc.iqc.view", "qc.oqc.view", "qc.ipqc.view", "qc.template.manage", "planning.master.manage"), async (req, res) => {
    const f = query(
      req,
      z.object({
        type: z.enum(["IQC", "OQC", "IPQC", "SETUP", "PARAMETERS"]).optional(),
        status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
        /** Fill Master Card targets from this Job Order's card (what the inspector is measuring against). */
        workOrderId: z.uuid().optional(),
      }),
    );
    const rows = await db.inspectionTemplate.findMany({
      where: { ...(f.type ? { type: f.type } : {}), ...(f.status ? { status: f.status } : {}) },
      orderBy: [{ type: "asc" }, { code: "asc" }],
      include: { partCategory: { select: { id: true, code: true, name: true } }, _count: { select: { inspections: true, processInspections: true } } },
    });
    const spec = f.workOrderId ? await jobCardSpec(db, f.workOrderId) : undefined;
    res.json(ok(rows.map(({ _count, ...t }) => ({ ...t, items: spec === undefined ? t.items : withCardTargets(t.items as unknown as TemplateItem[], spec), inspectionCount: _count.inspections + _count.processInspections }))));
  });
  r.post("/inspection-templates", requirePermission("qc.template.manage"), async (req, res) => {
    const user = requireUser(req);
    const input = body(req, inspTemplateSchema);
    needLimits(input.type, input.items);
    acceptOnlyLots(input.type, input.acceptRejectQty);
    if (input.type !== "IQC" && input.partCategoryId) throw errors.validation([{ path: "partCategoryId", message: "Only IQC templates are tied to a part category" }]);
    const row = await db.$transaction(async (tx) => {
      if (await tx.inspectionTemplate.findUnique({ where: { code: input.code } })) throw errors.validation([{ path: "code", message: "This template code already exists" }]);
      const t = await tx.inspectionTemplate.create({ data: { ...input, partCategoryId: input.partCategoryId ?? null, createdById: user.id, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "INSPECTION_TEMPLATE_CREATED", entityType: "inspection_template", entityId: t.id, recordRef: t.code, next: { ...input, items: input.items.length } });
      return t;
    });
    res.status(201).json(ok(row));
  });
  r.patch("/inspection-templates/:id", requirePermission("qc.template.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = changes(req, inspTemplateSchema.omit({ code: true, type: true }).partial());
    const row = await db.$transaction(async (tx) => {
      const before = await tx.inspectionTemplate.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Inspection template");
      needLimits(before.type, input.items);
      acceptOnlyLots(before.type, input.acceptRejectQty);
      if (before.type !== "IQC" && input.partCategoryId) throw errors.validation([{ path: "partCategoryId", message: "Only IQC templates are tied to a part category" }]);
      const change = diff({ ...before, acceptRejectQty: before.acceptRejectQty === null ? null : Number(before.acceptRejectQty) }, input);
      if (!change.changed) return before;
      const t = await tx.inspectionTemplate.update({ where: { id }, data: { ...input, updatedById: user.id } });
      await recordAudit(tx, req.ctx, {
        module: "qc", action: "INSPECTION_TEMPLATE_UPDATED", entityType: "inspection_template", entityId: id, recordRef: t.code,
        previous: change.previous, next: change.next, remarks: "Inspections already checked in keep the checks they were created with.",
      });
      return t;
    });
    res.json(ok(row));
  });
  r.put("/inspection-templates/:id/status", requirePermission("qc.template.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status } = body(req, statusSchema);
    const row = await db.$transaction(async (tx) => {
      const before = await tx.inspectionTemplate.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Inspection template");
      if (before.status === status) return before;
      const t = await tx.inspectionTemplate.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: status === "ACTIVE" ? "INSPECTION_TEMPLATE_ACTIVATED" : "INSPECTION_TEMPLATE_DEACTIVATED", entityType: "inspection_template", entityId: id, recordRef: t.code, previous: { status: before.status }, next: { status } });
      return t;
    });
    res.json(ok(row));
  });

  // ----- Label templates (shipping, machine, Job Order) ---------------------------
  r.get("/label-templates", requireAnyPermission("qc.label.view", "qc.label.template.manage", "planning.master.view", "planning.jo.view"), async (req, res) => {
    const f = query(req, z.object({ status: z.enum(["ACTIVE", "INACTIVE"]).optional(), type: z.enum(LABEL_TYPES).optional() }));
    res.json(ok(await db.labelTemplate.findMany({ where: { ...(f.status ? { status: f.status } : {}), ...(f.type ? { type: f.type } : {}) }, orderBy: [{ isDefault: "desc" }, { code: "asc" }] })));
  });
  r.post("/label-templates", requirePermission("qc.label.template.manage"), async (req, res) => {
    const user = requireUser(req);
    const input = body(req, labelTemplateSchema);
    const barcodeField = input.barcodeField ?? SCAN_FIELD[input.type] ?? "labelNo";
    const issues = labelTemplateIssues(input.type, { ...input, barcodeField });
    if (issues.length) throw errors.validation(issues);
    const row = await db.$transaction(async (tx) => {
      if (await tx.labelTemplate.findUnique({ where: { code: input.code } })) throw errors.validation([{ path: "code", message: "This template code already exists" }]);
      // The first template of a type is its default.
      const isDefault = input.isDefault || !(await tx.labelTemplate.count({ where: { type: input.type, isDefault: true } }));
      if (isDefault) await tx.labelTemplate.updateMany({ where: { type: input.type, isDefault: true }, data: { isDefault: false } });
      const data = { ...input, barcodeField, isDefault, options: (input.options ?? Prisma.DbNull) as Prisma.InputJsonValue };
      const t = await tx.labelTemplate.create({ data: { ...data, createdById: user.id, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: "LABEL_TEMPLATE_CREATED", entityType: "label_template", entityId: t.id, recordRef: t.code, next: { ...input, barcodeField, isDefault } });
      return t;
    });
    res.status(201).json(ok(row));
  });
  r.patch("/label-templates/:id", requirePermission("qc.label.template.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = changes(req, labelTemplatePatchSchema);
    const row = await db.$transaction(async (tx) => {
      const before = await tx.labelTemplate.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Label template");
      const issues = labelTemplateIssues(before.type, input);
      if (issues.length) throw errors.validation(issues);
      if (input.isDefault === false && before.isDefault) throw errors.validation([{ path: "isDefault", message: "Make another template the default instead" }]);
      const change = diff(before, input);
      if (!change.changed) return before;
      if (input.isDefault && !before.isDefault) await tx.labelTemplate.updateMany({ where: { type: before.type, isDefault: true }, data: { isDefault: false } });
      const { options, ...rest } = input;
      const t = await tx.labelTemplate.update({ where: { id }, data: { ...rest, ...(options !== undefined ? { options: (options ?? Prisma.DbNull) as Prisma.InputJsonValue } : {}), updatedById: user.id } });
      await recordAudit(tx, req.ctx, {
        module: "qc", action: "LABEL_TEMPLATE_UPDATED", entityType: "label_template", entityId: id, recordRef: t.code,
        previous: change.previous, next: change.next, remarks: before.type === "SHIPPING" ? "Labels already generated keep their printed values." : null,
      });
      return t;
    });
    res.json(ok(row));
  });
  r.put("/label-templates/:id/status", requirePermission("qc.label.template.manage"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status } = body(req, statusSchema);
    const row = await db.$transaction(async (tx) => {
      const before = await tx.labelTemplate.findUnique({ where: { id } });
      if (!before) throw errors.notFound("Label template");
      if (before.status === status) return before;
      if (status === "INACTIVE" && before.isDefault) throw errors.rule("DEFAULT_TEMPLATE", "Make another template the default before deactivating this one.");
      const t = await tx.labelTemplate.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "qc", action: status === "ACTIVE" ? "LABEL_TEMPLATE_ACTIVATED" : "LABEL_TEMPLATE_DEACTIVATED", entityType: "label_template", entityId: id, recordRef: t.code, previous: { status: before.status }, next: { status } });
      return t;
    });
    res.json(ok(row));
  });

  return r;
}
