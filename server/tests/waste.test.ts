import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Production waste by type and cause: every reject says why. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let n = 0;
const txn = () => `waste-txn-${Date.now()}-${++n}`;

interface World {
  admin: Api;
  op: Api;
  press: string;
  slitter: string;
  wo: string;
  noCardWo: string;
  colour: string;
  iqcOnly: string;
}
let w: World;

beforeEach(async () => {
  await t.createAdmin();
  const admin = await t.login("admin");
  const opUser = await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
  const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
  const slit = (await admin.post("/planning/processes", { code: "SLIT", name: "Slitting", sequence: 20 }).expect(201)).body.data.id;
  const machine = async (code: string, processId: string) => {
    const cat = (await admin.post("/planning/machine-categories", { code: `C-${code}`, name: code, processIds: [processId] }).expect(201)).body.data.id;
    await admin.put(`/planning/machine-categories/${cat}/operators`, { userIds: [opUser.id] }).expect(200);
    return (await admin.post("/planning/machines", { code, name: code, categoryId: cat }).expect(201)).body.data.id as string;
  };
  const press = await machine("FX-01", print);
  const slitter = await machine("SL-01", slit);
  const defect = async (code: string, more: object) => (await admin.post("/qc/defects", { code, name: code, category: "COLOUR", ...more }).expect(201)).body.data.id as string;
  const colour = await defect("CL-01", {});
  const iqcOnly = await defect("MT-02", { appliesOqc: false, appliesProduction: false });

  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const ls = (await admin.post("/parts/categories", { code: "LS", name: "Label stock", kind: "LABEL_STOCK" }).expect(201)).body.data.id;
  const stock = (await admin.post("/materials", { code: "PP330", description: "PP", uom: "M2", categoryId: ls, widthMm: 330 }).expect(201)).body.data.id;
  const die = (await admin.post("/die-cuts", { code: "D-1", description: "80 x 120", dieType: "ROTARY_SOLID", labelWidthMm: 80, labelHeightMm: 120, across: 3, around: 2, gearTeeth: 80 }).expect(201)).body.data.id;
  const jobOrder = async (label: string, withCard: boolean) => {
    const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
    const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: label }).expect(201)).body.data.id;
    await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: stock }] }).expect(201);
    if (withCard) {
      const p = (await admin.post("/materials", { description: label, uom: "PCS", partType: "FINISHED_GOOD", bomId }).expect(201)).body.data.product.id;
      const c = (await admin.post(`/products/${p}/cards`).expect(201)).body.data.id;
      await admin.patch(`/products/${p}/cards/${c}`, { spec: { labelWidthMm: 80, labelHeightMm: 120, customerCode: "C1", endUser: "Retail", across: 3, coreMm: 76, labelsPerRoll: 2000, winding: "3", dieCutId: die } }).expect(200);
      await admin.post(`/products/${p}/cards/${c}/release`).expect(200);
    }
    const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: 10_000, uom: "PCS" }).expect(201)).body.data.id;
    await admin.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
    const wo = (await admin.post("/planning/work-orders", { pjoId: pjo, quantity: 10_000, processIds: [print, slit] }).expect(201)).body.data.id as string;
    await admin.post(`/planning/work-orders/${wo}/release`).expect(200);
    return wo;
  };
  w = { admin, op: await t.login("op1"), press, slitter, wo: await jobOrder("With card", true), noCardWo: await jobOrder("No card", false), colour, iqcOnly };
});

const start = async (machineId = w.press, workOrderId = w.wo) => (await w.op.post("/shopfloor/check-in", { machineId, workOrderId, clientTxnId: txn() }).expect(201)).body.data.sessionId as string;
const output = (s: string, body: object, id = txn()) => w.op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty: 0, ...body, clientTxnId: id });
const checkOut = (s: string, body: object) => w.op.post(`/shopfloor/sessions/${s}/check-out`, { type: "PARTIAL", ...body, clientTxnId: txn() });
const journey = async (wo = w.wo) => (await w.admin.get(`/planning/work-orders/${wo}/journey`).expect(200)).body.data.sessions;

