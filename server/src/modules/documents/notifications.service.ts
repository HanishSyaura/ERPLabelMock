import type { Deps } from "../../deps";
import { dateColumn, dateColumnKey, dayKey } from "../../lib/day";
import { hasPermission, type AuthUser } from "../../middleware/context";
import { cardsBehindApprovedColours } from "../bom/approval.service";
import { currentRun } from "../planning/schedule.service";
import { deliveryCheck } from "../planning/delivery.service";
import { unaccountedWarnings } from "../planning/reconciliation";
import { interruptionView, openInterruptions } from "../shopfloor/cut-queue.service";
import { planHours } from "../shopfloor/running-hours";
import { parametersOutside } from "../shopfloor/setup.routes";
import { heldLotsInProduction } from "../qc/hold-propagation";
import { SEVERITY_RANK, type Alert } from "./dashboard.routes";

/**
 * Notification pane (bell in the header): everything that waits for somebody,
 * from live records. An item disappears when it is solved; nothing is stored.
 * `key` changes when the situation changes, so the pane can mark it as new.
 */

type Area = "SCHEDULE" | "MACHINES" | "ORDERS" | "MATERIAL" | "QUALITY";
type Detail =
  | { kind: "down"; down: Awaited<ReturnType<typeof deliveryCheck>>["down"][number] }
  | { kind: "cut"; cut: ReturnType<typeof interruptionView> }
  | { kind: "draft"; id: string };
export type Notification = Alert & { area: Area; detail?: Detail };

const AREA: [string, Area][] = [["bd-", "MACHINES"], ["mc-", "MACHINES"], ["ses-", "MACHINES"], ["mrs-", "MATERIAL"], ["qc-", "QUALITY"]];
const SCHEDULE = "/planning/machine-schedule";

/** One notification for all Job Orders with the same problem. */
const GROUPS = [
  { code: "BEHIND", severity: "high", type: "Behind the plan", role: "Production Supervisor", action: "Run Auto schedule", path: `${SCHEDULE}?open=auto` },
  { code: "NOT_PLANNABLE", severity: "medium", type: "Can't be planned", role: "Production Planner", action: "See what is missing", path: null },
  { code: "WAITING_FOR_MATERIAL", severity: "medium", type: "Waiting for material", role: "Material Controller", action: "See the Job Orders", path: null },
  { code: "NOT_IN_PLAN", severity: "medium", type: "Not in the applied plan", role: "Production Planner", action: "Run Auto schedule", path: `${SCHEDULE}?open=auto` },
  { code: "ON_HOLD", severity: "medium", type: "On hold", role: "Production Supervisor", action: "Solve the problem and release the hold", path: null },
] as const;

