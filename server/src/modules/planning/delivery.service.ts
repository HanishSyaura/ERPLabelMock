import { addDays, dateColumn, dateColumnKey, dayKey, dayRange } from "../../lib/day";
import type { DbOrTx } from "../../lib/prisma";
import { D, q, ZERO } from "../../lib/qty";
import type { CardSpec } from "../bom/product.service";
import { BLOCKED_MACHINE } from "../shopfloor/state";
import { lineBalances } from "./material.service";
import { buildSchedule, delivery, type PlannedOp, type UnscheduledReason } from "./schedule.rules";
import { expectedOutput, liveForecast, openDowntime, solve } from "./schedule.service";
import { BOM_CODE, partCodeOf } from "../bom/art-no";

/**
 * Delivery check (Planning › Machine Schedule): will every open Job Order be
 * ready on its required date, and if not, why?
 *
 * The forecast replays the applied plan from now – same machines and order,
 * with the real output, stops and machine status – so a delay anywhere moves
 * everything behind it. A step waits for the machine it was started on, because
 * nobody can check in elsewhere before a machine change. On top of the time it lists what can stop a Job Order:
 * release, hold, material, die, machine, operators, quantity and QC. Nothing is
 * stored; every figure comes from live records.
 */

type Severity = "late" | "risk" | "info";
export interface DeliveryIssue {
  code: string;
  severity: Severity;
  text: string;
  action: string;
  path: string | null;
}
export type DeliveryState = "LATE" | "AT_RISK" | "NO_DATE" | "ON_TIME";

/** A start or end this much behind the plan counts (same as the timeline). */
const SLACK = 15 * 60_000;
/** Material must be out when the job starts within this time. */
const MATERIAL_SOON = 24 * 3_600_000;

