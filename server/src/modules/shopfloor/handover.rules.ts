import { addDays, dayRange } from "../../lib/day";
import { hmMinutes, shiftMinutes, shiftsOn, type CalendarException, type ShiftDef } from "../planning/calendar.rules";

/**
 * Shift handover rules: which shift is leaving and which one takes over.
 * A shift period runs from its start to its end, breaks included (people are
 * on the floor in a break), on the plant day it starts on.
 */
export interface ShiftPeriod {
  day: string;
  shiftId: string;
  start: Date;
  end: Date;
}

/** Start and end of one shift on the plant day it starts on (a night shift ends the next day). */
export function shiftPeriod(day: string, shift: { startTime: string; endTime: string }) {
  const base = dayRange(day).start;
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, hmMinutes(shift.startTime));
  return { start, end: new Date(start.getTime() + shiftMinutes(shift.startTime, shift.endTime) * 60_000) };
}

/** Shifts of the Shift Calendar starting on fromKey..toKey, by start time. */
export function shiftPeriods(fromKey: string, toKey: string, shifts: ShiftDef[], exceptions: CalendarException[]): ShiftPeriod[] {
  const byDay = new Map(exceptions.map((e) => [e.day, e]));
  const out: ShiftPeriod[] = [];
  for (let day = fromKey; day <= toKey; day = addDays(day, 1))
    for (const s of shiftsOn(day, shifts, byDay.get(day))) if (shiftMinutes(s.startTime, s.endTime) > 0) out.push({ day, shiftId: s.id, ...shiftPeriod(day, s) });
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * The shift handing over at `now`: the one running now (the latest started
 * when shifts overlap), else the last one that ended (a handover written just
 * after the shift). Null when no shift ran yet in the periods given.
 */
export function leavingShift(periods: ShiftPeriod[], now: Date): ShiftPeriod | null {
  const t = now.getTime();
  const running = periods.filter((p) => p.start.getTime() <= t && t < p.end.getTime());
  if (running.length) return running[running.length - 1]!;
  const ended = periods.filter((p) => p.end.getTime() <= t);
  return ended.sort((a, b) => a.end.getTime() - b.end.getTime())[ended.length - 1] ?? null;
}

/** The shift that takes over from `leaving`: the first one starting after it started. */
export function nextShift(periods: ShiftPeriod[], leaving: { start: Date; shiftId: string; day: string }): ShiftPeriod | null {
  return periods.find((p) => p.start.getTime() > leaving.start.getTime() && !(p.shiftId === leaving.shiftId && p.day === leaving.day)) ?? null;
}
