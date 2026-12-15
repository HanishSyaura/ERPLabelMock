import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import type { Prisma } from "../../generated/prisma/client";
import { body, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { userNames } from "../../lib/users";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { text } from "../masterdata/fields";
import { resumeDowntime, startDowntime } from "./downtime.service";
import { idempotent, type Actor } from "./session.service";

const txnId = z.string().trim().min(8, "Missing transaction id").max(64);

/** Downtime with a reason (mounted at /shopfloor). Rules: downtime.service.ts. */
export function downtimeRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });
  const RECORD = requirePermission("shopfloor.output.record");

  r.get("/downtime-reasons", requireAnyPermission("shopfloor.handheld", "shopfloor.output.view"), async (_req, res) => {
    res.json(ok(await db.reasonCode.findMany({ where: { category: "DOWNTIME", status: "ACTIVE" }, orderBy: { code: "asc" }, select: { id: true, code: true, description: true } })));
  });

  r.post("/sessions/:id/downtime", RECORD, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ reasonCodeId: z.uuid({ message: "Choose the reason" }), remarks: text(500), clientTxnId: txnId }));
    const result = await idempotent(db, actor(req), input.clientTxnId, "DOWNTIME_START", (tx) => startDowntime(tx, actor(req), id, input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });
  r.post("/sessions/:id/resume", RECORD, async (req, res) => {
    const { id } = params(req, idParam);
    const { clientTxnId } = body(req, z.object({ clientTxnId: txnId }));
    res.json(ok(await idempotent(db, actor(req), clientTxnId, "DOWNTIME_END", (tx) => resumeDowntime(tx, actor(req), id, deps.now()))));
  });

  r.get("/downtimes", requirePermission("shopfloor.output.view"), async (req, res) => {
    const f = query(req, z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25), machineId: z.uuid().optional(), open: z.enum(["1"]).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }));
    const where: Prisma.MachineDowntimeWhereInput = {
      ...(f.machineId ? { machineId: f.machineId } : {}),
      ...(f.open ? { endedAt: null } : {}),
      ...(f.from || f.to ? { startedAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } } : {}),
    };
    const [total, rows] = await Promise.all([
      db.machineDowntime.count({ where }),
      db.machineDowntime.findMany({ where, orderBy: [{ startedAt: "desc" }, { id: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { machine: { select: { code: true, name: true } }, reasonCode: { select: { code: true, description: true } }, session: { select: { sessionNo: true, workOrder: { select: { id: true, woNo: true } } } } } }),
    ]);
    const names = await userNames(db, rows.flatMap((d) => [d.startedById, d.endedById]));
    const now = deps.now();
    res.json(
      ok(
        rows.map((d) => ({
          id: d.id,
          machine: d.machine,
          workOrder: d.session.workOrder,
          sessionNo: d.session.sessionNo,
          reason: d.reasonCode,
          remarks: d.remarks,
          startedAt: d.startedAt,
          startedBy: names.get(d.startedById) ?? null,
          endedAt: d.endedAt,
          endedBy: d.endedById ? (names.get(d.endedById) ?? null) : null,
          endedByCheckOut: d.endedByCheckOut,
          minutes: Math.round(((d.endedAt ?? now).getTime() - d.startedAt.getTime()) / 60_000),
        })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });
  return r;
}
