import { autoSchedule } from "./auto-schedule.service";
import { FLOOR_STATES, FLOOR_WHERE, MATERIAL_FILTERS, MATERIAL_ORDER, materialWhere, PJO_STAGE, pjoProgress, pjosAtProcess, pjoStage } from "./pjo-progress";
import { startBlockers, waitingForMaterial } from "./start-gate";
import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma, WmsStatus } from "../../generated/prisma/client";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, changes, idParam, ok, pageMeta, params, query } from "../../lib/http";
import type { DbOrTx } from "../../lib/prisma";
import { addDays, DAY_KEY, dateColumn, dayKey, dayRange } from "../../lib/day";
import { D, isQtyInput, q } from "../../lib/qty";
import { requireAnyPermission, requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { conversionQuery } from "../bom/conversion";
import { fileView } from "../bom/files.routes";
import { cardConversion } from "../bom/product.service";
import { SHOPFLOOR_TX } from "../shopfloor/session.service";
import { openInterruptions } from "../shopfloor/cut-queue.service";
import { plannedMachines } from "../shopfloor/machine-lock";
import { rejectView } from "../shopfloor/reject-limit";
import { isStanding, processQuantities, qtyView } from "../shopfloor/state";
import { uomCode } from "../bom/uom";
import { checkUoms } from "../masterdata/references.routes";
import * as svc from "./orders.service";
import { appliedDates, refreshEstimates } from "./estimate.service";
import { customerRequirements } from "./customer-requirements";
import { productionSheet } from "./production-sheet";
import { jobReconciliation } from "./reconciliation";
import { activeReasons } from "./reasons";
import { BOM_CODE, codeContains, partCodeOf } from "../bom/art-no";

const qty = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0 (max 4 decimals)");
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));
const date = z.coerce.date().optional().nullable();
const priority = z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]);
const reasonSchema = z.object({ reason: text(500) });

const pjoSchema = z.object({
  bomId: z.uuid({ message: "Choose a Part Code" }),
  orderQty: qty,
  uom: uomCode,
  requiredDate: date,
  priority: priority.optional(),
  customerRef: text(120),
  productRef: text(120),
  salesOrderRef: text(60),
  customerPoRef: text(60),
  soItemRemark: text(500),
  orderType: text(30),
  remarks: text(500),
  /** The way from before 2026-12-23 (several Job Orders made by hand): only for development and test data. */
  splitJobs: z.boolean().optional(),
});
const releaseSchema = z.object({ routineId: z.uuid().optional().nullable(), processIds: z.array(z.uuid()).max(30).optional() });
const woSchema = z.object({
  pjoId: z.uuid({ message: "Choose a Production Job Order" }),
  quantity: qty,
  plannedDate: date,
  priority: priority.optional(),
  remarks: text(500),
  routineId: z.uuid().optional().nullable(),
  processIds: z.array(z.uuid()).max(30).optional(),
});
const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(60).optional(),
  status: z.string().max(200).optional(),
  /** "started" = in progress or to finish (orders that Finish order can take). */
  stage: z.enum(["planned", "in_progress", "to_finish", "completed", "started"]).optional(),
  /** Orders in production by what happens now. */
  floor: z.enum(FLOOR_STATES).optional(),
  pjoId: z.uuid().optional(),
  /** Production Job Orders by the status of their job, "A,B". */
  jobStatus: z.string().max(200).optional(),
  /** Open Job Orders by the order's required date (plant day). */
  due: z.enum(["overdue", "today", "week"]).optional(),
  /** Job Orders completed on or after this plant day. */
  completedFrom: z.string().regex(DAY_KEY, "Use YYYY-MM-DD").optional(),
  /** Job Orders completed on this plant day. */
  completedOn: z.string().regex(DAY_KEY, "Use YYYY-MM-DD").optional(),
});
const day = z.string().regex(DAY_KEY, "Enter a date").optional();
const wholeNo = z.coerce.number().int().min(1).max(100_000).optional();
const orderQty = z.coerce.number().min(0).max(1_000_000_000).optional();
/** The order list: one filter per column (user request 2026-12-24). */
const pjoListSchema = listSchema.extend({
  pjoNo: z.string().trim().max(30).optional(),
  customer: z.string().trim().max(120).optional(),
  salesOrder: z.string().trim().max(60).optional(),
  customerPo: z.string().trim().max(60).optional(),
  partCode: z.string().trim().max(40).optional(),
  label: z.string().trim().max(100).optional(),
  qtyFrom: orderQty,
  qtyTo: orderQty,
  startFrom: day,
  startTo: day,
  endFrom: day,
  endTo: day,
  requiredFrom: day,
  requiredTo: day,
  priority: priority.optional(),
  /** Process of the current step. */
  processId: z.uuid().optional(),
  material: z.enum(MATERIAL_FILTERS).optional(),
  artworkRev: wholeNo,
  bomRev: wholeNo,
});
/** From / to plant days (both included) of a moment. */
const between = (from?: string, to?: string) => ({ ...(from ? { gte: dayRange(from).start } : {}), ...(to ? { lt: dayRange(to).end } : {}) });
const WO_STATUSES = ["PLANNED", "RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED", "COMPLETED", "ON_HOLD", "CANCELLED"] as const;
const PJO_STATUSES = ["DRAFT", "RELEASED", "CLOSED", "CANCELLED"] as const;
/** "A,B" status filter, validated against the enum (an unknown value is a 422, not a server error). */
export function statusIn<T extends string>(raw: string | undefined, allowed: readonly T[]): T[] | undefined {
  if (!raw) return undefined;
  const values = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = values.find((v) => !(allowed as readonly string[]).includes(v));
  if (bad) throw errors.validation([{ path: "status", message: `Unknown status ${bad}` }]);
  return values as T[];
}

