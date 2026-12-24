import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/**
 * EPC: one label ID per received unit with a running number per product, and
 * what scanning it does to an issue, return, reject and scrap.
 */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
const txn = () => randomUUID();
let admin: Api;
let store: Api;
let op: Api;
let face: string;
let ink: string;
let wo: { id: string; woNo: string };
let mrs: { id: string; mrsNo: string; face: string; ink: string };

async function newMrs(faceQty: number, inkQty: number) {
  const tpl = (await admin.get(`/material/work-orders/${wo.id}/mrs-template`).expect(200)).body.data.lines as { sonCodeId: string; materialId: string }[];
  const son = (id: string) => tpl.find((l) => l.materialId === id)!.sonCodeId;
  const { id, mrsNo } = (await admin.post("/material/requisitions", { workOrderId: wo.id, lines: [{ sonCodeId: son(face), requestedQty: faceQty }, { sonCodeId: son(ink), requestedQty: inkQty }] }).expect(201)).body.data;
  const lines = (await admin.get(`/material/requisitions/${id}`).expect(200)).body.data.lines as { id: string; materialId: string }[];
  const line = (m: string) => lines.find((l) => l.materialId === m)!.id;
  return { id: id as string, mrsNo: mrsNo as string, face: line(face), ink: line(ink) };
}
const receive = async (body: object = {}) => (await store.post("/epc", { materialId: face, qty: 100, count: 1, lotRef: "L-1", clientTxnId: txn(), ...body }).expect(201)).body.data as { range: string; units: { id: string; epcNo: string }[] };
const move = (type: string, line: string, body: object) => store.post(`/material/lines/${line}/${type}`, { clientTxnId: txn(), ...body });
const tag = async (epcNo: string) => (await store.get(`/epc/scan/${epcNo}?mrsId=${mrs.id}`).expect(200)).body.data;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  await t.createUser("mat", ["MATERIAL_CONTROLLER"]);
  await t.createUser("op", ["PRODUCTION_OPERATOR"]);
  store = await t.login("mat");
  op = await t.login("op");
  const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
  face = (await admin.post("/materials", { code: "PP-80", description: "PP white 80mic", uom: "M2" }).expect(201)).body.data.id;
  ink = (await admin.post("/materials", { code: "INK-C", description: "UV ink cyan", uom: "KG" }).expect(201)).body.data.id;
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#0a0" } }).png().toBuffer();
  const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: "Mango juice front" }).expect(201)).body.data.id;
  await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: face, quantity: 12 }, { materialId: ink, quantity: 0.5 }] }).expect(201);
  const pjo = (await admin.post("/planning/production-job-orders", { bomId, orderQty: 1000, uom: "PCS", splitJobs: true }).expect(201)).body.data;
  await admin.post(`/planning/production-job-orders/${pjo.id}/release`).expect(200);
  wo = (await admin.post("/planning/work-orders", { pjoId: pjo.id, quantity: 1000, processIds: [print] }).expect(201)).body.data;
  await admin.post(`/planning/work-orders/${wo.id}/release`).expect(200);
  mrs = await newMrs(150, 5);
});

describe("New EPC", () => {
  it("numbers every unit on from the last one of its product, once per request", async () => {
    expect((await store.get(`/epc/new/${face}`).expect(200)).body.data).toMatchObject({ nextEpcNo: "PP-80-000001", uom: "M2" });
    const id = txn();
    const body = { materialId: face, qty: "100.5", count: 3, lotRef: "L-1", wmsReceiptRef: "GRN-7", clientTxnId: id };
    const first = (await store.post("/epc", body).expect(201)).body.data;
    expect(first.range).toBe("PP-80-000001 to PP-80-000003");
    expect(first.units.map((u: { epcNo: string }) => u.epcNo)).toEqual(["PP-80-000001", "PP-80-000002", "PP-80-000003"]);
    // A retry after a lost answer makes no second set.
    expect((await store.post("/epc", body).expect(200)).body.data.units).toHaveLength(3);
    // The answer has what the labels print.
    expect(first.units[0]).toMatchObject({ materialCode: "PP-80", serialNo: 1, status: "AVAILABLE" });
    expect(await t.db.epcTag.count()).toBe(3);
    // Each product counts for itself.
    expect((await receive()).range).toBe("PP-80-000004");
    expect((await receive({ materialId: ink })).range).toBe("INK-C-000001");
    expect(await t.db.auditLog.count({ where: { action: "EPC_CREATED" } })).toBe(3);
  });

  it("gives two people receiving at once different numbers", async () => {
    const both = await Promise.all([receive({ count: 5 }), receive({ count: 5 })]);
    expect(new Set(both.flatMap((r) => r.units.map((u) => u.epcNo))).size).toBe(10);
  });

  it("checks its input and its permission, and filters per column", async () => {
    await op.post("/epc", { materialId: face, qty: 1, count: 1, clientTxnId: txn() }).expect(403);
    await op.get("/epc").expect(403);
    await store.post("/epc", { materialId: face, qty: 0, count: 1, clientTxnId: txn() }).expect(422);
    await store.post("/epc", { materialId: face, qty: 1, count: 201, clientTxnId: txn() }).expect(422);
    await receive({ count: 2, wmsReceiptRef: "GRN-7" });
    await receive({ materialId: ink, lotRef: "L-2" });
    const list = async (q: string) => (await store.get(`/epc?${q}`).expect(200)).body.data.map((e: { epcNo: string }) => e.epcNo).sort();
    expect(await list("receipt=GRN-7")).toEqual(["PP-80-000001", "PP-80-000002"]);
    expect(await list("material=cyan&lot=L-2")).toEqual(["INK-C-000001"]);
    expect(await list("status=ISSUED")).toEqual([]);
  });
});

