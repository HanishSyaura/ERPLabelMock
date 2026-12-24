import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { nextNumber } from "../../lib/numbering";
import type { Tx } from "../../lib/prisma";
import { D, isQtyInput, q, ZERO } from "../../lib/qty";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { text } from "../masterdata/fields";
import { checkLocationRef } from "../masterdata/references.routes";
import { idempotent, idempotentIf, optionalTxnId, SHOPFLOOR_TX, type Actor } from "./session.service";
import { BOM_CODE, partCodeOf } from "../bom/art-no";

/**
 * Roll tracking (mounted at /rolls): which roll came from which, and where it
 * is. Rolls only name output that was already recorded: production quantities
 * never change here.
 * - Registered rolls of a step never hold more than its good output.
 * - Split: the parts are at most the roll; what is missing needs a note.
 * - Merge: rolls of the same Job Order and process.
 * - Only an OPEN roll can be moved on; a held one is released first.
 */
const positive = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)");
const txnId = z.string().trim().min(8, "Missing transaction id").max(64);
const include = { workOrder: { select: { id: true, woNo: true, pjo: { select: { bom: { select: BOM_CODE }, artworkRevision: { select: { labelDescription: true } } } } } }, woProcess: { select: { seq: true, process: { select: { name: true } } } } } satisfies Prisma.ProductionRollInclude;
type Row = Prisma.ProductionRollGetPayload<{ include: typeof include }>;
const view = (x: Row) => ({
  id: x.id,
  rollNo: x.rollNo,
  workOrder: { id: x.workOrder.id, woNo: x.workOrder.woNo },
  fatherCode: partCodeOf(x.workOrder.pjo.bom),
  labelDescription: x.workOrder.pjo.artworkRevision.labelDescription,
  process: x.woProcess.process.name,
  qty: q(x.qty),
  uom: x.uom,
  location: x.location,
  status: x.status,
  /** Held by a failed OQC lot: released by the QC decision only. */
  qcHold: x.heldByInspectionId !== null,
  remarks: x.remarks,
  createdAt: x.createdAt,
});

async function lockRolls(tx: Tx, ids: string[]) {
  for (const id of [...ids].sort()) await tx.$queryRaw`SELECT id FROM production_rolls WHERE id = ${id} FOR UPDATE`;
  const rows = await tx.productionRoll.findMany({ where: { id: { in: ids } }, include });
  if (rows.length !== ids.length) throw errors.notFound("Roll");
  return rows;
}
const mustBeOpen = (x: { rollNo: string; status: string }) => {
  if (x.status !== "OPEN") throw errors.rule("ROLL_NOT_OPEN", x.status === "HOLD" ? `${x.rollNo} is on hold. Release it first.` : `${x.rollNo} is already ${x.status.toLowerCase()}.`);
};

