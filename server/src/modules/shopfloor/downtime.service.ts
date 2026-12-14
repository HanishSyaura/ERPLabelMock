import { errors } from "../../lib/errors";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { recordAudit } from "../audit/audit.service";
import { loadRunningSession, type Actor } from "./session.service";

/**
 * Downtime: the machine stands still while its session keeps running (waiting
 * for ink, plate change, web break ...). A breakdown is not downtime: it ends
 * the session and blocks the machine. One open stop per machine; Check Out and
 * breakdown end it (`endDowntime` in session.service.ts).
 */
export async function startDowntime(tx: Tx, a: Actor, sessionId: string, input: { reasonCodeId: string; remarks: string | null }, now: Date) {
  const { session, machine, wo } = await loadRunningSession(tx, a, sessionId);
  const reason = await tx.reasonCode.findUnique({ where: { id: input.reasonCodeId } });
  if (!reason || reason.category !== "DOWNTIME" || reason.status !== "ACTIVE") throw errors.validation([{ path: "reasonCodeId", message: "Choose an active downtime reason" }]);
  if (await tx.machineDowntime.count({ where: { machineId: machine.id, endedAt: null } })) throw errors.rule("ALREADY_STOPPED", `${machine.code} is already stopped. Resume it first.`);
  const row = await tx.machineDowntime.create({
    data: { machineId: machine.id, sessionId, workOrderId: wo.id, woProcessId: session.woProcessId, reasonCodeId: reason.id, remarks: input.remarks, startedAt: now, startedById: a.user.id },
  });
  await recordAudit(tx, a.ctx, { module: "shopfloor", action: "DOWNTIME_STARTED", entityType: "machine", entityId: machine.id, recordRef: `${machine.code} · ${wo.woNo}`, next: { reason: reason.code, session: session.sessionNo }, remarks: input.remarks });
  return { downtimeId: row.id, startedAt: now.toISOString() };
}

export async function resumeDowntime(tx: Tx, a: Actor, sessionId: string, now: Date) {
  const { machine, wo } = await loadRunningSession(tx, a, sessionId);
  const open = await tx.machineDowntime.findFirst({ where: { sessionId, endedAt: null }, include: { reasonCode: true } });
  if (!open) throw errors.rule("NOT_STOPPED", `${machine.code} is not stopped.`);
  await tx.machineDowntime.update({ where: { id: open.id }, data: { endedAt: now, endedById: a.user.id } });
  const minutes = Math.round((now.getTime() - open.startedAt.getTime()) / 60_000);
  await recordAudit(tx, a.ctx, { module: "shopfloor", action: "DOWNTIME_ENDED", entityType: "machine", entityId: machine.id, recordRef: `${machine.code} · ${wo.woNo}`, next: { reason: open.reasonCode.code, minutes } });
  return { minutes };
}

/** Open stops by machine id, for the machine board and the handheld. */
export async function openStops(db: DbOrTx, machineId?: string) {
  const rows = await db.machineDowntime.findMany({ where: { endedAt: null, ...(machineId ? { machineId } : {}) }, include: { reasonCode: { select: { code: true, description: true } } } });
  return new Map(rows.map((d) => [d.machineId, { id: d.id, reason: d.reasonCode.description, startedAt: d.startedAt, remarks: d.remarks }]));
}
