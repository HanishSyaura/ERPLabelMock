import { addDays, dayRange } from "../../lib/day";

/**
 * Plant working time: shifts (weekly pattern) + calendar exceptions (closed
 * days, extra working days). Plant local time, like `lib/day.ts`.
 * Breaks have a clock time inside their shift: a shift becomes working
 * windows around its breaks, so planned times (and later OEE planned
 * production time from machine signals) match the real stops. A break marked
 * `machineRuns` (operators relieve each other) stays working time.
 */

export const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const hmMinutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** Shift length in minutes (end before start = runs past midnight; equal = 0, invalid). */
export const shiftMinutes = (start: string, end: string) => (hmMinutes(end) - hmMinutes(start) + 1440) % 1440;

export interface BreakDef {
  name: string;
  start: string;
  end: string;
  /** The machine keeps running through the break (not removed from working time). */
  machineRuns: boolean;
}

export interface ShiftDef {
  id: string;
  code: string;
  startTime: string;
  endTime: string;
  breaks: BreakDef[];
  /** ISO weekdays 1 = Monday ... 7 = Sunday. */
  weekdays: number[];
}

export interface CalendarException {
  day: string;
  kind: "CLOSED" | "WORKING";
  shiftIds: string[];
}

export interface WorkWindow {
  /** Plant day the shift starts on. */
  day: string;
  shiftId: string;
  shiftCode: string;
  start: Date;
  end: Date;
  /** Working minutes in the window (end - start). */
  netMinutes: number;
}

/** Break position inside its shift: minutes from the shift start. */
export const breakSpan = (shiftStart: string, b: { start: string; end: string }) => {
  const from = (hmMinutes(b.start) - hmMinutes(shiftStart) + 1440) % 1440;
  return { from, to: from + shiftMinutes(b.start, b.end) };
};

/**
 * Problems with a shift's breaks: each must lie inside the shift, last more
 * than 0 minutes and not overlap another break. Returns [index, message].
 */
export function breakProblems(shift: { startTime: string; endTime: string; breaks: BreakDef[] }): [number, string][] {
  const gross = shiftMinutes(shift.startTime, shift.endTime);
  const out: [number, string][] = [];
  const spans = shift.breaks.map((b) => breakSpan(shift.startTime, b));
  spans.forEach((sp, i) => {
    if (sp.to === sp.from) out.push([i, "The break end can't be the same as its start"]);
    else if (sp.to > gross) out.push([i, `The break must be inside the shift (${shift.startTime}–${shift.endTime})`]);
    else if (spans.some((o, j) => j < i && sp.from < o.to && o.from < sp.to)) out.push([i, "Overlaps another break"]);
  });
  return out;
}

/** Minutes of a shift the machines stop for breaks. */
export const stoppedBreakMinutes = (shift: { startTime: string; breaks: BreakDef[] }) =>
  shift.breaks.filter((b) => !b.machineRuns).reduce((s, b) => s + shiftMinutes(b.start, b.end), 0);

/** ISO weekday of a day key (1 = Monday ... 7 = Sunday). */
export function isoWeekday(key: string) {
  const d = dayRange(key).start.getDay();
  return d === 0 ? 7 : d;
}

/** Shifts that run on a day: an exception wins over the weekly pattern. */
export function shiftsOn(key: string, shifts: ShiftDef[], exception?: CalendarException) {
  if (exception?.kind === "CLOSED") return [];
  if (exception?.kind === "WORKING") return shifts.filter((s) => exception.shiftIds.includes(s.id));
  const wd = isoWeekday(key);
  return shifts.filter((s) => s.weekdays.includes(wd));
}

/**
 * Working windows of the shifts starting on the days fromKey..toKey
 * (inclusive), sorted. A window overlapping the previous one (e.g. an extra
 * shift after a night shift) is trimmed so no minute counts twice.
 */
export function workWindows(fromKey: string, toKey: string, shifts: ShiftDef[], exceptions: CalendarException[]): WorkWindow[] {
  const byDay = new Map(exceptions.map((e) => [e.day, e]));
  const raw: WorkWindow[] = [];
  for (let key = fromKey; key <= toKey; key = addDays(key, 1)) {
    const base = dayRange(key).start;
    for (const s of shiftsOn(key, shifts, byDay.get(key))) {
      const gross = shiftMinutes(s.startTime, s.endTime);
      if (gross <= 0) continue;
      const startMin = hmMinutes(s.startTime);
      const at = (m: number) => new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, startMin + m);
      const stops = s.breaks
        .filter((b) => !b.machineRuns)
        .map((b) => breakSpan(s.startTime, b))
        .filter((sp) => sp.to > sp.from)
        .sort((a, b) => a.from - b.from);
      let cursor = 0;
      for (const sp of [...stops, { from: gross, to: gross }]) {
        const from = Math.min(sp.from, gross);
        if (from > cursor) raw.push({ day: key, shiftId: s.id, shiftCode: s.code, start: at(cursor), end: at(from), netMinutes: from - cursor });
        cursor = Math.max(cursor, Math.min(sp.to, gross));
      }
    }
  }
  raw.sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: WorkWindow[] = [];
  for (const w of raw) {
    const prev = out[out.length - 1];
    if (prev && w.start < prev.end) {
      if (w.end <= prev.end) continue;
      out.push({ ...w, start: prev.end, netMinutes: (w.end.getTime() - prev.end.getTime()) / 60_000 });
    } else out.push(w);
  }
  return out;
}

