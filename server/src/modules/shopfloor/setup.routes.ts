import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { body, idParam, ok, params } from "../../lib/http";
import type { DbOrTx } from "../../lib/prisma";
import { userNames } from "../../lib/users";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { text } from "../masterdata/fields";
import { answerChecks, answersSchema, jobCardSpec, withCardTargets, type AnsweredCheck } from "../qc/checks";
import type { TemplateItem } from "../qc/masters.routes";
import { idempotent, loadRunningSession, type Actor } from "./session.service";

/**
 * Set-up sheets and process parameters (mounted at /shopfloor): checks and
 * machine settings an operator records while setting up (SETUP template of the
 * process) and the parameters recorded while it runs (PARAMETERS template,
 * 2026-12-17: as often as needed). Append-only and never blocking; a reading
 * outside its limits is a notification for the supervisor while the session
 * runs. The same label on the same machine shows the values of last time.
 */
type Kind = "SETUP" | "PARAMETERS";
const KIND: Record<Kind, { path: string; action: string; missing: string; relation: "setupTemplate" | "parameterTemplate" }> = {
  SETUP: { path: "setup", action: "SETUP_RECORDED", missing: "has no set-up sheet", relation: "setupTemplate" },
  PARAMETERS: { path: "parameters", action: "PARAMETERS_RECORDED", missing: "has no process parameters", relation: "parameterTemplate" },
};
const include = { machine: { select: { code: true } }, woProcess: { select: { process: { select: { name: true } } } }, workOrder: { select: { id: true, woNo: true } }, template: { select: { name: true } } } satisfies Prisma.SetupRecordInclude;
type Row = Prisma.SetupRecordGetPayload<{ include: typeof include }>;
const view = (x: Row, names: Map<string, string>) => ({
  id: x.id.toString(),
  kind: x.kind,
  machine: x.machine.code,
  process: x.woProcess.process.name,
  workOrder: x.workOrder,
  template: x.template.name,
  checks: x.checks as unknown as AnsweredCheck[],
  ok: x.ok,
  remarks: x.remarks,
  recordedAt: x.recordedAt,
  recordedBy: names.get(x.recordedById) ?? null,
});

/** The set-up sheet of a running step: null when its process has none. */
export async function setupState(db: DbOrTx, session: { id: string; woProcessId: string }) {
  const step = await db.workOrderProcess.findUniqueOrThrow({ where: { id: session.woProcessId }, select: { process: { select: { setupTemplate: { select: { name: true, status: true } } } } } });
  const t = step.process.setupTemplate;
  if (!t || t.status !== "ACTIVE") return null;
  return { template: t.name, recorded: (await db.setupRecord.count({ where: { sessionId: session.id, kind: "SETUP" } })) > 0 };
}

/** Process parameters of a running step: null when its process has none; `ok` = the latest record is within limits. */
export async function parametersState(db: DbOrTx, session: { id: string; woProcessId: string }) {
  const step = await db.workOrderProcess.findUniqueOrThrow({ where: { id: session.woProcessId }, select: { process: { select: { parameterTemplate: { select: { name: true, status: true } } } } } });
  const t = step.process.parameterTemplate;
  if (!t || t.status !== "ACTIVE") return null;
  const last = await db.setupRecord.findFirst({ where: { sessionId: session.id, kind: "PARAMETERS" }, orderBy: { id: "desc" }, select: { recordedAt: true, ok: true } });
  return { template: t.name, lastAt: last?.recordedAt ?? null, ok: last?.ok ?? null };
}

/** Running sessions whose latest parameter record is outside its limits (notification). */
export async function parametersOutside(db: DbOrTx) {
  const rows = await db.setupRecord.findMany({ where: { kind: "PARAMETERS", session: { status: "RUNNING" } }, orderBy: { id: "desc" }, take: 200, include });
  const latest = new Map<string, Row>();
  for (const r of rows) if (!latest.has(r.sessionId)) latest.set(r.sessionId, r);
  return [...latest.values()].filter((r) => !r.ok).map((r) => ({ id: r.id.toString(), sessionId: r.sessionId, machine: r.machine.code, process: r.woProcess.process.name, workOrder: r.workOrder, recordedAt: r.recordedAt, outside: (r.checks as unknown as AnsweredCheck[]).filter((c) => c.pass === false).map((c) => c.label) }));
}

