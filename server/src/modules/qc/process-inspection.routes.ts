import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { userNames } from "../../lib/users";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { labShape } from "../masterdata/colour-standards.routes";
import type { CardSpec } from "../bom/product.service";
import { dec, text } from "../masterdata/fields";
import type { Actor } from "../planning/orders.service";
import { idempotent } from "../shopfloor/session.service";
import { answersSchema } from "./checks";
import { firstArticleState, recordProcessInspection } from "./process-inspection.service";

export const readingSchema = z.object({ standardId: z.uuid({ message: "Choose the colour standard" }), ...labShape });

export const readingInclude = { standardRevision: { select: { revisionNo: true, standard: { select: { id: true, code: true, name: true } } } } } as const;
type Reading = Prisma.ColourReadingGetPayload<{ include: typeof readingInclude }>;
export const readingView = (r: Reading) => ({
  id: r.id.toString(),
  colour: r.standardRevision.standard,
  revisionNo: r.standardRevision.revisionNo,
  labL: dec(r.labL),
  labA: dec(r.labA),
  labB: dec(r.labB),
  deltaE: dec(r.deltaE),
  tolerance: dec(r.tolerance),
  pass: r.pass,
  readAt: r.readAt,
});

/** First article and in-process inspections (mounted at /qc/process-inspections). */
export function processInspectionRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("qc.ipqc.view");
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });
  const include = { workOrder: { select: { id: true, woNo: true } }, woProcess: { select: { process: { select: { name: true } } } }, machine: { select: { code: true, name: true } }, template: { select: { code: true, name: true } }, readings: { include: readingInclude, orderBy: { id: "asc" } } } as const;
  type Row = Prisma.ProcessInspectionGetPayload<{ include: typeof include }>;
  const view = (x: Row, by: string | null) => ({
    id: x.id,
    inspNo: x.inspNo,
    kind: x.kind,
    result: x.result,
    workOrder: x.workOrder,
    process: x.woProcess.process.name,
    machine: x.machine,
    template: x.template,
    checks: x.checks,
    readings: x.readings.map(readingView),
    remarks: x.remarks,
    inspectedAt: x.inspectedAt,
    inspectedBy: by,
  });

  r.get("/", VIEW, async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), q: z.string().trim().max(60).optional(), kind: z.enum(["FIRST_ARTICLE", "IN_PROCESS"]).optional(), result: z.enum(["PASS", "FAIL"]).optional() }));
    const where: Prisma.ProcessInspectionWhereInput = {
      ...(f.kind ? { kind: f.kind } : {}),
      ...(f.result ? { result: f.result } : {}),
      ...(f.q ? { OR: [{ inspNo: { contains: f.q } }, { workOrder: { woNo: { contains: f.q } } }, { machine: { code: { contains: f.q } } }] } : {}),
    };
    const [total, rows] = await Promise.all([db.processInspection.count({ where }), db.processInspection.findMany({ where, include, orderBy: [{ inspectedAt: "desc" }, { inspNo: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize })]);
    const names = await userNames(db, rows.map((x) => x.inspectedById));
    res.json(ok(rows.map((x) => view(x, names.get(x.inspectedById) ?? null)), pageMeta(f.page, f.pageSize, total)));
  });

  /** Jobs running now, with whether their first article is still missing. */
  r.get("/running", VIEW, async (_req, res) => {
    const sessions = await db.productionSession.findMany({ where: { status: "RUNNING" }, orderBy: { checkInAt: "asc" }, include: { machine: { select: { id: true, code: true, name: true } }, workOrder: { select: { id: true, woNo: true, pjo: { select: { masterCardRevision: { select: { spec: true } } } } } }, woProcess: { select: { id: true, processId: true, process: { select: { name: true } } } } } });
    const colours = (s: (typeof sessions)[number]) => ((s.workOrder.pjo.masterCardRevision?.spec as CardSpec | null)?.colourSpec ?? []).flatMap((c) => (c.standardId ? [c.standardId] : []));
    const standards = new Map((await db.colourStandard.findMany({ where: { id: { in: sessions.flatMap(colours) }, status: "ACTIVE" }, select: { id: true, code: true, name: true } })).map((c) => [c.id, c]));
    res.json(
      ok(
        await Promise.all(
          sessions.map(async (s) => ({ sessionId: s.id, sessionNo: s.sessionNo, machine: s.machine, workOrder: { id: s.workOrder.id, woNo: s.workOrder.woNo }, colours: [...new Set(colours(s))].flatMap((id) => standards.get(id) ?? []), process: s.woProcess.process.name, checkInAt: s.checkInAt, firstArticle: await firstArticleState(db, s.woProcess, s.machineId) })),
        ),
      ),
    );
  });

  r.get("/:id", VIEW, async (req, res) => {
    const { id } = params(req, idParam);
    const x = await db.processInspection.findUnique({ where: { id }, include });
    if (!x) throw errors.notFound("Inspection");
    res.json(ok(view(x, (await userNames(db, [x.inspectedById])).get(x.inspectedById) ?? null)));
  });

  r.post("/", requirePermission("qc.ipqc.inspect"), async (req, res) => {
    const input = body(
      req,
      z.object({
        kind: z.enum(["FIRST_ARTICLE", "IN_PROCESS"]),
        sessionId: z.uuid({ message: "Choose the running job" }),
        templateId: z.uuid().nullable().optional(),
        results: answersSchema,
        readings: z.array(readingSchema).max(20).default([]),
        remarks: text(500),
        clientTxnId: z.string().trim().min(8, "Missing transaction id").max(64),
      }),
    );
    const result = await idempotent(db, actor(req), input.clientTxnId, "PROCESS_INSPECTION", (tx) => recordProcessInspection(tx, actor(req), input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });
  return r;
}
