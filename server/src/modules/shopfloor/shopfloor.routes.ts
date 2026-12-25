import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma, WorkOrderStatus } from "../../generated/prisma/client";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, idParam, ok, pageMeta, params, pctIn, query } from "../../lib/http";
import { D, isQtyInput, q } from "../../lib/qty";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { workOrderView } from "../planning/orders.routes";
import { correctOutput } from "./correction";
import { approveReject } from "./reject-limit";
import { cutSpans, spanMinutes, workingSpans, type Span } from "../planning/calendar.rules";
import { boardDays, machinePlan, workedTime } from "../planning/schedule.service";
import { plannedMachines } from "./machine-lock";
import { machineCutQueue, openInterruptions } from "./cut-queue.service";
import { openStops } from "./downtime.service";
import { parametersState, setupState } from "./setup.routes";
import { firstArticleState } from "../qc/process-inspection.service";
import { activeReasons } from "../planning/reasons";
import * as svc from "./session.service";
import { BLOCKED_MACHINE, processQuantities, STANDING, WORKABLE_WO } from "./state";
import { WASTE_TYPES, wasteLines } from "./waste";
import { jobMaterial } from "../planning/material.service";
import { BOM_CODE, partCodeOf } from "../bom/art-no";

const txnId = z.string().trim().min(8, "Missing transaction id").max(64);
const qtyIn = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v), "Enter 0 or a positive quantity (max 4 decimals)");
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));
/** Breakdown and machine change lists: without a page size, callers that act on the whole open list get up to 200. */
const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(200) };
const range = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() });

