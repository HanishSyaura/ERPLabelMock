import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { ok, params } from "../../lib/http";
import { q } from "../../lib/qty";
import { requirePermission } from "../../middleware/auth";
import { hasPermission, requireUser } from "../../middleware/context";
import { plannedMachines } from "./machine-lock";
import { openStops } from "./downtime.service";

/**
 * Handheld start screen: one scan field for every barcode, the caller's
 * running work and what waits for them. It only finds records; every action
 * keeps its own route, rules and permission.
 */
const HANDHELD = requirePermission("shopfloor.handheld");
const MATERIAL = ["planning.mrs.issue", "shopfloor.material.issue", "planning.mrs.additional", "shopfloor.mrs.return", "shopfloor.mrs.reject", "shopfloor.scrap.record"];

export function handheldRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;

  /** What a scanned code is. Whole codes only, never a part of one. */
  r.get("/scan/:code", HANDHELD, async (req, res) => {
    const user = requireUser(req);
    const may = (...keys: string[]) => keys.some((k) => hasPermission(user, k));
    const code = params(req, z.object({ code: z.string().trim().min(1).max(60) })).code.toUpperCase();
    const allow = (yes: boolean, what: string) => {
      if (!yes) throw errors.forbidden(`This account can't work with ${what} ${code}.`);
    };

    const machine = await db.machine.findUnique({ where: { code }, select: { id: true, code: true } });
    if (machine) {
      allow(may("shopfloor.output.record"), "machine");
      return void res.json(ok({ kind: "machine", id: machine.id, code: machine.code }));
    }

    const wo = await db.workOrder.findUnique({ where: { woNo: code }, select: { id: true, woNo: true, processes: { orderBy: { seq: "asc" }, select: { id: true, status: true, assignedMachineId: true } } } });
    if (wo) {
      // Where the job is: running now, else the machine its next step belongs to. Several or none = scan the machine.
      const running = await db.productionSession.findMany({ where: { workOrderId: wo.id, status: "RUNNING" }, select: { machineId: true, operatorId: true } });
      const step = wo.processes.find((p) => p.status !== "COMPLETED");
      const planned = step && !step.assignedMachineId ? ((await plannedMachines(db, [step.id])).get(step.id) ?? []) : [];
      const mine = running.find((s) => s.operatorId === user.id);
      const machineId = mine?.machineId ?? (running.length === 1 ? running[0]!.machineId : null) ?? (running.length ? null : (step?.assignedMachineId ?? (planned.length === 1 ? planned[0]!.id : null)));
      return void res.json(ok({ kind: "job", id: wo.id, code: wo.woNo, machineId, running: running.some((s) => s.machineId === machineId) }));
    }

    const mrs = await db.materialRequisition.findUnique({ where: { mrsNo: code }, select: { id: true, mrsNo: true } });
    if (mrs) {
      allow(may(...MATERIAL), "MRS");
      return void res.json(ok({ kind: "mrs", id: mrs.id, code: mrs.mrsNo }));
    }

    const roll = await db.productionRoll.findUnique({ where: { rollNo: code }, select: { id: true, rollNo: true } });
    if (roll) {
      allow(may("shopfloor.roll.view"), "roll");
      return void res.json(ok({ kind: "roll", id: roll.id, code: roll.rollNo }));
    }

    const epc = await db.epcTag.findUnique({ where: { epcNo: code }, select: { id: true, epcNo: true } });
    if (epc) {
      allow(may(...MATERIAL), "EPC");
      return void res.json(ok({ kind: "epc", id: epc.id, code: epc.epcNo }));
    }

    const insp = await db.qcInspection.findUnique({ where: { inspNo: code }, select: { id: true, inspNo: true, type: true } });
    if (insp) {
      const type = insp.type.toLowerCase();
      allow(may(`qc.${type}.inspect`, `qc.${type}.disposition`), "inspection");
      return void res.json(ok({ kind: type, id: insp.id, code: insp.inspNo }));
    }
    throw errors.notFound(`"${code}"`);
  });

  /** The caller's running jobs and what waits for them (only what they may act on). */
  r.get("/home", HANDHELD, async (req, res) => {
    const user = requireUser(req);
    const can = (k: string) => hasPermission(user, k);
    const lots = async (type: "IQC" | "OQC") => {
      const key = type.toLowerCase();
      const status = [...(can(`qc.${key}.inspect`) ? ["IN_INSPECTION" as const] : []), ...(can(`qc.${key}.disposition`) ? ["PENDING_DISPOSITION" as const] : [])];
      return status.length ? db.qcInspection.count({ where: { type, status: { in: status } } }) : 0;
    };
    const [sessions, stops, changes, handovers, iqc, oqc] = await Promise.all([
      db.productionSession.findMany({
        where: { operatorId: user.id, status: "RUNNING" },
        orderBy: { checkInAt: "asc" },
        select: { machineId: true, goodQty: true, machine: { select: { code: true } }, workOrder: { select: { woNo: true, uom: true } }, woProcess: { select: { process: { select: { name: true } } } } },
      }),
      openStops(db),
      can("shopfloor.machine.change.approve") ? db.machineChange.count({ where: { status: "PENDING" } }) : 0,
      can("shopfloor.handover.record") ? db.shiftHandover.count({ where: { receivedAt: null, givenById: { not: user.id } } }) : 0,
      lots("IQC"),
      lots("OQC"),
    ]);
    res.json(
      ok({
        work: sessions.map((s) => ({ machineId: s.machineId, machine: s.machine.code, woNo: s.workOrder.woNo, process: s.woProcess.process.name, good: q(s.goodQty), uom: s.workOrder.uom, stopped: stops.get(s.machineId)?.reason ?? null })),
        waiting: { changes, handovers, iqc, oqc },
      }),
    );
  });
  return r;
}
