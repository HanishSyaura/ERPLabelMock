import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { DAY_KEY, dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { nextNumber } from "../../lib/numbering";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { D, isQtyInput, q, ZERO } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { text } from "../masterdata/fields";
import { checkLocationRef, checkUoms } from "../masterdata/references.routes";
import { uomCode } from "../bom/uom";
import { judgeReadings } from "../qc/process-inspection.service";
import { readingInclude, readingSchema, readingView } from "../qc/process-inspection.routes";
import { idempotent, type Actor } from "../shopfloor/session.service";

/**
 * Ink batches (mounted at /ink): what was mixed (parts and lots), its colour
 * readings, and how much went to which Job Order. Balance = mixed - issued +
 * returned - scrapped. Issue is refused when the batch is expired or its latest
 * colour reading is above the tolerance; a batch without a reading only warns.
 * The MRS is not touched: ink parts are still issued there.
 */
const positive = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)");
const txnId = z.string().trim().min(8, "Missing transaction id").max(64);
const batchSchema = z.object({
  name: z.string().trim().min(1, "Enter the ink name").max(120),
  colourStandardId: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable()),
  uom: uomCode,
  components: z.array(z.object({ materialId: z.uuid({ message: "Choose the part" }), lotRef: text(80), qty: positive })).min(1, "Add at least one component").max(30),
  expiryDate: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.string().regex(DAY_KEY, "Enter a date").nullable()),
  location: text(60),
  /** Formula it was started from; the weighed components are what counts. */
  formulaId: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable()),
  remarks: text(500),
  clientTxnId: txnId,
});

/** Ink still out on a Job Order from one batch. */
async function outOn(db: DbOrTx, batchId: string, workOrderId: string) {
  const sums = await db.inkBatchTransaction.groupBy({ by: ["type"], where: { batchId, workOrderId }, _sum: { qty: true } });
  const of = (t: string) => D(sums.find((s) => s.type === t)?._sum.qty);
  return of("ISSUE").minus(of("RETURN"));
}