describe("waste by type and cause", () => {
  it("splits one reject over several causes and adds them up", async () => {
    const s = await start();
    const r = await output(s, {
      goodQty: 1000,
      waste: [
        { type: "RUNNING", qty: 150, unit: "PCS", defectCodeId: w.colour },
        { type: "SETUP", qty: 50, unit: "pcs", remark: "Plate 2 re-registered" },
      ],
    }).expect(201);
    expect(r.body.data).toMatchObject({ addedReject: "200", sessionGood: "1000", sessionReject: "200" });
    const [session] = await journey();
    expect(session).toMatchObject({ rejectQty: "200", unexplainedReject: "0" });
    expect(session.waste).toMatchObject([
      { type: "RUNNING", qty: "150", unit: "PCS", rejectQty: "150", defect: { code: "CL-01" } },
      { type: "SETUP", qty: "50", unit: "PCS", rejectQty: "50", defect: null, remark: "Plate 2 re-registered" },
    ]);
    const log = await t.db.auditLog.findFirstOrThrow({ where: { action: "OUTPUT_RECORDED" } });
    expect(log.next).toMatchObject({ reject: "200", waste: [{ type: "RUNNING", defect: "CL-01" }, { type: "SETUP" }] });
  });

  it("refuses a reject without its cause, at output, Check Out and breakdown", async () => {
    const s = await start();
    const none = await output(s, { goodQty: 10, rejectQty: 5 }).expect(422);
    expect(none.body.issues[0]).toEqual({ path: "waste", message: "Say what caused the reject: 5 PCS has no waste type" });
    await output(s, { goodQty: 10, rejectQty: 5, waste: [{ type: "SETUP", qty: 8, unit: "PCS" }] }).expect(422);
    expect((await checkOut(s, { totalGood: 10, totalReject: 5 }).expect(422)).body.issues[0].path).toBe("waste");
    await w.op.post(`/shopfloor/machines/${w.press}/breakdowns`, { reason: "MECHANICAL", totalGood: 10, totalReject: 5, clientTxnId: txn() }).expect(422);

    const running = await output(s, { waste: [{ type: "RUNNING", qty: 5, unit: "PCS" }] }).expect(422);
    expect(running.body.issues[0]).toEqual({ path: "waste.0.defectCodeId", message: "Choose the defect for running waste" });
    // A defect not used in production is refused; so are nothing and zero.
    await output(s, { waste: [{ type: "RUNNING", qty: 5, unit: "PCS", defectCodeId: w.iqcOnly }] }).expect(422);
    await output(s, { waste: [{ type: "SETUP", qty: 0, unit: "PCS" }] }).expect(422);
    await output(s, {}).expect(422);
    expect(await t.db.productionWaste.count()).toBe(0);
    expect(await t.db.productionOutput.count()).toBe(0);
  });

  it("takes a note instead when the Defect Master has no production defects, so production never stops", async () => {
    await w.admin.put(`/qc/defects/${w.colour}/status`, { status: "INACTIVE" }).expect(200);
    const s = await start();
    expect((await output(s, { waste: [{ type: "RUNNING", qty: 5, unit: "PCS" }] }).expect(422)).body.issues[0].path).toBe("waste.0.remark");
    await output(s, { waste: [{ type: "RUNNING", qty: 5, unit: "PCS", remark: "Colour drift" }] }).expect(201);
  });

  it("converts metres with the order's Master Card, rounding part labels up, and keeps what was measured", async () => {
    const s = await start();
    const r = await output(s, { waste: [{ type: "SETUP", qty: 80, unit: "M" }] }).expect(201);
    // 80 m ÷ 254 mm × 6 UPS = 1,889.7638 labels.
    expect(r.body.data.addedReject).toBe("1890");
    const [session] = await journey();
    expect(session.waste[0]).toMatchObject({ qty: "80", unit: "M", rejectQty: "1890" });
    expect(session.waste[0].formula).toContain("= 1,889.7638 labels, rounded up to 1890");
    // The part has no gsm: kg can't be converted, and the message says so.
    const kg = await output(s, { waste: [{ type: "SETUP", qty: 2, unit: "KG" }] }).expect(422);
    expect(kg.body.issues[0]).toEqual({ path: "waste.0.unit", message: "Can't convert KG to PCS: the Master Card has no gsm. Enter the waste in PCS." });
  });

  it("without a Master Card takes the order's own unit only", async () => {
    const s = await start(w.press, w.noCardWo);
    const r = await output(s, { waste: [{ type: "SETUP", qty: 80, unit: "M" }] }).expect(422);
    expect(r.body.issues[0].message).toContain("this order has no Master Card");
    await output(s, { waste: [{ type: "SETUP", qty: 80, unit: "PCS" }] }).expect(201);
  });

  it("records matrix and trim as planned waste, never as reject", async () => {
    const s = await start();
    const r = await output(s, { waste: [{ type: "MATRIX", qty: 12.5, unit: "KG" }, { type: "TRIM", qty: 900, unit: "M" }] }).expect(201);
    expect(r.body.data).toMatchObject({ addedReject: "0", sessionReject: "0" });
    const [session] = await journey();
    expect(session.waste.map((x: { type: string; qty: string; unit: string; rejectQty: string }) => [x.type, x.qty, x.unit, x.rejectQty])).toEqual([
      ["MATRIX", "12.5", "KG", "0"],
      ["TRIM", "900", "M", "0"],
    ]);
    await output(s, { waste: [{ type: "TRIM", qty: 1, unit: "BAGS" }] }).expect(422);
  });

  it("counts converted waste against what the previous process passed on", async () => {
    await checkOut(await start(), { type: "COMPLETED", totalGood: 2000, remarks: "Part order" }).expect(200);
    const s = await start(w.slitter);
    // 1,890 labels of setup + 200 good is more than the 2,000 received.
    const over = await checkOut(s, { totalGood: 200, waste: [{ type: "SETUP", qty: 80, unit: "M" }] }).expect(422);
    expect(over.body.code).toBe("QTY_EXCEEDS_AUTHORIZED");
    await checkOut(s, { totalGood: 110, waste: [{ type: "SETUP", qty: 80, unit: "M" }] }).expect(200);
  });

  it("adds Check Out waste to what was recorded, ends on a breakdown, and never doubles a retried scan", async () => {
    const s = await start();
    const id = txn();
    const body = { goodQty: 100, waste: [{ type: "SPLICE", qty: 12, unit: "PCS" }] };
    await output(s, body, id).expect(201);
    expect((await output(s, body, id).expect(200)).body.data.replayed).toBe(true);
    expect(await t.db.productionWaste.count()).toBe(1);
    expect((await checkOut(s, { totalGood: 300, totalReject: 20, waste: [{ type: "ROLL_END", qty: 8, unit: "PCS" }] }).expect(200)).body.data).toMatchObject({ sessionGood: "300", sessionReject: "20" });

    await start();
    await w.op.post(`/shopfloor/machines/${w.press}/breakdowns`, { reason: "MECHANICAL", totalGood: 50, waste: [{ type: "RUNNING", qty: 30, unit: "PCS", defectCodeId: w.colour }], clientTxnId: txn() }).expect(201);
    const step = await t.db.workOrderProcess.findFirstOrThrow({ where: { workOrderId: w.wo, seq: 1 } });
    expect([step.goodQty.toString(), step.rejectQty.toString()]).toEqual(["350", "50"]);
    const sum = await t.db.productionWaste.aggregate({ _sum: { rejectQty: true } });
    expect(sum._sum.rejectQty?.toString()).toBe("50");
  });

  it("is append-only, and shows older rejects as not explained", async () => {
    const s = await start();
    await output(s, { waste: [{ type: "SETUP", qty: 5, unit: "PCS" }] }).expect(201);
    await expect(t.db.$executeRawUnsafe("UPDATE production_waste SET qty = 1")).rejects.toThrow(/append-only/);
    await expect(t.db.$executeRawUnsafe("DELETE FROM production_waste")).rejects.toThrow(/append-only/);
    // A session from before causes were required.
    await t.db.productionSession.update({ where: { id: s }, data: { rejectQty: 25 } });
    expect((await journey())[0].unexplainedReject).toBe("20");
  });

  it("gives operators the waste types and the production defects only", async () => {
    const ref = (await w.op.get("/shopfloor/reference").expect(200)).body.data;
    expect(ref.wasteTypes.map((x: { code: string }) => x.code)).toEqual(["SETUP", "RUNNING", "SPLICE", "ROLL_END", "MATRIX", "TRIM"]);
    expect(ref.productionDefects.map((d: { code: string }) => d.code)).toEqual(["CL-01"]);
  });
});