describe("EPC at material issue", () => {
  it("gives the lot, takes from the unit and is never issued twice", async () => {
    const [a, b] = (await receive({ count: 2 })).units;
    const r = (await move("issue", mrs.face, { qty: 100, epcNo: a!.epcNo }).expect(201)).body.data;
    expect(r).toMatchObject({ epcNo: a!.epcNo, line: { issued: "100" } });
    expect(await tag(a!.epcNo)).toMatchObject({ status: "ISSUED", remaining: "0", out: [{ lineId: mrs.face, qty: "100" }] });
    const again = await move("issue", mrs.face, { qty: 10, epcNo: a!.epcNo }).expect(422);
    expect(again.body).toMatchObject({ code: "EPC_ISSUED", title: expect.stringContaining(wo.woNo) });
    // A part of a unit leaves the rest to issue.
    await move("issue", mrs.face, { qty: 50, epcNo: b!.epcNo }).expect(201);
    expect(await tag(b!.epcNo)).toMatchObject({ status: "AVAILABLE", remaining: "50" });
    const moves = (await store.get(`/material/requisitions/${mrs.id}`).expect(200)).body.data.transactions;
    expect(moves.map((m: { epcNo: string; lotRef: string }) => [m.epcNo, m.lotRef])).toEqual([[b!.epcNo, "L-1"], [a!.epcNo, "L-1"]]);
  });

  it("refuses the wrong material, an unknown code, more than the unit holds and another lot", async () => {
    const [u] = (await receive({ qty: 20 })).units;
    const refused = async (line: string, body: object) => (await move("issue", line, body).expect(422)).body.issues[0];
    expect(await refused(mrs.ink, { qty: 1, epcNo: u!.epcNo })).toMatchObject({ path: "epcNo", message: expect.stringContaining("is PP-80, not INK-C") });
    expect(await refused(mrs.face, { qty: 1, epcNo: "PP-80-999999" })).toMatchObject({ path: "epcNo", message: expect.stringContaining("not found") });
    expect(await refused(mrs.face, { qty: 21, epcNo: u!.epcNo })).toMatchObject({ path: "qty", message: expect.stringContaining("Only 20 M2 is left") });
    expect(await refused(mrs.face, { qty: 1, epcNo: u!.epcNo, lotRef: "L-9" })).toMatchObject({ path: "lotRef" });
    expect(await t.db.materialTransaction.count()).toBe(0);
    expect(await tag(u!.epcNo)).toMatchObject({ remaining: "20" });
  });

  it("reads an EPC scanned into the lot field; a plain lot stays a lot", async () => {
    const [u] = (await receive()).units;
    expect((await move("issue", mrs.face, { qty: 100, lotRef: u!.epcNo }).expect(201)).body.data.epcNo).toBe(u!.epcNo);
    expect((await t.db.materialTransaction.findFirstOrThrow()).lotRef).toBe("L-1");
    expect((await move("issue", mrs.face, { qty: 10, lotRef: "L-1" }).expect(201)).body.data.epcNo).toBeNull();
  });

  it("holds the unit to the IQC rules of its lot", async () => {
    await admin.patch(`/materials/${face}`, { requireIqc: true }).expect(200);
    const [u] = (await receive({ lotRef: "R-9" })).units;
    expect((await move("issue", mrs.face, { qty: 10, epcNo: u!.epcNo }).expect(422)).body.code).toBe("LOT_NOT_RELEASED");
    const lot = (await admin.post("/qc/iqc", { materialId: face, lotRef: "R-9", qty: 100 }).expect(201)).body.data.id;
    await admin.post(`/qc/inspections/${lot}/check-out`, { results: [] }).expect(200);
    await move("issue", mrs.face, { qty: 10, epcNo: u!.epcNo }).expect(201);
  });

  it("two scans of one unit at the same moment issue it once", async () => {
    const [u] = (await receive({ qty: 60 })).units;
    const other = await newMrs(100, 1);
    const codes = await Promise.all([move("issue", mrs.face, { qty: 60, epcNo: u!.epcNo }), move("issue", other.face, { qty: 60, epcNo: u!.epcNo })]);
    expect(codes.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await tag(u!.epcNo)).toMatchObject({ remaining: "0" });
  });

  it("returns to the unit at most what is out of it; reject and scrap don't come back", async () => {
    const reason = async (category: string) => (await admin.post("/material/reasons", { category, code: "R1", description: "Damaged" }).expect(201)).body.data.id;
    const [a, b] = (await receive({ count: 2 })).units;
    await move("issue", mrs.face, { qty: 100, epcNo: a!.epcNo }).expect(201);
    await move("issue", mrs.face, { qty: 50, epcNo: b!.epcNo }).expect(201);
    await move("reject", mrs.face, { qty: 10, epcNo: a!.epcNo, reasonCodeId: await reason("REJECT") }).expect(201);
    // Scrap is recorded on the floor, not by the store.
    await admin.post(`/material/lines/${mrs.face}/scrap`, { qty: 5, epcNo: a!.epcNo, reasonCodeId: await reason("SCRAP"), clientTxnId: txn() }).expect(201);
    expect(await tag(a!.epcNo)).toMatchObject({ remaining: "0", status: "ISSUED", out: [{ qty: "85" }] });
    expect((await move("return", mrs.face, { qty: 86, epcNo: a!.epcNo }).expect(422)).body.issues[0]).toMatchObject({ path: "qty", message: expect.stringContaining("Only 85 M2") });
    await move("return", mrs.face, { qty: 85, epcNo: a!.epcNo }).expect(201);
    expect(await tag(a!.epcNo)).toMatchObject({ remaining: "85", status: "AVAILABLE", out: [{ qty: "0" }] });
    expect((await move("return", mrs.face, { qty: 1, epcNo: a!.epcNo }).expect(422)).body.code).toBe("EPC_NOT_OUT");
    // Returned without its EPC: allowed, with a reminder.
    expect((await move("return", mrs.face, { qty: 1 }).expect(201)).body.data.warnings).toEqual([expect.stringContaining("Scan the EPC")]);
  });
});

