import type { Db } from "../../lib/prisma";
import { addDays, dateColumnKey, dayKey, dayRange } from "../../lib/day";
import { D, maxQ, q, ZERO, type Qty } from "../../lib/qty";
import { cutSpans, spanMinutes, workingSpans, type Span } from "../planning/calendar.rules";
import { qtyInRateUnit } from "../planning/schedule.rules";
import { workedTime } from "../planning/schedule.service";
import { dieSpec } from "../bom/qpa";
import type { CardSpec } from "../bom/product.service";
import { processQuantities } from "../shopfloor/state";
import { BOM_CODE, partCodeOf } from "../bom/art-no";

/**
 * Reports: counted from the transactions when opened, nothing stored. A report
 * is columns + rows, so the screen and the CSV always show the same figures.
 * Quantities of different units are never added together.
 */
export type CellType = "text" | "qty" | "pct" | "minutes" | "hours" | "day" | "datetime" | "count";
export interface ReportColumn {
  key: string;
  label: string;
  type: CellType;
}
type Cell = string | number | null;
export interface Report {
  columns: ReportColumn[];
  rows: Record<string, Cell>[];
  /** How the figures are counted, in plain words. */
  note: string;
}
export interface Range {
  from: string;
  to: string;
}

const col = (key: string, label: string, type: CellType = "text"): ReportColumn => ({ key, label, type });
const pct = (part: Qty, whole: Qty) => (whole.isZero() ? null : Number(part.div(whole).times(100).toFixed(1)));
const moments = (f: Range, now: Date) => {
  const start = dayRange(f.from).start;
  const end = dayRange(f.to).end;
  return { start, end: end < now ? end : now };
};
const between = (r: { start: Date; end: Date }) => ({ gte: r.start, lte: r.end });

/** Output per day, process and machine. */
async function production(db: Db, f: Range, now: Date): Promise<Report> {
  const rows = await db.productionOutput.findMany({
    where: { recordedAt: between(moments(f, now)) },
    select: { recordedAt: true, goodQty: true, rejectQty: true, machineId: true, session: { select: { machine: { select: { code: true } }, woProcess: { select: { process: { select: { name: true, sequence: true } } } }, workOrder: { select: { id: true, uom: true } } } } },
  });
  const groups = new Map<string, { day: string; process: string; seq: number; machine: string; uom: string; good: Qty; reject: Qty; jobs: Set<string> }>();
  for (const o of rows) {
    const p = o.session.woProcess.process;
    const day = dayKey(o.recordedAt);
    const key = [day, p.name, o.machineId, o.session.workOrder.uom].join("|");
    const g = groups.get(key) ?? { day, process: p.name, seq: p.sequence, machine: o.session.machine.code, uom: o.session.workOrder.uom, good: ZERO, reject: ZERO, jobs: new Set<string>() };
    g.good = g.good.plus(o.goodQty);
    g.reject = g.reject.plus(o.rejectQty);
    g.jobs.add(o.session.workOrder.id);
    groups.set(key, g);
  }
  return {
    columns: [col("day", "Day", "day"), col("process", "Process"), col("machine", "Machine"), col("jobs", "Job Orders", "count"), col("good", "Good", "qty"), col("reject", "Reject", "qty"), col("uom", "Unit"), col("rejectPct", "Reject %", "pct")],
    rows: [...groups.values()].sort((a, b) => b.day.localeCompare(a.day) || a.seq - b.seq || a.machine.localeCompare(b.machine)).map((g) => ({ day: g.day, process: g.process, machine: g.machine, jobs: g.jobs.size, good: q(g.good), reject: q(g.reject), uom: g.uom, rejectPct: pct(g.reject, g.good.plus(g.reject)) })),
    note: "Output entries by the day they were recorded, corrections included. Every process is its own row: adding processes together would count the same labels twice.",
  };
}

