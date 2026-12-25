import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Reject limits per process: warning, then a hold that only a supervisor lifts. Output is never refused. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let n = 0;
const txn = () => `reject-txn-${Date.now()}-${++n}`;

interface World {
  admin: Api;
  op: Api;
  sup: Api;
  print: string;
  slit: string;
  press: string;
  slitter: string;
  wo: string;
  steps: string[];
}
let w: World;

beforeEach(async () => {
  await t.createAdmin();
  const admin = await t.login("admin");
  const opUser = await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
  await t.createUser("sup1", ["PRODUCTION_SUPERVISOR"]);
  const process = async (code: string, sequence: number) => (await admin.post("/planning/processes", { code, name: code, sequence }).expect(201)).body.data.id as string;
  const print = await process("PRINT", 10);
  const slit = await process("SLIT", 20);
  const machine = async (code: string, processId: string) => {
    const cat = (await admin.post("/planning/machine-categories", { code: `C-${code}`, name: code, processIds: [processId] }).expect(201)).body.data.id;
    await admin.put(`/planning/machine-categories/${cat}/operators`, { userIds: [opUser.id] }).expect(200);
    return (await admin.post("/planning/machines", { code, name: code, categoryId: cat }).expect(201)).body.data.id as string;
  };
  const press = await machine("FX-01", print);
  const slitter = await machine("SL-01", slit);
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const stock = (await admin.post("/materials", { code: "PP330", description: "PP", uom: "M2" }).expect(201)).body.data.id;
  const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: "Label" }).expect(201)).body.data.id;
  await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: stock }] }).expect(201);
  const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 1000, uom: "PCS" }).expect(201)).body.data.id;
  await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
  const wo = (await admin.post("/planning/work-orders", { pjoId: pjo, quantity: 1000, processIds: [print, slit] }).expect(201)).body.data.id as string;
  await admin.post(`/planning/work-orders/${wo}/release`).expect(200);
  const steps = (await t.db.workOrderProcess.findMany({ where: { workOrderId: wo }, orderBy: { seq: "asc" } })).map((s) => s.id);
  w = { admin, op: await t.login("op1"), sup: await t.login("sup1"), print, slit, press, slitter, wo, steps };
});

const limits = (rejectWarnPct: unknown, rejectApprovalPct: unknown, id = w.print) => w.admin.patch(`/planning/processes/${id}`, { rejectWarnPct, rejectApprovalPct });
const checkIn = (machineId = w.press) => w.op.post("/shopfloor/check-in", { machineId, workOrderId: w.wo, clientTxnId: txn() });
const start = async (machineId = w.press) => (await checkIn(machineId).expect(201)).body.data.sessionId as string;
const waste = (qty: number) => (qty ? [{ type: "SETUP", qty, unit: "PCS" }] : []);
const output = async (s: string, goodQty: number, reject: number) => (await w.op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty, waste: waste(reject), clientTxnId: txn() }).expect(201)).body.data.rejectLimit;
const checkOut = async (s: string, totalGood: number, reject = 0, type = "COMPLETED") =>
  (await w.op.post(`/shopfloor/sessions/${s}/check-out`, { type, totalGood, waste: waste(reject), remarks: "Note", clientTxnId: txn() }).expect(200)).body.data.rejectLimit;
const approve = (maxPct: unknown, { api = w.sup, step = 0, reason = "New colour, longer set-up", clientTxnId = txn() } = {}) => api.post(`/shopfloor/work-order-processes/${w.steps[step]}/reject-approvals`, { maxPct, reason, clientTxnId });
const view = async () => (await w.admin.get(`/planning/work-orders/${w.wo}`).expect(200)).body.data.processes;