export function setupRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });

  for (const kind of ["SETUP", "PARAMETERS"] as const) {
    const k = KIND[kind];
    r.get(`/sessions/:id/${k.path}`, requireAnyPermission("shopfloor.handheld", "shopfloor.output.view"), async (req, res) => {
      const { id } = params(req, idParam);
      const s = await db.productionSession.findUnique({ where: { id }, include: { workOrder: { select: { pjo: { select: { bomId: true } } } }, woProcess: { select: { processId: true, process: { select: { setupTemplate: true, parameterTemplate: true } } } } } });
      if (!s) throw errors.notFound("Production session");
      const t = s.woProcess.process[k.relation];
      const [last, before] = await Promise.all([
        db.setupRecord.findFirst({ where: { sessionId: id, kind }, orderBy: { id: "desc" }, include }),
        db.setupRecord.findFirst({ where: { kind, sessionId: { not: id }, machineId: s.machineId, ok: true, woProcess: { processId: s.woProcess.processId }, workOrder: { pjo: { bomId: s.workOrder.pjo.bomId } } }, orderBy: { id: "desc" }, include }),
      ]);
      const names = await userNames(db, [last?.recordedById, before?.recordedById]);
      res.json(ok({ kind, template: t && t.status === "ACTIVE" ? { id: t.id, name: t.name, items: withCardTargets(t.items as unknown as TemplateItem[], await jobCardSpec(db, s.workOrderId)) } : null, last: last ? view(last, names) : null, before: before ? view(before, names) : null }));
    });

    r.post(`/sessions/:id/${k.path}`, requirePermission("shopfloor.output.record"), async (req, res) => {
      const a = actor(req);
      const { id } = params(req, idParam);
      const input = body(req, z.object({ results: answersSchema, remarks: text(500), clientTxnId: z.string().trim().min(8, "Missing transaction id").max(64) }));
      const result = await idempotent(db, a, input.clientTxnId, kind === "SETUP" ? "SETUP_SHEET" : "PROCESS_PARAMETERS", async (tx) => {
        const { session, machine, step, wo } = await loadRunningSession(tx, a, id);
        const process = await tx.process.findUniqueOrThrow({ where: { id: step.processId }, include: { setupTemplate: true, parameterTemplate: true } });
        const t = process[k.relation];
        if (!t || t.status !== "ACTIVE") throw errors.rule(kind === "SETUP" ? "NO_SETUP_SHEET" : "NO_PARAMETERS", `${process.name} ${k.missing}. Choose one under Master Data › Process.`);
        const checks = answerChecks(withCardTargets(t.items as unknown as TemplateItem[], await jobCardSpec(tx, wo.id)), input.results);
        const allOk = checks.every((c) => c.pass !== false);
        const row = await tx.setupRecord.create({ data: { kind, sessionId: session.id, workOrderId: wo.id, woProcessId: step.id, machineId: machine.id, templateId: t.id, checks: checks as unknown as Prisma.InputJsonValue, ok: allOk, remarks: input.remarks, recordedAt: deps.now(), recordedById: a.user.id } });
        await recordAudit(tx, a.ctx, { module: "shopfloor", action: k.action, entityType: "work_order", entityId: wo.id, recordRef: `${wo.woNo} · ${machine.code}`, next: { process: process.name, ok: allOk, outside: checks.filter((c) => c.pass === false).map((c) => c.label) }, remarks: input.remarks });
        return { id: row.id.toString(), ok: allOk };
      });
      res.status(result.replayed ? 200 : 201).json(ok(result));
    });
  }

  r.get("/work-orders/:id/setups", requireAnyPermission("planning.jo.view", "shopfloor.output.view"), async (req, res) => {
    const rows = await db.setupRecord.findMany({ where: { workOrderId: params(req, idParam).id }, orderBy: { id: "desc" }, take: 50, include });
    const names = await userNames(db, rows.map((x) => x.recordedById));
    res.json(ok(rows.map((x) => view(x, names))));
  });
  return r;
}