export function inkRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("planning.ink.view");
  const MANAGE = requirePermission("planning.ink.manage");
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });
  const include = { formula: { select: { id: true, code: true, name: true } }, colourRevision: { select: { revisionNo: true, standard: { select: { id: true, code: true, name: true } } } }, readings: { include: readingInclude, orderBy: { id: "desc" } } } satisfies Prisma.InkBatchInclude;
  type Row = Prisma.InkBatchGetPayload<{ include: typeof include }>;
  const view = (b: Row, names: Map<string, string>) => ({
    id: b.id,
    batchNo: b.batchNo,
    name: b.name,
    colour: b.colourRevision ? { ...b.colourRevision.standard, revisionNo: b.colourRevision.revisionNo } : null,
    uom: b.uom,
    mixedQty: q(b.mixedQty),
    balanceQty: q(b.balanceQty),
    mixedAt: b.mixedAt,
    mixedBy: names.get(b.mixedById) ?? null,
    expiryDate: b.expiryDate ? dateColumnKey(b.expiryDate) : null,
    expired: !!b.expiryDate && dateColumnKey(b.expiryDate) < dayKey(deps.now()),
    location: b.location,
    remarks: b.remarks,
    formula: b.formula,
    lastReading: b.readings[0] ? readingView(b.readings[0]) : null,
  });
  const lock = async (tx: Tx, id: string) => {
    await tx.$queryRaw`SELECT id FROM ink_batches WHERE id = ${id} FOR UPDATE`;
    const b = await tx.inkBatch.findUnique({ where: { id }, include });
    if (!b) throw errors.notFound("Ink batch");
    return b;
  };

  r.get("/batches", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), left: z.enum(["1"]).optional() }));
    const where: Prisma.InkBatchWhereInput = {
      ...(f.left ? { balanceQty: { gt: 0 } } : {}),
      ...(f.q ? { OR: [{ batchNo: { contains: f.q } }, { name: { contains: f.q } }, { location: { contains: f.q } }, { colourRevision: { standard: { code: { contains: f.q } } } }, { components: { some: { lotRef: { contains: f.q } } } }] } : {}),
    };
    const [total, rows] = await Promise.all([db.inkBatch.count({ where }), db.inkBatch.findMany({ where, include, orderBy: [{ mixedAt: "desc" }, { batchNo: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    const names = await userNames(db, rows.map((b) => b.mixedById));
    res.json(ok(rows.map((b) => view(b, names)), pageMeta(f.page, f.pageSize, total)));
  });

  r.get("/batches/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const b = await db.inkBatch.findUnique({ where: { id }, include: { ...include, components: { orderBy: { lineNo: "asc" } }, transactions: { orderBy: { id: "desc" }, include: { workOrder: { select: { id: true, woNo: true } } } } } });
    if (!b) throw errors.notFound("Ink batch");
    const names = await userNames(db, [b.mixedById, ...b.transactions.map((t) => t.createdById)]);
    res.json(
      ok({
        ...view(b, names),
        components: b.components.map((c) => ({ lineNo: c.lineNo, materialId: c.materialId, code: c.materialCode, description: c.materialDescription, lotRef: c.lotRef, qty: q(c.qty), sharePct: q(D(c.qty).div(b.mixedQty).times(100).toDecimalPlaces(2)) })),
        readings: b.readings.map(readingView),
        transactions: b.transactions.map((t) => ({ id: t.id.toString(), type: t.type, qty: q(t.qty), workOrder: t.workOrder, remarks: t.remarks, createdAt: t.createdAt, createdBy: names.get(t.createdById) ?? null })),
      }),
    );
  });

  r.post("/batches", MANAGE, async (req, res) => {
    const a = actor(req);
    const { clientTxnId, components, expiryDate, colourStandardId, ...input } = body(req, batchSchema);
    const now = deps.now();
    if (expiryDate && expiryDate < dayKey(now)) throw errors.validation([{ path: "expiryDate", message: "The expiry date is in the past" }]);
    await checkUoms(db, [{ path: "uom", uom: input.uom }]);
    input.location = (await checkLocationRef(db, input.location)) ?? null;
    const result = await idempotent(db, a, clientTxnId, "INK_BATCH", async (tx) => {
      const parts = await tx.material.findMany({ where: { id: { in: components.map((c) => c.materialId) }, status: "ACTIVE", partType: { not: "FINISHED_GOOD" } } });
      const standard = colourStandardId ? await tx.colourStandard.findUnique({ where: { id: colourStandardId }, include: { revisions: { orderBy: { revisionNo: "desc" }, take: 1 } } }) : null;
      if (colourStandardId && (!standard || standard.status !== "ACTIVE")) throw errors.validation([{ path: "colourStandardId", message: "Choose an active colour standard" }]);
      if (input.formulaId && !(await tx.inkFormula.count({ where: { id: input.formulaId, status: "ACTIVE" } }))) throw errors.validation([{ path: "formulaId", message: "Choose an active formula" }]);
      const lines = components.map((c, i) => {
        const part = parts.find((p) => p.id === c.materialId);
        if (!part) throw errors.validation([{ path: `components.${i}.materialId`, message: "Choose an active material from Product Master" }]);
        return { lineNo: i + 1, materialId: part.id, materialCode: part.code, materialDescription: part.description, lotRef: c.lotRef, qty: D(c.qty) };
      });
      const mixedQty = lines.reduce((t, l) => t.plus(l.qty), ZERO);
      const batchNo = await nextNumber(tx, "INK", now);
      const b = await tx.inkBatch.create({ data: { ...input, batchNo, colourRevisionId: standard?.revisions[0]?.id ?? null, mixedQty, balanceQty: mixedQty, mixedAt: now, mixedById: a.user.id, expiryDate: expiryDate ? dateColumn(expiryDate) : null, components: { create: lines } } });
      await recordAudit(tx, a.ctx, { module: "planning", action: "INK_BATCH_MIXED", entityType: "ink_batch", entityId: b.id, recordRef: batchNo, next: { name: input.name, colour: standard?.code ?? null, mixedQty: q(mixedQty), uom: input.uom, components: lines.map((l) => ({ part: l.materialCode, lot: l.lotRef, qty: q(l.qty) })) } });
      return { id: b.id, batchNo };
    });
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  r.post("/batches/:id/readings", MANAGE, async (req, res) => {
    const a = actor(req);
    const { id } = params(req, idParam);
    const reading = body(req, readingSchema.omit({ standardId: true }));
    const result = await db.$transaction(async (tx) => {
      const b = await lock(tx, id);
      if (!b.colourRevision) throw errors.rule("NO_COLOUR_STANDARD", "This batch has no colour standard to compare with.");
      // The batch is judged on the target it was mixed to, not a later revision.
      const [judged] = await judgeReadings(tx, [{ ...reading, standardId: b.colourRevision.standard.id }], "readings", new Map([[b.colourRevision.standard.id, b.colourRevisionId!]]));
      await tx.colourReading.create({ data: { ...judged!.data, inkBatchId: id, readAt: deps.now(), readById: a.user.id } });
      await recordAudit(tx, a.ctx, { module: "planning", action: "INK_BATCH_READ", entityType: "ink_batch", entityId: id, recordRef: b.batchNo, next: { colour: judged!.code, deltaE: judged!.data.deltaE, pass: judged!.data.pass } });
      return { deltaE: judged!.data.deltaE, pass: judged!.data.pass };
    });
    res.status(201).json(ok(result));
  });

  r.post("/batches/:id/transactions", MANAGE, async (req, res) => {
    const a = actor(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object({ type: z.enum(["ISSUE", "RETURN", "SCRAP"]), qty: positive, workOrderId: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable()), remarks: text(500), clientTxnId: txnId }));
    const result = await idempotent(db, a, input.clientTxnId, "INK_TRANSACTION", async (tx) => {
      const b = await lock(tx, id);
      const qty = D(input.qty);
      if (input.type === "SCRAP" ? !input.remarks : !input.workOrderId) throw errors.validation([input.type === "SCRAP" ? { path: "remarks", message: "Say why the ink is scrapped" } : { path: "workOrderId", message: "Choose the Job Order" }]);
      const wo = input.type !== "SCRAP" ? await tx.workOrder.findUnique({ where: { id: input.workOrderId! } }) : null;
      if (input.type !== "SCRAP" && !wo) throw errors.validation([{ path: "workOrderId", message: "Choose the Job Order" }]);
      if (input.type === "ISSUE") {
        if (!["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED"].includes(wo!.status)) throw errors.rule("WO_NOT_OPEN", `${wo!.woNo} is ${wo!.status.toLowerCase().replace(/_/g, " ")}; ink can't be issued to it.`);
        if (b.expiryDate && dateColumnKey(b.expiryDate) < dayKey(deps.now())) throw errors.rule("INK_EXPIRED", `${b.batchNo} expired on ${dateColumnKey(b.expiryDate)}.`);
        if (b.readings[0]?.pass === false) throw errors.rule("INK_OFF_COLOUR", `The latest reading of ${b.batchNo} is ΔE ${q(b.readings[0].deltaE)}, above the tolerance. Correct the ink and read it again.`);
      }
      if (input.type === "RETURN") {
        const out = await outOn(tx, id, wo!.id);
        if (qty.greaterThan(out)) throw errors.validation([{ path: "qty", message: `Only ${q(out)} ${b.uom} of this batch is out on ${wo!.woNo}` }]);
      } else if (qty.greaterThan(b.balanceQty)) throw errors.validation([{ path: "qty", message: `Only ${q(b.balanceQty)} ${b.uom} is left` }]);
      const balance = input.type === "RETURN" ? D(b.balanceQty).plus(qty) : D(b.balanceQty).minus(qty);
      await tx.inkBatchTransaction.create({ data: { batchId: id, type: input.type, qty, workOrderId: wo?.id ?? null, remarks: input.remarks, createdAt: deps.now(), createdById: a.user.id } });
      await tx.inkBatch.update({ where: { id }, data: { balanceQty: balance } });
      await recordAudit(tx, a.ctx, { module: "planning", action: `INK_${input.type}`, entityType: "ink_batch", entityId: id, recordRef: wo ? `${b.batchNo} · ${wo.woNo}` : b.batchNo, previous: { balance: q(b.balanceQty) }, next: { qty: q(qty), balance: q(balance) }, remarks: input.remarks });
      return { balanceQty: q(balance) };
    });
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });
  return r;
}
