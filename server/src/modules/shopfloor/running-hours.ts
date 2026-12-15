import type { Db } from "../../lib/prisma";
import { cutSpans, spanMinutes } from "../planning/calendar.rules";
import { workedTime } from "../planning/schedule.service";

/** Hours each machine really ran since a moment: checked in, without breaks, breakdowns, nights and recorded stops. */
export async function runningHours(db: Db, now: Date, asks: { machineId: string; from: Date }[]): Promise<number[]> {
  if (!asks.length) return [];
  const first = new Date(Math.min(...asks.map((x) => x.from.getTime())));
  const machineId = { in: [...new Set(asks.map((x) => x.machineId))] };
  const [sessions, stops] = await Promise.all([
    db.productionSession.findMany({ where: { machineId, OR: [{ checkOutAt: null }, { checkOutAt: { gt: first } }] }, select: { machineId: true, checkInAt: true, checkOutAt: true } }),
    db.machineDowntime.findMany({ where: { machineId, OR: [{ endedAt: null }, { endedAt: { gt: first } }] }, select: { machineId: true, startedAt: true, endedAt: true } }),
  ]);
  const worked = await workedTime(db, now, new Date(Math.min(first.getTime(), ...sessions.map((s) => s.checkInAt.getTime()))));
  return asks.map((x) => {
    const spans = sessions.filter((s) => s.machineId === x.machineId).flatMap((s) => worked.of(s)).filter((s) => s.end > x.from).map((s) => ({ start: s.start > x.from ? s.start : x.from, end: s.end }));
    const run = cutSpans(spans, stops.filter((s) => s.machineId === x.machineId).map((s) => ({ start: s.startedAt, end: s.endedAt ?? now })));
    return Number((spanMinutes(run) / 60).toFixed(1));
  });
}

/** Running hours of maintenance plans that count them, by plan id. */
export async function planHours(db: Db, now: Date, plans: { id: string; machineId: string; status: string; intervalHours: number | null; hoursFrom: Date | null }[]) {
  const asks = plans.flatMap((p) => (p.status === "ACTIVE" && p.intervalHours && p.hoursFrom ? [{ id: p.id, machineId: p.machineId, from: p.hoursFrom }] : []));
  const hours = await runningHours(db, now, asks);
  return new Map(asks.map((a, i) => [a.id, hours[i]!]));
}