export async function notifications(deps: Deps, user: AuthUser, alerts: Alert[]): Promise<Notification[]> {
  const { db } = deps;
  const can = (k: string) => hasPermission(user, k);
  const out: Notification[] = alerts.map((a) => ({ ...a, area: AREA.find(([p]) => a.key.startsWith(p))?.[1] ?? "ORDERS" }));
  if (can("planning.schedule.view")) {
    const add = (n: Omit<Notification, "area" | "at"> & { area?: Area; at?: Date | null }) => out.push({ area: "SCHEDULE", at: null, ...n });
    const check = await deliveryCheck(db, deps.now());

    for (const down of check.down) {
      // Replaces the plain breakdown alert: this one has the stopped jobs and the actions.
      const i = out.findIndex((a) => a.key === `bd-${down.breakdown?.id}`);
      if (i >= 0) out.splice(i, 1);
      add({
        key: `down-${down.breakdown?.id ?? down.machineId}-${down.status}-${down.estimatePassed}-${down.stuck.map((s) => s.woNo).join()}`,
        area: "MACHINES",
        severity: down.status === "BREAKDOWN" || down.stuck.length ? "critical" : "medium",
        type: "Machine down", record: down.machineCode, reason: "", at: down.since, role: "Maintenance", action: "Repair, then release the machine", path: "/shopfloor/machine-output-control?tab=breakdowns",
        detail: { kind: "down", down },
      });
    }

    for (const i of await openInterruptions(db)) {
      const cut = interruptionView(i);
      add({ key: `cut-${cut.id}-${cut.status}-${cut.held}`, severity: cut.status === "REQUESTED" ? "high" : "low", type: "Cut queue", record: cut.urgentWoNo, reason: "", at: i.stoppedAt ?? i.requestedAt, role: "Production Planner", action: "Open the schedule", path: `${SCHEDULE}?wo=${cut.workOrderId}`, detail: { kind: "cut", cut } });
    }

    if (can("planning.schedule.manage") || can("planning.schedule.urgent"))
      for (const d of await db.scheduleRun.findMany({ where: { status: "DRAFT" }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, runNo: true, kind: true, createdAt: true } }))
        add({ key: `draft-${d.id}`, severity: "medium", type: "Draft plan", record: d.runNo, reason: `${d.kind === "URGENT_INSERT" ? "Urgent insert" : "Auto schedule"} calculated, but not applied or discarded.`, at: d.createdAt, role: "Production Planner", action: "Review the draft", path: `${SCHEDULE}?review=${d.id}`, detail: { kind: "draft", id: d.id } });

    // The plan changed by itself: tell the planner for a day.
    const plan = await currentRun(db);
    if (plan?.decidedAt && (plan.summary as { automatic?: boolean }).automatic && deps.now().getTime() - plan.decidedAt.getTime() < 24 * 3_600_000)
      add({ key: `auto-${plan.id}`, severity: "low", type: "Plan updated by itself", record: plan.runNo, reason: `${plan.reason}.`, at: plan.decidedAt, role: "Production Planner", action: "See the plan", path: SCHEDULE });

    for (const { code, path, ...g } of GROUPS) {
      const jobs = check.jobs.filter((j) => j.issues.some((i) => i.code === code));
      const first = jobs[0];
      if (!first) continue;
      const one = jobs.length === 1;
      add({
        ...g,
        key: `${code}-${jobs.map((j) => j.woNo).sort().join()}`,
        record: one ? first.woNo : `${jobs.length} Job Orders`,
        reason: one ? first.issues.filter((i) => i.code === code).map((i) => i.text).join(" ") : `${jobs.slice(0, 5).map((j) => j.woNo).join(", ")}${jobs.length > 5 ? ` and ${jobs.length - 5} more` : ""}.`,
        path: path ?? (one ? `${SCHEDULE}?wo=${first.workOrderId}` : SCHEDULE),
      });
    }

    if (check.unstaffed.length) add({ key: `unstaffed-${check.unstaffed.join()}`, severity: "medium", type: "No operator", record: check.unstaffed.join(", "), reason: "No operator may run these machines; only a supervisor can check in there.", role: "Production Planner", action: "Add operators", path: "/master-data/machine-category" });
    for (const o of check.orders)
      if (!out.some((a) => a.key === `pjo-nojobs-${o.id}`))
        add({ key: `pjo-missing-${o.id}`, area: "ORDERS", severity: "medium", type: "Quantity without a Job Order", record: o.pjoNo, reason: `${Number(o.missing).toLocaleString("en-US")} ${o.uom}${o.released ? "" : ", order not released"}${o.requiredDate ? `, required ${o.requiredDate}` : ""}. The schedule can't see it.`, role: "Production Planner", action: o.released ? "Create the Job Order" : "Release the order", path: `/planning/production-job-order/${o.id}` });
  }
  const today = dateColumn(dayKey(deps.now()));
  if (can("planning.jo.view") || can("shopfloor.output.view"))
    for (const u of await unaccountedWarnings(db))
      out.push({ key: `unacc-${u.workOrderId}-${u.seq}-${u.unaccounted}`, area: "ORDERS", severity: "medium", type: "Quantity not accounted for", record: u.woNo, reason: `${u.process}: ${u.unaccounted} ${u.uom} (${u.unaccountedPct}%) of its input is neither good nor reject.`, at: null, role: "Production Supervisor", action: "Find it or correct the output", path: `/planning/job-order/${u.workOrderId}?tab=reconciliation` });
  if (can("shopfloor.output.view"))
    for (const p of await parametersOutside(db))
      out.push({ key: `param-${p.id}`, area: "MACHINES", severity: "high", type: "Parameter outside limit", record: `${p.workOrder.woNo} · ${p.machine}`, reason: `${p.process}: ${p.outside.join(", ")}.`, at: p.recordedAt, role: "Production Supervisor", action: "Check the machine, then record the parameters again", path: `/planning/job-order/${p.workOrder.id}` });
  if (can("qc.iqc.view") || can("planning.jo.view"))
    for (const l of await heldLotsInProduction(db))
      out.push({ key: `lotprod-${l.inspectionId}-${l.status}-${l.jobs.map((j) => j.woNo).join()}`, area: "QUALITY", severity: "high", type: "Bad lot already in production", record: `${l.material} lot ${l.lotRef}`, reason: `${l.inspNo} is ${l.status.toLowerCase().replace(/_/g, " ")}, but the lot was issued to ${l.jobs.map((j) => j.woNo).join(", ")}.`, at: null, role: "QC Supervisor", action: "Check the jobs; hold them if needed", path: `/qc/iqc-check-in-out/${l.inspectionId}` });
  if (can("qc.deviation.approve"))
    for (const d of await db.qualityDeviation.findMany({ where: { status: "REQUESTED" }, orderBy: { requestedAt: "asc" }, take: 20 }))
      out.push({ key: `dev-${d.id}`, area: "QUALITY", severity: "medium", type: "Deviation to decide", record: d.devNo, reason: d.description.slice(0, 140), at: d.requestedAt, role: "QC Supervisor", action: "Approve or reject it", path: `/qc/ncr?tab=deviations&open=${d.id}` });
  if (can("shopfloor.maintenance.view")) {
    const open = { status: { in: ["OPEN" as const, "IN_PROGRESS" as const] } };
    for (const p of await db.maintenancePlan.findMany({ where: { status: "ACTIVE", nextDueDate: { lte: today }, orders: { none: open } }, include: { machine: { select: { code: true } } } }))
      out.push({ key: `pm-${p.id}-${dateColumnKey(p.nextDueDate)}`, area: "MACHINES", severity: p.nextDueDate < today ? "high" : "medium", type: "Maintenance due", record: p.machine.code, reason: `${p.title}, due ${dateColumnKey(p.nextDueDate)}.`, at: p.nextDueDate, role: "Maintenance", action: "Create the work order", path: "/shopfloor/maintenance?tab=plans" });
    const byHours = await db.maintenancePlan.findMany({ where: { status: "ACTIVE", intervalHours: { not: null }, nextDueDate: { gt: today }, orders: { none: open } }, include: { machine: { select: { code: true } } } });
    const hours = await planHours(db, deps.now(), byHours);
    for (const p of byHours) {
      const run = hours.get(p.id);
      if (run === undefined || run < p.intervalHours!) continue;
      out.push({ key: `pmh-${p.id}-${p.hoursFrom!.getTime()}`, area: "MACHINES", severity: "medium", type: "Maintenance due", record: p.machine.code, reason: `${p.title}: ran ${run} of ${p.intervalHours} hours.`, at: null, role: "Maintenance", action: "Create the work order", path: "/shopfloor/maintenance?tab=plans" });
    }
    for (const o of await db.maintenanceOrder.findMany({ where: { ...open, dueDate: { lt: today } }, include: { machine: { select: { code: true } } } }))
      out.push({ key: `mwo-${o.id}`, area: "MACHINES", severity: "medium", type: "Maintenance overdue", record: o.orderNo, reason: `${o.machine.code}: ${o.title}, due ${dateColumnKey(o.dueDate)}.`, at: o.dueDate, role: "Maintenance", action: "Open the work order", path: `/shopfloor/maintenance?order=${o.id}` });
  }
  if (can("qc.ncr.view"))
    for (const a of await db.ncrAction.findMany({ where: { completedAt: null, dueDate: { lt: today }, ncr: { status: "ACTION" } }, include: { ncr: { select: { id: true, ncrNo: true } } } }))
      out.push({ key: `ncr-${a.id}`, area: "QUALITY", severity: "medium", type: "NCR action overdue", record: a.ncr.ncrNo, reason: `${a.description.slice(0, 120)}, due ${dateColumnKey(a.dueDate)}.`, at: a.dueDate, role: "QC Supervisor", action: "Open the NCR", path: `/qc/ncr/${a.ncr.id}` });
  if (can("shopfloor.handover.view"))
    for (const h of await db.shiftHandover.findMany({ where: { receivedAt: null }, orderBy: { givenAt: "desc" }, take: 10, include: { shift: { select: { name: true } } } }))
      out.push({ key: `sho-${h.id}`, area: "MACHINES", severity: "medium", type: "Shift handover", record: `${h.shift.name}, ${dateColumnKey(h.day)}`, reason: `${h.area ? `${h.area}: ` : ""}${h.notes.slice(0, 140)}`, at: h.givenAt, role: "Production Supervisor", action: "Read and receive it", path: "/shopfloor/shift-handover?open=1" });
  if (can("planning.master.view"))
    for (const t of await db.printTool.findMany({ where: { status: "ACTIVE", usedImpressions: { gte: db.printTool.fields.maxImpressions } }, orderBy: { code: "asc" }, take: 20 }))
      out.push({ key: `tool-${t.id}-${t.maxImpressions}`, area: "MATERIAL", severity: "medium", type: "Print tool at its limit", record: t.code, reason: `${t.usedImpressions.toLocaleString("en-US")} of ${t.maxImpressions!.toLocaleString("en-US")} impressions used.`, at: null, role: "Pre-press", action: "Check or replace the tool", path: `/master-data/print-tool-master?q=${encodeURIComponent(t.code)}` });
  if (can("bom.approval.manage")) {
    const waiting = await db.customerApproval.findMany({ where: { status: "WAITING" }, orderBy: { sentAt: "asc" }, select: { approvalNo: true, customerName: true, sentAt: true } });
    const first = waiting[0];
    if (first) out.push({ key: `apr-${waiting.map((w) => w.approvalNo).join()}`, area: "ORDERS", severity: "low", type: "Customer approval", record: waiting.length === 1 ? first.approvalNo : `${waiting.length} approvals`, reason: `Waiting for the customer, the oldest (${first.customerName}) since ${dayKey(first.sentAt)}.`, at: first.sentAt, role: "Production Planner", action: "Record the answer", path: "/bom/customer-approval?status=WAITING" });
  }
  if (can("bom.product.manage"))
    for (const c of await cardsBehindApprovedColours(db))
      out.push({
        key: `card-colour-${c.productId}-${c.cardRevisionNo}-${c.behind.map((b) => `${b.code}.${b.approvedRevisionNo}`).join()}`,
        area: "ORDERS",
        severity: "high",
        type: "Master Card on an old colour",
        record: `${c.productCode} Rev ${String(c.cardRevisionNo).padStart(2, "0")}`,
        reason: `${c.behind.map((b) => `${b.code}: card on Rev ${String(b.frozenRevisionNo).padStart(2, "0")}, customer approved Rev ${String(b.approvedRevisionNo).padStart(2, "0")}`).join("; ")}. New Job Orders still print to the old target.`,
        at: c.behind.reduce<Date | null>((m, b) => (b.approvedAt && (!m || b.approvedAt > m) ? b.approvedAt : m), null),
        role: "Production Planner",
        action: "Release a new Master Card revision",
        path: `/bom/master-card/${c.productId}`,
      });
  for (const [permission, wmsStatus, type, action, severity] of [["wms.stock.manage", "REQUESTED", "Material requested", "Check the stock", "medium"], ["wms.pr.manage", "SHORT", "Short of material", "Raise a purchase request", "high"]] as const)
    if (can(permission))
      for (const m of await db.materialRequisition.findMany({ where: { wmsStatus, status: { in: ["OPEN", "PARTIALLY_ISSUED"] } }, orderBy: { createdAt: "asc" }, take: 20, select: { id: true, mrsNo: true, createdAt: true, workOrder: { select: { pjo: { select: { pjoNo: true } } } } } }))
        out.push({ key: `wms-${m.id}-${wmsStatus}`, area: "MATERIAL", severity, type, record: m.mrsNo, reason: `For ${m.workOrder.pjo.pjoNo}.`, at: m.createdAt, role: "Material Controller", action, path: `/wms/material-request/${m.id}` });
  if (can("sales.delivery.manage"))
    for (const x of await db.deliveryOrder.findMany({ where: { status: "DRAFT", cartons: { some: {} } }, orderBy: { createdAt: "asc" }, take: 20, select: { id: true, doNo: true, customerName: true, createdAt: true, _count: { select: { cartons: true } } } }))
      out.push({ key: `do-${x.id}`, area: "ORDERS", severity: "medium", type: "Draft delivery order", record: x.doNo, reason: `${x.customerName ? `${x.customerName}: ` : ""}${x._count.cartons} carton${x._count.cartons === 1 ? "" : "s"} for direct delivery.`, at: x.createdAt, role: "Sales / Customer Service", action: "Check and issue it", path: `/sales/delivery-order/${x.id}` });
  if (can("sample.accept"))
    for (const s of await db.sampleRequest.findMany({ where: { status: "REQUESTED" }, orderBy: { createdAt: "asc" }, take: 20, select: { id: true, requestNo: true, description: true, customerName: true, createdAt: true } }))
      out.push({ key: `smp-req-${s.id}`, area: "QUALITY", severity: "low", type: "Sample request", record: s.requestNo, reason: `${s.customerName ? `${s.customerName}: ` : ""}${s.description.slice(0, 120)}`, at: s.createdAt, role: "Sales / Customer Service", action: "Accept or decline it", path: `/sample/sample-request/${s.id}` });
  if (can("sample.approve")) {
    for (const o of await db.sampleRound.findMany({ where: { status: "IN_PRODUCTION", workOrder: { status: { in: ["COMPLETED", "PARTIALLY_COMPLETED"] } } }, take: 20, include: { request: { select: { id: true, requestNo: true } }, workOrder: { select: { woNo: true, completedAt: true } } } }))
      out.push({ key: `smp-int-${o.id}`, area: "QUALITY", severity: "medium", type: "Sample to approve", record: `${o.request.requestNo} round ${o.roundNo}`, reason: `${o.workOrder.woNo} is finished. Check the sample before it leaves.`, at: o.workOrder.completedAt, role: "QC Supervisor", action: "Pass or fail the sample", path: `/sample/sample-request/${o.request.id}` });
  }
  if (can("sample.manage"))
    for (const o of await db.sampleRound.findMany({ where: { status: "INTERNAL_PASSED" }, take: 20, include: { request: { select: { id: true, requestNo: true, customerName: true } } } }))
      out.push({ key: `smp-send-${o.id}`, area: "ORDERS", severity: "low", type: "Sample to send", record: `${o.request.requestNo} round ${o.roundNo}`, reason: `Approved inside, not sent to ${o.request.customerName ?? "the customer"} yet.`, at: o.internalAt, role: "Production Planner", action: "Send it", path: `/sample/sample-request/${o.request.id}` });
  return out.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
}