/** Ordered against finished, and whether it was on time. */
async function jobOrders(db: Db, f: Range, now: Date): Promise<Report> {
  const r = moments(f, now);
  const rows = await db.workOrder.findMany({
    where: { status: { not: "CANCELLED" }, OR: [{ completedAt: between(r) }, { sessions: { some: { checkInAt: { lt: r.end }, OR: [{ checkOutAt: null }, { checkOutAt: { gte: r.start } }] } } }] },
    orderBy: { woNo: "asc" },
    include: { processes: { orderBy: { seq: "asc" } }, pjo: { select: { pjoNo: true, customerRef: true, requiredDate: true, product: { select: { customerName: true } }, bom: { select: BOM_CODE } } } },
  });
  return {
    columns: [col("woNo", "Job Order"), col("pjoNo", "Order"), col("fatherCode", "Part Code"), col("customer", "Customer"), col("customerRef", "Customer ref"), col("ordered", "Ordered", "qty"), col("finished", "Finished good", "qty"), col("reject", "Reject (all steps)", "qty"), col("uom", "Unit"), col("achievedPct", "Achieved %", "pct"), col("requiredDate", "Required", "day"), col("completed", "Completed", "day"), col("onTime", "On time")],
    rows: rows.map((w) => {
      const finished = D(w.processes.at(-1)?.goodQty);
      const required = w.pjo.requiredDate ? dateColumnKey(w.pjo.requiredDate) : null;
      const done = w.completedAt ? dayKey(w.completedAt) : null;
      return {
        woNo: w.woNo,
        pjoNo: w.pjo.pjoNo,
        fatherCode: partCodeOf(w.pjo.bom),
        // The customer ref. is the customer's PO or reference, never their name.
        customer: w.pjo.product?.customerName ?? null,
        customerRef: w.pjo.customerRef,
        ordered: q(w.quantity),
        finished: q(finished),
        reject: q(w.processes.reduce((t, p) => t.plus(p.rejectQty), ZERO)),
        uom: w.uom,
        achievedPct: pct(finished, D(w.quantity)),
        requiredDate: required,
        completed: done,
        onTime: !required ? "No date" : done ? (done <= required ? "Yes" : "Late") : dayKey(now) > required ? "Late" : "Open",
      };
    }),
    note: "Job Orders worked on or completed in the period. Finished good = good output of the last process. On time = completed on or before the required date of the order.",
  };
}

const clip = (s: { start: Date; end: Date }, r: { start: Date; end: Date }): Span[] => {
  const start = s.start > r.start ? s.start : r.start;
  const end = s.end < r.end ? s.end : r.end;
  return start < end ? [{ start, end }] : [];
};

/** Spans joined where they overlap or touch. */
export function unionSpans(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && s.start <= last.end) {
      if (s.end > last.end) last.end = s.end;
    } else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/**
 * A machine's planned time: the working hours of the Shift Calendar plus the
 * overtime it really worked (running counts overtime, so availability and
 * utilisation never pass 100%). Without shifts: the whole period.
 */
const plannedFor = (working: Span[] | null, run: Span[], r: { start: Date; end: Date }) => (working ? spanMinutes(unionSpans([...working, ...run])) : spanMinutes([r]));

/** Sessions still open after a day: their whole time counts as running, which is rarely true. */
const LONG_OPEN_MS = 24 * 60 * 60_000;
const longOpen = (sessions: { machineId: string; checkInAt: Date; checkOutAt: Date | null }[], machineId: string, now: Date) => {
  const old = sessions.filter((s) => s.machineId === machineId && !s.checkOutAt && now.getTime() - s.checkInAt.getTime() > LONG_OPEN_MS).sort((a, b) => a.checkInAt.getTime() - b.checkInAt.getTime())[0];
  return old ? `session open since ${dayKey(old.checkInAt)}` : null;
};