export function rollRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("shopfloor.roll.view");
  const MANAGE = requirePermission("shopfloor.roll.manage");
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });
  const audit = (tx: Tx, a: Actor, x: { id: string; rollNo: string }, action: string, next: unknown, remarks: string | null = null) => recordAudit(tx, a.ctx, { module: "shopfloor", action, entityType: "production_roll", entityId: x.id, recordRef: x.rollNo, next, remarks });
  const create = async (tx: Tx, a: Actor, from: { workOrderId: string; woProcessId: string; uom: string }, roll: { qty: string; location: string | null; remarks: string | null }, note: string | null, parentIds: string[] = []) => {
    const now = deps.now();
    const rollNo = await nextNumber(tx, "ROL", now);
    return tx.productionRoll.create({
      data: { rollNo, workOrderId: from.workOrderId, woProcessId: from.woProcessId, uom: from.uom, qty: roll.qty, location: roll.location, remarks: roll.remarks, createdAt: now, createdById: a.user.id, events: { create: { type: "CREATED", location: roll.location, note, createdAt: now, createdById: a.user.id } }, parents: { create: parentIds.map((parentId) => ({ parentId })) } },
    });
  };
  const change = (tx: Tx, a: Actor, id: string, data: Prisma.ProductionRollUncheckedUpdateInput, event: { type: "MOVED" | "HELD" | "RELEASED" | "SPLIT" | "MERGED" | "USED"; location?: string | null; note?: string | null }) =>
    tx.productionRoll.update({ where: { id }, data: { ...data, events: { create: { ...event, createdAt: deps.now(), createdById: a.user.id } } } });

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), status: z.enum(["OPEN", "HOLD", "SPLIT", "MERGED", "USED"]).optional(), workOrderId: z.uuid().optional() }));
    const where: Prisma.ProductionRollWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.workOrderId ? { workOrderId: f.workOrderId } : {}),
      ...(f.q ? { OR: [{ rollNo: { contains: f.q } }, { location: { contains: f.q } }, { workOrder: { woNo: { contains: f.q } } }] } : {}),
    };
    const [total, rows] = await Promise.all([db.productionRoll.count({ where }), db.productionRoll.findMany({ where, include, orderBy: { rollNo: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    res.json(ok(rows.map(view), pageMeta(f.page, f.pageSize, total)));
  });

  /** Steps of a Job Order with the good output not on a roll yet. */
  r.get("/job/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const w = await db.workOrder.findUnique({ where: { id }, include: { processes: { orderBy: { seq: "asc" }, include: { process: { select: { name: true } }, rolls: { where: { parents: { none: {} } }, select: { qty: true } } } } } });
    if (!w) throw errors.notFound("Job Order");
    res.json(ok({ id: w.id, woNo: w.woNo, uom: w.uom, steps: w.processes.map((p) => ({ id: p.id, seq: p.seq, process: p.process.name, good: q(p.goodQty), unassigned: q(D(p.goodQty).minus(p.rolls.reduce((t, x) => t.plus(x.qty), ZERO))) })) }));
  });

  r.get("/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const rel = { select: { id: true, rollNo: true, qty: true, uom: true, status: true } } as const;
    const x = await db.productionRoll.findUnique({ where: { id }, include: { ...include, events: { orderBy: { id: "desc" } }, parents: { include: { parent: rel } }, children: { include: { child: rel } } } });
    if (!x) throw errors.notFound("Roll");
    const names = await userNames(db, x.events.map((e) => e.createdById));
    const link = (y: { id: string; rollNo: string; qty: Prisma.Decimal; uom: string; status: string }) => ({ ...y, qty: q(y.qty) });
    res.json(ok({ ...view(x), parents: x.parents.map((l) => link(l.parent)), children: x.children.map((l) => link(l.child)), events: x.events.map((e) => ({ id: e.id.toString(), type: e.type, location: e.location, note: e.note, createdAt: e.createdAt, createdBy: names.get(e.createdById) ?? null })) }));
  });

  r.post("/", MANAGE, async (req, res) => {
    const a = actor(req);
    const input = body(req, z.object({ woProcessId: z.uuid({ message: "Choose the process" }), qty: positive, count: z.number({ message: "Enter the number of rolls" }).int().min(1, "At least 1 roll").max(50, "At most 50 rolls at once").default(1), location: text(60), remarks: text(500), clientTxnId: txnId }));
    input.location = (await checkLocationRef(db, input.location)) ?? null;
    const result = await idempotent(db, a, input.clientTxnId, "ROLLS_CREATED", async (tx) => {
      await tx.$queryRaw`SELECT id FROM work_order_processes WHERE id = ${input.woProcessId} FOR UPDATE`;
      const step = await tx.workOrderProcess.findUnique({ where: { id: input.woProcessId }, include: { workOrder: true, process: { select: { name: true } }, rolls: { where: { parents: { none: {} } }, select: { qty: true } } } });
      if (!step) throw errors.validation([{ path: "woProcessId", message: "Choose the process" }]);
      const left = D(step.goodQty).minus(step.rolls.reduce((t, x) => t.plus(x.qty), ZERO));
      if (D(input.qty).times(input.count).greaterThan(left)) throw errors.validation([{ path: "qty", message: `Only ${q(left)} ${step.workOrder.uom} good output of ${step.process.name} is not on a roll yet` }]);
      const rolls = [];
      for (let i = 0; i < input.count; i++) rolls.push(await create(tx, a, { workOrderId: step.workOrderId, woProcessId: step.id, uom: step.workOrder.uom }, { qty: q(D(input.qty)), location: input.location, remarks: input.remarks }, null));
      for (const x of rolls) await audit(tx, a, x, "ROLL_CREATED", { woNo: step.workOrder.woNo, process: step.process.name, qty: q(x.qty), location: input.location });
      return { rolls: rolls.map((x) => ({ id: x.id, rollNo: x.rollNo })) };
    });
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  r.post("/:id/split", MANAGE, async (req, res) => {
    const a = actor(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object({ parts: z.array(z.object({ qty: positive, location: text(60) })).min(2, "A split needs at least 2 rolls").max(50), note: text(500), clientTxnId: txnId }));
    for (const [i, p] of input.parts.entries()) p.location = (await checkLocationRef(db, p.location, `parts.${i}.location`)) ?? null;
    const result = await idempotent(db, a, input.clientTxnId, "ROLL_SPLIT", async (tx) => {
      const [x] = await lockRolls(tx, [id]);
      mustBeOpen(x!);
      const total = input.parts.reduce((t, p) => t.plus(D(p.qty)), ZERO);
      if (total.greaterThan(x!.qty)) throw errors.validation([{ path: "parts", message: `The parts add up to ${q(total)}, more than the ${q(x!.qty)} ${x!.uom} on ${x!.rollNo}` }]);
      const missing = D(x!.qty).minus(total);
      if (!missing.isZero() && !input.note) throw errors.validation([{ path: "note", message: `${q(missing)} ${x!.uom} is missing from the parts. Say why` }]);
      await change(tx, a, id, { status: "SPLIT" }, { type: "SPLIT", note: input.note });
      const rolls = [];
      for (const p of input.parts) rolls.push(await create(tx, a, x!, { qty: q(D(p.qty)), location: p.location ?? x!.location, remarks: null }, `From ${x!.rollNo}`, [id]));
      await audit(tx, a, x!, "ROLL_SPLIT", { into: rolls.map((y) => ({ rollNo: y.rollNo, qty: q(y.qty) })), missing: q(missing) }, input.note);
      return { rolls: rolls.map((y) => ({ id: y.id, rollNo: y.rollNo })) };
    });
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  r.post("/merge", MANAGE, async (req, res) => {
    const a = actor(req);
    const input = body(req, z.object({ rollIds: z.array(z.uuid()).min(2, "Choose at least 2 rolls").max(50), location: text(60), note: text(500), clientTxnId: txnId }));
    input.location = (await checkLocationRef(db, input.location)) ?? null;
    const ids = [...new Set(input.rollIds)];
    if (ids.length < 2) throw errors.validation([{ path: "rollIds", message: "Choose at least 2 rolls" }]);
    const result = await idempotent(db, a, input.clientTxnId, "ROLL_MERGE", async (tx) => {
      const rows = await lockRolls(tx, ids);
      rows.forEach(mustBeOpen);
      const first = rows[0]!;
      if (rows.some((x) => x.woProcessId !== first.woProcessId)) throw errors.validation([{ path: "rollIds", message: "Only rolls of the same Job Order and process can be joined" }]);
      const qty = rows.reduce((t, x) => t.plus(x.qty), ZERO);
      const made = await create(tx, a, first, { qty: q(qty), location: input.location ?? first.location, remarks: null }, `From ${rows.map((x) => x.rollNo).join(", ")}`.slice(0, 500), ids);
      for (const x of rows) await change(tx, a, x.id, { status: "MERGED" }, { type: "MERGED", note: `Into ${made.rollNo}` });
      await audit(tx, a, made, "ROLLS_MERGED", { from: rows.map((x) => x.rollNo), qty: q(qty) }, input.note);
      return { rolls: [{ id: made.id, rollNo: made.rollNo }] };
    });
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  r.post("/:id/action", MANAGE, async (req, res) => {
    const a = actor(req);
    const { id } = params(req, idParam);
    const input = body(req, z.object({ action: z.enum(["MOVE", "HOLD", "RELEASE", "USE"]), location: text(60), note: text(500), clientTxnId: optionalTxnId }));
    if (input.action === "MOVE") input.location = (await checkLocationRef(db, input.location)) ?? null;
    await idempotentIf(db, a, input.clientTxnId, "ROLL_ACTION", async (tx) => {
      const [x] = await lockRolls(tx, [id]);
      if (input.action === "RELEASE") {
        if (x!.status !== "HOLD") throw errors.rule("ROLL_NOT_HELD", `${x!.rollNo} is not on hold.`);
        // Held by a failed OQC lot: only the QC decision releases it (qc/hold-propagation.ts).
        if (x!.heldByInspectionId) {
          const i = await tx.qcInspection.findUnique({ where: { id: x!.heldByInspectionId }, select: { inspNo: true } });
          throw errors.rule("ROLL_QC_HOLD", `${x!.rollNo} is held by ${i?.inspNo ?? "an OQC inspection"}. It is released when QC accepts the lot or its reinspection passes.`);
        }
        await change(tx, a, id, { status: "OPEN" }, { type: "RELEASED", note: input.note });
      } else if (input.action === "MOVE") {
        // A held roll may be moved, e.g. to the quarantine rack.
        if (x!.status !== "HOLD") mustBeOpen(x!);
        if (!input.location) throw errors.validation([{ path: "location", message: "Enter the new location" }]);
        await change(tx, a, id, { location: input.location }, { type: "MOVED", location: input.location, note: input.note });
      } else {
        mustBeOpen(x!);
        if (input.action === "HOLD" && !input.note) throw errors.validation([{ path: "note", message: "Give the reason" }]);
        await change(tx, a, id, { status: input.action === "HOLD" ? "HOLD" : "USED" }, { type: input.action === "HOLD" ? "HELD" : "USED", note: input.note });
      }
      await audit(tx, a, x!, `ROLL_${input.action}`, { location: input.location ?? x!.location }, input.note);
      return { id };
    });
    res.json(ok({ id }));
  });
  return r;
}
