import { demoOrder, digitalCards, loadCutQueue, MIN, txn, type Coded, type StoryDeps } from "./seed-demo-cut-queue";

/**
 * DEVELOPMENT ONLY: a machine breaks down in the middle of a job.
 * JO-A (10,000 PCS) prints on DP-02 and stops at 4,000 when the press breaks
 * down; JO-B (3,000 PCS) was planned behind it. DP-03 can take over. Nothing
 * is decided yet: repair time, machine change, approval and release are left
 * to walk through. Running it again finishes the old story and starts a new one.
 */
const PREFIX = "DEMO-DOWN";

export async function loadBreakdown(deps: StoryDeps) {
  const { db, get, post, put, setClock } = deps;
  await loadCutQueue(deps); // products and the digital press category
  const now = new Date();
  const proc = (await get<Coded[]>("/planning/processes")).find((p) => p.code === "PRINT")!;
  const category = (await get<Coded[]>("/planning/machine-categories")).find((c) => c.code === "DIGITAL")!;
  await digitalCards(deps, category.id);
  const press = async (code: string, name: string) => {
    const found = (await get<Coded[]>("/planning/machines")).find((m) => m.code === code);
    const m = found ?? (await post<Coded>("/planning/machines", { code, name, categoryId: category.id }));
    // Metres: about 3,400 of these labels an hour. Orders without a die (no web length) can't take these presses.
    await put(`/planning/machines/${m.id}/rates`, { rates: [{ processId: proc.id, rate: 1, rateUom: "M", ratePer: "MINUTE", setupMinutes: 10, efficiencyPct: 100 }] });
    return m.id;
  };
  const down = await press("DP-02", "Digital press 2 (breakdown demo)");
  const spare = await press("DP-03", "Digital press 3 (takes over in the demo)");

  // The test operator may run the digital presses.
  const operator = await db.user.findUnique({ where: { username: "dev.operator" }, select: { id: true } });
  const qualified = (await get<{ id: string }[]>(`/planning/machine-categories/${category.id}/operators`)).map((u) => u.id);
  if (operator && !qualified.includes(operator.id)) await put(`/planning/machine-categories/${category.id}/operators`, { userIds: [...qualified, operator.id] });

  // Finish an earlier story: machines released, its printing completed.
  for (const b of await db.machineBreakdown.findMany({ where: { machineId: { in: [down, spare] }, status: { not: "RESOLVED" } } })) await post(`/shopfloor/breakdowns/${b.id}/release`, { resolutionNote: "Demo started again", safetyConfirmed: true });
  for (const m of await db.machine.findMany({ where: { id: { in: [down, spare] }, status: { in: ["MAINTENANCE", "OFFLINE"] } } })) await put(`/shopfloor/machines/${m.id}/status`, { status: "AVAILABLE", note: "Demo started again", safetyConfirmed: true });
  const checkIn = (machineId: string, workOrderId: string) => post<{ sessionId: string }>("/shopfloor/check-in", { machineId, workOrderId, clientTxnId: txn() });
  const steps = await db.workOrderProcess.findMany({ where: { processId: proc.id, status: { not: "COMPLETED" }, workOrder: { status: { in: ["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED"] }, pjo: { customerRef: { startsWith: PREFIX } } } }, include: { sessions: { where: { status: "RUNNING" } }, changes: { where: { status: "PENDING" } } } });
  // What still runs first, so its press is free for the rest.
  for (const step of steps.sort((x, y) => y.sessions.length - x.sessions.length)) {
    for (const c of step.changes) await post(`/shopfloor/machine-changes/${c.id}/decision`, { approve: false, note: "Demo started again" });
    // Not started: pin it to a press first, the plan may have it on another one.
    if (!step.sessions[0] && !step.assignedMachineId) await post("/shopfloor/machine-changes", { woProcessId: step.id, toMachineId: down, reason: "Demo started again", clientTxnId: txn() });
    const sessionId = step.sessions[0]?.id ?? (await checkIn(step.assignedMachineId ?? down, step.workOrderId)).sessionId;
    const s = await db.productionSession.findUniqueOrThrow({ where: { id: sessionId } });
    await post(`/shopfloor/sessions/${sessionId}/check-out`, { type: "COMPLETED", totalGood: Number(s.availableAtStart), totalReject: 0, clientTxnId: txn() });
  }
  for (const id of [down, spare]) if (await db.productionSession.count({ where: { machineId: id, status: "RUNNING" } })) throw new Error("DP-02 or DP-03 is running another Job Order. Check it out first.");

  // The story is told in the past two hours: an earlier one of today moves to the day before, so the bars don't overlap.
  const DAY = 24 * 60 * MIN;
  const back = (d: Date | null) => d && new Date(d.getTime() - DAY);
  const recent = new Date(now.getTime() - DAY / 2);
  for (const s of await db.productionSession.findMany({ where: { machineId: { in: [down, spare] }, checkInAt: { gte: recent }, workOrder: { pjo: { customerRef: { startsWith: PREFIX } } } } })) await db.productionSession.update({ where: { id: s.id }, data: { checkInAt: back(s.checkInAt)!, checkOutAt: back(s.checkOutAt) } });
  for (const b of await db.machineBreakdown.findMany({ where: { machineId: { in: [down, spare] }, reportedAt: { gte: recent } } })) await db.machineBreakdown.update({ where: { id: b.id }, data: { reportedAt: back(b.reportedAt)!, maintenanceStartedAt: back(b.maintenanceStartedAt), resolvedAt: back(b.resolvedAt) } });

  const at = (minutesAgo: number) => setClock(new Date(now.getTime() - minutesAgo * MIN));
  try {
    at(130);
    const a = await demoOrder(deps, { prefix: PREFIX, part: "A", product: "FG-20302", qty: 10_000, dueDays: 1, priority: "HIGH", now });
    const b = await demoOrder(deps, { prefix: PREFIX, part: "B", product: "FG-20101", qty: 3000, dueDays: 2, priority: "NORMAL", now });
    at(110);
    const s = await checkIn(down, a.id);
    at(60);
    await post(`/shopfloor/sessions/${s.sessionId}/outputs`, { goodQty: 2000, rejectQty: 0, clientTxnId: txn() });
    // DP-03 is not free while the plan is made, so JO-B is planned behind JO-A.
    await put(`/shopfloor/machines/${spare}/status`, { status: "MAINTENANCE", note: "Weekly cleaning" });
    at(25);
    const run = await post<{ id: string }>("/planning/schedule/runs", { horizonDays: 14, frozenHours: 0 });
    await post(`/planning/schedule/runs/${run.id}/apply`);
    at(22);
    await put(`/shopfloor/machines/${spare}/status`, { status: "AVAILABLE", note: "Cleaning done", safetyConfirmed: true });
    at(20);
    await post(`/shopfloor/machines/${down}/breakdowns`, { reason: "MECHANICAL", remarks: "Web break, feed roller bearing is noisy", totalGood: 4000, waste: [{ type: "SETUP", qty: 50, unit: "PCS" }], clientTxnId: txn() });
    console.log(`Breakdown demo: ${a.woNo} stopped on DP-02 at 4,000 of 10,000; ${b.woNo} was planned behind it; DP-03 is free.`);
  } finally {
    setClock(null);
  }
}