describe("Finding and voiding", () => {
  it("scans on the handheld and finds the requisitions that need it, then the one it is out on", async () => {
    const [u] = (await receive({ qty: 20 })).units;
    expect((await store.get(`/shopfloor/handheld/scan/${u!.epcNo}`).expect(200)).body.data).toEqual({ kind: "epc", id: u!.id, code: u!.epcNo });
    const find = async (extra = "") => (await store.get(`/material/requisitions?q=${u!.epcNo}${extra}`).expect(200)).body.data.map((m: { mrsNo: string }) => m.mrsNo);
    expect(await find()).toEqual([mrs.mrsNo]);
    expect(await find("&withOnHand=1")).toEqual([]);
    await move("issue", mrs.face, { qty: 20, epcNo: u!.epcNo }).expect(201);
    expect(await find("&withOnHand=1")).toEqual([mrs.mrsNo]);
    const trace = (await admin.get(`/reports/trace?code=${u!.epcNo}`).expect(200)).body.data;
    expect(trace).toMatchObject({ found: ["EPC"], jobs: [{ woNo: wo.woNo, materials: [{ code: "PP-80", epcs: [u!.epcNo] }] }] });
    expect((await store.get(`/epc/${u!.id}`).expect(200)).body.data.movements).toEqual([expect.objectContaining({ type: "ISSUE", qty: "20", mrsNo: mrs.mrsNo })]);
  });

  it("voids only a unit nobody has, with a reason, and never frees its number", async () => {
    const [a, b] = (await receive({ count: 2 })).units;
    await store.post(`/epc/${a!.id}/void`, { reason: "" }).expect(422);
    await store.post(`/epc/${a!.id}/void`, { reason: "Label printed twice" }).expect(200);
    expect((await move("issue", mrs.face, { qty: 1, epcNo: a!.epcNo }).expect(422)).body.issues[0].message).toContain("void: Label printed twice");
    await move("issue", mrs.face, { qty: 10, epcNo: b!.epcNo }).expect(201);
    expect((await store.post(`/epc/${b!.id}/void`, { reason: "Lost" }).expect(422)).body.code).toBe("EPC_ISSUED");
    expect((await receive()).range).toBe("PP-80-000003");
    expect((await admin.get("/master-data/overview").expect(200)).body.data.masters.find((m: { page: string }) => m.page === "epc")).toEqual({ page: "epc", active: 2, inactive: 1 });
    await expect(t.db.epcTag.delete({ where: { id: a!.id } })).rejects.toThrow();
  });
});

describe("Material of a Job Order on the floor", () => {
  it("lets the operator scan a unit and issue it to the job", async () => {
    const [u] = (await receive()).units;
    expect((await op.get(`/epc/scan/${u!.epcNo}`).expect(200)).body.data).toMatchObject({ materialCode: "PP-80", lotRef: "L-1", remaining: "100" });
    await op.post(`/material/lines/${mrs.face}/issue`, { qty: 100, epcNo: u!.epcNo, lotRef: "L-1", clientTxnId: txn() }).expect(201);
    expect(await tag(u!.epcNo)).toMatchObject({ remaining: "0", status: "ISSUED" });
  });
});
