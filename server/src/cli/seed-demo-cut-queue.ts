import { demoLabel } from "./seed-demo-labels";
import { randomUUID } from "node:crypto";
import type { Db } from "../lib/prisma";
import { startBlockers } from "../modules/planning/start-gate";

/**
 * DEVELOPMENT ONLY: the cut queue story for today's Machine Schedule.
 * JO1 (10,000 PCS) is running with 4,000 made and JO3 (6,000 PCS) waits behind
 * it. JO2 (3,000 PCS) turns up, urgent: it goes right after JO1, before JO3. A
 * running job is never stopped. All then go on to die cutting and slitting on
 * other machines. The digital press is slow on purpose (3,000 PCS an hour), so
 * every part is visible in one day. Once per day: a new run first finishes the
 * printing of the previous day's story.
 */
export interface StoryDeps {
  db: Db;
  get: <T>(path: string) => Promise<T>;
  post: <T>(path: string, body?: object) => Promise<T>;
  put: <T>(path: string, body: object) => Promise<T>;
  patch: <T>(path: string, body: object) => Promise<T>;
  setClock: (d: Date | null) => void;
}
export type Coded = { id: string; code: string };
export const MIN = 60_000;
const PREFIX = "DEMO-CUT";
export const txn = () => randomUUID();
const dayText = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** A released Job Order with all its material issued. */
export async function demoOrder({ db, get, post }: StoryDeps, o: { prefix: string; part: number | string; product: string; qty: number; dueDays: number; priority: string; now: Date }) {
  const today = dayText(o.now);
  const { bomId } = await db.product.findFirstOrThrow({ where: demoLabel(o.product), select: { bomId: true } });
  const pjo = await post<{ id: string }>("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: o.qty, uom: "PCS", customerRef: `${o.prefix}${o.part} ${today}`, requiredDate: dayText(new Date(o.now.getTime() + o.dueDays * 24 * 60 * MIN)), priority: o.priority });
  await post(`/planning/production-job-orders/${pjo.id}/release`);
  const wo = await post<{ id: string; woNo: string }>("/planning/work-orders", { pjoId: pjo.id, quantity: o.qty, plannedDate: today, priority: o.priority });
  await post(`/planning/work-orders/${wo.id}/release`);
  const tpl = await get<{ lines: { sonCodeId: string; bomQty: string | null }[] }>(`/material/work-orders/${wo.id}/mrs-template`);
  const mrs = await post<{ id: string }>("/material/requisitions", { workOrderId: wo.id, lines: tpl.lines.map((l) => ({ sonCodeId: l.sonCodeId, requestedQty: Math.max(1, Math.round(Number(l.bomQty ?? 1) * (o.qty / 1000))) })) });
  const { lines } = await get<{ lines: { id: string; requested: string }[] }>(`/material/requisitions/${mrs.id}`);
  for (const [i, l] of lines.entries()) await post(`/material/lines/${l.id}/issue`, { qty: Number(l.requested), lotRef: `${o.prefix}-${today}-${i + 1}`, clientTxnId: txn() });
  return wo;
}

/** The Master Cards of the story print on the digital press category (a new revision, once). */
export async function digitalCards({ db, get, post, patch }: StoryDeps, categoryId: string) {
  for (const code of ["FG-20302", "FG-20101"]) {
    const p = await db.product.findFirstOrThrow({ where: demoLabel(code), select: { id: true } });
    type Card = { id: string; spec: { processDetail?: { seq: number; machineCategoryId?: string | null }[] } };
    const { released, draft } = await get<{ released: Card; draft: Card | null }>(`/products/${p.id}`);
    if (released.spec.processDetail?.[0]?.machineCategoryId === categoryId) continue;
    if (draft) throw new Error("Release or discard the Master Card draft of FG-20302 / FG-20101 first.");
    const card = await post<{ id: string }>(`/products/${p.id}/cards`);
    // The new draft holds the card's entries, taken over from the released revision.
    const spec = (await get<{ draft: Card }>(`/products/${p.id}`)).draft.spec;
    await patch(`/products/${p.id}/cards/${card.id}`, { spec: { ...spec, processDetail: (spec.processDetail ?? []).map((r) => (r.seq === 1 ? { ...r, machineCategoryId: categoryId, defaultMachineId: null } : r)) }, changeNote: "Short runs print on the digital press" });
    await post(`/products/${p.id}/cards/${card.id}/release`);
  }
}

export async function loadCutQueue(deps: StoryDeps) {
  const { db, get, post, put, setClock } = deps;
  const now = new Date();
  const today = dayText(now);
  if (await db.productionJobOrder.count({ where: { customerRef: { startsWith: `${PREFIX}1 ${today}` } } })) {
    console.log("Cut queue demo: already loaded for today.");
    return;
  }
  const products = await Promise.all(["FG-20302", "FG-20101"].map((code) => db.product.findFirst({ where: demoLabel(code), select: { id: true, bomId: true } })));
  if (!products[0] || !products[1]) throw new Error("Run db:seed:demo first (products FG-20302 and FG-20101).");
  const proc = (await get<Coded[]>("/planning/processes")).find((p) => p.code === "PRINT")!;
  const category = (await get<Coded[]>("/planning/machine-categories")).find((c) => c.code === "DIGITAL") ?? (await post<Coded>("/planning/machine-categories", { code: "DIGITAL", name: "Digital press (short runs)", processIds: [proc.id] }));
  let machine = (await get<Coded[]>("/planning/machines")).find((m) => m.code === "DP-01");
  if (!machine) {
    machine = await post<Coded>("/planning/machines", { code: "DP-01", name: "Digital press 1 (short runs)", categoryId: category.id });
    await put(`/planning/machines/${machine.id}/rates`, { rates: [{ processId: proc.id, rate: 3000, rateUom: "PCS", ratePer: "HOUR", setupMinutes: 10, efficiencyPct: 100 }] });
  }
  const machineId = machine.id;

  await digitalCards(deps, category.id);

  // Finish the printing of an earlier day's story, so the press is free.
  const checkIn = (workOrderId: string) => post<{ sessionId: string }>("/shopfloor/check-in", { machineId, workOrderId, clientTxnId: txn() });
  const finish = async (sessionId: string, totalGood: number) => post(`/shopfloor/sessions/${sessionId}/check-out`, { type: "COMPLETED", totalGood, totalReject: 0, clientTxnId: txn() });
  const running = await db.productionSession.findFirst({ where: { machineId, status: "RUNNING" }, include: { workOrder: { include: { pjo: true } } } });
  if (running) {
    if (!running.workOrder.pjo.customerRef?.startsWith(PREFIX)) throw new Error("DP-01 is running another Job Order. Check it out first.");
    await finish(running.id, Number(running.availableAtStart));
  }
  const open = await db.workOrder.findMany({ where: { status: { in: ["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED"] }, pjo: { customerRef: { startsWith: PREFIX } }, processes: { some: { processId: proc.id, status: { in: ["PENDING", "PAUSED"] } } } }, orderBy: { woNo: "asc" }, include: { processes: { select: { startedAt: true } } } });
  for (const w of open) {
    if ((await startBlockers(db, w, w.processes, now)).length) await post(`/planning/work-orders/${w.id}/early-start`, { reason: "Demo started again" });
    const { sessionId } = await checkIn(w.id);
    const s = await db.productionSession.findUniqueOrThrow({ where: { id: sessionId } });
    await finish(sessionId, Number(s.availableAtStart));
  }

  const order = (n: 1 | 2 | 3, product: string, qty: number) => demoOrder(deps, { prefix: PREFIX, part: n, product, qty, dueDays: n === 2 ? 1 : 2, priority: n === 3 ? "NORMAL" : "HIGH", now });
  const at = (minutesAgo: number) => setClock(new Date(now.getTime() - minutesAgo * MIN));
  try {
    at(150);
    const jo1 = await order(1, "FG-20302", 10_000);
    const jo3 = await order(3, "FG-20302", 6000);
    at(120);
    const s1 = await checkIn(jo1.id);
    at(35);
    await post(`/shopfloor/sessions/${s1.sessionId}/outputs`, { goodQty: 4000, rejectQty: 0, clientTxnId: txn() });
    const jo2 = await order(2, "FG-20101", 3000);
    const cut = await post<{ id: string }>("/planning/schedule/urgent", { workOrderId: jo2.id, reason: "Customer line stops tonight without these labels", horizonDays: 14, frozenHours: 0 });
    await post(`/planning/schedule/runs/${cut.id}/apply`);
    console.log(`Cut queue demo: ${jo1.woNo} is running with 4,000 of 10,000 made; urgent ${jo2.woNo} goes right after it, before ${jo3.woNo}.`);
  } finally {
    setClock(null);
  }
}
