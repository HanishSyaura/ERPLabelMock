import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { body, idParam, ok, params, query } from "../../lib/http";
import type { Tx } from "../../lib/prisma";
import { D, isQtyInput, q, ZERO } from "../../lib/qty";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { code, statusSchema, text } from "../masterdata/fields";

/** Ink formulas (mounted at /ink/formulas): shares in %, adding up to 100. A batch copies them; the scale decides. */
const share = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0 && Number(v) <= 100, "Enter 0 to 100 (max 4 decimals)");
const shape = {
  name: z.string().trim().min(1, "Enter the ink name").max(120),
  colourStandardId: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable()),
  remarks: text(500),
  lines: z.array(z.object({ materialId: z.uuid({ message: "Choose the part" }), sharePct: share })).min(1, "Add at least one component").max(30),
};

export function inkFormulaRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("planning.ink.view");
  const MANAGE = requirePermission("planning.ink.manage");
  const include = { colourStandard: { select: { id: true, code: true, name: true } }, lines: { orderBy: { lineNo: "asc" }, include: { material: { select: { id: true, code: true, description: true, uom: true } } } }, _count: { select: { batches: true } } } satisfies Prisma.InkFormulaInclude;
  type Row = Prisma.InkFormulaGetPayload<{ include: typeof include }>;
  const view = (f: Row) => ({ id: f.id, code: f.code, name: f.name, colour: f.colourStandard, remarks: f.remarks, status: f.status, batchCount: f._count.batches, lines: f.lines.map((l) => ({ material: l.material, sharePct: q(l.sharePct) })) });
  const find = async (tx: Pick<Tx, "inkFormula">, id: string) => {
    const f = await tx.inkFormula.findUnique({ where: { id }, include });
    if (!f) throw errors.notFound("Ink formula");
    return f;
  };
  const check = async (tx: Tx, input: { colourStandardId: string | null; lines: { materialId: string; sharePct: string | number }[] }) => {
    const parts = await tx.material.findMany({ where: { id: { in: input.lines.map((l) => l.materialId) }, status: "ACTIVE", partType: { not: "FINISHED_GOOD" } }, select: { id: true } });
    const issues = input.lines.flatMap((l, i) => [
      ...(parts.some((p) => p.id === l.materialId) ? [] : [{ path: `lines.${i}.materialId`, message: "Choose an active material from Product Master" }]),
      ...(input.lines.findIndex((x) => x.materialId === l.materialId) < i ? [{ path: `lines.${i}.materialId`, message: "This part is already in the formula" }] : []),
    ]);
    const total = input.lines.reduce((t, l) => t.plus(D(l.sharePct)), ZERO);
    if (!total.equals(100)) issues.push({ path: "lines", message: `The shares add up to ${q(total)}%, not 100%` });
    if (input.colourStandardId && !(await tx.colourStandard.count({ where: { id: input.colourStandardId, status: "ACTIVE" } }))) issues.push({ path: "colourStandardId", message: "Choose an active colour standard" });
    if (issues.length) throw errors.validation(issues);
    return input.lines.map((l, i) => ({ lineNo: i + 1, materialId: l.materialId, sharePct: D(l.sharePct) }));
  };
  const audited = (f: Row) => ({ name: f.name, colour: f.colourStandard?.code ?? null, lines: f.lines.map((l) => `${l.material.code} ${q(l.sharePct)}%`), remarks: f.remarks });

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({ status: z.enum(["ACTIVE", "INACTIVE"]).optional() }));
    res.json(ok((await db.inkFormula.findMany({ where: f.status ? { status: f.status } : {}, include, orderBy: { code: "asc" } })).map(view)));
  });

  /** Quantity of each component for a batch; rounding goes to the largest part so the batch is exact. */
  r.get("/:id/quantities", VIEW, async (req, res) => {
    const f = await find(db, params(req, idParam).id);
    const { qty } = query(req, z.object({ qty: z.string().trim().refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)") }));
    const amounts = f.lines.map((l) => D(qty).times(l.sharePct).div(100).toDecimalPlaces(4));
    const largest = f.lines.reduce((best, l, i) => (D(l.sharePct).greaterThan(f.lines[best]!.sharePct) ? i : best), 0);
    amounts[largest] = amounts[largest]!.plus(D(qty).minus(amounts.reduce((t, x) => t.plus(x), ZERO)));
    res.json(ok({ qty: q(D(qty)), lines: f.lines.map((l, i) => ({ material: l.material, sharePct: q(l.sharePct), qty: q(amounts[i]!) })) }));
  });

  r.post("/", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const input = body(req, z.object({ code: code(40, "formula code"), ...shape }));
    const id = await db.$transaction(async (tx) => {
      if (await tx.inkFormula.findUnique({ where: { code: input.code } })) throw errors.validation([{ path: "code", message: "This formula code already exists" }]);
      const lines = await check(tx, input);
      const f = await tx.inkFormula.create({ data: { code: input.code, name: input.name, colourStandardId: input.colourStandardId, remarks: input.remarks, createdById: user.id, updatedById: user.id, lines: { create: lines } }, include });
      await recordAudit(tx, req.ctx, { module: "planning", action: "INK_FORMULA_CREATED", entityType: "ink_formula", entityId: f.id, recordRef: f.code, next: audited(f) });
      return f.id;
    });
    res.status(201).json(ok(view(await find(db, id))));
  });
  r.put("/:id", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object(shape));
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM ink_formulas WHERE id = ${id} FOR UPDATE`;
      const before = await find(tx, id);
      const lines = await check(tx, input);
      await tx.inkFormulaLine.deleteMany({ where: { formulaId: id } });
      const f = await tx.inkFormula.update({ where: { id }, data: { name: input.name, colourStandardId: input.colourStandardId, remarks: input.remarks, updatedById: user.id, lines: { create: lines } }, include });
      await recordAudit(tx, req.ctx, { module: "planning", action: "INK_FORMULA_UPDATED", entityType: "ink_formula", entityId: id, recordRef: f.code, previous: audited(before), next: audited(f) });
    });
    res.json(ok(view(await find(db, id))));
  });
  r.put("/:id/status", MANAGE, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const { status } = body(req, statusSchema);
    await db.$transaction(async (tx) => {
      const f = await find(tx, id);
      if (f.status === status) return;
      await tx.inkFormula.update({ where: { id }, data: { status, updatedById: user.id } });
      await recordAudit(tx, req.ctx, { module: "planning", action: status === "ACTIVE" ? "INK_FORMULA_ACTIVATED" : "INK_FORMULA_DEACTIVATED", entityType: "ink_formula", entityId: id, recordRef: f.code, previous: { status: f.status }, next: { status } });
    });
    res.json(ok(view(await find(db, id))));
  });
  return r;
}
