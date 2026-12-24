import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { dayKey, addDays } from "../src/lib/day";
import { setupDb } from "./db-helpers";

/** Downtime, first article / in-process inspection, NCR, ink, print tools, maintenance, reports and traceability. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let n = 0;
const txn = () => `floor-txn-${Date.now()}-${++n}`;
const HOUR = 3_600_000;

let admin: Api, op: Api, qc: Api;
let print: string, press: string, wo: string, woNo: string, bomId: string, ink: string, stock: string;

const png = (colour: string) => sharp({ create: { width: 10, height: 10, channels: 3, background: colour } }).png().toBuffer();

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  const opUser = await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
  await t.createUser("qc1", ["QC_INSPECTOR"]);
  op = await t.login("op1");
  qc = await t.login("qc1");
  print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
  const cat = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo", processIds: [print] }).expect(201)).body.data.id;
  await admin.put(`/planning/machine-categories/${cat}/operators`, { userIds: [opUser.id] }).expect(200);
  press = (await admin.post("/planning/machines", { code: "FX-01", name: "Press 1", categoryId: cat }).expect(201)).body.data.id;
  stock = (await admin.post("/materials", { code: "PP330", description: "PP white", uom: "M2" }).expect(201)).body.data.id;
  ink = (await admin.post("/materials", { code: "INK-C", description: "Cyan base", uom: "KG" }).expect(201)).body.data.id;
  const file = (await admin.upload("label.png", await png("#f00")).expect(201)).body.data.file.id;
  bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: "Label" }).expect(201)).body.data.id;
  await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: stock }] }).expect(201);
  const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 1000, uom: "PCS", customerRef: "ACME" }).expect(201)).body.data.id;
  await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
  wo = (await admin.post("/planning/work-orders", { pjoId: pjo, quantity: 1000, processIds: [print] }).expect(201)).body.data.id;
  woNo = (await admin.post(`/planning/work-orders/${wo}/release`).expect(200), await t.db.workOrder.findUniqueOrThrow({ where: { id: wo } })).woNo;
});

const start = async () => (await op.post("/shopfloor/check-in", { machineId: press, workOrderId: wo, clientTxnId: txn() }).expect(201)).body.data.sessionId as string;
const output = (s: string, goodQty: number, reject = 0) => op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty, waste: reject ? [{ type: "SETUP", qty: reject, unit: "PCS" }] : [], clientTxnId: txn() });
const checkOut = (s: string, totalGood: number, type = "PARTIAL") => op.post(`/shopfloor/sessions/${s}/check-out`, { type, totalGood, waste: [], remarks: "Note", clientTxnId: txn() });
const colour = async (tolerance: number | null) =>
  (await admin.post("/colour-standards", { code: `CY-${++n}`, name: "Cyan", labL: 55, labA: -37, labB: -50, tolerance, illuminant: "D50", observer: "2" }).expect(201)).body.data.id as string;
const reason = async () => (await admin.post("/material/reasons", { category: "DOWNTIME", code: "INK", description: "Waiting for ink" }).expect(201)).body.data.id as string;
const template = async () =>
  (await admin.post("/qc/inspection-templates", { code: "FA-1", name: "First article", type: "IPQC", items: [{ label: "Text matches artwork", kind: "PASS_FAIL", required: true }, { label: "Label width", kind: "MEASURE", min: 49.5, max: 50.5, unit: "mm", required: true }] }).expect(201)).body.data.id as string;
const inspect = (sessionId: string, templateId: string, width: number, extra: object = {}, api = qc) =>
  api.post("/qc/process-inspections", { kind: "FIRST_ARTICLE", sessionId, templateId, results: [{ index: 0, pass: true }, { index: 1, value: width }], clientTxnId: txn(), ...extra });

describe("downtime", () => {
  it("stops and resumes a running machine with a reason, once at a time and safe to retry", async () => {
    const reasonCodeId = await reason();
    const s = await start();
    expect((await op.get("/shopfloor/downtime-reasons").expect(200)).body.data).toHaveLength(1);
    const body = { reasonCodeId, clientTxnId: txn() };
    await op.post(`/shopfloor/sessions/${s}/downtime`, body).expect(201);
    expect((await op.post(`/shopfloor/sessions/${s}/downtime`, body).expect(200)).body.data.replayed).toBe(true);
    expect((await op.post(`/shopfloor/sessions/${s}/downtime`, { reasonCodeId, clientTxnId: txn() }).expect(422)).body.code).toBe("ALREADY_STOPPED");
    const dash = (await op.get(`/shopfloor/machines/${press}/dashboard`).expect(200)).body.data;
    expect(dash.machine.status).toBe("RUNNING");
    expect(dash.current.stop.reason).toBe("Waiting for ink");
    t.clock.advance(HOUR / 2);
    expect((await op.post(`/shopfloor/sessions/${s}/resume`, { clientTxnId: txn() }).expect(200)).body.data.minutes).toBe(30);
    expect((await op.post(`/shopfloor/sessions/${s}/resume`, { clientTxnId: txn() }).expect(422)).body.code).toBe("NOT_STOPPED");
    expect(await t.db.auditLog.count({ where: { action: { in: ["DOWNTIME_STARTED", "DOWNTIME_ENDED"] } } })).toBe(2);
  });

  it("ends an open stop at Check Out and refuses other people's sessions and other reasons", async () => {
    const reasonCodeId = await reason();
    const scrap = (await admin.post("/material/reasons", { category: "SCRAP", code: "X", description: "X" }).expect(201)).body.data.id;
    const s = await start();
    expect((await op.post(`/shopfloor/sessions/${s}/downtime`, { reasonCodeId: scrap, clientTxnId: txn() }).expect(422)).body.issues[0].path).toBe("reasonCodeId");
    await t.createUser("op2", ["PRODUCTION_OPERATOR"]);
    await (await t.login("op2")).post(`/shopfloor/sessions/${s}/downtime`, { reasonCodeId, clientTxnId: txn() }).expect(403);
    await op.post(`/shopfloor/sessions/${s}/downtime`, { reasonCodeId, clientTxnId: txn() }).expect(201);
    t.clock.advance(HOUR);
    await checkOut(s, 0).expect(200);
    const [row] = (await admin.get("/shopfloor/downtimes").expect(200)).body.data;
    expect(row).toMatchObject({ minutes: 60, endedByCheckOut: true, workOrder: { woNo } });
  });
});

describe("first article and in-process inspection", () => {
  it("holds good output, not waste, until the first article passes", async () => {
    await admin.patch(`/planning/processes/${print}`, { requireFirstArticle: true }).expect(200);
    const tpl = await template();
    const s = await start();
    expect((await output(s, 10).expect(422)).body.code).toBe("FIRST_ARTICLE_REQUIRED");
    expect((await checkOut(s, 10).expect(422)).body.code).toBe("FIRST_ARTICLE_REQUIRED");
    await output(s, 0, 5).expect(201);
    expect((await qc.get("/qc/process-inspections/running").expect(200)).body.data[0].firstArticle).toMatchObject({ required: true, passed: false });
    expect((await inspect(s, tpl, 51).expect(201)).body.data.result).toBe("FAIL");
    expect((await output(s, 10).expect(422)).body.title).toContain("failed");
    expect((await inspect(s, tpl, 50).expect(201)).body.data.result).toBe("PASS");
    await output(s, 10).expect(201);
    // A later failed first article holds it again.
    t.clock.advance(1000);
    await inspect(s, tpl, 40).expect(201);
    await output(s, 10).expect(422);
  });

  it("never refuses a breakdown report for a missing first article", async () => {
    await admin.patch(`/planning/processes/${print}`, { requireFirstArticle: true }).expect(200);
    await start();
    await op.post(`/shopfloor/machines/${press}/breakdowns`, { reason: "MECHANICAL", totalGood: 20, waste: [], clientTxnId: txn() }).expect(201);
  });

  it("judges colour readings against the standard's tolerance and keeps the revision", async () => {
    const s = await start();
    const strict = await colour(2);
    const open = await colour(null);
    const read = (standardId: string, labL: number) => inspect(s, "", 0, { kind: "IN_PROCESS", templateId: null, results: [], readings: [{ standardId, labL, labA: -37, labB: -50 }] });
    expect((await read(strict, 55.5).expect(201)).body.data.result).toBe("PASS");
    const bad = (await read(strict, 70).expect(201)).body.data;
    expect(bad.result).toBe("FAIL");
    expect((await read(open, 70).expect(422)).body.code).toBe("NOTHING_JUDGED");
    const view = (await qc.get(`/qc/process-inspections/${bad.id}`).expect(200)).body.data;
    expect(view.readings[0]).toMatchObject({ revisionNo: 1, tolerance: "2", pass: false });
    expect(Number(view.readings[0].deltaE)).toBeGreaterThan(2);
    await expect(t.db.processInspection.update({ where: { id: bad.id }, data: { result: "PASS" } })).rejects.toThrow();
  });

  it("needs every required check, a running job and the permission", async () => {
    const tpl = await template();
    const s = await start();
    expect((await inspect(s, tpl, 50, { results: [{ index: 0, pass: true }] }).expect(422)).body.issues[0].path).toBe("results.1");
    await inspect(s, tpl, 50, {}, op).expect(403);
    await checkOut(s, 0).expect(200);
    expect((await inspect(s, tpl, 50).expect(422)).body.issues[0].path).toBe("sessionId");
  });
});

describe("NCR and CAPA", () => {
  const raise = (extra: object = {}, api = qc) => api.post("/qc/ncrs", { source: "CUSTOMER", severity: "MAJOR", title: "Labels peel", description: "Adhesive fails", customerName: "ACME", qty: 200, uom: "PCS", workOrderId: wo, ...extra });

  it("closes only with a root cause and every action done, by somebody who may close", async () => {
    expect((await raise({ customerName: "" }).expect(422)).body.issues[0].path).toBe("customerName");
    // The unit comes from the Unit of Measure master.
    expect((await raise({ uom: "YARD" }).expect(422)).body.issues[0].path).toBe("uom");
    const ncr = (await raise().expect(201)).body.data;
    const sup = await t.createUser("sup", ["QC_SUPERVISOR"]);
    const boss = await t.login("sup");
    const close = (api = boss) => api.post(`/qc/ncrs/${ncr.id}/close`, { note: "Peel test passed on 3 rolls" });
    await close(qc).expect(403);
    expect((await close().expect(422)).body.code).toBe("NCR_NO_ROOT_CAUSE");
    await qc.patch(`/qc/ncrs/${ncr.id}`, { rootCause: "Wrong adhesive lot" }).expect(200);
    expect((await close().expect(422)).body.code).toBe("NCR_NO_ACTION");
    const withAction = (await qc.post(`/qc/ncrs/${ncr.id}/actions`, { kind: "CORRECTIVE", description: "Reinspect the lot", ownerId: sup.id, dueDate: dayKey(t.clock.now()) }).expect(201)).body.data;
    expect(withAction.status).toBe("ACTION");
    // The user journey continues unfinished NCRs: open or with actions running.
    expect((await qc.get("/qc/ncrs?status=UNFINISHED").expect(200)).body.data.map((x: { id: string }) => x.id)).toEqual([ncr.id]);
    expect((await close().expect(422)).body.code).toBe("NCR_ACTIONS_OPEN");
    t.clock.advance(2 * 24 * HOUR);
    const later = await t.login("sup");
    expect((await later.get(`/qc/ncrs/${ncr.id}`).expect(200)).body.data.actions[0].overdue).toBe(true);
    expect((await later.get("/dashboard/notifications").expect(200)).body.data.some((x: { type: string }) => x.type === "NCR action overdue")).toBe(true);
    await later.post(`/qc/ncrs/${ncr.id}/actions/${withAction.actions[0].id}/complete`, { note: "Done" }).expect(200);
    expect((await close(later).expect(200)).body.data.status).toBe("CLOSED");
    expect((await later.get("/qc/ncrs?status=UNFINISHED").expect(200)).body.data).toEqual([]);
    expect((await later.patch(`/qc/ncrs/${ncr.id}`, { title: "Other" }).expect(422)).body.code).toBe("NCR_CLOSED");
  });

  it("takes the Job Order from the inspection it was raised on", async () => {
    const s = await start();
    const insp = (await inspect(s, await template(), 40).expect(201)).body.data;
    const ncr = (await raise({ source: "IN_PROCESS", workOrderId: null, processInspectionId: insp.id }).expect(201)).body.data;
    expect(ncr).toMatchObject({ workOrder: { woNo }, processInspection: { inspNo: insp.inspNo } });
  });
});

describe("ink batches", () => {
  const mix = async (extra: object = {}) =>
    (await admin.post("/ink/batches", { name: "Cyan mix", uom: "kg", components: [{ materialId: ink, lotRef: "LOT-C1", qty: 3 }, { materialId: ink, lotRef: "LOT-C2", qty: "1.5" }], clientTxnId: txn(), ...extra }).expect(201)).body.data as { id: string; batchNo: string };
  const move = (id: string, type: string, qty: unknown, extra: object = {}) => admin.post(`/ink/batches/${id}/transactions`, { type, qty, workOrderId: type === "SCRAP" ? null : wo, clientTxnId: txn(), ...extra });

  it("keeps the balance through issue, return and scrap", async () => {
    expect((await admin.post("/ink/batches", { name: "Cyan mix", uom: "pot", components: [{ materialId: ink, qty: 3 }], clientTxnId: txn() }).expect(422)).body.issues[0].path).toBe("uom");
    expect((await admin.post("/ink/batches", { name: "Cyan mix", uom: "KG", location: "Ink shelf", components: [{ materialId: ink, qty: 3 }], clientTxnId: txn() }).expect(422)).body.issues[0].path).toBe("location");
    const b = await mix();
    await move(b.id, "ISSUE", 5).expect(422);
    const once = { clientTxnId: txn() };
    expect((await move(b.id, "ISSUE", 4, once).expect(201)).body.data.balanceQty).toBe("0.5");
    await move(b.id, "ISSUE", 4, once).expect(200);
    expect((await move(b.id, "RETURN", 4.5).expect(422)).body.issues[0].message).toContain("Only 4 KG");
    await move(b.id, "RETURN", 1).expect(201);
    expect((await move(b.id, "SCRAP", 0.5).expect(422)).body.issues[0].path).toBe("remarks");
    expect((await move(b.id, "SCRAP", 0.5, { remarks: "Skinned" }).expect(201)).body.data.balanceQty).toBe("1");
    const view = (await admin.get(`/ink/batches/${b.id}`).expect(200)).body.data;
    expect(view).toMatchObject({ mixedQty: "4.5", balanceQty: "1" });
    expect(view.components[0].sharePct).toBe("66.67");
    const report = (await admin.get(`/reports/ink?from=${dayKey(t.clock.now())}&to=${dayKey(t.clock.now())}`).expect(200)).body.data;
    expect(report.rows).toContainEqual(expect.objectContaining({ batchNo: b.batchNo, woNo, issued: "4", returned: "1", used: "3" }));
  });

  it("refuses ink that is off colour or expired", async () => {
    const b = await mix({ colourStandardId: await colour(2), expiryDate: dayKey(t.clock.now()) });
    const read = (labL: number) => admin.post(`/ink/batches/${b.id}/readings`, { labL, labA: -37, labB: -50 }).expect(201);
    expect((await read(70)).body.data.pass).toBe(false);
    expect((await move(b.id, "ISSUE", 1).expect(422)).body.code).toBe("INK_OFF_COLOUR");
    expect((await read(55)).body.data).toMatchObject({ deltaE: 0, pass: true });
    await move(b.id, "ISSUE", 1).expect(201);
    t.clock.advance(24 * HOUR);
    admin = await t.login("admin");
    expect((await move(b.id, "ISSUE", 1).expect(422)).body.code).toBe("INK_EXPIRED");
    await move(b.id, "RETURN", 1).expect(201);
  });

  it("judges a batch on the target it was mixed to", async () => {
    const std = await colour(2);
    const b = await mix({ colourStandardId: std });
    await admin.post(`/colour-standards/${std}/revisions`, { labL: 70, labA: -20, labB: -30, tolerance: 2, illuminant: "D50", observer: "2", changeNote: "New target", expectedRevision: 1 }).expect(201);
    expect((await admin.post(`/ink/batches/${b.id}/readings`, { labL: 55, labA: -37, labB: -50 }).expect(201)).body.data).toMatchObject({ deltaE: 0, pass: true });
  });
});

describe("print tools", () => {
  it("tells which plates fit the artwork frozen on a Job Order, and clears the check when the artwork changes", async () => {
    const revs = async () => (await admin.get(`/boms/${bomId}/artwork-revisions`).expect(200)).body.data as { id: string; revisionNo: number }[];
    const first = (await revs())[0]!.id;
    const create = (body: object) => admin.post("/print-tools", { description: "Plate", toolType: "PLATE", ...body });
    expect((await create({ code: "PL-1" }).expect(422)).body.issues.map((i: { path: string }) => i.path)).toEqual(["artworkRevisionId", "colourName"]);
    await create({ code: "AX-1", toolType: "ANILOX", lineCount: 800, cellVolume: "3.5" }).expect(201);
    const plate = (await create({ code: "pl-1", artworkRevisionId: first, colourName: "Cyan" }).expect(201)).body.data;
    const state = async () => (await op.get(`/print-tools/for-work-order/${wo}`).expect(200)).body.data.map((x: { code: string; state: string }) => [x.code, x.state]);
    expect(await state()).toEqual([["PL-1", "NOT_VERIFIED"]]);
    await admin.post(`/print-tools/${plate.id}/verify`, { note: "Checked against proof" }).expect(200);
    expect(await state()).toEqual([["PL-1", "READY"]]);
    const file = (await admin.upload("new.png", await png("#0f0")).expect(201)).body.data.file.id;
    await admin.patch(`/boms/${bomId}/artwork`, { fileId: file }).expect(200);
    const second = (await revs()).find((r) => r.id !== first);
    if (!second) throw new Error("no second artwork revision");
    const moved = (await admin.patch(`/print-tools/${plate.id}`, { artworkRevisionId: second.id }).expect(200)).body.data;
    expect(moved.verifiedAt).toBeNull();
    expect(await state()).toEqual([["PL-1", "OTHER_ARTWORK"]]);
  });
});

describe("maintenance", () => {
  it("takes the machine out of production and back, and moves the plan on from the real day", async () => {
    const today = dayKey(t.clock.now());
    const planId = (await admin.post("/maintenance/plans", { machineId: press, title: "Monthly service", intervalDays: 30, checklist: ["Grease bearings", "Check doctor blade"], nextDueDate: addDays(today, -3) }).expect(201)).body.data.id;
    expect((await admin.get("/dashboard/notifications").expect(200)).body.data.some((x: { type: string }) => x.type === "Maintenance due")).toBe(true);
    const order = (await admin.post("/maintenance/orders", { planId }).expect(201)).body.data;
    expect((await admin.post("/maintenance/orders", { planId }).expect(422)).body.code).toBe("PLAN_HAS_ORDER");
    const s = await start();
    expect((await admin.post(`/maintenance/orders/${order.id}/start`, { stopsMachine: true }).expect(422)).body.code).toBe("MACHINE_BUSY");
    await checkOut(s, 0).expect(200);
    await admin.post(`/maintenance/orders/${order.id}/start`, { stopsMachine: true }).expect(200);
    expect((await op.post("/shopfloor/check-in", { machineId: press, workOrderId: wo, clientTxnId: txn() }).expect(422)).body.code).toBe("MACHINE_BLOCKED");
    const finish = (b: object) => admin.post(`/maintenance/orders/${order.id}/finish`, { workDone: "Serviced", checklist: [{ done: true }, { done: true }], ...b });
    expect((await finish({ checklist: [{ done: true }, { done: false }], safetyConfirmed: true }).expect(422)).body.issues[0].path).toBe("checklist.1");
    expect((await finish({}).expect(422)).body.issues[0].path).toBe("safetyConfirmed");
    expect((await finish({ safetyConfirmed: true }).expect(200)).body.data.status).toBe("DONE");
    await start();
    expect((await admin.get("/maintenance/plans").expect(200)).body.data[0]).toMatchObject({ nextDueDate: addDays(today, 30), due: false, openOrder: null });
  });
});

describe("reports and traceability", () => {
  it("counts output, downtime and reliability from the transactions", async () => {
    const reasonCodeId = await reason();
    const s = await start();
    t.clock.advance(HOUR);
    await output(s, 300, 20).expect(201);
    await op.post(`/shopfloor/sessions/${s}/downtime`, { reasonCodeId, clientTxnId: txn() }).expect(201);
    t.clock.advance(HOUR);
    await op.post(`/shopfloor/machines/${press}/breakdowns`, { reason: "MECHANICAL", waste: [], clientTxnId: txn() }).expect(201);
    t.clock.advance(HOUR / 2);
    admin = await t.login("admin"); // idle for too long
    const b = await t.db.machineBreakdown.findFirstOrThrow();
    await admin.post(`/shopfloor/breakdowns/${b.id}/release`, { resolutionNote: "Fixed", safetyConfirmed: true }).expect(200);
    const rows = async (key: string) => (await admin.get(`/reports/${key}`).expect(200)).body.data.rows;
    expect(await rows("production")).toEqual([expect.objectContaining({ process: "Printing", machine: "FX-01", good: "300", reject: "20", rejectPct: 6.3, uom: "PCS" })]);
    // The customer's reference is its own column, never shown as the customer's name.
    expect(await rows("job-orders")).toEqual([expect.objectContaining({ woNo, finished: "300", achievedPct: 30, onTime: "No date", customer: null, customerRef: "ACME" })]);
    expect(await rows("downtime")).toEqual([expect.objectContaining({ kind: "Stop", minutes: 60, times: 1 }), expect.objectContaining({ kind: "Breakdown", reason: "Mechanical", minutes: 30 })]);
    expect(await rows("machines")).toEqual([expect.objectContaining({ checkedIn: 2, stopped: 1, running: 1, breakdowns: 1, mtbf: 1, mttr: 0.5 })]);
    expect(await rows("waste")).toEqual([expect.objectContaining({ type: "Setup", qty: "20", sharePct: 100, cumulativePct: 100 })]);
    for (const { key } of (await admin.get("/reports").expect(200)).body.data) await admin.get(`/reports/${key}`).expect(200);
    const csv = (await admin.get("/reports/production/csv").expect(200)).body.data;
    expect(csv.csv.split("\r\n")).toHaveLength(2);
    await (await t.login("qc1")).get("/reports/production").expect(403);
    await admin.get("/reports/production?from=2026-12-01&to=2026-11-01").expect(422);
  });

  it("finds the Job Orders of a material lot and an ink lot, and what went into a Job Order", async () => {
    const son = await t.db.bomSonCode.findFirstOrThrow();
    const mrs = await t.db.materialRequisition.create({ data: { mrsNo: "MRS-T", workOrderId: wo, createdById: "x", updatedById: "x", lines: { create: { lineNo: 1, sonCodeId: son.id, materialId: stock, materialCode: "PP330", materialDescription: "PP white", uom: "M2", requestedQty: 100 } } }, include: { lines: true } });
    await t.db.materialTransaction.create({ data: { txnNo: "ISS-T", type: "ISSUE", mrsId: mrs.id, mrsLineId: mrs.lines[0]!.id, workOrderId: wo, materialId: stock, qty: 80, uom: "M2", lotRef: "ROLL-77", createdById: "x", createdAt: t.clock.now() } });
    const batch = (await admin.post("/ink/batches", { name: "Cyan mix", uom: "KG", components: [{ materialId: ink, lotRef: "LOT-C1", qty: 3 }], clientTxnId: txn() }).expect(201)).body.data;
    await admin.post(`/ink/batches/${batch.id}/transactions`, { type: "ISSUE", qty: 2, workOrderId: wo, clientTxnId: txn() }).expect(201);
    const trace = async (code: string) => (await admin.get(`/reports/trace?code=${code}`).expect(200)).body.data;
    for (const code of ["ROLL-77", "LOT-C1", batch.batchNo, woNo]) expect((await trace(code)).jobs.map((j: { woNo: string }) => j.woNo)).toEqual([woNo]);
    const [job] = (await trace(woNo)).jobs;
    expect(job.materials).toEqual([expect.objectContaining({ code: "PP330", lotRef: "ROLL-77", issued: "80" })]);
    expect(job.inks).toEqual([expect.objectContaining({ batchNo: batch.batchNo, used: "2" })]);
    expect(await trace("NOPE")).toMatchObject({ found: [], jobs: [] });
  });
});
