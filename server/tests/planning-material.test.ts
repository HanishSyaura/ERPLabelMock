import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, dateColumn, dayKey } from "../src/lib/day";
import { D } from "../src/lib/qty";
import { roundUp } from "../src/modules/planning/material.service";
import { setupDb } from "./db-helpers";

/**
 * PJO stages and progress, MRS (issue / additional / return / reject /
 * scrap) and the Production Order Complete Utility.
 */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
const txn = () => randomUUID();

interface World {
  admin: Api;
  planner: Api;
  sup: Api;
  material: Api;
  operator: Api;
  pjoId: string;
  wo: { id: string; woNo: string };
  printStep: string;
  slitStep: string;
  machines: { fx1: string; sl1: string };
  sons: { face: string; ink: string };
}
let w: World;
const today = () => dayKey(t.clock.now());

async function setup(): Promise<World> {
  await t.createAdmin();
  const admin = await t.login("admin");
  await t.createUser("planner", ["PRODUCTION_PLANNER"]);
  await t.createUser("sup", ["PRODUCTION_SUPERVISOR"]);
  await t.createUser("mat", ["MATERIAL_CONTROLLER"]);
  await t.createUser("op", ["PRODUCTION_OPERATOR"]);

  const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
  const slit = (await admin.post("/planning/processes", { code: "SLIT", name: "Slitting", sequence: 20 }).expect(201)).body.data.id;
  const flexo = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo press", processIds: [print] }).expect(201)).body.data.id;
  const slitter = (await admin.post("/planning/machine-categories", { code: "SLITTER", name: "Slitter", processIds: [slit] }).expect(201)).body.data.id;
  const fx1 = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: flexo }).expect(201)).body.data.id;
  const sl1 = (await admin.post("/planning/machines", { code: "SL-01", name: "Slitter 1", categoryId: slitter }).expect(201)).body.data.id;

  const face = (await admin.post("/materials", { code: "PP-WHITE-80", description: "PP white 80mic", uom: "M2" }).expect(201)).body.data.id;
  const ink = (await admin.post("/materials", { code: "INK-CYAN", description: "UV ink cyan", uom: "KG" }).expect(201)).body.data.id;
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#0a0" } }).png().toBuffer();
  const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: "Mango juice front" }).expect(201)).body.data.id;
  await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: face, quantity: 12 }, { materialId: ink, quantity: 0.5 }] }).expect(201);
  const comps = (await admin.get(`/boms/${bomId}`).expect(200)).body.data.components;

  const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 1000, uom: "PCS" }).expect(201)).body.data;
  await admin.post(`/planning/production-job-orders/${pjo.id}/release`).expect(200);
  const wo = (await admin.post("/planning/work-orders", { pjoId: pjo.id, quantity: 1000, processIds: [print, slit] }).expect(201)).body.data;
  await admin.post(`/planning/work-orders/${wo.id}/release`).expect(200);
  const view = (await admin.get(`/planning/work-orders/${wo.id}`).expect(200)).body.data;

  return {
    admin,
    planner: await t.login("planner"),
    sup: await t.login("sup"),
    material: await t.login("mat"),
    operator: await t.login("op"),
    pjoId: pjo.id,
    wo,
    printStep: view.processes[0].id,
    slitStep: view.processes[1].id,
    machines: { fx1, sl1 },
    sons: { face: comps[0].sonCodeId, ink: comps[1].sonCodeId },
  };
}

beforeEach(async () => {
  w = await setup();
});

async function newMrs(face = 100, ink = 5) {
  const res = await w.planner.post("/material/requisitions", { workOrderId: w.wo.id, lines: [{ sonCodeId: w.sons.face, requestedQty: face }, { sonCodeId: w.sons.ink, requestedQty: ink }] }).expect(201);
  const detail = (await w.planner.get(`/material/requisitions/${res.body.data.id}`).expect(200)).body.data;
  return { id: res.body.data.id as string, mrsNo: res.body.data.mrsNo as string, face: detail.lines[0].id as string, ink: detail.lines[1].id as string };
}
const reason = async (category: string, code: string) => (await w.planner.post("/material/reasons", { category, code, description: `${code} reason` }).expect(201)).body.data.id as string;