/** Breakdowns and recorded stops, by machine and reason. */
async function downtime(db: Db, f: Range, now: Date): Promise<Report> {
  const r = moments(f, now);
  const [stops, breakdowns] = await Promise.all([
    db.machineDowntime.findMany({ where: { startedAt: { lt: r.end }, OR: [{ endedAt: null }, { endedAt: { gt: r.start } }] }, include: { machine: { select: { code: true } }, reasonCode: { select: { code: true, description: true } } } }),
    db.machineBreakdown.findMany({ where: { reportedAt: { lt: r.end }, OR: [{ resolvedAt: null }, { resolvedAt: { gt: r.start } }] }, include: { machine: { select: { code: true } } } }),
  ]);
  const groups = new Map<string, { machine: string; kind: string; reason: string; times: number; minutes: number }>();
  const add = (machine: string, kind: string, reason: string, span: Span) => {
    const minutes = spanMinutes(clip(span, r));
    const key = [machine, kind, reason].join("|");
    const g = groups.get(key) ?? { machine, kind, reason, times: 0, minutes: 0 };
    g.times += 1;
    g.minutes += minutes;
    groups.set(key, g);
  };
  for (const d of stops) add(d.machine.code, "Stop", `${d.reasonCode.code} – ${d.reasonCode.description}`, { start: d.startedAt, end: d.endedAt ?? now });
  for (const b of breakdowns) add(b.machine.code, "Breakdown", b.reason.charAt(0) + b.reason.slice(1).toLowerCase().replace(/_/g, " "), { start: b.reportedAt, end: b.resolvedAt ?? now });
  const total = [...groups.values()].reduce((t, g) => t + g.minutes, 0);
  return {
    columns: [col("machine", "Machine"), col("kind", "Type"), col("reason", "Reason"), col("times", "Times", "count"), col("minutes", "Minutes", "minutes"), col("sharePct", "Share %", "pct")],
    rows: [...groups.values()].sort((a, b) => b.minutes - a.minutes).map((g) => ({ ...g, minutes: Math.round(g.minutes), sharePct: total ? Number(((g.minutes / total) * 100).toFixed(1)) : null })),
    note: "Clock time inside the period, also through breaks and nights. Stop = recorded by the operator with a reason; Breakdown = from report to release.",
  };
}