const worstMaterial = (mrs: { wmsStatus: WmsStatus | null }[]) => MATERIAL_ORDER.find((s) => mrs.some((m) => m.wmsStatus === s)) ?? null;

const jobOf = (p: { splitJobs: boolean; workOrders: { status: string; processes: { status: string; process: { name: string } }[] }[] }) => {
  const w = p.splitJobs ? undefined : p.workOrders[0];
  return w ? { status: w.status, currentProcess: w.processes.find((x) => x.status !== "COMPLETED")?.process.name ?? null, processCount: w.processes.length, completedProcesses: w.processes.filter((x) => x.status === "COMPLETED").length } : null;
};

/** Work Order (Job Order) full view: PJO, frozen artwork, route with quantities. */
export async function workOrderView(db: DbOrTx, id: string, now: Date) {
  const wo = await db.workOrder.findUnique({
    where: { id },
    include: {
      processes: { orderBy: { seq: "asc" }, include: { process: { select: { id: true, code: true, name: true, rejectWarnPct: true, rejectApprovalPct: true } } } },
      pjo: {
        include: {
          bom: { select: { id: true, ...BOM_CODE } },
          artworkRevision: { include: { file: true } },
          componentRevision: { select: { revisionNo: true } },
          sampleRound: { select: { roundNo: true, request: { select: { id: true, requestNo: true } } } },
        },
      },
    },
  });
  if (!wo) throw errors.notFound("Job Order");
  const machineIds = wo.processes.map((p) => p.assignedMachineId).filter((x): x is string => !!x);
  const machines = await db.machine.findMany({ where: { id: { in: machineIds } }, select: { id: true, code: true, name: true, status: true } });
  const machineOf = new Map(machines.map((m) => [m.id, m]));
  const planned = await plannedMachines(db, wo.processes.map((p) => p.id));
  const pending = await db.machineChange.findMany({ where: { workOrderId: id, status: "PENDING" }, select: { woProcessId: true, toMachineId: true, id: true } });
  const cuts = new Map((await openInterruptions(db, { woProcess: { workOrderId: id } })).map((i) => [i.woProcessId, { urgentWoNo: i.urgentWoProcess.workOrder.woNo, status: i.status }]));
  const currentSeq = wo.processes.find((p) => p.status !== "COMPLETED")?.seq ?? null;
  const early = wo.earlyStartById ? await db.user.findUnique({ where: { id: wo.earlyStartById }, select: { fullName: true } }) : null;
  return {
    id: wo.id,
    woNo: wo.woNo,
    status: wo.status,
    quantity: q(wo.quantity),
    uom: wo.uom,
    plannedDate: wo.plannedDate,
    priority: wo.priority,
    remarks: wo.remarks,
    holdReason: wo.holdReason,
    holdReasonCodeId: wo.holdReasonCodeId,
    releasedAt: wo.releasedAt,
    completedAt: wo.completedAt,
    completionNote: wo.completionNote,
    /** Why the first Check In has to wait (material, planned day). */
    startBlockers: wo.status === "RELEASED" ? await startBlockers(db, wo, wo.processes, now) : [],
    earlyStart: wo.earlyStartAt ? { at: wo.earlyStartAt, by: early?.fullName ?? null, note: wo.earlyStartNote } : null,
    pjo: {
      id: wo.pjo.id,
      pjoNo: wo.pjo.pjoNo,
      kind: wo.pjo.kind,
      splitJobs: wo.pjo.splitJobs,
      sample: wo.pjo.sampleRound ? { requestId: wo.pjo.sampleRound.request.id, requestNo: wo.pjo.sampleRound.request.requestNo, roundNo: wo.pjo.sampleRound.roundNo } : null,
      status: wo.pjo.status,
      customerRef: wo.pjo.customerRef,
      fatherCode: partCodeOf(wo.pjo.bom),
      bomId: wo.pjo.bom.id,
      labelDescription: wo.pjo.artworkRevision.labelDescription,
      artworkRevision: wo.pjo.artworkRevision.revisionNo,
      componentRevision: wo.pjo.componentRevision?.revisionNo ?? null,
      artworkFile: fileView(wo.pjo.artworkRevision.file),
    },
    currentSeq,
    processes: wo.processes.map((p) => ({
      id: p.id,
      seq: p.seq,
      process: { id: p.process.id, code: p.process.code, name: p.process.name },
      status: p.status,
      assignedMachine: p.assignedMachineId ? (machineOf.get(p.assignedMachineId) ?? null) : null,
      /** Machine in the applied plan; the step belongs to it until it starts or is moved. */
      plannedMachine: p.assignedMachineId ? null : (planned.get(p.id)?.[0] ?? null),
      allowPartialTransfer: p.allowPartialTransfer,
      allowSplit: p.allowSplit,
      extraAllowedQty: q(p.extraAllowedQty),
      startedAt: p.startedAt,
      completedAt: p.completedAt,
      completionNote: p.completionNote,
      pendingMachineChange: pending.find((c) => c.woProcessId === p.id) ?? null,
      cutQueue: cuts.get(p.id) ?? null,
      quantities: qtyView(processQuantities(wo, wo.processes, p)),
      rejectLimit: rejectView(p.process, p, wo.quantity),
    })),
  };
}