/** First pair of overlapping shifts in a normal week, or null. */
export function overlappingShifts(shifts: ShiftDef[]): [string, string] | null {
  // Minutes from a Monday 00:00 over 8 days (the 8th catches night shifts).
  const raw: { code: string; start: number; end: number }[] = [];
  for (let d = 0; d < 8; d++) {
    const wd = (d % 7) + 1;
    for (const s of shifts) {
      if (!s.weekdays.includes(wd)) continue;
      const start = d * 1440 + hmMinutes(s.startTime);
      raw.push({ code: s.code, start, end: start + shiftMinutes(s.startTime, s.endTime) });
    }
  }
  raw.sort((a, b) => a.start - b.start);
  for (let i = 1; i < raw.length; i++) {
    for (let j = 0; j < i; j++) if (raw[i]!.start < raw[j]!.end && raw[i]!.code !== raw[j]!.code) return [raw[j]!.code, raw[i]!.code];
  }
  return null;
}

export interface Span {
  start: Date;
  end: Date;
}

/** Working time between two moments, one span per stretch without a stop. */
export function workingSpans(windows: WorkWindow[], from: Date, to: Date): Span[] {
  const out: Span[] = [];
  for (const w of windows) {
    const start = w.start > from ? w.start : from;
    const end = w.end < to ? w.end : to;
    if (start >= end) continue;
    const last = out[out.length - 1];
    if (last && last.end.getTime() === start.getTime()) last.end = end;
    else out.push({ start, end });
  }
  return out;
}

/** Spans without the parts that lie in a hole. */
export const cutSpans = (spans: Span[], holes: Span[]): Span[] =>
  holes.reduce(
    (list, h) => list.flatMap((s) => (h.end <= s.start || h.start >= s.end ? [s] : [{ start: s.start, end: h.start }, { start: h.end, end: s.end }].filter((x) => x.start < x.end))),
    spans,
  );

/**
 * When a session really produced. From Check In to Check Out, without:
 *  - time its machine was down;
 *  - breaks (unless the whole session lies inside the break);
 *  - time outside the shifts, unless somebody checked in or out during it
 *    (overtime). `open` = not checked out yet, so its end proves nothing.
 * Without a shift calendar only the downtime is removed.
 */
export function workedSpans(windows: WorkWindow[], from: Date, to: Date, down: Span[] = [], open = false): Span[] {
  if (from >= to) return [];
  const holes: Span[] = [];
  for (let i = 0; windows.length && i <= windows.length; i++) {
    const before = windows[i - 1];
    const after = windows[i];
    const gap = { start: before?.end ?? new Date(-8.64e15), end: after?.start ?? new Date(8.64e15) };
    if (gap.end <= from || gap.start >= to || gap.start >= gap.end) continue;
    const isBreak = before && after && before.day === after.day && before.shiftId === after.shiftId;
    const startedIn = from >= gap.start;
    if (isBreak ? startedIn && to <= gap.end : startedIn || (!open && to < gap.end)) continue;
    holes.push(gap);
  }
  return cutSpans([{ start: from, end: to }], [...holes, ...down]);
}

/** Total minutes of the spans. */
export const spanMinutes = (spans: Span[]) => spans.reduce((t, s) => t + (s.end.getTime() - s.start.getTime()) / 60_000, 0);

/** Net working minutes per day key. */
export function capacityByDay(windows: WorkWindow[]) {
  const m = new Map<string, number>();
  for (const w of windows) m.set(w.day, (m.get(w.day) ?? 0) + w.netMinutes);
  return m;
}

/**
 * Do `workMinutes` of work starting no earlier than `from`, inside the
 * windows. Returns the actual start (first working moment) and the end, or
 * null when the windows run out (beyond the horizon). Zero minutes = an
 * instant at the first working moment.
 */
export function consume(windows: WorkWindow[], from: Date, workMinutes: number): { start: Date; end: Date } | null {
  let left = workMinutes;
  let start: Date | null = null;
  for (const w of windows) {
    if (w.end <= from || w.netMinutes <= 0) continue;
    const begin = w.start > from ? w.start : from;
    const wallLeft = (w.end.getTime() - begin.getTime()) / 60_000;
    if (!start) start = begin;
    if (left <= wallLeft + 1e-9) return { start, end: new Date(begin.getTime() + left * 60_000) };
    left -= wallLeft;
  }
  return null;
}