const num = (n: number | string) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
const hours = (min: number) => (min < 60 ? `${Math.round(min)} min` : min < 2880 ? `${Math.round(min / 6) / 10} h` : `${Math.round(min / 1440)} days`);
const clock = (d: Date) => `${dayKey(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const FIX: Record<UnscheduledReason, { action: string; path: string | null }> = {
  NO_MACHINE: { action: "Release a machine from repair, or change the category on the Master Card", path: "/shopfloor/machine-output-control?tab=breakdowns" },
  NO_RATE: { action: "Enter the machine speed", path: "/master-data/machine" },
  UNIT_MISMATCH: { action: "Complete the die data on the Master Card, or enter the speed in the same unit", path: "/master-data/machine" },
  BEYOND_HORIZON: { action: "Add shifts or machines, or agree a new date", path: "/master-data/shift-calendar" },
  PREVIOUS_STEP: { action: "", path: null },
  WAITING_FOR_MATERIAL: { action: "Check the stock or the purchase request; it is planned again when the material is ready", path: "/planning/material-requisition-sheet" },
};

export async function deliveryCheck(db: DbOrTx, now: Date) {
  const today = dayKey(now);
  const { input, forecast } = await liveForecast(db, now);
  const finishMinutes = input.finishHours * 60;
  // The same jobs planned afresh: would Auto schedule help?
  const replan = solve({ ...input, kept: [] }, now, null);
  const fresh = new Map(replan.jobs.map((j) => [j.workOrderId, j]));
  const planned = new Map(forecast.jobs.map((j) => [j.workOrderId, j]));
  const jobInput = new Map(input.jobs.map((j) => [j.workOrderId, j]));
  const machine = new Map(input.machineRows.map((m) => [m.id, m]));

  const wos = await db.workOrder.findMany({
    where: { status: { in: ["PLANNED", "RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED", "ON_HOLD"] }, pjo: { status: { in: ["DRAFT", "RELEASED"] } } },
    include: {
      processes: { orderBy: { seq: "asc" }, include: { process: { select: { name: true, usesDie: true } }, changes: { where: { status: "PENDING" }, select: { id: true } } } },
      requisitions: { where: { status: { not: "CANCELLED" } }, include: { lines: { include: { material: { select: { requireIqc: true } } } } } },
      inspections: { where: { type: "OQC" }, select: { status: true, qty: true, reinspection: { select: { id: true } } } },
      pjo: { select: { pjoNo: true, status: true, customerRef: true, requiredDate: true, componentRevisionId: true, bom: { select: BOM_CODE }, masterCardRevision: { select: { spec: true, productId: true } } } },
    },
  });

  // Dies, incoming inspection and operators, read once.
  const dieIdOf = (w: (typeof wos)[number]) => (w.pjo.masterCardRevision?.spec as CardSpec | null)?.dieCutId ?? null;
  const dies = new Map((await db.dieCut.findMany({ where: { id: { in: wos.map(dieIdOf).filter((x): x is string => !!x) } }, select: { id: true, code: true, condition: true, status: true } })).map((d) => [d.id, d]));
  const unissued = wos.flatMap((w) => w.requisitions.flatMap((m) => m.lines.filter((l) => l.material.requireIqc && lineBalances(l).remainingToIssue.greaterThan(0)).map((l) => l.materialId)));
  const passed = new Set((await db.qcInspection.findMany({ where: { type: "IQC", materialId: { in: unissued }, status: { in: ["PASSED", "ACCEPTED"] } }, select: { materialId: true }, distinct: ["materialId"] })).map((i) => i.materialId));
  const qualified = await db.operatorQualification.findMany({ select: { userId: true, categoryId: true } });
  const activeUsers = new Set((await db.user.findMany({ where: { id: { in: qualified.map((x) => x.userId) }, status: "ACTIVE" }, select: { id: true } })).map((u) => u.id));
  const staffed = new Set(qualified.filter((x) => activeUsers.has(x.userId)).map((x) => x.categoryId));

  // Machines running a step whose end can't be calculated (no speed or unit).
  const unknownEnd = new Map(input.jobs.flatMap((j) => j.steps.filter((s) => s.runningMachineId && s.remainingQty > 0 && !forecast.operations.some((o) => o.woProcessId === s.woProcessId)).map((s) => [s.runningMachineId!, j] as const)));
  const opsOf = new Map<string, PlannedOp[]>();
  for (const o of [...forecast.operations].sort((a, b) => a.start.getTime() - b.start.getTime())) opsOf.set(o.workOrderId, [...(opsOf.get(o.workOrderId) ?? []), o]);
  const woNo = new Map(wos.map((w) => [w.id, w.woNo]));

  // Machines that are down: steps tied to them, and steps only planned on them.
  const lastEnd = (list: PlannedOp[]) => (list.length ? new Date(Math.max(...list.map((o) => o.end.getTime()))) : null);
  const down = (await openDowntime(db, now)).map((m) => {
    const steps = wos.flatMap((w) => (jobInput.get(w.id)?.steps ?? []).filter((s) => !s.completed && s.remainingQty > 0 && !s.runningMachineId).map((s) => ({ w, s, p: w.processes.find((p) => p.id === s.woProcessId)! })));
    const ref = ({ w, s }: (typeof steps)[number]) => ({ workOrderId: w.id, woNo: w.woNo, woProcessId: s.woProcessId, process: s.processName });
    const stuck = steps.filter(({ s }) => s.assignedMachineId === m.machineId && !s.allowSplit);
    return {
      ...m,
      stuck: stuck.map((x) => {
        const mine = replan.operations.filter((o) => o.woProcessId === x.s.woProcessId);
        const best = mine.find((o) => o.machineId !== m.machineId) ?? mine[0];
        return {
          ...ref(x),
          made: q(x.p.goodQty),
          left: q(x.s.remainingQty),
          uom: x.w.uom,
          /** End of the step if it waits for the repair (null = not known). */
          waitEnd: lastEnd(forecast.operations.filter((o) => o.woProcessId === x.s.woProcessId)),
          /** Where a new plan would put it: this machine (waiting is quicker) or another one. */
          best: best ? { machineId: best.machineId, code: machine.get(best.machineId)!.code, end: lastEnd(mine)!, move: best.machineId !== m.machineId } : null,
          changePending: x.p.changes.length > 0,
        };
      }),
      // A step moved to another machine since the plan was made no longer waits here.
      waiting: steps.filter((x) => !stuck.includes(x) && (!x.s.assignedMachineId || x.s.assignedMachineId === m.machineId || x.s.allowSplit) && input.appliedOps.some((o) => o.woProcessId === x.s.woProcessId && o.machineId === m.machineId)).map(ref),
    };
  });
  const stuckOn = new Map(down.flatMap((m) => m.stuck.map((s) => [s.woProcessId, { m, s }] as const)));

  const jobs = wos.map((w) => {
    const issues: DeliveryIssue[] = [];
    const add = (code: string, severity: Severity, text: string, action: string, path: string | null = `/planning/job-order/${w.id}`) => issues.push({ code, severity, text, action, path });
    const requiredDate = w.pjo.requiredDate ? dateColumnKey(w.pjo.requiredDate) : null;
    const open = w.processes.filter((p) => p.status !== "COMPLETED");
    const name = (id: string) => w.processes.find((p) => p.id === id)!.process.name;
    const ops = opsOf.get(w.id) ?? [];
    const firstStart = ops[0]?.start ?? null;
    const started = w.processes.some((p) => p.startedAt);
    const job = jobInput.get(w.id);
    const plan = planned.get(w.id);
    const end = open.length ? (plan?.plannedEnd ?? null) : now;
    const { readyAt, lateMinutes } = end ? delivery(input.windows, finishMinutes, end, requiredDate) : { readyAt: null, lateMinutes: null };
    const overdue = !!requiredDate && requiredDate < today;

    // 1. May it run at all?
    if (w.pjo.status === "DRAFT") add("ORDER_NOT_RELEASED", "risk", `${w.pjo.pjoNo} is not released.`, "Release the order", `/planning/production-job-order/${w.pjoId}`);
    if (w.status === "PLANNED") add("NOT_RELEASED", "risk", "Not released to production, so it is not planned.", "Release the Job Order");
    if (w.status === "ON_HOLD") add("ON_HOLD", "risk", `On hold${w.holdReason ? `: ${w.holdReason}` : ""}. It is not planned.`, "Solve the problem and release the hold");

    // 2. Is it in the plan, and is the shopfloor keeping up with it?
    if (job && open.length) {
      const failed = forecast.unscheduled.filter((u) => u.workOrderId === w.id && u.reason !== "PREVIOUS_STEP" && !(u.reason === "NO_MACHINE" && stuckOn.has(u.woProcessId)));
      for (const u of failed) if (u.reason === "WAITING_FOR_MATERIAL") add("WAITING_FOR_MATERIAL", "risk", u.detail, FIX[u.reason].action, w.requisitions[0] ? `/planning/material-requisition-sheet/${w.requisitions[0].id}` : FIX[u.reason].path);
      else add("NOT_PLANNABLE", "risk", `${u.process} can't be planned: ${u.detail}.`, FIX[u.reason].action, u.reason === "UNIT_MISMATCH" && w.pjo.masterCardRevision ? `/bom/master-card/${w.pjo.masterCardRevision.productId}` : FIX[u.reason].path);
      const applied = input.appliedOps.filter((o) => o.workOrderId === w.id);
      const missing = job.steps.filter((s) => !s.completed && s.remainingQty > 0 && !s.runningMachineId && !applied.some((o) => o.woProcessId === s.woProcessId));
      if (!failed.length && missing.length) add("NOT_IN_PLAN", "risk", `${missing.map((s) => s.processName).join(", ")} ${missing.length === 1 ? "is" : "are"} not in the applied plan.`, "Run Auto schedule", null);
      for (const p of open) {
        const mine = applied.filter((o) => o.woProcessId === p.id);
        if (!mine.length) continue;
        const start = Math.min(...mine.map((o) => o.plannedStart.getTime()));
        const stop = Math.max(...mine.map((o) => o.plannedEnd.getTime()));
        if (p.status === "RUNNING" && stop < now.getTime() - SLACK) add("BEHIND", "risk", `${p.process.name} should have ended ${clock(new Date(stop))} and is still running.`, "Check the machine and its output");
        // Later steps wait for this one, so only the first open step counts.
        if (p.status !== "RUNNING" && p === open[0] && !stuckOn.has(p.id) && start < now.getTime() - SLACK) add("BEHIND", "risk", p.startedAt ? `${p.process.name} is stopped with work left; nobody has checked in to carry on.` : `${p.process.name} should have started ${clock(new Date(start))}; nobody has checked in.`, "Check In, or run Auto schedule again");
      }
    }

    // 3. Machines and operators.
    for (const p of open) {
      const m = p.assignedMachineId ? machine.get(p.assignedMachineId) : undefined;
      const halt = stuckOn.get(p.id);
      const planned = down.find((x) => (!x.expectedReadyAt || x.estimatePassed) && x.waiting.some((s) => s.woProcessId === p.id));
      if (planned) add("PLANNED_DOWN", "risk", `${p.process.name} is planned on ${planned.machineCode}, which is down.`, "Run Auto schedule", null);
      if (p.changes.length) add("MACHINE_CHANGE", "risk", `A machine change for ${p.process.name} waits for approval; nobody can check in.`, "Approve or reject it", "/shopfloor/machine-output-control?tab=changes");
      else if (halt) {
        const { m: d, s } = halt;
        const back = d.estimatePassed ? "the expected repair time has passed" : d.expectedReadyAt ? `expected back ${clock(d.expectedReadyAt)}` : "no repair time known";
        const choice = !s.best ? "" : s.best.move ? ` Moving it to ${s.best.code} would end it ${clock(s.best.end)}.` : " Waiting for the repair is quicker than moving it.";
        add("MACHINE_DOWN", "risk", `${s.process} is stopped with ${num(s.left)} ${s.uom} left: ${d.machineCode} is down since ${clock(d.since)}, ${back}.${choice}`, s.best?.move ? "Change the machine" : "Repair the machine", s.best?.move ? undefined : "/shopfloor/machine-output-control?tab=breakdowns");
      } else if (p.assignedMachineId && p.status !== "RUNNING" && !p.allowSplit && (!m || BLOCKED_MACHINE.has(m.status)))
        add("MACHINE_DOWN", "risk", `${p.process.name} belongs to ${m ? `${m.code}, which is in ${m.status.toLowerCase()}` : "a deactivated machine"}.`, "Change the machine, or repair it");
    }
    const blocked = ops.find((o) => unknownEnd.has(o.machineId) && unknownEnd.get(o.machineId)!.workOrderId !== w.id);
    if (blocked) add("UNKNOWN_END", "risk", `${machine.get(blocked.machineId)!.code} is running ${unknownEnd.get(blocked.machineId)!.woNo}, whose end can't be calculated. ${name(blocked.woProcessId)} may start later than planned.`, "Fix why that job can't be planned", `/planning/job-order/${unknownEnd.get(blocked.machineId)!.workOrderId}`);
    const waiting = input.interrupts.find((i) => w.processes.some((p) => p.id === i.woProcessId));
    if (waiting) {
      const urgent = input.jobs.find((j) => j.steps.some((s) => s.woProcessId === waiting.urgentWoProcessId));
      add("CUT_QUEUE", "info", `${name(waiting.woProcessId)} ${waiting.stopping ? "will be" : "was"} stopped so ${urgent?.woNo ?? "an urgent job"} can go first.`, "Cancel the cut queue if this job is more important", null);
    }

    // 4. Material and die.
    if (open.length && w.pjo.componentRevisionId && !job?.waitingFor) {
      const soon: Severity = started || (firstStart && firstStart.getTime() < now.getTime() + MATERIAL_SOON) ? "risk" : "info";
      const lines = w.requisitions.filter((m) => m.status !== "CLOSED").flatMap((m) => m.lines.map((l) => ({ l, m })));
      const short = lines.filter(({ l }) => lineBalances(l).remainingToIssue.greaterThan(0));
      const iqc = short.filter(({ l }) => l.material.requireIqc && !passed.has(l.materialId));
      if (!w.requisitions.length) add("NO_MRS", soon, "No material has been requested (no MRS).", "Raise the MRS", "/planning/material-requisition-sheet");
      else if (iqc.length) add("IQC", soon, `${[...new Set(iqc.map(({ l }) => l.materialCode))].join(", ")} can't be issued: no lot has passed IQC.`, "Inspect the material", "/qc/iqc-check-in-out");
      else if (short.length) add("MATERIAL", soon, `${short.length} of ${lines.length} materials not fully issued.`, "Issue the material", `/planning/material-requisition-sheet/${short[0]!.m.id}`);
    }
    const die = dies.get(dieIdOf(w) ?? "");
    if (die && open.some((p) => p.process.usesDie)) {
      if (die.status !== "ACTIVE" || die.condition === "DAMAGED") add("DIE", "risk", `Die ${die.code} is ${die.status !== "ACTIVE" ? "retired" : "damaged"}.`, "Repair or replace the die", "/master-data/die-cut-master");
      else if (die.condition === "WORN") add("DIE", "info", `Die ${die.code} is worn.`, "Check it before the run", "/master-data/die-cut-master");
    }

    // 5. Quantity and QC.
    const last = w.processes[w.processes.length - 1];
    const expected = last ? expectedOutput(w, w.processes).get(last.id)!.expected : Number(w.quantity);
    if (expected < Number(w.quantity)) {
      const first = w.processes[0]!;
      add("SHORT", "risk", `Only ${num(expected)} of ${num(q(w.quantity))} ${w.uom} will be made (rejects, or a step closed short).`, first.status === "COMPLETED" ? "Plan a top-up or agree the short quantity" : `Authorise extra quantity on ${first.process.name}`, first.status === "COMPLETED" ? `/planning/production-job-order/${w.pjoId}` : `/flows/authorise?wo=${w.id}`);
    }
    const lots = (status: string) => w.inspections.filter((i) => i.status === status && !i.reinspection);
    const bad = lots("REJECTED").reduce((t, i) => t.plus(D(i.qty)), ZERO);
    if (lots("PENDING_DISPOSITION").length) add("OQC", "risk", "A finished lot failed OQC and waits for a decision.", "Decide: use as is, rework or reject", "/qc/oqc-check-in-out");
    if (lots("REWORK").length) add("OQC", "risk", "A finished lot is in rework and not inspected again.", "Finish the rework and reinspect", "/qc/oqc-check-in-out");
    if (bad.greaterThan(0)) add("OQC", "risk", `OQC rejected ${num(q(bad))} ${w.uom}; they can't be delivered.`, "Plan a top-up or agree the short quantity", `/planning/production-job-order/${w.pjoId}`);
    if (!open.length) {
      if (lots("IN_INSPECTION").length) add("OQC", "info", "Production is finished; OQC is inspecting.", "Finish the inspection", "/qc/oqc-check-in-out");
      else if (!w.inspections.length) add("OQC", "info", "Production is finished; OQC has not started.", "Check In the lot at OQC", "/qc/oqc-check-in-out");
      else if (!issues.length) add("CONFIRM", "info", "Production and OQC are finished.", "Confirm the Job Order as completed");
    }

    // 6. Late: the date has passed, there is too little time, or other jobs are in front.
    const late = overdue || (lateMinutes ?? 0) > 0;
    if (overdue) issues.unshift({ code: "OVERDUE", severity: "late", text: `The required date has passed${open.length ? "" : "; only the completion is open"}.`, action: "Agree a new date with the customer", path: `/planning/production-job-order/${w.pjoId}` });
    else if (late && job && open.length) {
      const alone = buildSchedule({ now, windows: input.windows, machines: input.machines, jobs: [job], kept: [], finishMinutes }).jobs[0];
      const replanned = fresh.get(w.id);
      const wait = longestWait(ops, forecast.operations, now);
      let reason: { code: string; text: string; action: string; path: string | null };
      if (alone?.lateMinutes !== 0) reason = { code: "NO_TIME", text: "Too little time left, even if it runs before everything else.", action: "Allow split or partial transfer, add a shift, or agree a new date", path: `/flows/authorise?wo=${w.id}` };
      else if (replanned?.lateMinutes === 0) reason = { code: "REPLAN", text: "The applied plan now finishes it late, but a new plan would not.", action: "Run Auto schedule", path: null };
      else
        reason = {
          code: "QUEUE",
          text: wait ? `${name(wait.op.woProcessId)} waits ${hours(wait.minutes)} for ${machine.get(wait.op.machineId)!.code}, busy with ${wait.ahead.slice(0, 3).map((id) => woNo.get(id) ?? "another job").join(", ")}${wait.ahead.length > 3 ? ` and ${wait.ahead.length - 3} more` : ""}.` : "Other jobs go first.",
          action: "Urgent insert or a higher priority, allow a split, or add a shift",
          path: null,
        };
      issues.unshift({ ...reason, severity: "late" });
    }
    if (!requiredDate) add("NO_DATE", "info", "The order has no required date, so lateness can't be checked.", "Enter the required date", `/planning/production-job-order/${w.pjoId}`);

    const state: DeliveryState = late ? "LATE" : issues.some((i) => i.severity === "risk") ? "AT_RISK" : requiredDate ? "ON_TIME" : "NO_DATE";
    const rank = { late: 0, risk: 1, info: 2 };
    return {
      workOrderId: w.id,
      woNo: w.woNo,
      pjoNo: w.pjo.pjoNo,
      customerRef: w.pjo.customerRef,
      fatherCode: partCodeOf(w.pjo.bom),
      status: w.status,
      priority: w.priority,
      requiredDate,
      /** End of production in the forecast (null = can't be calculated). */
      productionEnd: open.length ? end : null,
      readyAt: open.length ? readyAt : null,
      lateMinutes: overdue && !lateMinutes ? Math.round((now.getTime() - dayRange(requiredDate!).end.getTime()) / 60_000) : lateMinutes,
      state,
      issues: issues.sort((a, b) => rank[a.severity] - rank[b.severity]),
    };
  });
  const stateRank: Record<DeliveryState, number> = { LATE: 0, AT_RISK: 1, NO_DATE: 2, ON_TIME: 3 };
  jobs.sort((a, b) => stateRank[a.state] - stateRank[b.state] || (a.requiredDate ?? "9999").localeCompare(b.requiredDate ?? "9999") || a.woNo.localeCompare(b.woNo));

  // Orders with work that has no Job Order yet: the schedule can't see it.
  const orders = (
    await db.productionJobOrder.findMany({
      where: { OR: [{ status: "RELEASED" }, { status: "DRAFT", requiredDate: { lte: dateColumn(addDays(today, 14)) } }] },
      select: { id: true, pjoNo: true, status: true, customerRef: true, requiredDate: true, orderQty: true, uom: true, workOrders: { where: { status: { not: "CANCELLED" } }, select: { quantity: true } } },
    })
  )
    .map((p) => ({ p, left: D(p.orderQty).minus(p.workOrders.reduce((t, w) => t.plus(D(w.quantity)), ZERO)) }))
    .filter(({ left }) => left.greaterThan(0))
    .map(({ p, left }) => ({ id: p.id, pjoNo: p.pjoNo, customerRef: p.customerRef, requiredDate: p.requiredDate ? dateColumnKey(p.requiredDate) : null, released: p.status === "RELEASED", missing: q(left), uom: p.uom }))
    .sort((a, b) => (a.requiredDate ?? "9999").localeCompare(b.requiredDate ?? "9999"));

  const count = (s: DeliveryState) => jobs.filter((j) => j.state === s).length;
  return {
    checkedAt: now,
    workingTime: input.windows.length > 0,
    finishHours: input.finishHours,
    counts: { LATE: count("LATE"), AT_RISK: count("AT_RISK"), NO_DATE: count("NO_DATE"), ON_TIME: count("ON_TIME") },
    jobs,
    down,
    /** Machine categories in the plan that no active operator is qualified for. */
    unstaffed: [...new Set(forecast.operations.map((o) => machine.get(o.machineId)!).filter((m) => !staffed.has(m.categoryId)).map((m) => m.category.name))],
    orders,
  };
}

/** The step of a job that waits longest for a machine, and the jobs in front of it. */
function longestWait(mine: PlannedOp[], all: PlannedOp[], now: Date) {
  let best: { op: PlannedOp; minutes: number; ahead: string[] } | null = null;
  for (const op of mine) {
    const ready = Math.max(now.getTime(), ...mine.filter((o) => o.woProcessId !== op.woProcessId && o.end <= op.start).map((o) => o.end.getTime()));
    const ahead = all.filter((o) => o.machineId === op.machineId && o.workOrderId !== op.workOrderId && o.end <= op.start && o.end.getTime() > ready);
    const minutes = (op.start.getTime() - ready) / 60_000;
    if (ahead.length && (!best || minutes > best.minutes)) best = { op, minutes, ahead: [...new Set(ahead.map((o) => o.workOrderId))] };
  }
  return best;
}