describe("reject limits", () => {
  it("ships without limits, and then nothing warns or stops", async () => {
    const s = await start();
    expect(await output(s, 100, 400)).toMatchObject({ level: "NONE", warnPct: null, approvalPct: null });
    await checkOut(s, 1000);
    await start(w.slitter);
  });

  it("validates the limits on the process, saves them, clears them and audits the change", async () => {
    expect((await limits(5, 5).expect(422)).body.issues[0].path).toBe("rejectWarnPct");
    for (const bad of [-1, 101, "2.555", "", "x"]) expect((await limits(null, bad).expect(422)).body.issues[0].path).toBe("rejectApprovalPct");
    expect((await limits("2.50", 5).expect(200)).body.data).toMatchObject({ rejectWarnPct: "2.5", rejectApprovalPct: "5" });
    // Only one side is sent: it is checked against the saved other side.
    await w.admin.patch(`/planning/processes/${w.print}`, { rejectWarnPct: 6 }).expect(422);
    const log = await t.db.auditLog.findFirstOrThrow({ where: { action: "PROCESS_UPDATED" } });
    expect(log.next).toEqual({ rejectWarnPct: "2.5", rejectApprovalPct: "5" });
    // Saving the same figures is no change; other fields keep the limits.
    await limits("2.5", "5.00").expect(200);
    await w.admin.patch(`/planning/processes/${w.print}`, { name: "Printing" }).expect(200);
    expect(await t.db.auditLog.count({ where: { action: "PROCESS_UPDATED" } })).toBe(2);
    const row = (await w.admin.get("/planning/processes").expect(200)).body.data.find((p: { id: string }) => p.id === w.print);
    expect(row).toMatchObject({ name: "Printing", sequence: 10, rejectWarnPct: "2.5", rejectApprovalPct: "5" });
    expect((await limits(null, null).expect(200)).body.data).toMatchObject({ rejectWarnPct: null, rejectApprovalPct: null });
  });

  it("measures against the target while running, so set-up waste is no false alarm, and against the output once completed", async () => {
    await limits(2, 5).expect(200);
    const s = await start();
    expect(await output(s, 0, 20)).toMatchObject({ level: "OK", pct: "2" });
    expect(await output(s, 0, 1)).toMatchObject({ level: "WARN", pct: "2.1" });
    expect(await output(s, 100, 29)).toMatchObject({ level: "WARN", pct: "5" });
    // Completed short: 50 reject of 150 made.
    expect(await checkOut(s, 100)).toMatchObject({ level: "HOLD", pct: "33.34" });
  });

  it("records output above the limit but holds the step and the next one until approved", async () => {
    await limits(2, 5).expect(200);
    const s = await start();
    expect(await output(s, 500, 80)).toMatchObject({ level: "HOLD", pct: "8" });
    expect(await output(s, 100, 0)).toMatchObject({ level: "HOLD" });
    await checkOut(s, 600, 0, "PARTIAL");
    const refused = await checkIn().expect(422);
    expect(refused.body).toMatchObject({ code: "REJECT_APPROVAL" });
    expect(refused.body.title).toContain("8%, above the 5% limit");
    const scan = (await w.op.get(`/shopfloor/work-orders/by-number/${(await t.db.workOrder.findUniqueOrThrow({ where: { id: w.wo } })).woNo}?machineId=${w.press}`).expect(200)).body.data;
    expect(scan.eligibility).toMatchObject({ canStart: false, blockers: [{ code: "REJECT_APPROVAL" }] });

    expect((await approve(10).expect(201)).body.data).toMatchObject({ approvedPct: "10", rejectPct: "8" });
    const s2 = await start();
    expect(await output(s2, 400, 0)).toMatchObject({ level: "APPROVED" });
    // Completed: 110 reject of 1,110 made = 9.91%, inside the approval.
    expect(await checkOut(s2, 400, 30)).toMatchObject({ level: "APPROVED", pct: "9.91" });
    await start(w.slitter);
  });

  it("holds the next process and the completion again when reject passes the approved percentage", async () => {
    await limits(null, 5).expect(200);
    const s = await start();
    await output(s, 500, 60);
    await approve(6).expect(201);
    expect(await checkOut(s, 1000, 60)).toMatchObject({ level: "HOLD", pct: "10.72", approvedPct: "6" });
    const refused = await checkIn(w.slitter).expect(422);
    expect(refused.body.title).toContain("above the approved 6%");
    await approve(11).expect(201);
    const s2 = await start(w.slitter);
    await limits(null, 1, w.slit).expect(200);
    expect(await checkOut(s2, 980, 20)).toMatchObject({ level: "HOLD", pct: "2" });
    const note = { note: "Short" };
    expect((await w.admin.post(`/planning/work-orders/${w.wo}/complete`, note).expect(422)).body.code).toBe("REJECT_APPROVAL");
    await approve(2, { step: 1 }).expect(201);
    await w.admin.post(`/planning/work-orders/${w.wo}/complete`, note).expect(200);
  });

  it("approves only with the permission, a reason, enough percentage and a step that is held; each approval is kept", async () => {
    await limits(null, 5).expect(200);
    await approve(10).expect(422).expect((r) => expect(r.body.code).toBe("APPROVAL_NOT_NEEDED"));
    const s = await start();
    await output(s, 500, 80);
    await approve(10, { api: w.op }).expect(403);
    expect((await approve(10, { reason: " " }).expect(422)).body.issues[0].path).toBe("reason");
    expect((await approve(7.9).expect(422)).body.issues[0]).toMatchObject({ path: "maxPct", message: "Reject is already 8%. Enter at least that." });
    const clientTxnId = txn();
    await approve(8, { clientTxnId }).expect(201);
    expect((await approve(8, { clientTxnId }).expect(200)).body.data.replayed).toBe(true);
    expect(await t.db.rejectApproval.count()).toBe(1);
    expect((await approve(9).expect(422)).body.code).toBe("APPROVAL_NOT_NEEDED");

    const journey = (await w.admin.get(`/planning/work-orders/${w.wo}/journey`).expect(200)).body.data;
    expect(journey.rejectApprovals).toMatchObject([{ woProcessId: w.steps[0], goodQty: "500", rejectQty: "80", pct: "8", limitPct: "5", maxPct: "8", reason: "New colour, longer set-up" }]);
    expect(journey.rejectApprovals[0].by).toBeTruthy();
    expect(await t.db.auditLog.findFirstOrThrow({ where: { action: "REJECT_APPROVED" } })).toMatchObject({ remarks: "New colour, longer set-up", next: { approvedRejectPct: "8", limitPct: "5" } });
    await expect(t.db.rejectApproval.updateMany({ data: { maxPct: 50 } })).rejects.toThrow(/append-only/);
    await expect(t.db.rejectApproval.deleteMany()).rejects.toThrow(/append-only/);
  });

  it("lifts the hold when a correction brings the reject back under the limit", async () => {
    await limits(null, 5).expect(200);
    const s = await start();
    await output(s, 500, 300);
    const id = (await t.db.productionOutput.findFirstOrThrow()).id;
    expect((await view())[0].rejectLimit).toMatchObject({ level: "HOLD", pct: "30" });
    await w.sup.post(`/shopfloor/outputs/${id}/corrections`, { goodQty: 500, waste: waste(30), reason: "Typed 300 for 30", clientTxnId: txn() }).expect(201);
    expect((await view())[0].rejectLimit).toMatchObject({ level: "OK", pct: "3" });
    await checkOut(s, 1000);
    await start(w.slitter);
  });

  it("shows warnings and holds on the dashboard, and a held job is not waiting or ready to complete", async () => {
    await limits(2, 5).expect(200);
    const dash = async () => (await w.admin.get("/dashboard").expect(200)).body.data;
    const rejects = (d: { alerts: { key: string }[] }) => d.alerts.filter((a) => a.key.startsWith("reject-"));
    const s = await start();
    await output(s, 500, 30);
    expect(rejects(await dash())).toMatchObject([{ severity: "medium", type: "Reject warning" }]);
    await checkOut(s, 1000, 60);
    const held = await dash();
    expect(rejects(held)).toMatchObject([{ severity: "high", type: "Reject above the limit", role: "Production Supervisor", path: `/planning/job-order/${w.wo}` }]);
    expect(held.wip.waiting).toBe(0);
    await approve(9).expect(201);
    const after = await dash();
    expect(rejects(after)).toEqual([]);
    expect(after.wip.waiting).toBe(1);
  });
});