/** Master Card revision a PJO is frozen on (null for Part Codes without a product). */
const masterCardView = (p: { product: { productCode: string; currentCardRevNo: number } | null; masterCardRevision: { revisionNo: number } | null }) =>
  p.product && p.masterCardRevision
    ? { productCode: p.product.productCode, revisionNo: p.masterCardRevision.revisionNo, newerAvailable: p.product.currentCardRevNo > p.masterCardRevision.revisionNo }
    : null;

/** Jobs by status, required date and completion day: one rule for the list of jobs and the orders that have them. */
function jobWhere(status: (typeof WO_STATUSES)[number][] | undefined, f: { due?: "overdue" | "today" | "week"; completedFrom?: string; completedOn?: string }, now: Date): Prisma.WorkOrderWhereInput {
  const todayKey = dayKey(now);
  const dueWhere: Record<"overdue" | "today" | "week", Prisma.DateTimeNullableFilter> = {
    overdue: { lt: dateColumn(todayKey) },
    today: { equals: dateColumn(todayKey) },
    week: { gte: dateColumn(todayKey), lt: dateColumn(addDays(todayKey, 7)) },
  };
  return {
    ...(status ? { status: { in: status } } : {}),
    ...(f.due ? { status: { in: (status ?? ["PLANNED", "RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED", "ON_HOLD"]).filter((s) => s !== "COMPLETED" && s !== "CANCELLED") }, pjo: { requiredDate: dueWhere[f.due] } } : {}),
    ...(f.completedFrom ? { completedAt: { gte: dayRange(f.completedFrom).start } } : {}),
    ...(f.completedOn ? { completedAt: { gte: dayRange(f.completedOn).start, lt: dayRange(f.completedOn).end } } : {}),
  };
}