/** Running time, stops and breakdowns per machine: utilisation, MTBF and MTTR. */
async function machines(db: Db, f: Range, now: Date): Promise<Report> {
  const r = moments(f, now);
  const [list, sessions, breakdowns, stops, hasShifts] = await Promise.all([
    db.machine.findMany({ where: { isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    db.productionSession.findMany({ where: { checkInAt: { lt: r.end }, OR: [{ checkOutAt: null }, { checkOutAt: { gt: r.start } }] }, select: { machineId: true, checkInAt: true, checkOutAt: true } }),
    db.machineBreakdown.findMany({ where: { reportedAt: { lt: r.end }, OR: [{ resolvedAt: null }, { resolvedAt: { gt: r.start } }] }, select: { machineId: true, reportedAt: true, resolvedAt: true } }),
    db.machineDowntime.findMany({ where: { startedAt: { lt: r.end }, OR: [{ endedAt: null }, { endedAt: { gt: r.start } }] }, select: { machineId: true, startedAt: true, endedAt: true } }),
    db.shift.count({ where: { status: "ACTIVE" } }),
  ]);
  const worked = await workedTime(db, now, new Date(Math.min(r.start.getTime(), ...sessions.map((s) => s.checkInAt.getTime()))));
  const working = hasShifts ? workingSpans(worked.windows, r.start, r.end) : null;
  const hours = (m: number) => Number((m / 60).toFixed(2));
  return {
    columns: [col("machine", "Machine"), col("name", "Name"), col("checkedIn", "Checked in (h)", "hours"), col("stopped", "Stops (h)", "hours"), col("running", "Running (h)", "hours"), col("utilisation", "Utilisation %", "pct"), col("breakdowns", "Breakdowns", "count"), col("mtbf", "MTBF (h)", "hours"), col("mttr", "MTTR (h)", "hours"), col("check", "Check")],
    rows: list.map((m) => {
      const spans = sessions.filter((s) => s.machineId === m.id).flatMap((s) => worked.of(s).flatMap((x) => clip(x, r)));
      const run = cutSpans(spans, stops.filter((s) => s.machineId === m.id).map((s) => ({ start: s.startedAt, end: s.endedAt ?? now })));
      const mine = breakdowns.filter((b) => b.machineId === m.id);
      const started = mine.filter((b) => b.reportedAt >= r.start).length;
      const repaired = mine.filter((b) => b.resolvedAt && b.resolvedAt >= r.start && b.resolvedAt <= r.end);
      const repair = repaired.reduce((t, b) => t + (b.resolvedAt!.getTime() - b.reportedAt.getTime()) / 60_000, 0);
      const checkedIn = spanMinutes(spans);
      const running = spanMinutes(run);
      const periodMinutes = plannedFor(working, run, r);
      return { machine: m.code, name: m.name, checkedIn: hours(checkedIn), stopped: hours(checkedIn - running), running: hours(running), utilisation: periodMinutes ? Number(((running / periodMinutes) * 100).toFixed(1)) : null, breakdowns: started, mtbf: started && running ? hours(running / started) : null, mttr: repaired.length ? hours(repair / repaired.length) : null, check: longOpen(sessions, m.id, now) };
    }),
    note: `Running = checked in, without breaks, breakdowns, time outside the shifts and recorded stops. Utilisation = running ÷ ${hasShifts ? "working hours of the Shift Calendar plus the overtime the machine worked" : "calendar hours (no shifts set up)"}. Check = a session still open after a day: its whole time counts as running until it is checked out. MTBF = running hours ÷ breakdowns reported in the period; MTTR = average time from report to release. Empty = no breakdown to calculate from.`,
  };
}

/**
 * OEE = availability x performance x quality, per machine. Ideal time = pieces
 * at the rated speed (Master Data > Machine, without the planning efficiency);
 * counted in time, different units and processes can be put together.
 */
async function oee(db: Db, f: Range, now: Date): Promise<Report> {
  const r = moments(f, now);
  const [list, sessions, stops, hasShifts, outputs, rates] = await Promise.all([
    db.machine.findMany({ where: { isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    db.productionSession.findMany({ where: { checkInAt: { lt: r.end }, OR: [{ checkOutAt: null }, { checkOutAt: { gt: r.start } }] }, select: { machineId: true, checkInAt: true, checkOutAt: true } }),
    db.machineDowntime.findMany({ where: { startedAt: { lt: r.end }, OR: [{ endedAt: null }, { endedAt: { gt: r.start } }] }, select: { machineId: true, startedAt: true, endedAt: true } }),
    db.shift.count({ where: { status: "ACTIVE" } }),
    db.productionOutput.findMany({ where: { recordedAt: between(r) }, select: { machineId: true, goodQty: true, rejectQty: true, session: { select: { woProcess: { select: { processId: true } }, workOrder: { select: { uom: true, pjo: { select: { masterCardRevision: { select: { id: true, spec: true } } } } } } } } } }),
    db.machineProcessRate.findMany(),
  ]);
  const worked = await workedTime(db, now, new Date(Math.min(r.start.getTime(), ...sessions.map((s) => s.checkInAt.getTime()))));
  const working = hasShifts ? workingSpans(worked.windows, r.start, r.end) : null;
  const specs = outputs.map((o) => o.session.workOrder.pjo.masterCardRevision?.spec as CardSpec | null | undefined);
  const dies = new Map((await db.dieCut.findMany({ where: { id: { in: [...new Set(specs.flatMap((s) => (s?.dieCutId ? [s.dieCutId] : [])))] } } })).map((d) => [d.id, d]));
  const webMm = (s: CardSpec | null | undefined) => {
    if (!s) return null;
    const die = s.dieCutId ? dies.get(s.dieCutId) : undefined;
    return dieSpec({ feedLengthMm: s.feedLengthMm ?? null, feedUps: s.feedUps ?? null, actualUps: s.actualUps ?? null, die: die ? { across: die.across, around: die.around, repeatMm: die.repeatMm ? Number(die.repeatMm) : null } : null }).qpa;
  };
  const share = (a: number, b: number) => (b > 0 ? Number(((a / b) * 100).toFixed(1)) : null);
  return {
    columns: [col("machine", "Machine"), col("name", "Name"), col("planned", "Planned (h)", "hours"), col("running", "Running (h)", "hours"), col("ideal", "Ideal time (h)", "hours"), col("availability", "Availability %", "pct"), col("performance", "Performance %", "pct"), col("quality", "Quality %", "pct"), col("oee", "OEE %", "pct"), col("missing", "Missing"), col("check", "Check")],
    rows: list.map((m) => {
      const spans = sessions.filter((s) => s.machineId === m.id).flatMap((s) => worked.of(s).flatMap((x) => clip(x, r)));
      const run = cutSpans(spans, stops.filter((s) => s.machineId === m.id).map((s) => ({ start: s.startedAt, end: s.endedAt ?? now })));
      const running = spanMinutes(run);
      const planned = plannedFor(working, run, r);
      let ideal = 0;
      let idealGood = 0;
      const missing = new Set<string>();
      outputs.forEach((o, i) => {
        if (o.machineId !== m.id) return;
        const rate = rates.find((x) => x.machineId === m.id && x.processId === o.session.woProcess.processId);
        if (!rate) return void missing.add("machine speed");
        const perMinute = Number(rate.rate) / (rate.ratePer === "HOUR" ? 60 : 1);
        const one = qtyInRateUnit(1, o.session.workOrder.uom, rate.rateUom, webMm(specs[i]));
        if (one === null || perMinute <= 0) return void missing.add(`${o.session.workOrder.uom} to ${rate.rateUom}`);
        idealGood += (Number(o.goodQty) * one) / perMinute;
        ideal += ((Number(o.goodQty) + Number(o.rejectQty)) * one) / perMinute;
      });
      const known = !missing.size && ideal > 0;
      const hours = (v: number) => Number((v / 60).toFixed(2));
      return {
        machine: m.code,
        name: m.name,
        planned: hours(planned),
        running: hours(running),
        ideal: known ? hours(ideal) : null,
        availability: share(running, planned),
        performance: known ? share(ideal, running) : null,
        quality: known ? share(idealGood, ideal) : null,
        // availability x performance x quality = ideal time of good output / planned time
        oee: running === 0 ? 0 : known && planned > 0 ? share(idealGood, planned) : null,
        missing: [...missing].sort().join(", ") || null,
        check: longOpen(sessions, m.id, now),
      };
    }),
    note: `Availability = running ÷ ${hasShifts ? "working hours of the Shift Calendar plus the overtime the machine worked" : "calendar hours (no shifts set up)"}; Check = a session still open after a day, counted as running until it is checked out; a machine without work counts as not available. Running = checked in, without breaks, breakdowns and recorded stops; set-up time counts as running. Performance = ideal time of good + reject at the rated speed ÷ running. Quality = good ÷ (good + reject). Empty = a machine speed or a conversion is missing. Output counts in the period it was recorded. Above 100% means the rated speed is set too low.`,
  };
}

/** Where the waste comes from, largest first, per unit. */
async function waste(db: Db, f: Range, now: Date): Promise<Report> {
  const rows = await db.productionWaste.findMany({
    where: { recordedAt: between(moments(f, now)), wasteType: { notIn: ["MATRIX", "TRIM"] } },
    select: { rejectQty: true, wasteType: true, defectCode: { select: { code: true, name: true } }, output: { select: { session: { select: { workOrder: { select: { uom: true } }, woProcess: { select: { process: { select: { name: true } } } } } } } } },
  });
  const groups = new Map<string, { uom: string; process: string; type: string; defect: string | null; qty: Qty }>();
  for (const w of rows) {
    const s = w.output.session;
    const type = w.wasteType.charAt(0) + w.wasteType.slice(1).toLowerCase().replace(/_/g, " ");
    const defect = w.defectCode ? `${w.defectCode.code} – ${w.defectCode.name}` : null;
    const key = [s.workOrder.uom, s.woProcess.process.name, type, defect].join("|");
    const g = groups.get(key) ?? { uom: s.workOrder.uom, process: s.woProcess.process.name, type, defect, qty: ZERO };
    g.qty = g.qty.plus(w.rejectQty);
    groups.set(key, g);
  }
  const list = [...groups.values()].filter((g) => !g.qty.isZero()).sort((a, b) => a.uom.localeCompare(b.uom) || b.qty.comparedTo(a.qty));
  const totals = new Map<string, Qty>();
  for (const g of list) totals.set(g.uom, (totals.get(g.uom) ?? ZERO).plus(g.qty));
  const running = new Map<string, Qty>();
  return {
    columns: [col("process", "Process"), col("type", "Waste"), col("defect", "Defect"), col("qty", "Reject", "qty"), col("uom", "Unit"), col("sharePct", "Share %", "pct"), col("cumulativePct", "Cumulative %", "pct")],
    rows: list.map((g) => {
      const total = totals.get(g.uom)!;
      const upTo = (running.get(g.uom) ?? ZERO).plus(g.qty);
      running.set(g.uom, upTo);
      return { process: g.process, type: g.type, defect: g.defect, qty: q(g.qty), uom: g.uom, sharePct: pct(g.qty, total), cumulativePct: pct(upTo, total) };
    }),
    note: "Reject recorded on the floor by type and defect, corrections included; share within its unit. Matrix and trim are planned and left out. Rejects older than the waste lines have no cause and are not here.",
  };
}

/** Issue, return and loss per part. */
async function material(db: Db, f: Range, now: Date): Promise<Report> {
  const rows = await db.materialTransaction.groupBy({ by: ["materialId", "uom", "type"], where: { createdAt: between(moments(f, now)) }, _sum: { qty: true } });
  const parts = new Map((await db.material.findMany({ where: { id: { in: rows.map((x) => x.materialId) } }, select: { id: true, code: true, description: true } })).map((m) => [m.id, m]));
  const keys = [...new Set(rows.map((x) => `${x.materialId}|${x.uom}`))];
  return {
    columns: [col("code", "Part"), col("description", "Description"), col("issued", "Issued", "qty"), col("additional", "Additional", "qty"), col("returned", "Returned", "qty"), col("rejected", "Rejected", "qty"), col("scrapped", "Scrapped", "qty"), col("net", "Net used", "qty"), col("uom", "Unit"), col("lossPct", "Loss %", "pct")],
    rows: keys
      .map((k) => {
        const [id, uom] = k.split("|") as [string, string];
        const of = (t: string) => D(rows.find((x) => x.materialId === id && x.uom === uom && x.type === t)?._sum.qty);
        const inQty = of("ISSUE").plus(of("ADDITIONAL_ISSUE"));
        const loss = of("REJECT").plus(of("SCRAP"));
        return { code: parts.get(id)?.code ?? "", description: parts.get(id)?.description ?? "", issued: q(of("ISSUE")), additional: q(of("ADDITIONAL_ISSUE")), returned: q(of("RETURN")), rejected: q(of("REJECT")), scrapped: q(of("SCRAP")), net: q(inQty.minus(of("RETURN")).minus(loss)), uom, lossPct: pct(loss, inQty) };
      })
      .sort((a, b) => a.code.localeCompare(b.code)),
    note: "MRS movements made in the period. Net used = issued + additional − returned − rejected − scrapped; it can be negative when material issued earlier came back now. Loss % = (rejected + scrapped) ÷ everything issued.",
  };
}

/** Ink to Job Orders, by batch. */
async function ink(db: Db, f: Range, now: Date): Promise<Report> {
  const rows = await db.inkBatchTransaction.findMany({ where: { createdAt: between(moments(f, now)) }, include: { batch: { select: { batchNo: true, name: true, uom: true, colourRevision: { select: { standard: { select: { code: true } } } } } }, workOrder: { select: { woNo: true } } } });
  const groups = new Map<string, { row: (typeof rows)[number]; ISSUE: Qty; RETURN: Qty; SCRAP: Qty }>();
  for (const t of rows) {
    const key = `${t.batchId}|${t.workOrderId}`;
    const g = groups.get(key) ?? { row: t, ISSUE: ZERO, RETURN: ZERO, SCRAP: ZERO };
    g[t.type] = g[t.type].plus(t.qty);
    groups.set(key, g);
  }
  return {
    columns: [col("batchNo", "Ink batch"), col("name", "Ink"), col("colour", "Colour standard"), col("woNo", "Job Order"), col("issued", "Issued", "qty"), col("returned", "Returned", "qty"), col("scrapped", "Scrapped", "qty"), col("used", "Used", "qty"), col("uom", "Unit")],
    rows: [...groups.values()].map((g) => ({ batchNo: g.row.batch.batchNo, name: g.row.batch.name, colour: g.row.batch.colourRevision?.standard.code ?? null, woNo: g.row.workOrder?.woNo ?? null, issued: q(g.ISSUE), returned: q(g.RETURN), scrapped: q(g.SCRAP), used: g.row.workOrder ? q(g.ISSUE.minus(g.RETURN)) : null, uom: g.row.batch.uom })).sort((a, b) => b.batchNo.localeCompare(a.batchNo) || (a.woNo ?? "").localeCompare(b.woNo ?? "")),
    note: "Ink batch movements made in the period. Used = issued − returned on that Job Order.",
  };
}

/** Work waiting or paused between processes now (the period does not matter). */
async function wip(db: Db, _f: Range, now: Date): Promise<Report> {
  const jobs = await db.workOrder.findMany({ where: { status: { in: ["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED", "ON_HOLD"] } }, include: { processes: { orderBy: { seq: "asc" }, include: { process: { select: { name: true } }, sessions: { orderBy: { checkInAt: "desc" }, take: 1, select: { checkInAt: true, checkOutAt: true } } } } } });
  const rows = jobs.flatMap((w) =>
    w.processes.flatMap((p, i) => {
      const prev = w.processes[i - 1];
      if (p.status === "COMPLETED" || !prev) return [];
      const qty = processQuantities(w, w.processes, p);
      if (qty.available.isZero()) return [];
      const last = [p.sessions[0], prev.sessions[0]].flatMap((s) => (s ? [s.checkOutAt ?? s.checkInAt] : [])).sort((a, b) => b.getTime() - a.getTime())[0];
      const days = last ? Math.floor((now.getTime() - last.getTime()) / 86_400_000) : null;
      return [{ woNo: w.woNo, after: prev.process.name, process: p.process.name, state: p.status === "RUNNING" ? "Running" : w.status === "ON_HOLD" ? "On hold" : p.status === "PAUSED" ? "Paused" : "Waiting", qty: q(maxQ(qty.available, ZERO)), uom: w.uom, since: last?.toISOString() ?? null, days }];
    }),
  );
  return {
    columns: [col("woNo", "Job Order"), col("after", "Comes from"), col("process", "Goes to"), col("state", "State"), col("qty", "Quantity", "qty"), col("uom", "Unit"), col("since", "Last activity", "datetime"), col("days", "Days without activity", "count")],
    rows: rows.sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || a.woNo.localeCompare(b.woNo)),
    note: "As it is now, whatever the period: good output a process passed on that the next one has not used yet.",
  };
}

/** Inspections by type with their pass rate. */
async function quality(db: Db, f: Range, now: Date): Promise<Report> {
  const range = between(moments(f, now));
  const [lots, floor] = await Promise.all([
    db.qcInspection.groupBy({ by: ["type", "result"], where: { checkedOutAt: range, result: { not: null } }, _count: { _all: true } }),
    db.processInspection.groupBy({ by: ["kind", "result"], where: { inspectedAt: range }, _count: { _all: true } }),
  ]);
  const row = (label: string, pass: number, fail: number) => ({ type: label, total: pass + fail, pass, fail, passPct: pass + fail ? Number(((pass / (pass + fail)) * 100).toFixed(1)) : null });
  const lot = (t: string, r: string) => lots.find((x) => x.type === t && x.result === r)?._count._all ?? 0;
  const ins = (k: string, r: string) => floor.find((x) => x.kind === k && x.result === r)?._count._all ?? 0;
  return {
    columns: [col("type", "Inspection"), col("total", "Inspected", "count"), col("pass", "Passed", "count"), col("fail", "Failed", "count"), col("passPct", "Pass rate %", "pct")],
    rows: [row("IQC (incoming lots)", lot("IQC", "PASS"), lot("IQC", "FAIL")), row("First article", ins("FIRST_ARTICLE", "PASS"), ins("FIRST_ARTICLE", "FAIL")), row("In-process", ins("IN_PROCESS", "PASS"), ins("IN_PROCESS", "FAIL")), row("OQC (finished lots)", lot("OQC", "PASS"), lot("OQC", "FAIL"))],
    note: "Inspections finished in the period by their result. A failed lot that was accepted later still counts as failed.",
  };
}

export const REPORTS = {
  production: { title: "Production output", run: production },
  "job-orders": { title: "Job Order achievement", run: jobOrders },
  machines: { title: "Machine performance", run: machines },
  oee: { title: "OEE", run: oee },
  downtime: { title: "Downtime", run: downtime },
  waste: { title: "Reject causes", run: waste },
  quality: { title: "Quality results", run: quality },
  material: { title: "Material usage", run: material },
  ink: { title: "Ink usage", run: ink },
  wip: { title: "WIP ageing", run: wip },
} as const;
export type ReportKey = keyof typeof REPORTS;

export const defaultRange = (now: Date): Range => ({ from: addDays(dayKey(now), -6), to: dayKey(now) });

/** CSV that Excel opens as text: formula characters are neutralised. */
export function toCsv(report: Report) {
  const cell = (v: Cell) => {
    if (v === null) return "";
    const raw = String(v);
    const s = typeof v === "string" && /^[=+\-@\t\r]/.test(raw) && !/^-?\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [report.columns.map((c) => cell(c.label)), ...report.rows.map((r) => report.columns.map((c) => cell(r[c.key] ?? null)))].map((l) => l.join(",")).join("\r\n");
}
