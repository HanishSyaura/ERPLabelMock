import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { recordAudit } from "../audit/audit.service";
import { compareColour } from "../masterdata/colour";
import type { Actor } from "../planning/orders.service";
import { answerChecks, jobCardSpec, withCardTargets, type Answer } from "./checks";
import type { TemplateItem } from "./masters.routes";

/**
 * First article and in-process inspections (recorded in one step, append-only).
 *
 * Both belong to a running session: its route step and machine. FAIL when a
 * check fails or a colour reading is above the tolerance of its standard. A
 * reading against a standard without a tolerance gives no verdict, so at least
 * one check or reading must be judged.
 * Process.requireFirstArticle: good output of a step needs a passed first
 * article of that step on that machine; the latest first article decides.
 */
export interface ReadingInput {
  standardId: string;
  labL: number;
  labA: number;
  labB: number;
}
export interface ProcessInspectionInput {
  kind: "FIRST_ARTICLE" | "IN_PROCESS";
  sessionId: string;
  templateId?: string | null;
  results: Answer[];
  readings: ReadingInput[];
  remarks: string | null;
}

/**
 * ΔE2000 of readings against their standards: the revision frozen on the
 * record (the job's Master Card, the ink batch) when given, else the current
 * one. A card released before a new target keeps being judged on its own
 * target until a new card revision is released.
 */
export async function judgeReadings(tx: Tx, readings: ReadingInput[], path = "readings", frozen: Map<string, string> = new Map()) {
  const standards = await tx.colourStandard.findMany({ where: { id: { in: readings.map((r) => r.standardId) } }, include: { revisions: { orderBy: { revisionNo: "desc" } } } });
  return readings.map((r, i) => {
    const s = standards.find((x) => x.id === r.standardId);
    const pinned = frozen.get(r.standardId);
    const rev = (pinned ? s?.revisions.find((x) => x.id === pinned) : undefined) ?? s?.revisions[0];
    if (!s || !rev || s.status !== "ACTIVE") throw errors.validation([{ path: `${path}.${i}.standardId`, message: "Choose an active colour standard" }]);
    const c = compareColour({ l: Number(rev.labL), a: Number(rev.labA), b: Number(rev.labB) }, { l: r.labL, a: r.labA, b: r.labB }, rev.tolerance === null ? null : Number(rev.tolerance));
    return { code: s.code, data: { standardRevisionId: rev.id, labL: r.labL, labA: r.labA, labB: r.labB, deltaE: c.deltaE, tolerance: rev.tolerance, pass: c.pass } };
  });
}

/** Whether a step on a machine may give good output yet. */
export async function firstArticleState(db: DbOrTx, step: { id: string; processId: string }, machineId: string) {
  const process = await db.process.findUniqueOrThrow({ where: { id: step.processId }, select: { requireFirstArticle: true, name: true } });
  if (!process.requireFirstArticle) return { required: false, passed: true, inspNo: null, process: process.name };
  const last = await db.processInspection.findFirst({ where: { woProcessId: step.id, machineId, kind: "FIRST_ARTICLE" }, orderBy: [{ inspectedAt: "desc" }, { inspNo: "desc" }], select: { inspNo: true, result: true } });
  return { required: true, passed: last?.result === "PASS", inspNo: last?.inspNo ?? null, process: process.name };
}

export async function recordProcessInspection(tx: Tx, a: Actor, input: ProcessInspectionInput, now: Date) {
  const session = await tx.productionSession.findUnique({ where: { id: input.sessionId }, include: { workOrder: { select: { woNo: true } }, machine: { select: { code: true } } } });
  if (!session || session.status !== "RUNNING") throw errors.validation([{ path: "sessionId", message: "Choose a job that is running now" }]);
  const template = input.templateId ? await tx.inspectionTemplate.findUnique({ where: { id: input.templateId } }) : null;
  if (input.templateId && (!template || template.status !== "ACTIVE" || template.type !== "IPQC")) throw errors.validation([{ path: "templateId", message: "Choose an active in-process template" }]);

  const items = (template?.items as unknown as TemplateItem[]) ?? [];
  const spec = await jobCardSpec(tx, session.workOrderId);
  const checks = answerChecks(withCardTargets(items, spec), input.results);
  // Colours of the job's card are judged on the revision frozen at its release.
  const frozen = new Map((spec?.colourSpec ?? []).flatMap((c) => (c.standardId && c.standardRevisionId ? [[c.standardId, c.standardRevisionId] as const] : [])));
  const readings = await judgeReadings(tx, input.readings, "readings", frozen);
  const verdicts = [...checks.map((c) => c.pass), ...readings.map((r) => r.data.pass)].filter((p) => p !== null);
  if (!verdicts.length) throw errors.rule("NOTHING_JUDGED", "Nothing can pass or fail yet. Choose a template, or read a colour whose standard has a tolerance.");
  const result = verdicts.includes(false) ? "FAIL" : "PASS";

  const inspNo = await nextNumber(tx, "IPQ", now);
  const row = await tx.processInspection.create({
    data: {
      inspNo,
      kind: input.kind,
      workOrderId: session.workOrderId,
      woProcessId: session.woProcessId,
      machineId: session.machineId,
      sessionId: session.id,
      templateId: template?.id ?? null,
      checks: checks as unknown as Prisma.InputJsonValue,
      result,
      remarks: input.remarks,
      inspectedAt: now,
      inspectedById: a.user.id,
      readings: { create: readings.map((r) => ({ ...r.data, readAt: now, readById: a.user.id })) },
    },
  });
  await recordAudit(tx, a.ctx, {
    module: "qc",
    action: input.kind === "FIRST_ARTICLE" ? "FIRST_ARTICLE_RECORDED" : "IN_PROCESS_INSPECTION_RECORDED",
    entityType: "process_inspection",
    entityId: row.id,
    recordRef: `${inspNo} · ${session.workOrder.woNo}`,
    next: { result, machine: session.machine.code, failedChecks: checks.filter((c) => c.pass === false).map((c) => c.label), readings: readings.map((r) => ({ colour: r.code, deltaE: r.data.deltaE, pass: r.data.pass })) },
    remarks: input.remarks,
  });
  return { id: row.id, inspNo, result };
}
