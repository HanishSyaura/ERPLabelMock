import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, dayKey } from "../src/lib/day";
import { stageOf } from "../src/modules/sample/sample.service";
import { D } from "../src/lib/qty";
import { setupDb } from "./db-helpers";

/** Sample requests, rounds on a frozen Master Card revision, internal and customer approval, golden sample. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let n = 0;
const txn = () => `sample-txn-${Date.now()}-${++n}`;
const SPEC = { labelWidthMm: 80, labelHeightMm: 120, across: 3, coreMm: 76, labelsPerRoll: 1000, winding: "3" };

let admin: Api, op: Api, planner: Api, qc: Api;
let press: string, routine: string, productId: string, bomId: string;

const colour = async (code: string) => (await admin.post("/colour-standards", { code, name: code, labL: 55, labA: -37, labB: -50, tolerance: 2, illuminant: "D50", observer: "2" }).expect(201)).body.data.id as string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  const opUser = await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
  op = await t.login("op1");
  await t.createUser("plan1", ["PRODUCTION_PLANNER"]);
  planner = await t.login("plan1");
  await t.createUser("qc1", ["QC_SUPERVISOR"]);
  qc = await t.login("qc1");
  const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
  const cat = (await admin.post("/planning/machine-categories", { code: "PRINT", name: "Printing", processIds: [print] }).expect(201)).body.data.id;
  await admin.put(`/planning/machine-categories/${cat}/operators`, { userIds: [opUser.id] }).expect(200);
  press = (await admin.post("/planning/machines", { code: "FX-01", name: "FX-01", categoryId: cat }).expect(201)).body.data.id;
  routine = (await admin.post("/shopfloor/routines", { code: "R1", name: "Print", processIds: [print] }).expect(201)).body.data.id;
  const stock = (await admin.post("/materials", { code: "PP330", description: "PP white", uom: "M2" }).expect(201)).body.data.id;
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  bomId = (await admin.post("/boms", { fileId: file, labelDescription: "Label" }).expect(201)).body.data.id;
  await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: stock, quantity: 10 }] }).expect(201);
  productId = (await admin.post("/materials", { code: "FG-1", description: "Juice label", uom: "PCS", partType: "FINISHED_GOOD", bomId }).expect(201)).body.data.product.id;
});

const draft = async (spec: object = {}) => {
  const id = (await admin.post(`/products/${productId}/cards`).expect(201)).body.data.id as string;
  await admin.patch(`/products/${productId}/cards/${id}`, { spec: { ...SPEC, ...spec }, routineId: routine }).expect(200);
  return id;
};
const product = async () => (await admin.get(`/products/${productId}`).expect(200)).body.data;
const request = async (body: object = {}) => {
  const id = (await planner.post("/samples", { source: "CUSTOMER", reason: "NEW_PRODUCT", sampleType: "PRE_PRODUCTION", productId, description: "Juice label first sample", customerName: "ACME", quantity: 50, uom: "PCS", ...body }).expect(201)).body.data.id as string;
  await qc.post(`/samples/${id}/decision`, { decision: "ACCEPTED" }).expect(200);
  return id;
};
const detail = async (id: string) => (await admin.get(`/samples/${id}`).expect(200)).body.data;
const round = async (id: string, cardId: string) => (await planner.post(`/samples/${id}/rounds`, { cardId, quantity: 50 }).expect(201)).body.data as { id: string; workOrderId: string; woNo: string; pjoNo: string };
const make = async (workOrderId: string, good: number) => {
  const s = (await op.post("/shopfloor/check-in", { machineId: press, workOrderId, clientTxnId: txn() }).expect(201)).body.data.sessionId;
  await op.post(`/shopfloor/sessions/${s}/outputs`, { goodQty: good, waste: [], clientTxnId: txn() }).expect(201);
  await op.post(`/shopfloor/sessions/${s}/check-out`, { type: "PARTIAL", totalGood: good, waste: [], remarks: "Sample", clientTxnId: txn() }).expect(200);
};
const today = () => dayKey(t.clock.now());
const answer = (roundId: string, body: object = {}) => planner.post(`/samples/rounds/${roundId}/decision`, { decision: "APPROVED", decidedBy: "Aina", decidedOn: today(), evaluation: [{ aspect: "COLOUR", ok: true }], ...body });

describe("sample requests", () => {
  it("are accepted or declined once, by somebody who may approve", async () => {
    const body = { source: "CUSTOMER", reason: "COLOUR_MATCHING", sampleType: "COLOUR_PROOF", description: "Match the old red", quantity: 20, uom: "PCS" };
    expect((await planner.post("/samples", body).expect(422)).body.issues[0].path).toBe("customerName");
    const id = (await planner.post("/samples", { ...body, customerName: "ACME" }).expect(201)).body.data.id;
    expect((await detail(id)).requestNo).toMatch(/^SMP-\d{4}-00001$/);
    expect((await detail(id)).stage).toBe("WAITING_APPROVAL");
    expect((await admin.get("/dashboard/notifications").expect(200)).body.data.some((x: { type: string }) => x.type === "Sample request")).toBe(true);
    await planner.post(`/samples/${id}/decision`, { decision: "ACCEPTED" }).expect(403);
    expect((await qc.post(`/samples/${id}/decision`, { decision: "DECLINED" }).expect(422)).body.issues[0].path).toBe("note");
    await qc.post(`/samples/${id}/decision`, { decision: "DECLINED", note: "We can't match it on this press" }).expect(200);
    expect((await qc.post(`/samples/${id}/decision`, { decision: "ACCEPTED" }).expect(422)).body.code).toBe("REQUEST_DECIDED");
    expect((await detail(id)).stage).toBe("DECLINED");
    // A request without a label can be accepted, but a round needs the label.
    const open = (await planner.post("/samples", { ...body, source: "INTERNAL" }).expect(201)).body.data.id;
    await qc.post(`/samples/${open}/decision`, { decision: "ACCEPTED" }).expect(200);
    expect((await planner.post(`/samples/${open}/rounds`, { cardId: await draft(), quantity: 5 }).expect(422)).body.code).toBe("REQUEST_NO_LABEL");
  });
});

describe("sample rounds", () => {
  it("freeze the draft, make a sample Job Order from it, and a change needs a new draft", async () => {
    const id = await request();
    const cardId = await draft({ customerCode: "ACME" });
    const r = await round(id, cardId);
    let p = await product();
    expect(p.draft).toBeNull();
    expect(p.samples[0]).toMatchObject({ id: cardId, status: "SAMPLE" });
    expect((await admin.patch(`/products/${productId}/cards/${cardId}`, { spec: SPEC }).expect(422)).body.code).toBe("CARD_NOT_DRAFT");
    const pjo = (await admin.get(`/planning/production-job-orders?q=${r.pjoNo}`).expect(200)).body.data[0];
    expect(pjo).toMatchObject({ kind: "SAMPLE", status: "RELEASED", masterCard: expect.anything(), sample: { requestId: id, roundNo: 1 } });
    const wo = (await admin.get(`/planning/work-orders/${r.workOrderId}`).expect(200)).body.data;
    expect(wo).toMatchObject({ status: "RELEASED", pjo: { kind: "SAMPLE" }, processes: [expect.objectContaining({ process: expect.objectContaining({ code: "PRINT" }) })] });
    // Only one open round at a time.
    expect((await planner.post(`/samples/${id}/rounds`, { cardId, quantity: 5 }).expect(422)).body.code).toBe("ROUND_OPEN");
    // The next draft carries on from the sample revision.
    await admin.post(`/products/${productId}/cards`).expect(201);
    p = await product();
    expect(p.draft).toMatchObject({ revisionNo: 2, spec: expect.objectContaining({ customerCode: "ACME" }) });
    expect((await detail(id)).stage).toBe("PRODUCTION");
  });

  it("refuse an incomplete draft and a superseded revision", async () => {
    const id = await request();
    const incomplete = (await admin.post(`/products/${productId}/cards`).expect(201)).body.data.id;
    expect((await planner.post(`/samples/${id}/rounds`, { cardId: incomplete, quantity: 5 }).expect(422)).body.code).toBe("CARD_INCOMPLETE");
    await admin.delete(`/products/${productId}/cards/${incomplete}`).expect(200);
    const first = await draft();
    await admin.post(`/products/${productId}/cards/${first}/release`).expect(200);
    await admin.post(`/products/${productId}/cards/${await draft()}/release`).expect(200);
    expect((await planner.post(`/samples/${id}/rounds`, { cardId: first, quantity: 5 }).expect(422)).body.issues[0].path).toBe("cardId");
    // A released revision is used as it is.
    const released = (await product()).released.id;
    await planner.post(`/samples/${id}/rounds`, { cardId: released, quantity: 5 }).expect(201);
    expect((await product()).released.id).toBe(released);
  });

  it("go through internal approval, dispatch and the customer's answer to the golden sample", async () => {
    const cyan = await colour("CY");
    const id = await request();
    const cardId = await draft({ colourSpec: [{ name: "Cyan", standardId: cyan }] });
    const r = await round(id, cardId);
    expect((await qc.post(`/samples/rounds/${r.id}/internal`, { decision: "PASS" }).expect(422)).body.code).toBe("NO_SAMPLE_MADE");
    await make(r.workOrderId, 40);
    expect((await detail(id)).stage).toBe("INTERNAL_CHECK");
    await planner.post(`/samples/rounds/${r.id}/internal`, { decision: "PASS" }).expect(403);
    await qc.post(`/samples/rounds/${r.id}/internal`, { decision: "PASS", note: "Colour within 1.2" }).expect(200);
    expect((await detail(id)).stage).toBe("READY_TO_SEND");
    expect((await answer(r.id).expect(422)).body.code).toBe("ROUND_STATUS");
    expect((await planner.post(`/samples/rounds/${r.id}/dispatch`, { sentQty: 41, sentVia: "Courier" }).expect(422)).body.issues[0].path).toBe("sentQty");
    await planner.post(`/samples/rounds/${r.id}/dispatch`, { sentQty: 20, sentVia: "Courier", trackingNo: "EX123" }).expect(200);
    expect((await detail(id)).stage).toBe("WITH_CUSTOMER");
    expect((await planner.post(`/samples/rounds/${r.id}/received`, { receivedOn: addDays(today(), 1), receivedBy: "Aina" }).expect(422)).body.issues[0].path).toBe("receivedOn");
    await planner.post(`/samples/rounds/${r.id}/received`, { receivedOn: today(), receivedBy: "Aina" }).expect(200);
    expect((await answer(r.id, { evaluation: [{ aspect: "COLOUR", ok: true }, { aspect: "COLOUR", ok: false }] }).expect(422)).body.issues[0].path).toBe("evaluation.1.aspect");
    const approvals = (await answer(r.id, { reference: "E-mail 12 Dec" }).expect(200)).body.data.customerApprovals;
    expect(approvals).toHaveLength(2);
    const d = await detail(id);
    expect(d).toMatchObject({ status: "APPROVED", stage: "APPROVED" });
    expect(d.rounds[0]).toMatchObject({ golden: true, made: "40", sent: { quantity: "20", trackingNo: "EX123", receivedBy: "Aina" }, answer: { decidedBy: "Aina", reference: "E-mail 12 Dec" } });
    // The approved sample counts as the customer's approval of its artwork and colour.
    const card = (await product()).samples[0];
    expect(card).toMatchObject({ goldenSample: true, approvalGaps: [] });
    expect((await answer(r.id).expect(422)).body.code).toBe("ROUND_STATUS");
  });

  it("a rejected or failed round needs a new round; the request closes only by an approved one or a cancel", async () => {
    const id = await request();
    const r1 = await round(id, await draft());
    expect((await qc.post(`/samples/rounds/${r1.id}/internal`, { decision: "FAIL" }).expect(422)).body.issues[0].path).toBe("note");
    await qc.post(`/samples/rounds/${r1.id}/internal`, { decision: "FAIL", note: "Registration off" }).expect(200);
    expect((await detail(id)).stage).toBe("NEW_ROUND");
    const r2 = await round(id, await draft());
    await make(r2.workOrderId, 10);
    await qc.post(`/samples/rounds/${r2.id}/internal`, { decision: "PASS" }).expect(200);
    await planner.post(`/samples/rounds/${r2.id}/dispatch`, { sentQty: 10, sentVia: "By hand" }).expect(200);
    expect((await answer(r2.id, { decision: "REJECTED" }).expect(422)).body.issues[0].path).toBe("feedback");
    await answer(r2.id, { decision: "REJECTED", feedback: "Red too dark" }).expect(200);
    expect((await detail(id)).status).toBe("ACCEPTED");
    const r3 = await round(id, await draft());
    expect((await planner.post(`/samples/${id}/cancel`, { reason: "Customer dropped it" }).expect(422)).body.code).toBe("ROUND_OPEN");
    await planner.post(`/samples/rounds/${r3.id}/cancel`, { reason: "Customer dropped it" }).expect(200);
    await planner.post(`/samples/${id}/cancel`, { reason: "Customer dropped it" }).expect(200);
    expect((await detail(id)).rounds.map((x: { status: string }) => x.status)).toEqual(["CANCELLED", "REJECTED", "INTERNAL_FAILED"]);
  });

  it("an internal request is approved inside", async () => {
    const id = await request({ source: "INTERNAL", customerName: null, reason: "MATERIAL_CHANGE", sampleType: "MATERIAL" });
    const r = await round(id, await draft());
    await make(r.workOrderId, 5);
    await qc.post(`/samples/rounds/${r.id}/internal`, { decision: "PASS" }).expect(200);
    expect((await detail(id)).rounds[0]).toMatchObject({ status: "APPROVED", golden: true });
  });
});

describe("golden sample before release", () => {
  it("blocks the release until a sample of that exact revision is approved, then releases the sample revision", async () => {
    await admin.put(`/products/${productId}/require-approval`, { requireSample: true }).expect(200);
    const cardId = await draft();
    expect((await admin.post(`/products/${productId}/cards/${cardId}/release`).expect(422)).body.problems).toEqual([expect.stringContaining("has no sample yet")]);
    const id = await request({ source: "INTERNAL", customerName: null });
    const r = await round(id, cardId);
    expect((await product()).samples[0].releaseProblems).toEqual([expect.stringContaining("no sample of Rev 01 was approved")]);
    await make(r.workOrderId, 5);
    await qc.post(`/samples/rounds/${r.id}/internal`, { decision: "PASS" }).expect(200);
    // A newer draft doesn't stop the sample revision from being released.
    await admin.post(`/products/${productId}/cards`).expect(201);
    await admin.post(`/products/${productId}/cards/${cardId}/release`).expect(200);
    const p = await product();
    expect(p).toMatchObject({ requireSample: true, released: { id: cardId, revisionNo: 1 }, draft: { revisionNo: 2 }, samples: [] });
    // Production orders run from it as usual.
    await admin.post("/planning/production-job-orders", { bomId, orderQty: 1000, uom: "PCS" }).expect(201);
  });
});

describe("stage", () => {
  it("comes from the request status and its latest round", () => {
    expect(stageOf("ACCEPTED", null)).toBe("DEVELOPMENT");
    expect(stageOf("ACCEPTED", { status: "IN_PRODUCTION", made: D(0) })).toBe("PRODUCTION");
    expect(stageOf("ACCEPTED", { status: "CANCELLED", made: D(3) })).toBe("NEW_ROUND");
    expect(stageOf("APPROVED", { status: "APPROVED", made: D(3) })).toBe("APPROVED");
  });
});