describe("PJO stages and progress", () => {
  const list = async (query: string) => (await w.planner.get(`/planning/production-job-orders?${query}`).expect(200)).body;
  const ids = async (query: string) => (await list(query)).data.map((p: { id: string }) => p.id);

  it("filters the order list by each column", async () => {
    const start = new Date(`${today()}T04:00:00Z`);
    const p = await t.db.productionJobOrder.update({
      where: { id: w.pjoId },
      data: { customerRef: "Fresh Valley Sdn Bhd", salesOrderRef: "SO2600000001", customerPoRef: "PO-77", priority: "HIGH", requiredDate: dateColumn(addDays(today(), 3)), estimatedStart: start, estimatedEnd: new Date(start.getTime() + 86_400_000) },
      include: { bom: true, artworkRevision: true, componentRevision: true },
    });
    const d = (n: number) => addDays(today(), n);
    const cases: [match: string, other: string][] = [
      [`pjoNo=${p.pjoNo.slice(-6)}`, "pjoNo=NOPE"],
      ["customer=valley", "customer=cosmetics"],
      ["salesOrder=0001", "salesOrder=0002"],
      ["customerPo=PO-77", "customerPo=PO-78"],
      ["partCode=A012", "partCode=B999"],
      ["label=mango", "label=apple"],
      ["qtyFrom=1000&qtyTo=1000", "qtyFrom=1001"],
      ["qtyTo=1000", "qtyTo=999"],
      [`startFrom=${d(0)}&startTo=${d(0)}`, `startFrom=${d(1)}`],
      [`endFrom=${d(1)}&endTo=${d(1)}`, `endTo=${d(0)}`],
      [`requiredFrom=${d(3)}&requiredTo=${d(3)}`, `requiredTo=${d(2)}`],
      ["priority=HIGH", "priority=LOW"],
      [`artworkRev=${p.artworkRevision.revisionNo}`, "artworkRev=99"],
      [`bomRev=${p.componentRevision!.revisionNo}`, "bomRev=99"],
      ["material=NONE", "material=READY"],
    ];
    for (const [match, other] of cases) {
      expect(await ids(match), match).toEqual([w.pjoId]);
      expect(await ids(other), other).toEqual([]);
    }
    // Together they narrow, and the tabs count the same orders.
    expect(await ids("customer=valley&priority=LOW")).toEqual([]);
    expect((await list("customer=cosmetics")).meta.stages.planned).toBe(0);
    await w.planner.get("/planning/production-job-orders?requiredFrom=soon").expect(422);
  });

  it("filters by the worst material status and by the current process", async () => {
    const [a, b] = [await newMrs(), await newMrs(10, 1)];
    await t.db.materialRequisition.update({ where: { id: a.id }, data: { wmsStatus: "READY" } });
    await t.db.materialRequisition.update({ where: { id: b.id }, data: { wmsStatus: "SHORT" } });
    expect((await list("material=SHORT")).data[0]).toMatchObject({ id: w.pjoId, material: "SHORT" });
    expect(await ids("material=READY")).toEqual([]);
    expect(await ids("material=NONE")).toEqual([]);

    const [print, slit] = (await t.db.workOrderProcess.findMany({ where: { workOrderId: w.wo.id }, orderBy: { seq: "asc" } })).map((s) => s.processId);
    expect(await ids(`processId=${print}`)).toEqual([w.pjoId]);
    expect(await ids(`processId=${slit}`)).toEqual([]);
    await t.db.workOrderProcess.update({ where: { id: w.printStep }, data: { status: "COMPLETED" } });
    expect(await ids(`processId=${print}`)).toEqual([]);
    expect(await ids(`processId=${slit}`)).toEqual([w.pjoId]);
  });

  it("moves an order through Planned, In Progress, To finish and Completed with its shopfloor progress", async () => {
    let r = await list("stage=planned");
    expect(r.data[0]).toMatchObject({ id: w.pjoId, stage: "planned", progress: null });
    expect(r.meta.stages).toEqual({ planned: 1, in_progress: 0, to_finish: 0, completed: 0 });

    // Starting production moves it to In Progress (still there while paused between sessions).
    const s = (await w.admin.post("/shopfloor/check-in", { machineId: w.machines.fx1, workOrderId: w.wo.id, clientTxnId: txn() }).expect(201)).body.data.sessionId;
    r = await list("stage=in_progress&floor=RUNNING");
    expect(r.data[0]).toMatchObject({ stage: "in_progress", progress: { state: "RUNNING", stepsDone: 0, stepsTotal: 2, current: [{ process: "Printing", machines: [{ code: "FX-01" }] }], outputToday: [], completedAt: null } });
    expect(await ids("floor=PAUSED")).toEqual([]);

    await w.admin.post(`/shopfloor/sessions/${s}/check-out`, { type: "COMPLETED", totalGood: 1000, waste: [{ type: "SETUP", qty: 4, unit: "PCS" }], clientTxnId: txn() }).expect(200);
    r = await list("stage=in_progress&floor=PAUSED");
    expect(r.data[0].progress).toMatchObject({ state: "PAUSED", stepsDone: 1, current: [{ process: "Slitting" }], outputToday: [{ process: "Printing", good: "1000", reject: "4" }] });
    expect(r.meta.stages).toEqual({ planned: 0, in_progress: 1, to_finish: 0, completed: 0 });
    expect(await ids("floor=RUNNING")).toEqual([]);

    await w.admin.post(`/planning/work-orders/${w.wo.id}/hold`, { reason: "Colour query" }).expect(200);
    expect((await list("floor=ON_HOLD")).data[0].progress).toMatchObject({ state: "ON_HOLD", holdReason: "Colour query" });
    expect(await ids("floor=PAUSED")).toEqual([]);
    await w.admin.post(`/planning/work-orders/${w.wo.id}/unhold`).expect(200);

    const s2 = (await w.admin.post("/shopfloor/check-in", { machineId: w.machines.sl1, workOrderId: w.wo.id, clientTxnId: txn() }).expect(201)).body.data.sessionId;
    await w.admin.post(`/shopfloor/sessions/${s2}/check-out`, { type: "COMPLETED", totalGood: 990, totalReject: 0, remarks: "short 10", clientTxnId: txn() }).expect(200);
    await w.admin.post(`/planning/work-orders/${w.wo.id}/complete`, { note: "Short by 10" }).expect(200);

    // The job is done, the order is not closed yet: nothing is in progress any more.
    r = await list("stage=to_finish");
    expect(r.data[0]).toMatchObject({ stage: "to_finish", progress: { state: "DONE", stepsDone: 2, finishedQty: "990", current: [] } });
    expect(r.data[0].progress.completedAt).toBeTruthy();
    // Steps are never added together.
    expect(r.data[0].progress.outputToday).toEqual([{ process: "Printing", good: "1000", reject: "4" }, { process: "Slitting", good: "990", reject: "0" }]);
    expect(r.meta.stages).toEqual({ planned: 0, in_progress: 0, to_finish: 1, completed: 0 });
    expect(await ids("stage=started")).toEqual([w.pjoId]);
    expect(await ids(`completedOn=${today()}`)).toEqual([w.pjoId]);
    expect(await ids(`completedOn=${addDays(today(), -1)}`)).toEqual([]);

    await w.admin.post(`/planning/completion/${w.pjoId}/complete`, { override: true, note: "Customer accepted 990" }).expect(200);
    r = await list("stage=completed");
    expect(r.data[0]).toMatchObject({ id: w.pjoId, stage: "completed", progress: { finishedQty: "990" } });
    expect(await ids("stage=started")).toEqual([]);
  });
});

