import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, dayKey } from "../src/lib/day";
import { diffSpec } from "../src/modules/bom/card-compare";
import { withCardTargets } from "../src/modules/qc/checks";
import { unionSpans } from "../src/modules/reports/reports.service";
import { setupDb } from "./db-helpers";

/** Customer approval and card colours, set-up sheets, shift handover, rolls, tool life, hours-based maintenance, OEE and ink formulas. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let n = 0;
const txn = () => `print-txn-${Date.now()}-${++n}`;
const HOUR = 3_600_000;
const SPEC = { labelWidthMm: 80, labelHeightMm: 120, customerCode: "C1", endUser: "Retail", across: 3, coreMm: 76, labelsPerRoll: 1000, winding: "3" };

let admin: Api, op: Api;
let print: string, slit: string, press: string, slitter: string, wo: string, bomId: string, ink: string, medium: string, productId: string;

const colour = async (code: string) => (await admin.post("/colour-standards", { code, name: code, labL: 55, labA: -37, labB: -50, tolerance: 2, illuminant: "D50", observer: "2" }).expect(201)).body.data.id as string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  const opUser = await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
  op = await t.login("op1");
  const make = async (code: string, name: string, machine: string) => {
    const process = (await admin.post("/planning/processes", { code, name }).expect(201)).body.data.id;
    const cat = (await admin.post("/planning/machine-categories", { code, name, processIds: [process] }).expect(201)).body.data.id;
    await admin.put(`/planning/machine-categories/${cat}/operators`, { userIds: [opUser.id] }).expect(200);
    return [process, (await admin.post("/planning/machines", { code: machine, name: machine, categoryId: cat }).expect(201)).body.data.id] as [string, string];
  };
  [print, press] = await make("PRINT", "Printing", "FX-01");
  [slit, slitter] = await make("SLIT", "Slitting", "SL-01");
  const stock = (await admin.post("/materials", { code: "PP330", description: "PP white", uom: "M2" }).expect(201)).body.data.id;
  ink = (await admin.post("/materials", { code: "INK-C", description: "Cyan base", uom: "KG" }).expect(201)).body.data.id;
  medium = (await admin.post("/materials", { code: "INK-M", description: "Medium", uom: "KG" }).expect(201)).body.data.id;
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: "Label" }).expect(201)).body.data.id;
  await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: stock, quantity: 10 }] }).expect(201);
  productId = (await admin.post("/materials", { description: "Juice label", uom: "PCS", partType: "FINISHED_GOOD", bomId }).expect(201)).body.data.product.id;
});

const draft = async (spec: object = {}) => {
  const id = (await admin.post(`/products/${productId}/cards`).expect(201)).body.data.id as string;
  await admin.patch(`/products/${productId}/cards/${id}`, { spec: { ...SPEC, ...spec } }).expect(200);
  return id;
};
const release = (id: string) => admin.post(`/products/${productId}/cards/${id}/release`);
const product = async () => (await admin.get(`/products/${productId}`).expect(200)).body.data;
const job = async (processIds = [print, slit]) => {
  if (!(await product()).released) await release(await draft()).expect(200);
  const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 1000, uom: "PCS", customerRef: "ACME" }).expect(201)).body.data.id;
  await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
  wo = (await admin.post("/planning/work-orders", { pjoId: pjo, quantity: 1000, processIds }).expect(201)).body.data.id;
  await admin.post(`/planning/work-orders/${wo}/release`).expect(200);
};
const start = async (machineId = press) => (await op.post("/shopfloor/check-in", { machineId, workOrderId: wo, clientTxnId: txn() }).expect(201)).body.data.sessionId as string;
const output = (s: string, goodQty: number, reject = 0) => op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty, waste: reject ? [{ type: "SETUP", qty: reject, unit: "PCS" }] : [], clientTxnId: txn() }).expect(201);
const checkOut = (s: string, totalGood: number, type = "PARTIAL") => op.post(`/shopfloor/sessions/${s}/check-out`, { type, totalGood, waste: [], remarks: "Note", clientTxnId: txn() }).expect(200);

describe("colours on the Master Card", () => {
  it("follow the standard while a draft and freeze its revision at release", async () => {
    const cyan = await colour("CY");
    const revise = (labL: number) => admin.post(`/colour-standards/${cyan}/revisions`, { labL, labA: -37, labB: -50, tolerance: 2, illuminant: "D50", observer: "2", changeNote: "New drawdown", expectedRevision: labL === 56 ? 1 : 2 }).expect(201);
    const card = await draft({ colourSpec: [{ name: "Cyan", standardId: cyan, anilox: "400 lpi" }, { name: "Varnish" }] });
    await revise(56);
    expect((await product()).draft.colours).toEqual([expect.objectContaining({ name: "Cyan", anilox: "400 lpi", standard: expect.objectContaining({ code: "CY", revisionNo: 2, current: true }) }), expect.objectContaining({ name: "Varnish", standard: null })]);
    await release(card).expect(200);
    await revise(57);
    expect((await product()).released.colours[0].standard).toMatchObject({ revisionNo: 2, current: false });
    // The card format has no colour list: a new draft starts without one, the released card keeps its own.
    await admin.post(`/products/${productId}/cards`).expect(201);
    const after = await product();
    expect(after.draft.colours).toEqual([]);
    expect(after.released.colours).toHaveLength(2);
  });

  it("refuse an unknown or retired standard", async () => {
    const cyan = await colour("CY");
    const id = await draft({ colourSpec: [{ name: "Cyan", standardId: cyan }] });
    await admin.put(`/colour-standards/${cyan}/status`, { status: "INACTIVE", reason: "Replaced" }).expect(200);
    expect((await release(id).expect(422)).body.problems.join()).toContain("CY is not in use");
    expect((await admin.patch(`/products/${productId}/cards/${id}`, { spec: { ...SPEC, colourSpec: [{ name: "Cyan", standardId: cyan }] } }).expect(422)).body.issues[0].path).toBe("spec.colourSpec.0.standardId");
  });
});

describe("customer approval", () => {
  const send = (body: object) => admin.post("/approvals", { productId, customerName: "ACME", ...body });
  const decide = (id: string, body: object = {}) => admin.post(`/approvals/${id}/decision`, { decision: "APPROVED", decidedBy: "Aina", decidedOn: dayKey(t.clock.now()), ...body });

  it("shows the gaps and blocks the release only when the label needs it", async () => {
    const cyan = await colour("CY");
    const id = await draft({ colourSpec: [{ name: "Cyan", standardId: cyan }] });
    let d = (await product()).draft;
    expect(d.approvalGaps).toHaveLength(2);
    expect(d.releaseProblems).toEqual([]);
    await admin.put(`/products/${productId}/require-approval`, { requireApproval: true }).expect(200);
    await op.put(`/products/${productId}/require-approval`, { requireApproval: false }).expect(403);
    expect((await release(id).expect(422)).body.problems).toHaveLength(2);

    const art = (await admin.get(`/products/${productId}/artwork-revisions`).expect(200)).body.data.revisions[0].id;
    const proof = (await send({ kind: "PHYSICAL_PROOF", artworkRevisionId: art }).expect(201)).body.data;
    expect((await send({ kind: "PHYSICAL_PROOF", artworkRevisionId: art }).expect(422)).body.code).toBe("ALREADY_SENT");
    const shade = (await send({ kind: "COLOUR", colourStandardId: cyan }).expect(201)).body.data;
    expect((await admin.get("/dashboard/notifications").expect(200)).body.data.find((x: { type: string }) => x.type === "Customer approval").record).toBe("2 approvals");
    expect((await decide(proof.id, { decision: "REJECTED" }).expect(422)).body.issues[0].path).toBe("note");
    expect((await decide(proof.id, { decidedOn: addDays(dayKey(t.clock.now()), 1) }).expect(422)).body.issues[0].path).toBe("decidedOn");
    await decide(proof.id).expect(200);
    expect((await decide(proof.id).expect(422)).body.code).toBe("APPROVAL_DECIDED");
    await decide(shade.id, { decision: "REJECTED", note: "Too dark" }).expect(200);
    d = (await product()).draft;
    expect(d.releaseProblems).toEqual([expect.stringContaining("rejected by the customer")]);
    // A new answer replaces the old one, also when both are typed in at the same moment later.
    t.clock.advance(1000);
    await decide((await send({ kind: "COLOUR", colourStandardId: cyan }).expect(201)).body.data.id).expect(200);
    await release(id).expect(200);
  });

  it("belongs to one revision: a new colour revision needs a new approval", async () => {
    const cyan = await colour("CY");
    await decide((await send({ kind: "COLOUR", colourStandardId: cyan }).expect(201)).body.data.id).expect(200);
    await draft({ colourSpec: [{ name: "Cyan", standardId: cyan }] });
    expect((await product()).draft.colours[0].approval.state).toBe("APPROVED");
    await admin.post(`/colour-standards/${cyan}/revisions`, { labL: 60, labA: -37, labB: -50, tolerance: 2, illuminant: "D50", observer: "2", changeNote: "Lighter", expectedRevision: 1 }).expect(201);
    expect((await product()).draft.colours[0].approval.state).toBe("NONE");
    await op.post("/approvals", { productId, kind: "COLOUR", colourStandardId: cyan, customerName: "ACME" }).expect(403);
  });
});

describe("set-up sheet", () => {
  it("records settings on a running job and shows those of the last good set-up", async () => {
    const items = [{ label: "Web tension", kind: "MEASURE", unit: "N", required: true }, { label: "Impression", kind: "MEASURE", min: 1, max: 2, required: true }, { label: "Plates clean", kind: "PASS_FAIL", required: false }];
    // An inspection must judge a measurement; a set-up sheet may just record it.
    await admin.post("/qc/inspection-templates", { code: "IP", name: "X", type: "IPQC", items }).expect(422);
    const tpl = (await admin.post("/qc/inspection-templates", { code: "SU", name: "Press set-up", type: "SETUP", items }).expect(201)).body.data.id;
    await job([print]);
    let s = await start();
    expect((await op.post(`/shopfloor/sessions/${s}/setup`, { results: [], clientTxnId: txn() }).expect(422)).body.code).toBe("NO_SETUP_SHEET");
    await admin.patch(`/planning/processes/${print}`, { setupTemplateId: tpl }).expect(200);
    const dash = async () => (await op.get(`/shopfloor/machines/${press}/dashboard`).expect(200)).body.data.current.setup;
    expect(await dash()).toEqual({ template: "Press set-up", recorded: false });
    expect((await op.post(`/shopfloor/sessions/${s}/setup`, { results: [{ index: 1, value: 1.5 }], clientTxnId: txn() }).expect(422)).body.issues[0].path).toBe("results.0");
    const save = (tension: number, impression: number) => op.post(`/shopfloor/sessions/${s}/setup`, { results: [{ index: 0, value: tension }, { index: 1, value: impression }], clientTxnId: txn() }).expect(201);
    expect((await save(80, 3)).body.data.ok).toBe(false);
    expect((await save(80, 1.5)).body.data.ok).toBe(true);
    expect((await dash()).recorded).toBe(true);
    await output(s, 10); // never blocks output
    await checkOut(s, 10);
    s = await start();
    const state = (await op.get(`/shopfloor/sessions/${s}/setup`).expect(200)).body.data;
    expect(state.last).toBeNull();
    expect(state.before.checks.map((c: { value: number | null }) => c.value)).toEqual([80, 1.5, null]);
    expect((await admin.get(`/shopfloor/work-orders/${wo}/setups`).expect(200)).body.data).toHaveLength(2);
    await expect(t.db.setupRecord.deleteMany({})).rejects.toThrow();
  });

  it("only takes a set-up sheet as the template of a process", async () => {
    const tpl = (await admin.post("/qc/inspection-templates", { code: "IP", name: "X", type: "IPQC", items: [{ label: "A", kind: "PASS_FAIL", required: true }] }).expect(201)).body.data.id;
    expect((await admin.patch(`/planning/processes/${print}`, { setupTemplateId: tpl }).expect(422)).body.issues[0].path).toBe("setupTemplateId");
  });
});

describe("shift handover", () => {
  it("keeps the floor as it was and is received by somebody else, once", async () => {
    await job([print]);
    await start();
    const shiftId = (await admin.post("/planning/shifts", { code: "D", name: "Day", startTime: "08:00", endTime: "20:00", weekdays: [1, 2, 3, 4, 5, 6, 7], breaks: [] }).expect(201)).body.data.id;
    await t.createUser("sup", ["PRODUCTION_SUPERVISOR"]);
    const sup = await t.login("sup");
    const id = (await admin.post("/shopfloor/handovers", { day: dayKey(t.clock.now()), shiftId, notes: "Watch the tension" }).expect(201)).body.data.id;
    expect((await sup.get("/dashboard/notifications").expect(200)).body.data.some((x: { type: string }) => x.type === "Shift handover")).toBe(true);
    const [row] = (await sup.get("/shopfloor/handovers?open=1").expect(200)).body.data;
    expect(row).toMatchObject({ notes: "Watch the tension", mine: false, floor: { running: [{ machine: "FX-01", process: "Printing" }], down: [] } });
    expect((await admin.post(`/shopfloor/handovers/${id}/receive`, {}).expect(422)).body.code).toBe("OWN_HANDOVER");
    await sup.post(`/shopfloor/handovers/${id}/receive`, { note: "Ok" }).expect(200);
    expect((await sup.post(`/shopfloor/handovers/${id}/receive`, {}).expect(422)).body.code).toBe("HANDOVER_RECEIVED");
    expect((await sup.get("/shopfloor/handovers?open=1").expect(200)).body.data).toHaveLength(0);
    // Operators read it on the handheld (2026-12-17) but do not receive it.
    expect((await op.get("/shopfloor/handovers").expect(200)).body.data[0].receivedBy).toBeTruthy();
    await op.post(`/shopfloor/handovers/${id}/receive`, {}).expect(403);
  });

  it("links its records, sums the shift by machine and unit, and names the next shift", async () => {
    await job([print]);
    const s = await start();
    await output(s, 100, 5);
    const hh = new Date(t.clock.now()).getHours();
    const at = (h: number) => `${String((h + 24) % 24).padStart(2, "0")}:00`;
    const shift = (code: string, from: number, to: number) =>
      admin.post("/planning/shifts", { code, name: code, startTime: at(from), endTime: at(to), weekdays: [1, 2, 3, 4, 5, 6, 7], breaks: [] }).expect(201).then((r) => r.body.data.id as string);
    const now = await shift("NOW", hh - 2, hh + 2);
    const later = await shift("LATER", hh + 2, hh + 6);
    const today = dayKey(t.clock.now());
    const floor = (await admin.get("/shopfloor/handovers/floor").expect(200)).body.data;
    expect(floor).toMatchObject({ day: today, shiftId: now, suggested: { shiftId: now } });
    const snap = floor.snapshot;
    expect(snap.v).toBe(2);
    expect(snap.running[0]).toMatchObject({ machine: "FX-01", workOrderId: wo, stop: null });
    expect(snap.shift.output).toEqual([{ machineId: press, machine: "FX-01", uom: "PCS", good: "100", reject: "5" }]);
    expect(snap.next).toMatchObject({ shiftId: later, day: today, planned: false, jobs: [] });
    // A shift that has not started yet can't hand over.
    expect((await admin.post("/shopfloor/handovers", { day: today, shiftId: later, notes: "x" }).expect(422)).body.issues[0].path).toBe("shiftId");
    const id = (await admin.post("/shopfloor/handovers", { day: today, shiftId: now, notes: "Roll change at 50%" }).expect(201)).body.data.id;
    const [row] = (await admin.get("/shopfloor/handovers").expect(200)).body.data;
    expect(row.id).toBe(id);
    expect(row.floor.shift.output[0].good).toBe("100");
  });
});

describe("rolls", () => {
  const register = (body: object) => admin.post("/rolls", { clientTxnId: txn(), ...body });
  it("name recorded output only, and follow it through split and join", async () => {
    await job();
    const s = await start();
    await output(s, 500);
    const step = (await admin.get(`/rolls/job/${wo}`).expect(200)).body.data.steps[0];
    expect(step).toMatchObject({ process: "Printing", good: "500", unassigned: "500" });
    expect((await register({ woProcessId: step.id, qty: 300, count: 2 }).expect(422)).body.issues[0].path).toBe("qty");
    const wip = (await admin.post("/master-data/warehouses", { code: "WIP", name: "WIP area", kind: "WIP" }).expect(201)).body.data.id;
    for (const code of ["A1", "QC-RACK"]) await admin.post(`/master-data/warehouses/${wip}/locations`, { code }).expect(201);
    expect((await register({ woProcessId: step.id, qty: 200, count: 2, location: "A1" }).expect(422)).body.issues[0].path).toBe("location");
    const body = { woProcessId: step.id, qty: 200, count: 2, location: "WIP/A1", clientTxnId: txn() };
    const [a, b] = (await admin.post("/rolls", body).expect(201)).body.data.rolls;
    expect((await admin.post("/rolls", body).expect(200)).body.data.rolls).toEqual([a, b]);

    const split = (parts: object[], extra: object = {}) => admin.post(`/rolls/${a.id}/split`, { parts, clientTxnId: txn(), ...extra });
    expect((await split([{ qty: 150 }, { qty: 100 }]).expect(422)).body.issues[0].path).toBe("parts");
    expect((await split([{ qty: 100 }, { qty: 90 }]).expect(422)).body.issues[0].path).toBe("note");
    const [c, d] = (await split([{ qty: 100 }, { qty: 90 }], { note: "10 damaged" }).expect(201)).body.data.rolls;
    expect((await split([{ qty: 100 }, { qty: 100 }]).expect(422)).body.code).toBe("ROLL_NOT_OPEN");
    // Split rolls don't use up output a second time.
    expect((await admin.get(`/rolls/job/${wo}`).expect(200)).body.data.steps[0].unassigned).toBe("100");

    const act = (id: string, action: string, extra: object = {}) => admin.post(`/rolls/${id}/action`, { action, ...extra });
    expect((await act(d.id, "HOLD").expect(422)).body.issues[0].path).toBe("note");
    await act(d.id, "HOLD", { note: "Scratches" }).expect(200);
    expect((await admin.post("/rolls/merge", { rollIds: [c.id, d.id], clientTxnId: txn() }).expect(422)).body.code).toBe("ROLL_NOT_OPEN");
    expect((await act(d.id, "MOVE", { location: "QC rack" }).expect(422)).body.issues[0].path).toBe("location");
    await act(d.id, "MOVE", { location: "WIP/QC-RACK" }).expect(200);
    await act(d.id, "RELEASE").expect(200);
    const m = (await admin.post("/rolls/merge", { rollIds: [c.id, d.id], clientTxnId: txn() }).expect(201)).body.data.rolls[0];
    const detail = (await admin.get(`/rolls/${m.id}`).expect(200)).body.data;
    expect(detail).toMatchObject({ qty: "190", status: "OPEN" });
    expect(detail.parents.map((p: { rollNo: string }) => p.rollNo).sort()).toEqual([c.rollNo, d.rollNo].sort());
    await act(m.id, "USE").expect(200);
    const trace = (await admin.get(`/reports/trace?code=${b.rollNo}`).expect(200)).body.data;
    expect(trace.found).toEqual(["Roll"]);
    expect(trace.jobs[0].rolls).toHaveLength(5);
    expect((await t.db.workOrderProcess.findUniqueOrThrow({ where: { id: step.id } })).goodQty.toString()).toBe("500");
    await expect(t.db.rollEvent.deleteMany({})).rejects.toThrow();
  });
});

describe("print tool life", () => {
  it("adds impressions up, corrects with a note and warns at the limit", async () => {
    const id = (await admin.post("/print-tools", { code: "ANX-1", toolType: "ANILOX", description: "400 lpi", maxImpressions: 1000 }).expect(201)).body.data.id;
    const use = (impressions: number, extra: object = {}) => op.post(`/print-tools/${id}/usages`, { impressions, clientTxnId: txn(), ...extra });
    await use(1200).expect(201);
    const due = async () => (await admin.get("/dashboard/notifications").expect(200)).body.data.some((x: { type: string }) => x.type === "Print tool at its limit");
    expect(await due()).toBe(true);
    expect((await use(-300).expect(422)).body.issues[0].path).toBe("note");
    expect((await use(-1300, { note: "x" }).expect(422)).body.issues[0].path).toBe("impressions");
    await use(-300, { note: "Counted twice" }).expect(201);
    expect((await admin.get("/print-tools").expect(200)).body.data[0]).toMatchObject({ usedImpressions: 900, lifePct: 90 });
    expect(await due()).toBe(false);
    expect((await admin.get(`/print-tools/${id}/usages`).expect(200)).body.data).toHaveLength(2);
  });
});

describe("maintenance by running hours", () => {
  it("is due after the hours the machine really ran, and starts again when finished", async () => {
    await job([print]);
    const planId = (await admin.post("/maintenance/plans", { machineId: press, title: "Oil", intervalDays: 365, intervalHours: 2, checklist: ["Oil"], nextDueDate: addDays(dayKey(t.clock.now()), 300) }).expect(201)).body.data.id;
    const plan = async () => (await admin.get("/maintenance/plans").expect(200)).body.data[0];
    t.clock.advance(3 * HOUR); // standing still does not count
    admin = await t.login("admin");
    op = await t.login("op1");
    expect(await plan()).toMatchObject({ runHours: 0, due: false });
    const s = await start();
    t.clock.advance(HOUR);
    await output(s, 10);
    t.clock.advance(HOUR * 1.2);
    admin = await t.login("admin");
    op = await t.login("op1");
    await checkOut(s, 10);
    expect(await plan()).toMatchObject({ runHours: 2.2, due: true });
    expect((await admin.get("/dashboard/notifications").expect(200)).body.data.some((x: { type: string }) => x.type === "Maintenance due")).toBe(true);
    const order = (await admin.post("/maintenance/orders", { planId }).expect(201)).body.data;
    expect(order.dueDate).toBe(dayKey(t.clock.now()));
    await admin.post(`/maintenance/orders/${order.id}/start`, { stopsMachine: false }).expect(200);
    await admin.post(`/maintenance/orders/${order.id}/finish`, { workDone: "Done", checklist: [{ done: true }] }).expect(200);
    expect(await plan()).toMatchObject({ runHours: 0, due: false });
  });
});

describe("OEE", () => {
  const row = async () => (await admin.get("/reports/oee").expect(200)).body.data.rows.find((x: { machine: string }) => x.machine === "FX-01");
  it("multiplies availability, performance and quality, and stays empty without a machine speed", async () => {
    await job([print]);
    const s = await start();
    t.clock.advance(HOUR);
    await output(s, 300, 100);
    expect(await row()).toMatchObject({ running: 1, performance: null, oee: null, missing: "machine speed" });
    await admin.put(`/planning/machines/${press}/rates`, { rates: [{ processId: print, rate: "800", rateUom: "PCS", ratePer: "HOUR", setupMinutes: 0, efficiencyPct: 50 }] }).expect(200);
    const r = await row();
    expect(r).toMatchObject({ ideal: 0.5, performance: 50, quality: 75, missing: null });
    // 300 good at 800 an hour = 0.375 h of the planned time
    expect(r.oee).toBeCloseTo((0.375 / r.planned) * 100, 1);
    expect(r.check).toBeNull();
  });

  it("never passes 100% availability and flags a session left open for days", async () => {
    await job([print]);
    const opened = dayKey(t.clock.now());
    await start();
    t.clock.advance(30 * HOUR);
    admin = await t.login("admin"); // idle for too long
    const r = await row();
    expect(r.availability).toBeLessThanOrEqual(100);
    expect(r.check).toBe(`session open since ${opened}`);
    const m = (await admin.get("/reports/machines").expect(200)).body.data.rows.find((x: { machine: string }) => x.machine === "FX-01");
    expect(m.utilisation).toBeLessThanOrEqual(100);
    expect(m.check).toBe(`session open since ${opened}`);
  });
});

describe("colour readings on a job", () => {
  it("are judged on the target frozen on the job's card, not a later revision", async () => {
    const cyan = await colour("CY");
    await release(await draft({ colourSpec: [{ name: "Cyan", standardId: cyan }] })).expect(200);
    await job([print]);
    await admin.post(`/colour-standards/${cyan}/revisions`, { labL: 70, labA: -20, labB: -30, tolerance: 2, illuminant: "D50", observer: "2", changeNote: "Customer moved the target", expectedRevision: 1 }).expect(201);
    const s = await start();
    const r = (await admin.post("/qc/process-inspections", { kind: "IN_PROCESS", sessionId: s, results: [], readings: [{ standardId: cyan, labL: 55, labA: -37, labB: -50 }], clientTxnId: txn() }).expect(201)).body.data;
    expect(r.result).toBe("PASS");
  });
});

describe("checks against the Master Card", () => {
  const items = [{ label: "Label width", kind: "MEASURE", cardField: "labelWidthMm", tolMinus: 0.5, tolPlus: 0.5, required: true }];
  it("judges a measurement against the card frozen on the job, not a fixed number", async () => {
    await admin.post("/qc/inspection-templates", { code: "FA-0", name: "No tolerance", type: "IPQC", items: [{ ...items[0], tolMinus: null, tolPlus: null }] }).expect(422);
    const templateId = (await admin.post("/qc/inspection-templates", { code: "FA-W", name: "Width", type: "IPQC", items }).expect(201)).body.data.id;
    await job([print]);
    const filled = (await admin.get(`/qc/inspection-templates?type=IPQC&workOrderId=${wo}`).expect(200)).body.data[0].items[0];
    expect(filled).toMatchObject({ min: 79.5, max: 80.5, target: "80 (Master Card label width)", unit: "mm" });
    const s = await start();
    const check = (value: number) => admin.post("/qc/process-inspections", { kind: "FIRST_ARTICLE", sessionId: s, templateId, results: [{ index: 0, value }], clientTxnId: txn() }).expect(201);
    expect((await check(80.2)).body.data.result).toBe("PASS");
    expect((await check(60)).body.data.result).toBe("FAIL");
  });

  it("keeps no limits when the card has no value", () => {
    const [c] = withCardTargets([{ label: "Corner", kind: "MEASURE", target: null, min: null, max: null, unit: null, required: true, cardField: "cornerRadiusMm", tolPlus: 0.2 }], { labelWidthMm: 80 });
    expect(c).toMatchObject({ min: null, max: null, target: "Master Card has no corner radius" });
    expect(withCardTargets([{ label: "Width", kind: "MEASURE", target: null, min: null, max: null, unit: null, required: true, cardField: "labelWidthMm", tolPlus: 0.3 }], { labelWidthMm: 80 })[0]).toMatchObject({ min: null, max: 80.3 });
  });
});

describe("unionSpans", () => {
  it("joins overlapping and touching spans", () => {
    const at = (h: number) => new Date(Date.UTC(2026, 0, 1, h));
    expect(unionSpans([{ start: at(5), end: at(7) }, { start: at(1), end: at(3) }, { start: at(3), end: at(4) }, { start: at(6), end: at(9) }])).toEqual([
      { start: at(1), end: at(4) },
      { start: at(5), end: at(9) },
    ]);
  });
});

describe("ink formula", () => {
  it("adds up to 100% and gives the exact quantities of a batch", async () => {
    const make = (shares: (number | string)[]) => admin.post("/ink/formulas", { code: `F-${++n}`, name: "Cyan 80", lines: shares.map((sharePct, i) => ({ materialId: [ink, medium][i], sharePct })) });
    expect((await make([80, 19]).expect(422)).body.issues[0].path).toBe("lines");
    const f = (await make(["66.6667", "33.3333"]).expect(201)).body.data;
    const scaled = (await admin.get(`/ink/formulas/${f.id}/quantities?qty=10`).expect(200)).body.data.lines;
    expect(scaled.map((l: { qty: string }) => l.qty)).toEqual(["6.6667", "3.3333"]);
    expect((await admin.get(`/ink/formulas/${f.id}/quantities?qty=0.0001`).expect(200)).body.data.lines.reduce((s: number, l: { qty: string }) => s + Number(l.qty), 0)).toBeCloseTo(0.0001, 6);
    const b = (await admin.post("/ink/batches", { name: "Cyan", uom: "KG", formulaId: f.id, components: [{ materialId: ink, qty: 6.7 }, { materialId: medium, qty: 3.3 }], clientTxnId: txn() }).expect(201)).body.data.id;
    expect((await admin.get(`/ink/batches/${b}`).expect(200)).body.data.formula.code).toBe(f.code);
    // A changed formula never changes a batch; a stopped one can't start a new batch.
    await admin.put(`/ink/formulas/${f.id}`, { name: "Cyan 50", lines: [{ materialId: ink, sharePct: 50 }, { materialId: medium, sharePct: 50 }] }).expect(200);
    expect((await admin.get(`/ink/batches/${b}`).expect(200)).body.data.components[0].sharePct).toBe("67");
    await admin.put(`/ink/formulas/${f.id}/status`, { status: "INACTIVE" }).expect(200);
    expect((await admin.post("/ink/batches", { name: "Cyan", uom: "KG", formulaId: f.id, components: [{ materialId: ink, qty: 1 }], clientTxnId: txn() }).expect(422)).body.issues[0].path).toBe("formulaId");
  });
});

describe("end-user review 2026-12-17: references, reconciliation, parameters, QC hold", () => {
  it("keeps Sales, Purchase and WMS numbers as keyed-in text", async () => {
    await job();
    const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 500, uom: "PCS", salesOrderRef: "SO-1001", customerPoRef: "PO-77" }).expect(201)).body.data.id;
    expect((await admin.get(`/planning/production-job-orders/${pjo}`).expect(200)).body.data).toMatchObject({ salesOrderRef: "SO-1001", customerPoRef: "PO-77", wmsReceiptRef: null });
    expect((await admin.get("/planning/production-job-orders?q=PO-77").expect(200)).body.data.map((p: { id: string }) => p.id)).toEqual([pjo]);
    const lot = (await admin.post("/qc/iqc", { materialId: ink, lotRef: "L-1", qty: 10, uom: "KG", purchaseOrderRef: "PUR-9" }).expect(201)).body.data.id;
    expect((await admin.get(`/qc/inspections/${lot}`).expect(200)).body.data.purchaseOrderRef).toBe("PUR-9");
  });

  it("balances every process and warns above the process's limit", async () => {
    await admin.patch(`/planning/processes/${slit}`, { unaccountedWarnPct: 5 }).expect(200);
    await job();
    const s1 = await start();
    await output(s1, 900, 100);
    await checkOut(s1, 900, "COMPLETED");
    const s2 = await start(slitter);
    await output(s2, 800, 20);
    let r = (await admin.get(`/planning/work-orders/${wo}/reconciliation`).expect(200)).body.data;
    expect(r.steps[0]).toMatchObject({ input: null, good: "900", reject: "100", yieldPct: "90" });
    // Slitting still running: the rest is waiting, not missing.
    expect(r.steps[1]).toMatchObject({ input: "900", good: "800", reject: "20", waiting: "80", unaccounted: null, warn: false });
    await checkOut(s2, 800, "COMPLETED");
    r = (await admin.get(`/planning/work-orders/${wo}/reconciliation`).expect(200)).body.data;
    expect(r.steps[1]).toMatchObject({ unaccounted: "80", unaccountedPct: "8.89", warn: true });
    expect(r.summary).toMatchObject({ finalGood: "800", started: "1000", overallYieldPct: "80", unaccounted: "80" });
    const notes = (await admin.get("/dashboard/notifications").expect(200)).body.data;
    expect(notes.some((x: { type: string; record: string }) => x.type === "Quantity not accounted for")).toBe(true);
  });

  it("records process parameters during the run and notifies when one is outside its limit", async () => {
    const tpl = (await admin.post("/qc/inspection-templates", { code: "PAR-PRINT", name: "Press parameters", type: "PARAMETERS", items: [{ label: "Speed", kind: "MEASURE", unit: "m/min", min: 50, max: 150, required: true }] }).expect(201)).body.data.id;
    expect((await admin.patch(`/planning/processes/${slit}`, { parameterTemplateId: "00000000-0000-4000-8000-000000000000" }).expect(422)).body.issues[0].path).toBe("parameterTemplateId");
    await admin.patch(`/planning/processes/${print}`, { parameterTemplateId: tpl }).expect(200);
    await job();
    const s = await start();
    expect((await op.get(`/shopfloor/sessions/${s}/parameters`).expect(200)).body.data.template.name).toBe("Press parameters");
    const record = (value: number) => op.post(`/shopfloor/sessions/${s}/parameters`, { results: [{ index: 0, value }], clientTxnId: txn() }).expect(201);
    expect((await record(180)).body.data.ok).toBe(false);
    const outside = async () => (await admin.get("/dashboard/notifications").expect(200)).body.data.filter((x: { type: string }) => x.type === "Parameter outside limit");
    expect(await outside()).toHaveLength(1);
    expect((await record(120)).body.data.ok).toBe(true);
    expect(await outside()).toHaveLength(0);
    expect((await admin.get(`/shopfloor/work-orders/${wo}/setups`).expect(200)).body.data.map((x: { kind: string }) => x.kind)).toEqual(["PARAMETERS", "PARAMETERS"]);
  });

  it("holds the finished rolls while an OQC lot fails, and only QC releases them", async () => {
    await job([print]);
    const s = await start();
    await output(s, 1000);
    await checkOut(s, 1000, "COMPLETED");
    const step = (await admin.get(`/rolls/job/${wo}`).expect(200)).body.data.steps[0];
    const [a] = (await admin.post("/rolls", { woProcessId: step.id, qty: 500, count: 2, clientTxnId: txn() }).expect(201)).body.data.rolls;
    const lot = (await admin.post("/qc/oqc", { workOrderId: wo, qty: 1000 }).expect(201)).body.data.id;
    await admin.post(`/qc/inspections/${lot}/check-out`, { results: [], rejectQty: 5, defects: [] }).expect(200);
    const roll = async () => (await admin.get(`/rolls/${a.id}`).expect(200)).body.data;
    expect(await roll()).toMatchObject({ status: "HOLD", qcHold: true });
    expect((await admin.post(`/rolls/${a.id}/action`, { action: "RELEASE", note: "ok" }).expect(422)).body.code).toBe("ROLL_QC_HOLD");
    await admin.post(`/qc/inspections/${lot}/disposition`, { disposition: "USE_AS_IS", note: "Customer concession" }).expect(200);
    expect(await roll()).toMatchObject({ status: "OPEN", qcHold: false });
  });
});

describe("end-user review 2026-12-17: revision compare, photos, deviations", () => {
  it("compares two Master Card revisions field by field", async () => {
    const r1 = await draft();
    await release(r1).expect(200);
    const r2 = (await admin.post(`/products/${productId}/cards`).expect(201)).body.data.id;
    await admin.patch(`/products/${productId}/cards/${r2}`, { spec: { ...SPEC, labelsPerRoll: 2000, winding: "4" } }).expect(200);
    const c = (await admin.get(`/products/${productId}/compare?from=${r1}&to=${r2}`).expect(200)).body.data;
    expect(c.spec).toEqual(expect.arrayContaining([{ path: "labelsPerRoll", before: 1000, after: 2000 }, { path: "winding", before: "3", after: "4" }]));
    expect(c.spec.find((x: { path: string }) => x.path === "coreMm")).toBeUndefined();
    expect(c.from.revisionNo).toBe(1);
    // Lists are matched by their step / name, so moving a step is not "everything changed".
    expect(diffSpec({ processDetail: [{ seq: 1, a: 1 }, { seq: 2, a: 2 }] }, { processDetail: [{ seq: 2, a: 2 }, { seq: 1, a: 5 }] })).toEqual([{ path: "processDetail.seq 1.a", before: 1, after: 5 }]);
    await admin.get(`/products/${productId}/compare?from=${r1}&to=${productId}`).expect(404);
  });

  it("attaches photos to an inspection, only your own fresh uploads", async () => {
    await job([print]);
    const s = await start();
    const cyan = await colour("CY");
    const pi = (await admin.post("/qc/process-inspections", { kind: "IN_PROCESS", sessionId: s, results: [], readings: [{ standardId: cyan, labL: 55, labA: -37, labB: -50 }], clientTxnId: txn() }).expect(201)).body.data.id;
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#0f0" } }).png().toBuffer();
    const mine = (await admin.upload("defect.png", png).expect(201)).body.data.file.id;
    await t.createUser("qci", ["QC_INSPECTOR"]);
    const theirs = (await (await t.login("qci")).upload("other.png", png).expect(201)).body.data.file.id;
    expect((await admin.post("/qc/photos", { processInspectionId: pi, fileIds: [theirs] }).expect(422)).body.issues[0].path).toBe("fileIds.0");
    await admin.post("/qc/photos", { processInspectionId: pi, ncrId: pi, fileIds: [mine] }).expect(422);
    await admin.post("/qc/photos", { processInspectionId: pi, fileIds: [mine], note: "Ink spot" }).expect(201);
    expect((await admin.get(`/qc/photos?processInspectionId=${pi}`).expect(200)).body.data).toEqual([expect.objectContaining({ note: "Ink spot", file: expect.objectContaining({ id: mine }) })]);
    // Attached now: it can't be attached twice.
    await admin.post("/qc/photos", { processInspectionId: pi, fileIds: [mine] }).expect(422);
  });

  it("asks for a deviation, lets somebody else in QC decide it, and backs a use-as-is decision", async () => {
    await job([print]);
    const s = await start();
    await output(s, 1000);
    await checkOut(s, 1000, "COMPLETED");
    const lot = (await admin.post("/qc/oqc", { workOrderId: wo, qty: 1000 }).expect(201)).body.data.id;
    await admin.post(`/qc/inspections/${lot}/check-out`, { results: [], rejectQty: 5, defects: [] }).expect(200);
    await t.createUser("qcs", ["QC_SUPERVISOR"]);
    const qcs = await t.login("qcs");
    await op.post("/qc/deviations", { inspectionId: lot, description: "x" }).expect(403);
    expect((await admin.post("/qc/deviations", { inspectionId: lot, description: "Colour 0.5 ΔE over, customer agreed", customerRef: "CC-12", qtyLimit: 1000 }).expect(422)).body.issues[0].path).toBe("uom");
    const made = await admin.post("/qc/deviations", { inspectionId: lot, description: "Colour 0.5 ΔE over, customer agreed", customerRef: "CC-12", qtyLimit: 1000, uom: "PCS" }).expect(201);
    const dev = made.body.data.id;
    // Not usable before it is approved; the asker can't approve it.
    expect((await admin.post(`/qc/inspections/${lot}/disposition`, { disposition: "USE_AS_IS", note: "ok", deviationId: dev }).expect(422)).body.issues[0].path).toBe("deviationId");
    expect((await admin.post(`/qc/deviations/${dev}/decision`, { decision: "APPROVED", note: "ok" }).expect(422)).body.code).toBe("OWN_DEVIATION");
    expect((await qcs.get("/dashboard/notifications").expect(200)).body.data.some((x: { type: string }) => x.type === "Deviation to decide")).toBe(true);
    await qcs.post(`/qc/deviations/${dev}/decision`, { decision: "APPROVED", note: "Within the customer's concession" }).expect(200);
    await qcs.post(`/qc/deviations/${dev}/decision`, { decision: "REJECTED", note: "x" }).expect(422);
    expect((await admin.get(`/qc/deviations?usable=1&workOrderId=${wo}`).expect(200)).body.data.map((d: { id: string }) => d.id)).toEqual([dev]);
    await admin.post(`/qc/inspections/${lot}/disposition`, { disposition: "REJECT", note: "x", deviationId: dev }).expect(422);
    await admin.post(`/qc/inspections/${lot}/disposition`, { disposition: "USE_AS_IS", note: "Customer concession", deviationId: dev }).expect(200);
  });
});