export function orderRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const actor = (req: Request): svc.Actor => ({ user: requireUser(req), ctx: req.ctx });
  /** The change is saved already: an estimate that can't be worked out must not turn it into an error. */
  const estimate = (releasedId?: string) => refreshEstimates(db, deps.now(), releasedId).catch((err: unknown) => deps.logger.error({ err }, "estimate of Production Job Orders failed"));

  // ----- Production Job Order -------------------------------------------
  r.get("/production-job-orders", requirePermission("planning.pjo.view"), async (req, res) => {
    const f = query(req, pjoListSchema);
    const pjoStatus = statusIn(f.status, PJO_STATUSES);
    const jobStatus = statusIn(f.jobStatus, WO_STATUSES);
    const atProcess = f.processId ? await pjosAtProcess(db, f.processId) : null;
    // Column filters count in the tabs too.
    const search: Prisma.ProductionJobOrderWhereInput = {
      AND: [
        ...(f.pjoNo ? [{ pjoNo: { contains: f.pjoNo } }] : []),
        ...(f.customer ? [{ customerRef: { contains: f.customer } }] : []),
        ...(f.salesOrder ? [{ salesOrderRef: { contains: f.salesOrder } }] : []),
        ...(f.customerPo ? [{ customerPoRef: { contains: f.customerPo } }] : []),
        ...(f.partCode ? [{ bom: codeContains(f.partCode) }] : []),
        ...(f.label ? [{ artworkRevision: { labelDescription: { contains: f.label } } }] : []),
        ...(f.qtyFrom !== undefined || f.qtyTo !== undefined ? [{ orderQty: { gte: f.qtyFrom, lte: f.qtyTo } }] : []),
        ...(f.startFrom || f.startTo ? [{ estimatedStart: between(f.startFrom, f.startTo) }] : []),
        ...(f.endFrom || f.endTo ? [{ estimatedEnd: between(f.endFrom, f.endTo) }] : []),
        ...(f.requiredFrom || f.requiredTo ? [{ requiredDate: { ...(f.requiredFrom ? { gte: dateColumn(f.requiredFrom) } : {}), ...(f.requiredTo ? { lte: dateColumn(f.requiredTo) } : {}) } }] : []),
        ...(f.priority ? [{ priority: f.priority }] : []),
        ...(atProcess ? [{ id: { in: atProcess } }] : []),
        ...(f.material ? [materialWhere(f.material)] : []),
        ...(f.artworkRev ? [{ artworkRevision: { revisionNo: f.artworkRev } }] : []),
        ...(f.bomRev ? [{ componentRevision: { revisionNo: f.bomRev } }] : []),
      ],
      ...(pjoStatus ? { status: { in: pjoStatus } } : {}),
      ...(f.q ? { OR: [{ pjoNo: { contains: f.q } }, { customerRef: { contains: f.q } }, { salesOrderRef: { contains: f.q } }, { customerPoRef: { contains: f.q } }, { workOrders: { some: { woNo: { contains: f.q } } } }, { bom: codeContains(f.q) }, { bom: { labelDescription: { contains: f.q } } }] } : {}),
    };
    const byJob = jobStatus || f.due || f.completedFrom || f.completedOn ? [{ workOrders: { some: jobWhere(jobStatus, f, deps.now()) } }] : [];
    const where: Prisma.ProductionJobOrderWhereInput = { AND: [search, ...byJob, ...(f.stage === "started" ? [{ OR: [PJO_STAGE.in_progress, PJO_STAGE.to_finish] }] : f.stage ? [PJO_STAGE[f.stage]] : []), ...(f.floor ? [FLOOR_WHERE[f.floor]] : [])] };
    const [total, rows, planned, inProgress, toFinish, completed] = await Promise.all([
      db.productionJobOrder.count({ where }),
      db.productionJobOrder.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          bom: { select: BOM_CODE },
          artworkRevision: { select: { revisionNo: true, labelDescription: true, file: true } },
          componentRevision: { select: { revisionNo: true } },
          workOrders: { select: { quantity: true, status: true, requisitions: { where: { status: { notIn: ["CANCELLED"] } }, select: { wmsStatus: true } }, processes: { orderBy: { seq: "asc" }, select: { status: true, process: { select: { name: true } } } }, _count: { select: { sessions: true } } } },
          product: { select: { productCode: true, currentCardRevNo: true } },
          masterCardRevision: { select: { revisionNo: true } },
          sampleRound: { select: { roundNo: true, request: { select: { id: true, requestNo: true } } } },
        },
      }),
      db.productionJobOrder.count({ where: { AND: [search, PJO_STAGE.planned] } }),
      db.productionJobOrder.count({ where: { AND: [search, PJO_STAGE.in_progress] } }),
      db.productionJobOrder.count({ where: { AND: [search, PJO_STAGE.to_finish] } }),
      db.productionJobOrder.count({ where: { AND: [search, PJO_STAGE.completed] } }),
    ]);
    const progress = await pjoProgress(db, rows.map((p) => p.id), deps.now());
    res.json(
      ok(
        rows.map((p) => ({
          id: p.id,
          pjoNo: p.pjoNo,
          kind: p.kind,
          sample: p.sampleRound ? { requestId: p.sampleRound.request.id, requestNo: p.sampleRound.request.requestNo, roundNo: p.sampleRound.roundNo } : null,
          status: p.status,
          stage: pjoStage(p),
          fatherCode: partCodeOf(p.bom),
          labelDescription: p.artworkRevision.labelDescription,
          artworkRevision: p.artworkRevision.revisionNo,
          componentRevision: p.componentRevision?.revisionNo ?? null,
          artworkFile: fileView(p.artworkRevision.file),
          customerRef: p.customerRef,
          orderQty: q(p.orderQty),
          uom: p.uom,
          allocatedQty: q(p.workOrders.filter((w) => w.status !== "CANCELLED").reduce((s, w) => s.plus(D(w.quantity)), D(0))),
          jobOrderCount: p.workOrders.filter((w) => w.status !== "CANCELLED").length,
          requiredDate: p.requiredDate,
          priority: p.priority,
          createdAt: p.createdAt,
          masterCard: masterCardView(p),
          splitJobs: p.splitJobs,
          salesOrderRef: p.salesOrderRef,
          estimatedStart: p.estimatedStart,
          estimatedEnd: p.estimatedEnd,
          estimateNote: p.estimateNote,
          /** Where the one job of the order stands (null when split or not released). */
          job: jobOf(p),
          /** The shopfloor side of an order that has started (null = not started). */
          progress: progress.get(p.id) ?? null,
          /** Material at the WMS: the worst of its MRS (null = none sent). */
          material: worstMaterial(p.workOrders.flatMap((w) => w.requisitions)),
        })),
        { ...pageMeta(f.page, f.pageSize, total), stages: { planned, in_progress: inProgress, to_finish: toFinish, completed } },
      ),
    );
  });

  /** Content of the printed Production Order. */
  r.get("/production-job-orders/:id/sheet", requirePermission("planning.pjo.view"), async (req, res) => {
    res.json(ok(await productionSheet(db, params(req, idParam).id)));
  });

  r.get("/production-job-orders/:id", requirePermission("planning.pjo.view"), async (req, res) => {
    const { id } = params(req, idParam);
    const p = await db.productionJobOrder.findUnique({
      where: { id },
      include: {
        bom: { select: { id: true, ...BOM_CODE, status: true, currentArtworkRevNo: true, currentComponentRevNo: true } },
        artworkRevision: { include: { file: true } },
        componentRevision: { include: { lines: { orderBy: { lineNo: "asc" }, include: { sonCode: { select: { sonCode: true } } } } } },
        workOrders: { orderBy: { woNo: "asc" }, include: { requisitions: { where: { status: { not: "CANCELLED" } }, orderBy: { mrsNo: "asc" }, select: { id: true, mrsNo: true, status: true, wmsStatus: true, lines: { select: { sonCodeId: true } } } } } },
        product: { select: { id: true, productCode: true, name: true, currentCardRevNo: true } },
        masterCardRevision: { select: { revisionNo: true, routine: { select: { status: true, steps: { orderBy: { seq: "asc" }, select: { process: { select: { name: true } } } } } } } },
        sampleRound: { select: { roundNo: true, request: { select: { id: true, requestNo: true } } } },
        salesOrderLine: { select: { salesOrder: { select: { id: true, soNo: true } } } },
      },
    });
    if (!p) throw errors.notFound("Production Job Order");
    const routine = p.masterCardRevision?.routine;
    // For a product's Part Code, "newer" means a newer released Master Card.
    const linkedProduct = p.product ?? (await db.product.findUnique({ where: { bomId: p.bom.id }, select: { id: true, productCode: true, name: true, currentCardRevNo: true } }));
    res.json(
      ok({
        id: p.id,
        pjoNo: p.pjoNo,
        kind: p.kind,
        sample: p.sampleRound ? { requestId: p.sampleRound.request.id, requestNo: p.sampleRound.request.requestNo, roundNo: p.sampleRound.roundNo } : null,
        status: p.status,
        customerRef: p.customerRef,
        productRef: p.productRef,
        salesOrderRef: p.salesOrderRef,
        customerPoRef: p.customerPoRef,
        soItemRemark: p.soItemRemark,
        orderType: p.orderType,
        wmsReceiptRef: p.wmsReceiptRef,
        orderQty: q(p.orderQty),
        uom: p.uom,
        requiredDate: p.requiredDate,
        priority: p.priority,
        remarks: p.remarks,
        releasedAt: p.releasedAt,
        createdAt: p.createdAt,
        splitJobs: p.splitJobs,
        salesOrder: p.salesOrderLine?.salesOrder ?? null,
        /** Processes of the Master Card's routine; null = the planner chooses them at release. */
        route: routine?.status === "ACTIVE" && routine.steps.length ? routine.steps.map((s) => s.process.name) : null,
        /** Scheduler estimate (material not checked) and the applied plan once the order is in it. */
        estimate: { start: p.estimatedStart, end: p.estimatedEnd, note: p.estimateNote, at: p.estimatedAt },
        plan: await appliedDates(db, p.workOrders.map((w) => w.id)),
        /** MRS of the order, and materials no MRS asks for (their need can't be worked out from the Master Card). */
        material: {
          /** Not in the plan until its material is ready. */
          waiting: p.status === "RELEASED" && [...(await waitingForMaterial(db, p.workOrders.filter((w) => w.status === "RELEASED").map((w) => w.id))).values()][0]?.text || null,
          mrs: p.workOrders.flatMap((w) => w.requisitions.map(({ lines: _, ...m }) => m)),
          notRequested: p.status === "RELEASED" ? (p.componentRevision?.lines ?? []).filter((l) => !p.workOrders.some((w) => w.requisitions.some((m) => m.lines.some((x) => x.sonCodeId === l.sonCodeId)))).map((l) => l.materialCode) : [],
        },
        bom: {
          ...p.bom,
          labelDescription: p.artworkRevision.labelDescription,
          artworkRevision: p.artworkRevision.revisionNo,
          componentRevision: p.componentRevision?.revisionNo ?? null,
          newerRevisionAvailable:
            p.status === "DRAFT" &&
            (linkedProduct
              ? linkedProduct.currentCardRevNo !== (p.masterCardRevision?.revisionNo ?? 0)
              : p.bom.currentArtworkRevNo !== p.artworkRevision.revisionNo || p.bom.currentComponentRevNo !== (p.componentRevision?.revisionNo ?? 0)),
          artworkFile: fileView(p.artworkRevision.file),
          components:
            p.componentRevision?.lines.map((l) => ({ sonCode: l.sonCode.sonCode, materialCode: l.materialCode, materialDescription: l.materialDescription, quantity: l.quantity ? q(l.quantity) : null, uom: l.uom })) ?? [],
        },
        workOrders: p.workOrders.map((w) => ({ id: w.id, woNo: w.woNo, status: w.status, quantity: q(w.quantity), plannedDate: w.plannedDate, priority: w.priority })),
        allocatedQty: q(p.workOrders.filter((w) => w.status !== "CANCELLED").reduce((s, w) => s.plus(D(w.quantity)), D(0))),
        masterCard: masterCardView(p),
        product: linkedProduct ? { id: linkedProduct.id, productCode: linkedProduct.productCode, name: linkedProduct.name, currentCardRevNo: linkedProduct.currentCardRevNo } : null,
      }),
    );
  });

  r.post("/production-job-orders", requirePermission("planning.pjo.create"), async (req, res) => {
    const input = body(req, pjoSchema);
    if (input.splitJobs && deps.config.NODE_ENV === "production") throw errors.validation([{ path: "splitJobs", message: "A Production Job Order is one job" }]);
    await checkUoms(db, [{ path: "uom", uom: input.uom }]);
    const pjo = await db.$transaction((tx) => svc.createPjo(tx, actor(req), input, deps.now()));
    if (!pjo.splitJobs) await estimate();
    res.status(201).json(ok({ id: pjo.id, pjoNo: pjo.pjoNo }));
  });
  r.patch("/production-job-orders/:id", requirePermission("planning.pjo.create"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = changes(req, pjoSchema.partial());
    await checkUoms(db, [{ path: "uom", uom: input.uom }], { allowInactive: true });
    const pjo = await db.$transaction((tx) => svc.updatePjo(tx, actor(req), id, input));
    if (!pjo.splitJobs) await estimate();
    res.json(ok({ saved: true }));
  });
  /** Work the estimated dates of the draft orders out again (machines, shifts or the queue changed). */
  r.post("/production-job-orders/estimate", requirePermission("planning.pjo.create"), async (_req, res) => {
    await refreshEstimates(db, deps.now());
    res.json(ok({ saved: true }));
  });
  r.post("/production-job-orders/:id/release", requirePermission("planning.pjo.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const route = body(req, releaseSchema);
    const pjo = await db.$transaction((tx) => svc.releasePjo(tx, actor(req), id, deps.now(), route));
    await autoSchedule(deps, req);
    if (!pjo.splitJobs) await estimate(id);
    res.json(ok({ status: pjo.status }));
  });
  r.post("/production-job-orders/:id/cancel", requirePermission("planning.pjo.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const { reason } = body(req, reasonSchema);
    const r = await db.$transaction((tx) => svc.cancelPjo(tx, actor(req), id, reason, deps.now()), SHOPFLOOR_TX);
    // Its stock may complete another order.
    await autoSchedule(deps, req);
    if (!r.pjo.splitJobs) await estimate();
    res.json(ok({ status: "CANCELLED", material: r.material }));
  });

  // ----- Job Order (Work Order) -----------------------------------------
  r.get("/work-orders", requireAnyPermission("planning.jo.view", "shopfloor.wip.view"), async (req, res) => {
    const f = query(req, listSchema);
    const woStatus = statusIn(f.status, WO_STATUSES);
    const where: Prisma.WorkOrderWhereInput = {
      ...jobWhere(woStatus, f, deps.now()),
      ...(f.pjoId ? { pjoId: f.pjoId } : {}),
      ...(f.q ? { OR: [{ woNo: { contains: f.q } }, { pjo: { pjoNo: { contains: f.q } } }, { pjo: { bom: codeContains(f.q) } }, { pjo: { artworkRevision: { labelDescription: { contains: f.q } } } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      db.workOrder.count({ where }),
      db.workOrder.findMany({
        where,
        orderBy: [{ createdAt: "desc" }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          pjo: { select: { pjoNo: true, kind: true, customerRef: true, requiredDate: true, bom: { select: BOM_CODE }, artworkRevision: { select: { labelDescription: true, file: true } } } },
          processes: { orderBy: { seq: "asc" }, include: { process: { select: { name: true } } } },
        },
      }),
    ]);
    res.json(
      ok(
        rows.map((w) => {
          const current = w.processes.find((p) => p.status !== "COMPLETED") ?? null;
          const last = w.processes[w.processes.length - 1];
          return {
            id: w.id,
            woNo: w.woNo,
            status: w.status,
            pjoNo: w.pjo.pjoNo,
            sample: w.pjo.kind === "SAMPLE",
            fatherCode: partCodeOf(w.pjo.bom),
            labelDescription: w.pjo.artworkRevision.labelDescription,
            artworkFile: fileView(w.pjo.artworkRevision.file),
            quantity: q(w.quantity),
            uom: w.uom,
            plannedDate: w.plannedDate,
            requiredDate: w.pjo.requiredDate,
            customerRef: w.pjo.customerRef,
            priority: w.priority,
            currentProcess: current ? { name: current.process.name, status: current.status, seq: current.seq } : null,
            processCount: w.processes.length,
            completedProcesses: w.processes.filter((p) => p.status === "COMPLETED").length,
            finalGood: last ? q(last.goodQty) : "0",
          };
        }),
        pageMeta(f.page, f.pageSize, total),
      ),
    );
  });

  r.get("/work-orders/:id", requireAnyPermission("planning.jo.view", "shopfloor.wip.view", "shopfloor.handheld"), async (req, res) => {
    const { id } = params(req, idParam);
    res.json(ok(await workOrderView(db, id, deps.now())));
  });

  /** The customer and their quality requirements (Customer Master), for the Job Order page, traveller and OQC. */
  // Yield and reconciliation: input vs output per process, material used vs the Master Card need.
  r.get("/work-orders/:id/reconciliation", requireAnyPermission("planning.jo.view", "shopfloor.output.view", "reports.view"), async (req, res) => {
    res.json(ok(await jobReconciliation(db, params(req, idParam).id)));
  });

  r.get("/work-orders/:id/customer", requireAnyPermission("planning.jo.view", "shopfloor.wip.view", "shopfloor.handheld", "qc.oqc.view"), async (req, res) => {
    const { id } = params(req, idParam);
    const c = await customerRequirements(db, id);
    if (!c) throw errors.notFound("Job Order");
    res.json(ok(c));
  });

  /** A quantity in labels, metres, m², rolls and kg, from the Master Card revision frozen on the order. */
  r.get("/work-orders/:id/conversion", requireAnyPermission("planning.jo.view", "shopfloor.wip.view", "shopfloor.handheld"), async (req, res) => {
    const { id } = params(req, idParam);
    const f = query(req, conversionQuery);
    const wo = await db.workOrder.findUnique({ where: { id }, select: { pjo: { select: { pjoNo: true, masterCardRevisionId: true } } } });
    if (!wo) throw errors.notFound("Job Order");
    if (!wo.pjo.masterCardRevisionId) throw errors.rule("NO_MASTER_CARD", `${wo.pjo.pjoNo} has no Master Card, so there is no feed length, UPS or labels per roll to convert with.`);
    res.json(ok(await cardConversion(db, wo.pjo.masterCardRevisionId, f)));
  });

  /** Complete production journey across machines: sessions, machine changes, breakdowns. */
  r.get("/work-orders/:id/journey", requireAnyPermission("planning.jo.view", "shopfloor.wip.view"), async (req, res) => {
    const { id } = params(req, idParam);
    const [sessions, changes, breakdowns, rejectApprovals] = await Promise.all([
      db.productionSession.findMany({ where: { workOrderId: id }, orderBy: [{ checkInAt: "asc" }, { sessionNo: "asc" }], include: { machine: { select: { code: true, name: true } } } }),
      db.machineChange.findMany({ where: { workOrderId: id }, orderBy: { requestedAt: "asc" } }),
      db.machineBreakdown.findMany({ where: { workOrderId: id }, orderBy: { reportedAt: "asc" }, include: { machine: { select: { code: true, name: true } } } }),
      db.rejectApproval.findMany({ where: { workOrderId: id }, orderBy: { id: "asc" } }),
    ]);
    const userIds = [...sessions.map((s) => s.operatorId), ...changes.flatMap((c) => [c.requestedById, c.decidedById]), ...breakdowns.map((b) => b.reportedById), ...rejectApprovals.map((x) => x.approvedById)].filter((x): x is string => !!x);
    const machineIds = changes.flatMap((c) => [c.fromMachineId, c.toMachineId]).filter((x): x is string => !!x);
    const [users, machines] = await Promise.all([
      db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }),
      db.machine.findMany({ where: { id: { in: machineIds } }, select: { id: true, code: true, name: true } }),
    ]);
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));
    const machineOf = new Map(machines.map((m) => [m.id, m]));
    const outputs = await db.productionOutput.findMany({
      where: { sessionId: { in: sessions.map((s) => s.id) } },
      orderBy: { id: "asc" },
      include: { correctedBy: true, waste: { orderBy: { id: "asc" }, include: { defectCode: { select: { id: true, code: true, name: true } } } } },
    });
    const correctors = await db.user.findMany({ where: { id: { in: outputs.flatMap((o) => (o.correctedBy ? [o.correctedBy.correctedById] : [])) } }, select: { id: true, fullName: true } });
    const wasteView = (x: (typeof outputs)[number]["waste"][number]) => ({ id: x.id.toString(), type: x.wasteType, qty: q(x.qty), unit: x.unit, rejectQty: q(x.rejectQty), formula: x.formula, defect: x.defectCode, remark: x.remark });
    /** Entries as they were recorded; reversing rows only show as the correction of the entry they cancel. */
    const entriesOf = (sessionId: string) =>
      outputs
        .filter((o) => o.sessionId === sessionId && o.kind !== "REVERSAL")
        .map((o) => {
          const c = o.correctedBy;
          const replacement = c ? outputs.find((x) => x.correctionId === c.id && x.kind === "CORRECTION") : null;
          return {
            id: o.id.toString(),
            kind: o.kind,
            recordedAt: o.recordedAt,
            goodQty: q(o.goodQty),
            rejectQty: q(o.rejectQty),
            waste: o.waste.map(wasteView),
            unexplainedReject: q(o.waste.reduce((left, x) => left.minus(D(x.rejectQty)), D(o.rejectQty))),
            correction: c
              ? { reason: c.reason, by: correctors.find((u) => u.id === c.correctedById)?.fullName ?? null, at: c.correctedAt, goodQty: q(replacement?.goodQty), rejectQty: q(replacement?.rejectQty) }
              : null,
          };
        });
    const wasteOf = (sessionId: string) => outputs.filter((o) => o.sessionId === sessionId && isStanding(o)).flatMap((o) => o.waste);
    res.json(
      ok({
        sessions: sessions.map((s) => ({
          id: s.id,
          sessionNo: s.sessionNo,
          woProcessId: s.woProcessId,
          machine: s.machine,
          operator: nameOf.get(s.operatorId) ?? null,
          checkInAt: s.checkInAt,
          checkOutAt: s.checkOutAt,
          status: s.status,
          checkOutType: s.checkOutType,
          goodQty: q(s.goodQty),
          rejectQty: q(s.rejectQty),
          entries: entriesOf(s.id),
          waste: wasteOf(s.id).map(wasteView),
          /** Reject recorded before causes were required. */
          unexplainedReject: q(wasteOf(s.id).reduce((left, x) => left.minus(D(x.rejectQty)), D(s.rejectQty))),
          remarks: s.remarks,
        })),
        machineChanges: changes.map((c) => ({
          id: c.id,
          woProcessId: c.woProcessId,
          from: c.fromMachineId ? (machineOf.get(c.fromMachineId) ?? null) : null,
          to: machineOf.get(c.toMachineId) ?? null,
          prevMachineGood: q(c.prevMachineGood),
          prevMachineReject: q(c.prevMachineReject),
          outstandingQty: q(c.outstandingQty),
          reason: c.reason,
          status: c.status,
          requestedBy: nameOf.get(c.requestedById) ?? null,
          requestedAt: c.requestedAt,
          decidedBy: c.decidedById ? (nameOf.get(c.decidedById) ?? null) : null,
          decidedAt: c.decidedAt,
        })),
        breakdowns: breakdowns.map((b) => ({
          id: b.id,
          breakdownNo: b.breakdownNo,
          woProcessId: b.woProcessId,
          machine: b.machine,
          reason: b.reason,
          remarks: b.remarks,
          status: b.status,
          reportedAt: b.reportedAt,
          reportedBy: nameOf.get(b.reportedById) ?? null,
          resolvedAt: b.resolvedAt,
        })),
        rejectApprovals: rejectApprovals.map((x) => ({
          id: x.id.toString(),
          woProcessId: x.woProcessId,
          goodQty: q(x.goodQty),
          rejectQty: q(x.rejectQty),
          pct: q(x.ratePct),
          limitPct: q(x.limitPct),
          maxPct: q(x.maxPct),
          reason: x.reason,
          by: nameOf.get(x.approvedById) ?? null,
          at: x.approvedAt,
        })),
      }),
    );
  });

  r.post("/work-orders", requirePermission("planning.jo.create"), async (req, res) => {
    const input = body(req, woSchema);
    const wo = await db.$transaction((tx) => svc.createWorkOrder(tx, actor(req), input, deps.now()));
    res.status(201).json(ok({ id: wo.id, woNo: wo.woNo }));
  });
  r.patch("/work-orders/:id", requirePermission("planning.jo.create"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = changes(req, woSchema.omit({ pjoId: true }).partial());
    await db.$transaction((tx) => svc.updateWorkOrder(tx, actor(req), id, input));
    res.json(ok({ saved: true }));
  });
  r.post("/work-orders/:id/release", requirePermission("planning.jo.release"), async (req, res) => {
    const { id } = params(req, idParam);
    await db.$transaction((tx) => svc.releaseWorkOrder(tx, actor(req), id, deps.now()));
    res.json(ok({ status: "RELEASED" }));
  });
  r.put("/work-orders/:id/priority", requirePermission("planning.jo.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, z.object({ priority, reason: z.string().trim().min(3, "Enter the reason").max(500) }));
    const wo = await db.$transaction((tx) => svc.setWorkOrderPriority(tx, actor(req), id, input.priority, input.reason));
    res.json(ok({ priority: wo.priority }));
  });
  /** Reason Code master entries offered when putting a Job Order on hold. */
  r.get("/hold-reasons", requirePermission("planning.jo.release"), async (_req, res) => {
    res.json(ok(await activeReasons(db, "HOLD")));
  });
  r.post("/work-orders/:id/early-start", requirePermission("shopfloor.start.early"), async (req, res) => {
    const { id } = params(req, idParam);
    const { reason } = body(req, z.object({ reason: z.string().trim().min(1, "Give the reason for starting early").max(500) }));
    await db.$transaction((tx) => svc.allowEarlyStart(tx, actor(req), id, reason, deps.now()));
    res.json(ok({ allowed: true }));
  });
  r.post("/work-orders/:id/hold", requirePermission("planning.jo.hold"), async (req, res) => {
    const { id } = params(req, idParam);
    const { reason, reasonCodeId } = body(req, reasonSchema.extend({ reasonCodeId: z.uuid().nullish() }));
    const wo = await db.$transaction((tx) => svc.holdWorkOrder(tx, actor(req), id, true, reason, deps.now(), reasonCodeId));
    res.json(ok({ status: wo.status }));
  });
  r.post("/work-orders/:id/unhold", requirePermission("planning.jo.hold"), async (req, res) => {
    const { id } = params(req, idParam);
    const { reason } = body(req, reasonSchema);
    const wo = await db.$transaction((tx) => svc.holdWorkOrder(tx, actor(req), id, false, reason, deps.now()));
    await autoSchedule(deps, req);
    res.json(ok({ status: wo.status }));
  });
  r.post("/work-orders/:id/cancel", requirePermission("planning.jo.release"), async (req, res) => {
    const { id } = params(req, idParam);
    const { reason } = body(req, reasonSchema);
    const r = await db.$transaction((tx) => svc.cancelWorkOrder(tx, actor(req), id, reason, deps.now()), SHOPFLOOR_TX);
    await autoSchedule(deps, req);
    res.json(ok({ status: "CANCELLED", material: r.material }));
  });
  r.post("/work-orders/:id/complete", requirePermission("planning.jo.complete"), async (req, res) => {
    const { id } = params(req, idParam);
    const { note } = body(req, z.object({ note: text(500) }));
    await db.$transaction((tx) => svc.completeWorkOrder(tx, actor(req), id, note, deps.now()));
    res.json(ok({ status: "COMPLETED" }));
  });
  r.put("/work-order-processes/:id/authorization", requirePermission("shopfloor.process.authorize"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(
      req,
      z.object({
        allowPartialTransfer: z.boolean().optional(),
        allowSplit: z.boolean().optional(),
        extraAllowedQty: z.union([z.number(), z.string()]).refine((v) => isQtyInput(v), "Enter 0 or more").optional(),
        note: z.string().trim().min(1, "Give the reason").max(500),
      }),
    );
    await db.$transaction((tx) => svc.authorizeProcess(tx, actor(req), id, input));
    res.json(ok({ saved: true }));
  });

  return r;
}