describe("Material Requisition Sheet and movements", () => {
  it("creates an MRS only from the frozen BOM and limits normal issue to the request", async () => {
    const bad = await w.planner.post("/material/requisitions", { workOrderId: w.wo.id, lines: [{ sonCodeId: randomUUID(), requestedQty: 1 }] }).expect(422);
    expect(bad.body.issues[0].path).toBe("lines.0.sonCodeId");
    const m = await newMrs();
    const tpl = (await w.planner.get(`/material/work-orders/${w.wo.id}/mrs-template`).expect(200)).body.data;
    expect(tpl.lines[0]).toMatchObject({ materialCode: "PP-WHITE-80", alreadyRequested: "100", uom: "M2" });

    const first = await w.material.post(`/material/lines/${m.face}/issue`, { qty: 60, lotRef: "LOT-A1", clientTxnId: txn() }).expect(201);
    expect(first.body.data.line).toMatchObject({ issued: "60", remainingToIssue: "40", onHand: "60" });
    expect((await t.db.materialRequisition.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("PARTIALLY_ISSUED");
    const over = await w.material.post(`/material/lines/${m.face}/issue`, { qty: 50, clientTxnId: txn() }).expect(422);
    expect(over.body.issues[0].message).toContain("Only 40 M2 remains");
    await w.material.post(`/material/lines/${m.face}/issue`, { qty: 40, clientTxnId: txn() }).expect(201);
    await w.material.post(`/material/lines/${m.ink}/issue`, { qty: 5, clientTxnId: txn() }).expect(201);
    expect((await t.db.materialRequisition.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("ISSUED");
    const full = await w.material.post(`/material/lines/${m.face}/issue`, { qty: 1, clientTxnId: txn() }).expect(422);
    expect(full.body.code).toBe("FULLY_ISSUED");
  });

  it("additional issue needs the request fully issued and a reason; a retried scan is not counted twice", async () => {
    const m = await newMrs();
    const extra = await reason("ADDITIONAL_ISSUE", "SETUP-WASTE");
    const early = await w.material.post(`/material/lines/${m.face}/additional-issue`, { qty: 10, reasonCodeId: extra, clientTxnId: txn() }).expect(422);
    expect(early.body.code).toBe("ISSUE_FIRST");
    await w.material.post(`/material/lines/${m.face}/issue`, { qty: 100, clientTxnId: txn() }).expect(201);
    await w.material.post(`/material/lines/${m.face}/additional-issue`, { qty: 10, clientTxnId: txn() }).expect(422);
    const id = txn();
    const a1 = await w.material.post(`/material/lines/${m.face}/additional-issue`, { qty: 10, reasonCodeId: extra, clientTxnId: id }).expect(201);
    const a2 = await w.material.post(`/material/lines/${m.face}/additional-issue`, { qty: 10, reasonCodeId: extra, clientTxnId: id }).expect(200);
    expect(a2.body.data).toMatchObject({ replayed: true, txnNo: a1.body.data.txnNo });
    const line = await t.db.mrsLine.findUniqueOrThrow({ where: { id: m.face } });
    expect(line.additionalQty.toString()).toBe("10");
    expect(await t.db.materialTransaction.count({ where: { type: "ADDITIONAL_ISSUE" } })).toBe(1);
    // Operators issue what an MRS asks for, but never more and never make or cancel an MRS.
    await w.operator.post(`/material/lines/${m.face}/additional-issue`, { qty: 1, reasonCodeId: extra, clientTxnId: txn() }).expect(403);
    await w.operator.post(`/material/requisitions/${m.id}/cancel`, { reason: "No" }).expect(403);
  });

  it("return, reject and scrap never exceed what is out on the line; transactions are append-only", async () => {
    const m = await newMrs();
    const rej = await reason("REJECT", "DAMAGED");
    const scr = await reason("SCRAP", "MISPRINT");
    await w.material.post(`/material/lines/${m.face}/return`, { qty: 1, clientTxnId: txn() }).expect(422);
    await w.material.post(`/material/lines/${m.face}/issue`, { qty: 100, clientTxnId: txn() }).expect(201);
    await w.material.post(`/material/lines/${m.face}/return`, { qty: 30, lotRef: "LOT-A1", clientTxnId: txn() }).expect(201);
    await w.material.post(`/material/lines/${m.face}/reject`, { qty: 20, reasonCodeId: rej, clientTxnId: txn() }).expect(201);
    await w.material.post(`/material/lines/${m.face}/reject`, { qty: 5, reasonCodeId: scr, clientTxnId: txn() }).expect(422);
    const scrap = await w.operator.post(`/material/lines/${m.face}/scrap`, { qty: 15, reasonCodeId: scr, machineId: w.machines.fx1, woProcessId: w.printStep, clientTxnId: txn() }).expect(201);
    expect(scrap.body.data.line).toMatchObject({ issued: "100", returned: "30", rejected: "20", scrapped: "15", onHand: "35" });
    const too = await w.material.post(`/material/lines/${m.face}/return`, { qty: 36, clientTxnId: txn() }).expect(422);
    expect(too.body.issues[0].message).toContain("Only 35 M2 is out");
    const wrongStep = await w.operator.post(`/material/lines/${m.face}/scrap`, { qty: 1, reasonCodeId: scr, woProcessId: randomUUID(), clientTxnId: txn() }).expect(422);
    expect(wrongStep.body.issues[0].path).toBe("woProcessId");

    // "All movements" tab: every type, newest first.
    const everything = (await w.sup.get("/material/transactions").expect(200)).body.data;
    expect(everything.map((t: { type: string }) => t.type)).toEqual(["SCRAP", "REJECT", "RETURN", "ISSUE"]);
    const reg = (await w.sup.get("/material/transactions?type=SCRAP").expect(200)).body.data;
    expect(reg[0]).toMatchObject({ qty: "15", machine: "FX-01", process: "Printing", reason: "MISPRINT – MISPRINT reason", materialCode: "PP-WHITE-80" });
    await expect(t.db.$executeRawUnsafe("UPDATE material_transactions SET qty = 1")).rejects.toThrow(/append-only/);
    await expect(t.db.$executeRawUnsafe("DELETE FROM material_transactions")).rejects.toThrow(/append-only/);
  });

  it("refuses issue to a Job Order on hold and cancels only untouched MRS", async () => {
    const m = await newMrs();
    await w.admin.post(`/planning/work-orders/${w.wo.id}/hold`, { reason: "Artwork query" }).expect(200);
    const held = await w.material.post(`/material/lines/${m.face}/issue`, { qty: 1, clientTxnId: txn() }).expect(422);
    expect(held.body.code).toBe("WO_ON_HOLD");
    await w.admin.post(`/planning/work-orders/${w.wo.id}/unhold`, { reason: "Resolved" }).expect(200);
    await w.material.post(`/material/lines/${m.face}/issue`, { qty: 1, clientTxnId: txn() }).expect(201);
    const c = await w.planner.post(`/material/requisitions/${m.id}/cancel`, { reason: "Duplicate" }).expect(422);
    expect(c.body.code).toBe("MRS_HAS_MOVEMENTS");
    const m2 = await newMrs(1, 1);
    await w.planner.post(`/material/requisitions/${m2.id}/cancel`, {}).expect(422);
    await w.planner.post(`/material/requisitions/${m2.id}/cancel`, { reason: "Raised twice" }).expect(200);
  });
});

describe("Production Order Complete Utility", () => {
  async function runWorkOrder(good: number) {
    for (const machineId of [w.machines.fx1, w.machines.sl1]) {
      const s = (await w.admin.post("/shopfloor/check-in", { machineId, workOrderId: w.wo.id, clientTxnId: txn() }).expect(201)).body.data.sessionId;
      await w.admin.post(`/shopfloor/sessions/${s}/check-out`, { type: "COMPLETED", totalGood: good, totalReject: 0, remarks: "done", clientTxnId: txn() }).expect(200);
    }
  }

  it("blocks while Job Orders are open, then needs an override for warnings and closes the MRS", async () => {
    const m = await newMrs();
    await w.material.post(`/material/lines/${m.face}/issue`, { qty: 100, clientTxnId: txn() }).expect(201);
    // Every material has something issued before the first Check In; the rest of the ink stays open.
    await w.material.post(`/material/lines/${m.ink}/issue`, { qty: 1, clientTxnId: txn() }).expect(201);

    const blocked = (await w.sup.get(`/planning/completion/${w.pjoId}`).expect(200)).body.data;
    expect(blocked.blockers[0]).toContain(`${w.wo.woNo} is released`);
    const refused = await w.sup.post(`/planning/completion/${w.pjoId}/complete`, {}).expect(422);
    expect(refused.body.code).toBe("COMPLETION_BLOCKED");

    await runWorkOrder(950);
    await w.admin.post(`/planning/work-orders/${w.wo.id}/complete`, { note: "Short by 50 after slitting" }).expect(200);
    const check = (await w.sup.get(`/planning/completion/${w.pjoId}`).expect(200)).body.data;
    expect(check.blockers).toEqual([]);
    expect(check.warnings).toHaveLength(2); // short output + ink line not issued
    expect(check.materials[0].lines[0]).toMatchObject({ issued: "100", onHand: "100" });

    const noOverride = await w.sup.post(`/planning/completion/${w.pjoId}/complete`, {}).expect(422);
    expect(noOverride.body.code).toBe("COMPLETION_WARNINGS");
    // Planner may complete, but not override.
    await w.planner.post(`/planning/completion/${w.pjoId}/complete`, { override: true, note: "ok" }).expect(403);
    await w.sup.post(`/planning/completion/${w.pjoId}/complete`, { override: true }).expect(422);
    const done = await w.sup.post(`/planning/completion/${w.pjoId}/complete`, { override: true, note: "Customer accepted 950" }).expect(200);
    expect(done.body.data).toEqual({ status: "CLOSED", mrsClosed: 1 });

    expect((await t.db.productionJobOrder.findUniqueOrThrow({ where: { id: w.pjoId } })).closureOverride).toBe(true);
    expect((await t.db.materialRequisition.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("CLOSED");
    const after = await w.material.post(`/material/lines/${m.face}/return`, { qty: 1, clientTxnId: txn() }).expect(422);
    expect(after.body.code).toBe("MRS_CLOSED");
    const list = (await w.sup.get("/planning/completion?view=closed").expect(200)).body.data;
    expect(list[0]).toMatchObject({ pjoNo: check.pjo.pjoNo, closureOverride: true });
    const actions = (await t.db.auditLog.findMany({ where: { module: "planning" }, orderBy: { id: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["MRS_CLOSED", "PJO_COMPLETED_WITH_OVERRIDE"]));
  });

  it("completes without override when everything is clean", async () => {
    const m = await newMrs(100, 5);
    await w.material.post(`/material/lines/${m.face}/issue`, { qty: 100, clientTxnId: txn() }).expect(201);
    await w.material.post(`/material/lines/${m.ink}/issue`, { qty: 5, clientTxnId: txn() }).expect(201);
    await runWorkOrder(1000);
    await w.admin.post(`/planning/work-orders/${w.wo.id}/complete`, {}).expect(200);
    await w.planner.post(`/planning/completion/${w.pjoId}/complete`, {}).expect(200);
    expect((await t.db.productionJobOrder.findUniqueOrThrow({ where: { id: w.pjoId } })).status).toBe("CLOSED");
  });
});

describe("Require IQC", () => {
  it("issues a Require-IQC part only from a lot that passed IQC", async () => {
    const m = await newMrs();
    const face = await t.db.mrsLine.findUniqueOrThrow({ where: { id: m.face } });
    await w.admin.patch(`/materials/${face.materialId}`, { requireIqc: true }).expect(200);
    const noLot = await w.material.post(`/material/lines/${m.face}/issue`, { qty: 10, clientTxnId: txn() }).expect(422);
    expect(noLot.body.issues[0].path).toBe("lotRef");
    const held = await w.material.post(`/material/lines/${m.face}/issue`, { qty: 10, lotRef: "R-9", clientTxnId: txn() }).expect(422);
    expect(held.body.code).toBe("LOT_NOT_RELEASED");
    const lot = (await w.admin.post("/qc/iqc", { materialId: face.materialId, lotRef: "R-9", qty: 100 }).expect(201)).body.data.id;
    await w.admin.post(`/qc/inspections/${lot}/check-out`, { results: [] }).expect(200);
    await w.material.post(`/material/lines/${m.face}/issue`, { qty: 10, lotRef: "R-9", clientTxnId: txn() }).expect(201);
    expect((await w.material.get(`/material/lines/${m.face}/lots`).expect(200)).body.data).toMatchObject({ requireIqc: true, lots: [{ lotRef: "R-9", issuable: true }] });
  });

  it("never issues a lot IQC holds, and warns about a lot IQC never saw", async () => {
    const m = await newMrs();
    const face = await t.db.mrsLine.findUniqueOrThrow({ where: { id: m.face } });
    await w.admin.post("/qc/iqc", { materialId: face.materialId, lotRef: "R-HOLD", qty: 100 }).expect(201);
    const held = await w.material.post(`/material/lines/${m.face}/issue`, { qty: 10, lotRef: "R-HOLD", clientTxnId: txn() }).expect(422);
    expect(held.body).toMatchObject({ code: "LOT_NOT_RELEASED", title: expect.stringContaining("still in IQC inspection") });
    const typo = (await w.material.post(`/material/lines/${m.face}/issue`, { qty: 10, lotRef: "XYZ-999", clientTxnId: txn() }).expect(201)).body.data;
    expect(typo.warnings).toEqual([expect.stringContaining("never received at IQC")]);
    expect((await w.material.post(`/material/lines/${m.face}/issue`, { qty: 10, clientTxnId: txn() }).expect(201)).body.data.warnings).toEqual([]);
  });
});

describe("Check In without material", () => {
  it("waits until every material on the MRS has something issued; the rest is a warning", async () => {
    const scan = async () => (await w.admin.get(`/shopfloor/work-orders/by-number/${w.wo.woNo}?machineId=${w.machines.fx1}`).expect(200)).body.data.eligibility;
    expect((await scan()).warnings).toEqual([expect.objectContaining({ code: "NO_MRS" })]);
    const m = await newMrs();
    const lines = await t.db.mrsLine.findMany({ where: { mrsId: m.id }, orderBy: { lineNo: "asc" } });
    const checkIn = () => w.admin.post("/shopfloor/check-in", { machineId: w.machines.fx1, workOrderId: w.wo.id, clientTxnId: txn() });
    const issue = (l: (typeof lines)[number], qty: number) => w.operator.post(`/material/lines/${l.id}/issue`, { qty, clientTxnId: txn() }).expect(201);
    expect(await scan()).toMatchObject({ canStart: false, issueFirst: true, warnings: [], blockers: [{ code: "ISSUE_MATERIAL_FIRST" }] });
    // Still offered on the machine, so the operator can open it and scan the material.
    expect((await w.admin.get(`/shopfloor/machines/${w.machines.fx1}/eligible-work-orders`).expect(200)).body.data).toMatchObject([{ id: w.wo.id, issueFirst: true }]);
    expect((await checkIn().expect(422)).body.code).toBe("ISSUE_MATERIAL_FIRST");
    await issue(lines[0]!, 1);
    const view = (await w.admin.get(`/shopfloor/work-orders/by-number/${w.wo.woNo}?machineId=${w.machines.fx1}`).expect(200)).body.data;
    expect(view.eligibility.blockers[0].message).toContain(lines[1]!.materialCode);
    expect(view.eligibility.blockers[0].message).not.toContain(lines[0]!.materialCode);
    expect(view.material).toMatchObject([{ lineId: lines[0]!.id, issued: "1", booked: null }, { lineId: lines[1]!.id, issued: "0" }]);
    await issue(lines[1]!, 1);
    expect(await scan()).toMatchObject({ canStart: true, issueFirst: false, warnings: [{ code: "MATERIAL_NOT_ISSUED" }] });
    for (const l of lines) await issue(l, Number(l.requestedQty) - 1);
    expect((await scan()).warnings).toEqual([]);
    await w.material.post(`/material/lines/${lines[0]!.id}/return`, { qty: 1, clientTxnId: txn() }).expect(201);
    expect((await scan()).warnings).toEqual([]);
    await checkIn().expect(201);
  });

  it("starts without an MRS and says so", async () => {
    const r = (await w.admin.post("/shopfloor/check-in", { machineId: w.machines.fx1, workOrderId: w.wo.id, clientTxnId: txn() }).expect(201)).body.data;
    expect(r.warnings).toEqual([expect.stringContaining("No MRS")]);
  });
});

describe("MRS suggestion in whole units", () => {
  it("rounds up to the decimals of the unit, never below the need", () => {
    expect(roundUp(D("0.4"), 0).toString()).toBe("1");
    expect(roundUp(D("34.6037"), 2).toString()).toBe("34.61");
    expect(roundUp(D("3"), 0).toString()).toBe("3");
    expect(roundUp(D("0.1234"), undefined).toString()).toBe("0.1234");
  });
});