export function shopfloorRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const actor = (req: Request): svc.Actor => ({ user: requireUser(req), ctx: req.ctx });
  const HANDHELD = requirePermission("shopfloor.handheld");
  const RECORD = requirePermission("shopfloor.output.record");
  const MONITOR = requireAnyPermission("shopfloor.output.view", "shopfloor.wip.view");

  const userNames = async (ids: (string | null | undefined)[]) => {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  };

  r.get("/reference", requireAnyPermission("shopfloor.handheld", "shopfloor.output.view"), async (_req, res) => {
    const productionDefects = await db.defectCode.findMany({ where: { status: "ACTIVE", appliesProduction: true }, orderBy: [{ category: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true, category: true } });
    res.json(ok({ breakdownReasons: (await activeReasons(db, "BREAKDOWN")).map((r) => ({ code: r.code, label: r.description })), machineChangeReasons: await activeReasons(db, "MACHINE_CHANGE"), wasteTypes: WASTE_TYPES, productionDefects }));
  });

  // ----- Handheld: device + machine ------------------------------------------
  /** The calling device (X-Device-Id), registered on first contact, with its pinned machine. */
  r.get("/device", HANDHELD, async (req, res) => {
    const user = requireUser(req);
    const deviceId = req.ctx.deviceId;
    if (!deviceId || deviceId.length < 8) throw errors.badRequest("This handheld has no device id. Reload the handheld app.");
    const device = await db.handheldDevice.upsert({
      where: { id: deviceId },
      create: { id: deviceId, lastUserId: user.id, lastSeenAt: deps.now() },
      update: { lastUserId: user.id, lastSeenAt: deps.now() },
      include: { assignedMachine: { select: { id: true, code: true, name: true } } },
    });
    res.json(ok({ id: device.id, name: device.name, assignedMachine: device.assignedMachine, canReassign: user.permissions.has("shopfloor.device.manage") }));
  });

  /** Scan a machine barcode: profile + whether this operator can start work on it. */
  r.get("/machines/by-code/:code", HANDHELD, async (req, res) => {
    const user = requireUser(req);
    const { code } = params(req, z.object({ code: z.string().trim().min(1).max(30) }));
    const machine = await db.machine.findUnique({
      where: { code: code.toUpperCase() },
      include: { category: { include: { processes: { include: { process: { select: { code: true, name: true } } } } } } },
    });
    if (!machine) throw errors.notFound(`Machine "${code}"`);
    const blockers = await svc.machineBlockers(db, machine, user);
    res.json(
      ok({
        id: machine.id,
        code: machine.code,
        name: machine.name,
        status: machine.status,
        isActive: machine.isActive,
        category: { id: machine.category.id, code: machine.category.code, name: machine.category.name },
        processes: machine.category.processes.map((p) => p.process),
        blockers,
      }),
    );
  });

  /** Machine dashboard: only this machine's own session and output. */
  r.get("/machines/:id/dashboard", requireAnyPermission("shopfloor.handheld", "shopfloor.output.view"), async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const machine = await db.machine.findUnique({ where: { id }, include: { category: { select: { id: true, code: true, name: true } } } });
    if (!machine) throw errors.notFound("Machine");
    // "Today" = the working day of the Shift Calendar, so a night shift keeps its count after midnight.
    const dayStart = (await boardDays(db, deps.now(), undefined, 1)).range.from;
    const [session, todayOut, paused, openBreakdown, blockers] = await Promise.all([
      db.productionSession.findFirst({ where: { machineId: id, status: "RUNNING" } }),
      db.productionOutput.aggregate({ where: { machineId: id, recordedAt: { gte: dayStart } }, _sum: { goodQty: true, rejectQty: true } }),
      db.workOrderProcess.findMany({
        where: { assignedMachineId: id, status: "PAUSED", workOrder: { status: { in: ["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED", "ON_HOLD"] } } },
        include: { workOrder: { select: { id: true, woNo: true, status: true, quantity: true } }, process: { select: { name: true } } },
      }),
      db.machineBreakdown.findFirst({ where: { machineId: id, status: { not: "RESOLVED" } }, orderBy: { reportedAt: "desc" } }),
      svc.machineBlockers(db, machine, user),
    ]);
    const cutQueue = await machineCutQueue(db, id, session?.id ?? null);
    const cutBy = new Map((await openInterruptions(db, { woProcessId: { in: paused.map((p) => p.id) } })).map((i) => [i.woProcessId, i.urgentWoProcess.workOrder.woNo]));
    let current = null;
    if (session) {
      const wo = await workOrderView(db, session.workOrderId, deps.now());
      const step = wo.processes.find((p) => p.id === session.woProcessId)!;
      const names = await userNames([session.operatorId]);
      current = {
        sessionId: session.id,
        sessionNo: session.sessionNo,
        operator: names.get(session.operatorId) ?? null,
        operatorId: session.operatorId,
        isMine: session.operatorId === user.id,
        checkInAt: session.checkInAt,
        machineGood: q(session.goodQty),
        machineReject: q(session.rejectQty),
        availableAtStart: q(session.availableAtStart),
        /** The machine stands still with a reason (not a breakdown). */
        stop: (await openStops(db, id)).get(id) ?? null,
        firstArticle: await firstArticleState(db, await db.workOrderProcess.findUniqueOrThrow({ where: { id: session.woProcessId } }), id),
        setup: await setupState(db, session),
        parameters: await parametersState(db, session),
        workOrder: { id: wo.id, woNo: wo.woNo, status: wo.status, quantity: wo.quantity, uom: wo.uom, pjo: wo.pjo },
        process: { id: step.id, name: step.process.name, seq: step.seq, routeLength: wo.processes.length, quantities: step.quantities, rejectLimit: step.rejectLimit, allowSplit: step.allowSplit },
      };
    }
    res.json(
      ok({
        machine: { id: machine.id, code: machine.code, name: machine.name, status: machine.status, statusChangedAt: machine.statusChangedAt, isActive: machine.isActive, category: machine.category },
        blockers,
        current,
        cutQueue,
        today: { good: q(todayOut._sum.goodQty), reject: q(todayOut._sum.rejectQty) },
        pausedWork: paused.map((p) => ({ woProcessId: p.id, workOrderId: p.workOrder.id, woNo: p.workOrder.woNo, woStatus: p.workOrder.status, process: p.process.name, good: q(p.goodQty), cutQueueBy: cutBy.get(p.id) ?? null })),
        openBreakdown: openBreakdown ? { id: openBreakdown.id, breakdownNo: openBreakdown.breakdownNo, reason: openBreakdown.reason, status: openBreakdown.status, reportedAt: openBreakdown.reportedAt } : null,
      }),
    );
  });

  /** Work Orders that can start on this machine now (for "select from list"). */
  r.get("/machines/:id/eligible-work-orders", HANDHELD, async (req, res) => {
    const user = requireUser(req);
    const { id } = params(req, idParam);
    const machine = await db.machine.findUnique({ where: { id } });
    if (!machine) throw errors.notFound("Machine");
    const supported = (await db.machineCategoryProcess.findMany({ where: { categoryId: machine.categoryId } })).map((c) => c.processId);
    // The applied production schedule decides the queue on this machine;
    // Job Orders not planned here follow by priority and planned date.
    const plan = await machinePlan(db, id);
    const include = { pjo: { select: { pjoNo: true, bom: { select: BOM_CODE }, artworkRevision: { select: { labelDescription: true, revisionNo: true } } } } } as const;
    const open = { status: { in: ["RELEASED" as const, "IN_PROGRESS" as const, "PARTIALLY_COMPLETED" as const] }, processes: { some: { status: { not: "COMPLETED" as const }, processId: { in: supported } } } };
    const planned = plan.size ? await db.workOrder.findMany({ where: { ...open, id: { in: [...plan.keys()] } }, include }) : [];
    const others = await db.workOrder.findMany({
      where: { ...open, id: { notIn: [...plan.keys()] } },
      orderBy: [{ priority: "desc" }, { plannedDate: "asc" }, { woNo: "asc" }],
      take: 60,
      include,
    });
    const candidates = [...planned.sort((a, b) => plan.get(a.id)!.seq - plan.get(b.id)!.seq), ...others];
    const out = [];
    for (const wo of candidates) {
      const e = await svc.workOrderEligibility(db, wo, machine, user, deps.now());
      if (!e.step) continue;
      const qty = processQuantities(wo, await db.workOrderProcess.findMany({ where: { workOrderId: wo.id } }), e.step);
      out.push({
        id: wo.id,
        woNo: wo.woNo,
        status: wo.status,
        priority: wo.priority,
        plannedDate: wo.plannedDate,
        pjoNo: wo.pjo.pjoNo,
        fatherCode: partCodeOf(wo.pjo.bom),
        labelDescription: wo.pjo.artworkRevision.labelDescription,
        process: e.processName,
        available: q(qty.available),
        outstanding: q(qty.outstanding),
        uom: wo.uom,
        /** Position in the applied schedule on this machine (null = not planned here). */
        plan: plan.get(wo.id) ?? null,
        /** Moved here by a machine change. */
        moved: e.step.assignedMachineId === id && !plan.has(wo.id),
        /** Its material has to be issued before Check In. */
        issueFirst: !!e.issueFirst,
      });
      if (out.length >= 30) break;
    }
    res.json(ok(out));
  });

  /** Scan a Work Order barcode: full info + whether it can start on the given machine. */
  r.get("/work-orders/by-number/:woNo", HANDHELD, async (req, res) => {
    const user = requireUser(req);
    const { woNo } = params(req, z.object({ woNo: z.string().trim().min(1).max(30) }));
    const { machineId } = query(req, z.object({ machineId: z.uuid().optional() }));
    const wo = await db.workOrder.findUnique({ where: { woNo: woNo.toUpperCase() } });
    if (!wo) throw errors.notFound(`Job Order "${woNo}"`);
    const view = await workOrderView(db, wo.id, deps.now());
    let eligibility = null;
    if (machineId) {
      const machine = await db.machine.findUnique({ where: { id: machineId } });
      if (!machine) throw errors.notFound("Machine");
      const e = await svc.workOrderEligibility(db, wo, machine, user, deps.now());
      // Same check as Check In: one running session per machine.
      const busy = await db.productionSession.findFirst({ where: { machineId: machine.id, status: "RUNNING" }, select: { workOrder: { select: { woNo: true } } } });
      if (busy && e.step) {
        e.blockers.push({ code: "MACHINE_BUSY", message: `Machine ${machine.code} is already running ${busy.workOrder.woNo}. Check Out first.` });
        e.step = null;
      }
      eligibility = { canStart: !!e.step && !e.issueFirst, issueFirst: !!e.step && !!e.issueFirst, woProcessId: e.step?.id ?? null, process: e.processName, blockers: e.step && e.issueFirst ? [e.issueFirst] : e.blockers, warnings: e.warnings, change: e.change };
    }
    res.json(ok({ ...view, eligibility, material: machineId ? await jobMaterial(db, wo.id) : [] }));
  });

  // ----- Handheld: transactions (idempotent) ------------------------------------
  r.post("/check-in", RECORD, async (req, res) => {
    const input = body(req, z.object({ machineId: z.uuid(), workOrderId: z.uuid(), clientTxnId: txnId }));
    const result = await svc.idempotent(db, actor(req), input.clientTxnId, "CHECK_IN", (tx) => svc.checkIn(tx, actor(req), input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  r.post("/sessions/:id/outputs", RECORD, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ goodQty: qtyIn, rejectQty: qtyIn.optional(), waste: wasteLines, clientTxnId: txnId }));
    const result = await svc.idempotent(db, actor(req), input.clientTxnId, "OUTPUT", (tx) => svc.recordOutput(tx, actor(req), id, input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  /** Correct a recorded entry: reversing row + the right figures, with a reason. */
  r.post("/outputs/:id/corrections", requirePermission("shopfloor.output.correct"), async (req, res) => {
    const { id } = params(req, z.object({ id: z.string().regex(/^\d{1,18}$/, "Invalid output entry") }));
    const input = body(req, z.object({ goodQty: qtyIn, waste: wasteLines, reason: z.string().trim().min(1, "Give the reason for the correction").max(500), clientTxnId: txnId }));
    const result = await svc.idempotent(db, actor(req), input.clientTxnId, "OUTPUT_CORRECTION", (tx) => correctOutput(tx, actor(req), BigInt(id), input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  /** Let a step continue above its process's reject limit, up to a percentage, with a reason. */
  r.post("/work-order-processes/:id/reject-approvals", requirePermission("shopfloor.reject.approve"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ maxPct: pctIn, reason: z.string().trim().min(1, "Give the reason for the approval").max(500), clientTxnId: txnId }));
    const result = await svc.idempotent(db, actor(req), input.clientTxnId, "REJECT_APPROVAL", (tx) => approveReject(tx, actor(req), id, input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  r.post("/sessions/:id/check-out", RECORD, async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(
      req,
      z.object({
        totalGood: qtyIn,
        totalReject: qtyIn.optional(),
        recordedGood: qtyIn.optional(),
        waste: wasteLines,
        type: z.enum(["COMPLETED", "PARTIAL", "SHIFT_END", "MACHINE_CHANGE", "MACHINE_BREAKDOWN"]),
        remarks: text(500),
        toMachineId: z.uuid().optional().nullable(),
        changeReason: text(500),
        changeReasonCodeId: z.uuid().nullish(),
        breakdownReason: z.string().trim().max(30).optional().nullable(),
        clientTxnId: txnId,
      }),
    );
    const a = actor(req);
    if (input.type === "MACHINE_CHANGE" && !a.user.permissions.has("shopfloor.machine.change")) throw errors.forbidden("You don't have permission to request a machine change.");
    if (input.type === "MACHINE_BREAKDOWN" && !a.user.permissions.has("shopfloor.breakdown.report")) throw errors.forbidden("You don't have permission to report a breakdown.");
    const result = await svc.idempotent(db, a, input.clientTxnId, "CHECK_OUT", (tx) => svc.checkOut(tx, a, id, input, deps.now()));
    res.json(ok(result));
  });

  r.post("/machines/:id/breakdowns", requirePermission("shopfloor.breakdown.report"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ reason: z.string({ message: "Choose the breakdown reason" }).trim().min(1, "Choose the breakdown reason").max(30), remarks: text(500), totalGood: qtyIn.optional(), totalReject: qtyIn.optional(), recordedGood: qtyIn.optional(), waste: wasteLines, clientTxnId: txnId }));
    const result = await svc.idempotent(db, actor(req), input.clientTxnId, "BREAKDOWN", (tx) => svc.reportBreakdown(tx, actor(req), id, input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });

  // ----- Maintenance & machine status ------------------------------------------
  r.post("/breakdowns/:id/maintenance", requirePermission("shopfloor.breakdown.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const { note, expectedReadyAt } = body(req, z.object({ note: text(500), expectedReadyAt: z.iso.datetime().transform((s) => new Date(s)).nullish() }));
    res.json(ok(await db.$transaction((tx) => svc.startMaintenance(tx, actor(req), id, note, deps.now(), expectedReadyAt), svc.SHOPFLOOR_TX)));
  });
  r.put("/breakdowns/:id/expected-ready", requirePermission("shopfloor.breakdown.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const { expectedReadyAt } = body(req, z.object({ expectedReadyAt: z.iso.datetime({ message: "Enter the date and time" }).nullable() }));
    res.json(ok(await db.$transaction((tx) => svc.setExpectedReady(tx, actor(req), id, expectedReadyAt ? new Date(expectedReadyAt) : null, deps.now()), svc.SHOPFLOOR_TX)));
  });
  r.post("/breakdowns/:id/release", requirePermission("shopfloor.breakdown.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ resolutionNote: z.string().trim().min(1, "Describe the repair / inspection").max(500), safetyConfirmed: z.boolean() }));
    res.json(ok(await db.$transaction((tx) => svc.releaseBreakdown(tx, actor(req), id, input, deps.now()), svc.SHOPFLOOR_TX)));
  });
  r.put("/machines/:id/status", requirePermission("shopfloor.breakdown.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ status: z.enum(["OFFLINE", "MAINTENANCE", "AVAILABLE"]), note: z.string().trim().min(1, "Give the reason").max(500), safetyConfirmed: z.boolean().optional() }));
    res.json(ok(await db.$transaction((tx) => svc.setManualStatus(tx, actor(req), id, input, deps.now()), svc.SHOPFLOOR_TX)));
  });

  // ----- Machine change ----------------------------------------------------------
  r.get("/work-order-processes/:id/alternative-machines", requireAnyPermission("shopfloor.machine.change", "shopfloor.machine.change.approve"), async (req, res) => {
    const { id } = params(req, idParam);
    res.json(ok(await svc.alternativeMachines(db, id)));
  });
  r.post("/machine-changes", requirePermission("shopfloor.machine.change"), async (req, res) => {
    const input = body(req, z.object({ woProcessId: z.uuid(), toMachineId: z.uuid({ message: "Choose the new machine" }), reason: z.string().trim().min(1, "Give the reason").max(500), reasonCodeId: z.uuid().nullish(), clientTxnId: txnId }));
    const result = await svc.idempotent(db, actor(req), input.clientTxnId, "MACHINE_CHANGE", (tx) => svc.requestMachineChange(tx, actor(req), input, deps.now()));
    res.status(result.replayed ? 200 : 201).json(ok(result));
  });
  r.post("/machine-changes/:id/decision", requirePermission("shopfloor.machine.change.approve"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ approve: z.boolean(), note: text(500), clientTxnId: svc.optionalTxnId }));
    res.json(ok(await svc.idempotentIf(db, actor(req), input.clientTxnId, "MACHINE_CHANGE_DECISION", (tx) => svc.decideMachineChange(tx, actor(req), id, input, deps.now()))));
  });

  // ----- Desktop monitoring -------------------------------------------------------
  /** All machines with live status and current session (machine board). */
  r.get("/machine-board", MONITOR, async (_req, res) => {
    const machines = await db.machine.findMany({ where: { isActive: true }, orderBy: { code: "asc" }, include: { category: { select: { code: true, name: true } } } });
    const sessions = await db.productionSession.findMany({
      where: { status: "RUNNING" },
      include: { workOrder: { select: { woNo: true, quantity: true, uom: true } }, woProcess: { include: { process: { select: { name: true } } } } },
    });
    const breakdowns = await db.machineBreakdown.findMany({ where: { status: { not: "RESOLVED" } } });
    const stops = await openStops(db);
    const names = await userNames(sessions.map((s) => s.operatorId));
    res.json(
      ok(
        machines.map((m) => {
          const s = sessions.find((x) => x.machineId === m.id);
          const b = breakdowns.find((x) => x.machineId === m.id);
          return {
            id: m.id,
            code: m.code,
            name: m.name,
            category: m.category,
            status: m.status,
            statusChangedAt: m.statusChangedAt,
            stop: stops.get(m.id) ?? null,
            openBreakdown: b ? { id: b.id, breakdownNo: b.breakdownNo, reason: b.reason, status: b.status, reportedAt: b.reportedAt } : null,
            session: s
              ? {
                  id: s.id,
                  sessionNo: s.sessionNo,
                  woNo: s.workOrder.woNo,
                  workOrderId: s.workOrderId,
                  process: s.woProcess.process.name,
                  operator: names.get(s.operatorId) ?? null,
                  checkInAt: s.checkInAt,
                  machineGood: q(s.goodQty),
                  machineReject: q(s.rejectQty),
                  processGood: q(s.woProcess.goodQty),
                  target: q(s.workOrder.quantity),
                  uom: s.workOrder.uom,
                }
              : null,
          };
        }),
      ),
    );
  });

  /** Check In / Check Out history. */
  r.get("/sessions", MONITOR, async (req, res) => {
    const f = query(
      req,
      range.extend({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
        status: z.enum(["RUNNING", "COMPLETED", "PAUSED", "BREAKDOWN", "TRANSFERRED", "CLOSED"]).optional(),
        machineId: z.uuid().optional(),
        operatorId: z.uuid().optional(),
        workOrderId: z.uuid().optional(),
        q: z.string().trim().max(60).optional(),
      }),
    );
    const where: Prisma.ProductionSessionWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.machineId ? { machineId: f.machineId } : {}),
      ...(f.operatorId ? { operatorId: f.operatorId } : {}),
      ...(f.workOrderId ? { workOrderId: f.workOrderId } : {}),
      ...(f.from || f.to ? { checkInAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } } : {}),
      ...(f.q ? { OR: [{ sessionNo: { contains: f.q } }, { workOrder: { woNo: { contains: f.q } } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      db.productionSession.count({ where }),
      db.productionSession.findMany({
        where,
        orderBy: { checkInAt: "desc" },
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: { machine: { select: { code: true, name: true } }, workOrder: { select: { woNo: true, uom: true } }, woProcess: { include: { process: { select: { name: true } } } } },
      }),
    ]);
    const names = await userNames(rows.map((s) => s.operatorId));
    const now = deps.now();
    const worked = await workedTime(db, now, rows.at(-1)?.checkInAt ?? now);
    res.json(
      ok(
        rows.map((s) => ({
          id: s.id,
          sessionNo: s.sessionNo,
          workOrderId: s.workOrderId,
          woNo: s.workOrder.woNo,
          process: s.woProcess.process.name,
          machine: s.machine,
          operator: names.get(s.operatorId) ?? null,
          checkInAt: s.checkInAt,
          checkOutAt: s.checkOutAt,
          /** Working time: without breaks, downtime and time outside the shifts. */
          durationMinutes: Math.round(spanMinutes(worked.of(s))),
          status: s.status,
          checkOutType: s.checkOutType,
          goodQty: q(s.goodQty),
          rejectQty: q(s.rejectQty),
          uom: s.workOrder.uom,
          remarks: s.remarks,
        })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });

  /** Output totals grouped by machine / Work Order / process / operator (from output entries). */
  r.get("/output-summary", MONITOR, async (req, res) => {
    const f = query(req, range.extend({ groupBy: z.enum(["machine", "workOrder", "process", "operator"]).default("machine") }));
    const where: Prisma.ProductionOutputWhereInput = f.from || f.to ? { recordedAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } } : {};
    const key = f.groupBy === "machine" ? "machineId" : f.groupBy === "operator" ? "operatorId" : "woProcessId";
    const [grouped, standing] = await Promise.all([
      db.productionOutput.groupBy({ by: [key], where, _sum: { goodQty: true, rejectQty: true } }),
      // Corrected entries and the rows that cancel them aren't entries any more.
      db.productionOutput.groupBy({ by: [key], where: { AND: [where, STANDING] }, _count: { _all: true } }),
    ]);
    const entriesOf = new Map(standing.map((s) => [s[key], s._count._all]));
    const entries = (g: (typeof grouped)[number]) => entriesOf.get(g[key]) ?? 0;
    let rows: { key: string; label: string; sub: string | null; good: string; reject: string; entries: number }[] = [];
    if (f.groupBy === "machine") {
      const ms = await db.machine.findMany({ where: { id: { in: grouped.map((g) => g.machineId as string) } } });
      rows = grouped.map((g) => {
        const m = ms.find((x) => x.id === g.machineId);
        return { key: g.machineId as string, label: m?.code ?? "?", sub: m?.name ?? null, good: q(g._sum.goodQty), reject: q(g._sum.rejectQty), entries: entries(g) };
      });
    } else if (f.groupBy === "operator") {
      const names = await userNames(grouped.map((g) => g.operatorId as string));
      rows = grouped.map((g) => ({ key: g.operatorId as string, label: names.get(g.operatorId as string) ?? "?", sub: null, good: q(g._sum.goodQty), reject: q(g._sum.rejectQty), entries: entries(g) }));
    } else {
      const steps = await db.workOrderProcess.findMany({ where: { id: { in: grouped.map((g) => g.woProcessId as string) } }, include: { workOrder: { select: { id: true, woNo: true, uom: true } }, process: { select: { id: true, name: true } } } });
      const merged = new Map<string, { label: string; sub: string | null; good: ReturnType<typeof D>; reject: ReturnType<typeof D>; entries: number }>();
      for (const g of grouped) {
        const s = steps.find((x) => x.id === g.woProcessId);
        if (!s) continue;
        const k = f.groupBy === "workOrder" ? s.workOrder.id : s.process.id;
        const cur = merged.get(k) ?? { label: f.groupBy === "workOrder" ? s.workOrder.woNo : s.process.name, sub: f.groupBy === "workOrder" ? s.workOrder.uom : null, good: D(0), reject: D(0), entries: 0 };
        cur.good = cur.good.plus(D(g._sum.goodQty));
        cur.reject = cur.reject.plus(D(g._sum.rejectQty));
        cur.entries += entries(g);
        merged.set(k, cur);
      }
      rows = [...merged.entries()].map(([k, v]) => ({ key: k, label: v.label, sub: v.sub, good: q(v.good), reject: q(v.reject), entries: v.entries }));
    }
    rows.sort((a, b) => a.label.localeCompare(b.label));
    res.json(ok(rows));
  });

  /**
   * Running hours and breakdown downtime per machine in a period. Breaks,
   * downtime and time outside the shifts are not running time; downtime counts
   * in working time only. Utilisation = running hours / working hours of the
   * Shift Calendar (calendar hours when the period has no shifts at all).
   */
  r.get("/utilization", MONITOR, async (req, res) => {
    const f = query(req, range);
    const now = deps.now();
    const to = f.to && f.to < now ? f.to : now;
    const from = f.from ?? new Date(to.getTime() - 7 * 86_400_000);
    if (from >= to) throw errors.validation([{ path: "from", message: "The start must be before the end" }]);
    const [machines, sessions, breakdowns] = await Promise.all([
      db.machine.findMany({ where: { isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, status: true } }),
      db.productionSession.findMany({ where: { checkInAt: { lt: to }, OR: [{ checkOutAt: null }, { checkOutAt: { gt: from } }] }, select: { machineId: true, checkInAt: true, checkOutAt: true } }),
      db.machineBreakdown.findMany({ where: { reportedAt: { lt: to }, OR: [{ resolvedAt: null }, { resolvedAt: { gt: from } }] }, select: { machineId: true } }),
    ]);
    const worked = await workedTime(db, now, new Date(Math.min(from.getTime(), ...sessions.map((s) => s.checkInAt.getTime()))));
    const hasShifts = (await db.shift.count({ where: { status: "ACTIVE" } })) > 0;
    const period = hasShifts ? workingSpans(worked.windows, from, to) : [{ start: from, end: to }];
    const periodMinutes = spanMinutes(period);
    const inPeriod = (spans: Span[]) => spans.map((s) => ({ start: s.start > from ? s.start : from, end: s.end < to ? s.end : to })).filter((s) => s.start < s.end);
    const hours = (minutes: number) => +(minutes / 60).toFixed(2);
    res.json(
      ok({
        from,
        to,
        periodHours: hours(periodMinutes),
        basis: hasShifts ? "Working hours of the Shift Calendar, without breaks. Over 100% = overtime." : "Calendar hours (no shifts in the Shift Calendar).",
        machines: machines.map((m) => {
          const run = sessions.filter((s) => s.machineId === m.id).reduce((t, s) => t + spanMinutes(inPeriod(worked.of(s))), 0);
          const down = periodMinutes - spanMinutes(cutSpans(period, worked.down(m.id)));
          return {
            ...m,
            runningHours: hours(run),
            downtimeHours: hours(down),
            breakdowns: breakdowns.filter((b) => b.machineId === m.id).length,
            utilizationPct: periodMinutes ? +((run / periodMinutes) * 100).toFixed(1) : null,
          };
        }),
      }),
    );
  });

  r.get("/breakdowns", requireAnyPermission("shopfloor.output.view", "shopfloor.breakdown.release"), async (req, res) => {
    const f = query(req, range.extend({ ...paging, status: z.enum(["OPEN", "UNDER_MAINTENANCE", "RESOLVED"]).optional(), machineId: z.uuid().optional(), open: z.enum(["1"]).optional() }));
    const where = {
      ...(f.open ? { status: { not: "RESOLVED" as const } } : f.status ? { status: f.status } : {}),
      ...(f.machineId ? { machineId: f.machineId } : {}),
      ...(f.from || f.to ? { reportedAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } } : {}),
    };
    const [total, rows] = await Promise.all([
      db.machineBreakdown.count({ where }),
      db.machineBreakdown.findMany({
        where,
        orderBy: [{ reportedAt: "desc" }, { id: "desc" }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: { machine: { select: { id: true, code: true, name: true } } },
      }),
    ]);
    const wos = await db.workOrder.findMany({ where: { id: { in: rows.map((b) => b.workOrderId).filter((x): x is string => !!x) } }, select: { id: true, woNo: true } });
    const names = await userNames(rows.flatMap((b) => [b.reportedById, b.resolvedById, b.maintenanceById]));
    const now = deps.now().getTime();
    res.json(
      ok(
        rows.map((b) => ({
          id: b.id,
          breakdownNo: b.breakdownNo,
          machine: b.machine,
          woNo: wos.find((w) => w.id === b.workOrderId)?.woNo ?? null,
          workOrderId: b.workOrderId,
          reason: b.reason,
          remarks: b.remarks,
          status: b.status,
          reportedAt: b.reportedAt,
          reportedBy: names.get(b.reportedById) ?? null,
          lastConfirmedGood: b.lastConfirmedGood ? q(b.lastConfirmedGood) : null,
          expectedReadyAt: b.expectedReadyAt,
          maintenanceNote: b.maintenanceNote,
          maintenanceBy: b.maintenanceById ? (names.get(b.maintenanceById) ?? null) : null,
          resolvedAt: b.resolvedAt,
          resolvedBy: b.resolvedById ? (names.get(b.resolvedById) ?? null) : null,
          resolutionNote: b.resolutionNote,
          safetyConfirmed: b.safetyConfirmed,
          downtimeMinutes: Math.round(((b.resolvedAt?.getTime() ?? now) - b.reportedAt.getTime()) / 60000),
        })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });

  /** Steps that can be moved now: not running, no request open, started on a machine or next up and planned on one. Machines that are down first. */
  r.get("/machine-changes/candidates", requirePermission("shopfloor.machine.change"), async (_req, res) => {
    const steps = await db.workOrderProcess.findMany({
      where: { status: { notIn: ["COMPLETED", "RUNNING"] }, sessions: { none: { status: "RUNNING" } }, changes: { none: { status: "PENDING" } }, workOrder: { status: { in: [...WORKABLE_WO, "ON_HOLD"] as WorkOrderStatus[] } } },
      include: { process: { select: { name: true } }, workOrder: { include: { processes: true } } },
    });
    const machines = new Map((await db.machine.findMany({ where: { id: { in: steps.flatMap((s) => s.assignedMachineId ?? []) } }, select: { id: true, code: true, name: true, status: true } })).map((m) => [m.id, m]));
    const planned = await plannedMachines(db, steps.map((s) => s.id));
    const rows = steps.flatMap((s) => {
      const machine = s.assignedMachineId ? machines.get(s.assignedMachineId) : planned.get(s.id)?.[0];
      const nextUp = !s.workOrder.processes.some((p) => p.seq < s.seq && p.status !== "COMPLETED");
      if (!machine || (!s.assignedMachineId && !nextUp)) return [];
      const qty = processQuantities(s.workOrder, s.workOrder.processes, s);
      return [{ id: s.id, woNo: s.workOrder.woNo, uom: s.workOrder.uom, process: s.process, assignedMachine: machine, started: !!s.startedAt, down: BLOCKED_MACHINE.has(machine.status), good: q(s.goodQty), quantities: { outstanding: q(qty.outstanding) } }];
    });
    res.json(ok(rows.sort((a, b) => Number(b.down) - Number(a.down) || Number(b.started) - Number(a.started) || a.woNo.localeCompare(b.woNo))));
  });

  r.get("/machine-changes", requireAnyPermission("shopfloor.output.view", "shopfloor.machine.change", "shopfloor.machine.change.approve"), async (req, res) => {
    const f = query(req, z.object({ ...paging, status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional() }));
    const where = f.status ? { status: f.status } : {};
    const [total, rows] = await Promise.all([
      db.machineChange.count({ where }),
      db.machineChange.findMany({
        where,
        orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: { woProcess: { include: { process: { select: { name: true } }, workOrder: { select: { woNo: true } } } } },
      }),
    ]);
    const machines = await db.machine.findMany({ where: { id: { in: rows.flatMap((c) => [c.fromMachineId, c.toMachineId]).filter((x): x is string => !!x) } }, select: { id: true, code: true, name: true } });
    const names = await userNames(rows.flatMap((c) => [c.requestedById, c.decidedById]));
    res.json(
      ok(
        rows.map((c) => ({
          id: c.id,
          workOrderId: c.workOrderId,
          woNo: c.woProcess.workOrder.woNo,
          process: c.woProcess.process.name,
          from: machines.find((m) => m.id === c.fromMachineId) ?? null,
          to: machines.find((m) => m.id === c.toMachineId) ?? null,
          prevMachineGood: q(c.prevMachineGood),
          prevMachineReject: q(c.prevMachineReject),
          outstandingQty: q(c.outstandingQty),
          reason: c.reason,
          status: c.status,
          requestedBy: names.get(c.requestedById) ?? null,
          requestedAt: c.requestedAt,
          decidedBy: c.decidedById ? (names.get(c.decidedById) ?? null) : null,
          decidedAt: c.decidedAt,
          decisionNote: c.decisionNote,
        })),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });

  /** Summary numbers for the Shopfloor monitoring header (all from live records). */
  r.get("/summary", MONITOR, async (_req, res) => {
    const [byStatus, running, pendingChanges, openBreakdowns, workable] = await Promise.all([
      db.machine.groupBy({ by: ["status"], where: { isActive: true }, _count: { _all: true } }),
      db.productionSession.count({ where: { status: "RUNNING" } }),
      db.machineChange.count({ where: { status: "PENDING" } }),
      db.machineBreakdown.count({ where: { status: { not: "RESOLVED" } } }),
      db.workOrder.count({ where: { status: { in: [...WORKABLE_WO] as never } } }),
    ]);
    res.json(ok({ machinesByStatus: Object.fromEntries(byStatus.map((b) => [b.status, b._count._all])), runningSessions: running, pendingMachineChanges: pendingChanges, openBreakdowns, activeWorkOrders: workable }));
  });

  return r;
}
