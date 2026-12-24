import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/**
 * Product Master and Master Card: one Part Code per product; released
 * Master Card revisions are frozen; Production Job Orders freeze them.
 */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;

interface World {
  admin: Api;
  planner: Api;
  operator: Api;
  bomId: string;
  bomId2: string;
}
let w: World;

const SPEC = { labelWidthMm: 80, labelHeightMm: 120, customerCode: "C1", endUser: "Retail", across: 3, coreMm: 76, labelsPerRoll: 1000, winding: "3", shape: "Rectangle" };

async function fatherCode(admin: Api, description: string, withComponents = true) {
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f80" } }).png().toBuffer();
  const file = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  const bomId = (await admin.post("/boms", { customerCode: "A012", fileId: file, labelDescription: description }).expect(201)).body.data.id as string;
  if (withComponents) {
    const m = (await admin.post("/materials", { code: `MAT-${description.length}-${Date.now() % 100000}`, description: "Face stock", uom: "M2" }).expect(201)).body.data.id;
    await admin.post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: m, quantity: 10 }] }).expect(201);
  }
  return bomId;
}

beforeEach(async () => {
  await t.createAdmin();
  const admin = await t.login("admin");
  await t.createUser("planner", ["PRODUCTION_PLANNER"]);
  await t.createUser("op", ["PRODUCTION_OPERATOR"]);
  w = {
    admin,
    planner: await t.login("planner"),
    operator: await t.login("op"),
    bomId: await fatherCode(admin, "Mango juice 1L front"),
    bomId2: await fatherCode(admin, "Mango juice 1L back", false),
  };
});

/** A finished-good part with its Artwork No.; the response carries the Master Card holder as `product`. */
const newProduct = (api: Api, bomId: string, code?: string) => api.post("/materials", { code, description: "Mango Juice 1L front label", uom: "PCS", partType: "FINISHED_GOOD", bomId });

async function releasedProduct() {
  const id = (await newProduct(w.planner, w.bomId).expect(201)).body.data.product.id as string;
  const card = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
  await w.planner.patch(`/products/${id}/cards/${card.id}`, { spec: SPEC, changeNote: "First issue" }).expect(200);
  await w.planner.post(`/products/${id}/cards/${card.id}/release`).expect(200);
  return { id, cardId: card.id as string };
}

describe("Product Master", () => {
  it("links exactly one finished-good part to a Part Code and keeps the code immutable and upper-case", async () => {
    const created = await newProduct(w.planner, w.bomId).expect(201);
    expect(created.body.data).toMatchObject({ code: "A012-00001", partType: "FINISHED_GOOD", bom: { id: w.bomId }, product: { currentCardRevNo: 0 } });
    const again = await newProduct(w.planner, w.bomId).expect(422);
    expect(again.body.issues[0]).toMatchObject({ path: "bomId" });
    expect(again.body.issues[0].message).toContain("already belongs to part A012-00001");
    // Only finished goods carry an Artwork No.
    const raw = await w.planner.post("/materials", { code: "RAW-1", description: "x", uom: "M2", bomId: w.bomId2 }).expect(422);
    expect(raw.body.issues[0].path).toBe("bomId");

    // The BOM list shows each Part Code with its finished-good part.
    const withProduct = (await w.planner.get("/boms?product=with").expect(200)).body.data;
    expect(withProduct.map((b: { id: string; product: { productCode: string } }) => [b.id, b.product.productCode])).toEqual([[w.bomId, "A012-00001"]]);
    const without = (await w.planner.get("/boms?product=without").expect(200)).body.data;
    expect(without.map((b: { id: string; product: unknown }) => [b.id, b.product])).toEqual([[w.bomId2, null]]);
    expect((await w.planner.get("/boms?q=a012-00001").expect(200)).body.data.map((b: { id: string }) => b.id)).toEqual([w.bomId]);

    const available = (await w.planner.get("/products/available-father-codes").expect(200)).body.data;
    expect(available.map((b: { id: string }) => b.id)).toEqual([w.bomId2]);

    // Renaming the part renames the card holder; the Artwork No. can't move once the card exists.
    const partId = created.body.data.id;
    await w.planner.patch(`/materials/${partId}`, { description: "Mango Juice 1L front (new)" }).expect(200);
    const p = (await w.planner.get(`/products/${created.body.data.product.id}`).expect(200)).body.data;
    expect(p).toMatchObject({ productCode: "A012-00001", name: "Mango Juice 1L front (new)", part: { id: partId }, currentCardRevNo: 0, released: null });
    await w.planner.patch(`/materials/${partId}`, { bomId: w.bomId2 }).expect(422);
    await w.planner.patch(`/materials/${partId}`, { partType: "RAW_MATERIAL" }).expect(422);
    await w.operator.post("/materials", { description: "x", uom: "PCS", partType: "FINISHED_GOOD", bomId: w.bomId2 }).expect(403);
    await expect(t.db.$executeRawUnsafe("DELETE FROM products")).rejects.toThrow(/never deleted/);
  });
});

describe("Master Card", () => {
  it("drafts from the Part Code, needs a complete spec and components to release, and supersedes the previous release", async () => {
    const id = (await newProduct(w.planner, w.bomId2).expect(201)).body.data.product.id;
    const d1 = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    expect(d1.revisionNo).toBe(1);
    await w.planner.post(`/products/${id}/cards`).expect(422);
    const missing = await w.planner.post(`/products/${id}/cards/${d1.id}/release`).expect(422);
    expect(missing.body.code).toBe("CARD_INCOMPLETE");
    expect(missing.body.problems).toEqual(expect.arrayContaining(["Label width is required", "The Part Code has no component list (Component Codes) yet"]));
    await w.planner.patch(`/products/${id}/cards/${d1.id}`, { spec: { ...SPEC, bogus: 1 } }).expect(422);

    // Add components to the Part Code, then refresh the draft's revisions.
    const m = (await w.admin.post("/materials", { code: "INK-CYAN", description: "Cyan ink", uom: "KG" }).expect(201)).body.data.id;
    await w.admin.post(`/boms/${w.bomId2}/son-codes`, { lines: [{ materialId: m, quantity: 1 }] }).expect(201);
    await w.planner.patch(`/products/${id}/cards/${d1.id}`, { spec: SPEC, refreshRevisions: true }).expect(200);
    // Operators can't release; the planner can.
    await w.operator.post(`/products/${id}/cards/${d1.id}/release`).expect(403);
    expect((await w.planner.post(`/products/${id}/cards/${d1.id}/release`).expect(200)).body.data).toEqual({ revisionNo: 1, superseded: null });

    const d2 = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    const detail = (await w.planner.get(`/products/${id}`).expect(200)).body.data;
    expect(detail.draft).toMatchObject({ revisionNo: 2, spec: { labelWidthMm: 80, labelHeightMm: 120, labelsPerRoll: 1000, winding: "3" }, artwork: { revisionNo: 1 }, component: { revisionNo: 1 } });
    await w.planner.patch(`/products/${id}/cards/${d2.id}`, { spec: { ...SPEC, labelsPerRoll: 2000 }, changeNote: "Bigger rolls" }).expect(200);
    expect((await w.planner.post(`/products/${id}/cards/${d2.id}/release`).expect(200)).body.data).toEqual({ revisionNo: 2, superseded: 1 });
    const after = (await w.planner.get(`/products/${id}`).expect(200)).body.data;
    expect(after.currentCardRevNo).toBe(2);
    expect(after.cards.map((c: { revisionNo: number; status: string }) => [c.revisionNo, c.status])).toEqual([
      [2, "RELEASED"],
      [1, "SUPERSEDED"],
    ]);
    expect(after.released.spec.labelsPerRoll).toBe(2000);
    // Released and superseded cards can't be edited or discarded.
    await w.planner.patch(`/products/${id}/cards/${d2.id}`, { changeNote: "edit" }).expect(422);
    await w.planner.delete(`/products/${id}/cards/${d1.id}`).expect(422);
    const actions = (await w.planner.get(`/products/${id}/history`).expect(200)).body.data.map((h: { action: string }) => h.action);
    expect(actions).toContain("MASTER_CARD_RELEASED");
  });

  it("the database refuses changes to released cards; drafts can be discarded", async () => {
    const { id, cardId } = await releasedProduct();
    await expect(t.db.$executeRawUnsafe(`UPDATE master_card_revisions SET spec = JSON_OBJECT('labelWidthMm', 1) WHERE id = '${cardId}'`)).rejects.toThrow(/immutable/);
    await expect(t.db.$executeRawUnsafe(`UPDATE master_card_revisions SET status = 'DRAFT' WHERE id = '${cardId}'`)).rejects.toThrow(/immutable/);
    await expect(t.db.$executeRawUnsafe(`DELETE FROM master_card_revisions WHERE id = '${cardId}'`)).rejects.toThrow(/never deleted/);
    const d = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    await w.planner.delete(`/products/${id}/cards/${d.id}`).expect(200);
    expect(await t.db.masterCardRevision.count({ where: { productId: id } })).toBe(1);
  });
});

describe("Production Job Orders run from the released Master Card", () => {
  it("refuses an order before release, then freezes the card and keeps it after later changes", async () => {
    const id = (await newProduct(w.planner, w.bomId).expect(201)).body.data.product.id;
    const refused = await w.planner.post("/planning/production-job-orders", { splitJobs: true, bomId: w.bomId, orderQty: 5000, uom: "PCS" }).expect(422);
    expect(refused.body.code).toBe("NO_RELEASED_CARD");
    const d1 = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    await w.planner.patch(`/products/${id}/cards/${d1.id}`, { spec: SPEC }).expect(200);
    await w.planner.post(`/products/${id}/cards/${d1.id}/release`).expect(200);

    const pjo = (await w.planner.post("/planning/production-job-orders", { splitJobs: true, bomId: w.bomId, orderQty: 5000, uom: "PCS" }).expect(201)).body.data;
    await w.planner.post(`/planning/production-job-orders/${pjo.id}/release`).expect(200);

    // New artwork revision + new card release afterwards.
    await w.admin.patch(`/boms/${w.bomId}/artwork`, { labelDescription: "Mango juice 1L front (Halal)" }).expect(200);
    const d2 = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    await w.planner.post(`/products/${id}/cards/${d2.id}/release`).expect(200);

    const view = (await w.planner.get(`/planning/production-job-orders/${pjo.id}`).expect(200)).body.data;
    expect(view.masterCard).toEqual({ productCode: "A012-00001", revisionNo: 1, newerAvailable: true });
    expect(view.bom.artworkRevision).toBe(1);
    const row = await t.db.productionJobOrder.findUniqueOrThrow({ where: { id: pjo.id } });
    expect(row.masterCardRevisionId).toBe(d1.id);

    // A new order uses Rev 2 (artwork 2).
    const pjo2 = (await w.planner.post("/planning/production-job-orders", { splitJobs: true, bomId: w.bomId, orderQty: 100, uom: "PCS" }).expect(201)).body.data;
    const v2 = (await w.planner.get(`/planning/production-job-orders/${pjo2.id}`).expect(200)).body.data;
    expect(v2).toMatchObject({ masterCard: { revisionNo: 2, newerAvailable: false }, bom: { artworkRevision: 2 } });
    const orders = (await w.planner.get(`/products/${id}`).expect(200)).body.data.orders;
    expect(orders.map((o: { cardRevisionNo: number }) => o.cardRevisionNo).sort()).toEqual([1, 2]);

    // Inactive product: no new orders.
    // Deactivating the finished-good part stops new orders.
    const partId = (await t.db.product.findUniqueOrThrow({ where: { id } })).partId;
    await w.planner.put(`/materials/${partId}/status`, { status: "INACTIVE" }).expect(200);
    const inactive = await w.planner.post("/planning/production-job-orders", { splitJobs: true, bomId: w.bomId, orderQty: 1, uom: "PCS" }).expect(422);
    expect(inactive.body.code).toBe("PRODUCT_INACTIVE");
  });

  it("a Job Order takes its route from the routine on the order's frozen Master Card", async () => {
    const print = (await w.admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
    const slit = (await w.admin.post("/planning/processes", { code: "SLIT", name: "Slitting", sequence: 20 }).expect(201)).body.data.id;
    const std = (await w.admin.post("/shopfloor/routines", { code: "STD", name: "Print + slit", processIds: [print, slit] }).expect(201)).body.data.id;
    const id = (await newProduct(w.planner, w.bomId).expect(201)).body.data.product.id;
    const d1 = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    await w.planner.patch(`/products/${id}/cards/${d1.id}`, { spec: SPEC, routineId: std }).expect(200);
    await w.planner.post(`/products/${id}/cards/${d1.id}/release`).expect(200);
    // The next draft starts with the released card's routine.
    const d2 = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    expect((await t.db.masterCardRevision.findUniqueOrThrow({ where: { id: d2.id } })).routineId).toBe(std);

    const pjo = (await w.planner.post("/planning/production-job-orders", { splitJobs: true, bomId: w.bomId, orderQty: 100, uom: "PCS" }).expect(201)).body.data;
    await w.planner.post(`/planning/production-job-orders/${pjo.id}/release`).expect(200);
    const wo = (await w.admin.post("/planning/work-orders", { pjoId: pjo.id, quantity: 100 }).expect(201)).body.data;
    const view = (await w.admin.get(`/planning/work-orders/${wo.id}`).expect(200)).body.data;
    expect(view.processes.map((p: { process: { code: string } }) => p.process.code)).toEqual(["PRINT", "SLIT"]);
  });

  it("Part Codes without a product keep using their current revisions", async () => {
    const pjo = (await w.planner.post("/planning/production-job-orders", { splitJobs: true, bomId: w.bomId, orderQty: 10, uom: "PCS" }).expect(201)).body.data;
    const view = (await w.planner.get(`/planning/production-job-orders/${pjo.id}`).expect(200)).body.data;
    expect(view.masterCard).toBeNull();
    expect(view.bom.artworkRevision).toBe(1);
  });
});

describe("Master Card sections and QPA", () => {
  it("calculates QPA from the die and BOM with the formula shown, takes Manual QPA, and copies the header customer on release", async () => {
    const ls = (await w.admin.post("/parts/categories", { code: "LS", name: "Label stock", kind: "LABEL_STOCK" }).expect(201)).body.data.id;
    const core = (await w.admin.post("/parts/categories", { code: "CORE", name: "Core", kind: "CORE" }).expect(201)).body.data.id;
    const pp = (await w.admin.post("/materials", { code: "PP330", description: "PP 330 mm", uom: "M2", categoryId: ls, widthMm: 330 }).expect(201)).body.data.id;
    const cr = (await w.admin.post("/materials", { code: "CORE76", description: "Core 76", uom: "PCS", categoryId: core, measureLMm: 330, measureHMm: 82 }).expect(201)).body.data.id;
    const ink = (await w.admin.post("/materials", { code: "INKC", description: "Ink cyan", uom: "KG" }).expect(201)).body.data.id;
    await w.admin.post(`/boms/${w.bomId2}/son-codes`, { lines: [{ materialId: pp }, { materialId: cr }, { materialId: ink }] }).expect(201);
    const die = (await w.admin.post("/die-cuts", { code: "D-1", description: "80 x 120", dieType: "ROTARY_SOLID", labelWidthMm: 80, labelHeightMm: 120, across: 3, around: 2, gearTeeth: 80 }).expect(201)).body.data.id;
    const part = (await w.planner.post("/materials", { description: "QPA label", uom: "PCS", partType: "FINISHED_GOOD", bomId: w.bomId2 }).expect(201)).body.data;
    const id = part.product.id;
    const d = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    const sons = (await w.admin.get(`/boms/${w.bomId2}`).expect(200)).body.data.components.map((c: { sonCode: string }) => c.sonCode);
    // A step takes a machine category that can do its process, never a machine.
    const pr = (await w.admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
    const sl = (await w.admin.post("/planning/processes", { code: "SLIT", name: "Slitting", sequence: 20 }).expect(201)).body.data.id;
    const press = (await w.admin.post("/planning/machine-categories", { code: "PRESS", name: "Press", processIds: [pr] }).expect(201)).body.data.id;
    const slitter = (await w.admin.post("/planning/machine-categories", { code: "SLITTER", name: "Slitter", processIds: [sl] }).expect(201)).body.data.id;
    const routineId = (await w.admin.post("/shopfloor/routines", { code: "R-PR", name: "Print", processIds: [pr] }).expect(201)).body.data.id;
    const save = (machineCategoryId: string) => w.planner.patch(`/products/${id}/cards/${d.id}`, { routineId, spec: { ...SPEC, processDetail: [{ seq: 1, machineCategoryId }] } });
    const bad = await save(slitter).expect(422);
    expect(bad.body.issues[0]).toMatchObject({ path: "spec.processDetail.0.machineCategoryId", message: "Machines in SLITTER can't do Printing" });
    await save(press).expect(200);
    // The printed Process Detail shows the category's active machines with their setup time and speed.
    const fp = (await w.admin.post("/planning/machines", { code: "FP-01", name: "Flexo 1", categoryId: press }).expect(201)).body.data.id;
    await w.admin.post("/planning/machines", { code: "FP-02", name: "Flexo 2", categoryId: press }).expect(201);
    await t.db.machineProcessRate.create({ data: { machineId: fp, processId: pr, rate: 60, rateUom: "M", ratePer: "MINUTE", setupMinutes: 30 } });
    await w.planner.patch(`/materials/${part.id}`, { pcsPerRoll: 2000, packQty: 12, cartonsPerPallet: 40 }).expect(200);
    const printed = (await w.planner.get(`/products/${id}`).expect(200)).body.data;
    expect(printed.part).toMatchObject({ pcsPerRoll: "2000", packQty: "12", cartonsPerPallet: 40 });
    expect(printed.draft.routine.stepDetail).toEqual([
      expect.objectContaining({
        seq: 1,
        machineCategory: { code: "PRESS", name: "Press" },
        machines: [
          { code: "FP-01", rate: { setupMinutes: 30, rate: "60", rateUom: "M", ratePer: "MINUTE" } },
          { code: "FP-02", rate: null },
        ],
      }),
    ]);

    await w.planner
      .patch(`/products/${id}/cards/${d.id}`, {
        spec: { ...SPEC, labelsPerRoll: 2000, customerCode: "C-FRESH", customerPartCode: "FV-77", endUser: "Fresh Valley", afrfMaterial: "PP white", printingDirection: "Head first", dieCutId: die, bomDetail: [{ sonCode: sons[2], manualQpa: 0.00012 }] },
        refreshRevisions: true,
      })
      .expect(200);
    const card = (await w.planner.get(`/products/${id}`).expect(200)).body.data.draft;
    // Die 3 x 2 = 6 UPS, 80 teeth x 3.175 = 254 mm feed.
    expect(card.dieSpec).toMatchObject({ feedLengthMm: 254, feedUps: 6, actualUps: 6, qpa: 42.333333 });
    const [face, cor, inkLine] = card.qpa;
    expect(face).toMatchObject({ materialCode: "PP330", widthMm: 330, calculated: 0.01397, source: "CALCULATED" });
    expect(face.formula).toBe("Width 330 mm × feed length 254 mm ÷ 6 UPS ÷ 1,000,000 = 0.01397 m² per label");
    // Length and height / diameter come from Part Master and are only shown.
    expect(cor).toMatchObject({ calculated: 0.0005, qpa: 0.0005, source: "CALCULATED", lengthMm: 330, heightMm: 82 });
    expect(face).toMatchObject({ lengthMm: null, heightMm: null });
    expect(cor.formula).toContain("2,000 labels per roll");
    expect(inkLine).toMatchObject({ calculated: null, manualQpa: 0.00012, qpa: 0.00012, source: "MANUAL" });
    expect(card.releaseProblems).toEqual([]);
    expect((await w.planner.get(`/products/${id}`).expect(200)).body.data.part).toMatchObject({ code: expect.stringMatching(/^A012-\d{5}$/) });

    // A code from the Customer master gives the product (and its labels) the customer's name.
    await w.admin.post("/master-data/customers", { code: "C-FRESH", name: "Fresh Valley Sdn Bhd" }).expect(201);
    await w.planner.post(`/products/${id}/cards/${d.id}/release`).expect(200);
    const after = await t.db.product.findUniqueOrThrow({ where: { id } });
    expect(after).toMatchObject({ customerName: "Fresh Valley Sdn Bhd", customerPartNo: "FV-77" });
  });

  it("follows the card format: machines, setup and speed per step, and no older entries (printing machine block included) in a new draft", async () => {
    const pr = (await w.admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
    const sl = (await w.admin.post("/planning/processes", { code: "SLIT", name: "Slitting", sequence: 20 }).expect(201)).body.data.id;
    const press = (await w.admin.post("/planning/machine-categories", { code: "PRESS", name: "Press", processIds: [pr] }).expect(201)).body.data.id;
    const slitter = (await w.admin.post("/planning/machine-categories", { code: "SLITTER", name: "Slitter", processIds: [sl] }).expect(201)).body.data.id;
    const fp = (await w.admin.post("/planning/machines", { code: "FP-01", name: "Flexo 1", categoryId: press }).expect(201)).body.data.id;
    const sr = (await w.admin.post("/planning/machines", { code: "SR-01", name: "Slitter 1", categoryId: slitter }).expect(201)).body.data.id;
    const routineId = (await w.admin.post("/shopfloor/routines", { code: "R-PR", name: "Print", processIds: [pr] }).expect(201)).body.data.id;
    const core = (await w.admin.post("/parts/categories", { code: "CORE", name: "Core", kind: "CORE" }).expect(201)).body.data.id;
    const cr = (await w.admin.post("/materials", { code: "CORE76", description: "Core 76", uom: "PCS", categoryId: core }).expect(201)).body.data.id;
    await w.admin.post(`/boms/${w.bomId2}/son-codes`, { lines: [{ materialId: cr, quantity: 1 }] }).expect(201);
    const part = (await newProduct(w.planner, w.bomId2).expect(201)).body.data;
    const id = part.product.id;
    const d = (await w.planner.post(`/products/${id}/cards`).expect(201)).body.data;
    const get = async () => (await w.planner.get(`/products/${id}`).expect(200)).body.data;
    expect((await get()).draft.spec).toEqual({ customerCode: "A012", sampleCount: 300 });

    // No end user: optional since 2026-12-23, the card is still released.
    const base = { labelWidthMm: 80, labelHeightMm: 120, customerCode: "C1", winding: "3", sampleCount: 300 };
    const save = (spec: object) => w.planner.patch(`/products/${id}/cards/${d.id}`, { routineId, spec: { ...base, ...spec } });
    const issue = async (spec: object) => (await save(spec).expect(422)).body.issues[0];
    const step = { seq: 1, machineCategoryId: press, defaultMachineId: fp, setupMins: 30, outputPerPress: 6, noOfPrint: 4, speed: 60, speedUom: "m/min" };
    expect(await issue({ processDetail: [{ ...step, defaultMachineId: sr }] })).toEqual({ path: "spec.processDetail.0.defaultMachineId", message: "SR-01 is not in that machine category" });
    expect((await issue({ processDetail: [{ seq: 1, defaultMachineId: sr }] })).message).toBe("SR-01 can't do Printing");
    expect((await issue({ printingMachines: [{ machineCategoryId: press, machineId: sr }] })).path).toBe("spec.printingMachines.0.machineId");
    const printing = { printingMachines: [{ machineCategoryId: press, machineId: fp }], printNoOfPrint: 1, printSetupMins: 20, printOutputPerPress: 6, printSpeed: 50, printSpeedUom: "m/min" };
    await save({ processDetail: [step], ...printing }).expect(200);

    // Several default machines per process, each checked; the die code is typed, no Die Cut Master (2026-12-23).
    const { defaultMachineId: _, ...many } = step;
    expect(await issue({ processDetail: [{ ...many, defaultMachineIds: [fp, sr] }] })).toEqual({ path: "spec.processDetail.0.defaultMachineIds.1", message: "SR-01 is not in that machine category" });
    await save({ processDetail: [{ ...many, defaultMachineIds: [fp] }], ...printing, dieRef: "D-2001", feedLengthMm: 254, feedUps: 6 }).expect(200);
    expect((await get()).draft.spec).toMatchObject({ dieRef: "D-2001", processDetail: [{ seq: 1, defaultMachineIds: [fp] }] });
    expect((await get()).draft.dieSpec).toMatchObject({ actualUps: 6, qpa: 42.333333 });

    // One core serves a roll of labels: its BOM quantity never counts per label. Pcs per roll come from Part Master.
    expect((await get()).draft.releaseProblems).toEqual([expect.stringMatching(/^QPA of .* needs the pcs per roll in Part Master, or a Manual QPA$/)]);
    await w.planner.patch(`/materials/${part.id}`, { pcsPerRoll: 2000, packQty: 12 }).expect(200);
    expect((await get()).draft.qpa[0]).toMatchObject({ qpa: 0.0005, source: "CALCULATED" });
    // A card saved through the API with entries of the older format.
    await save({ processDetail: [{ ...many, defaultMachineIds: [fp], setupWasteM: 50 }], ...printing, dieRef: "D-2001", shape: "Circle", coreMm: 76, varnish: "Gloss" }).expect(200);
    await w.planner.post(`/products/${id}/cards/${d.id}/release`).expect(200);
    // The release keeps the pcs per roll it was calculated with; Part Master changes only reach the next draft.
    await w.planner.patch(`/materials/${part.id}`, { pcsPerRoll: 1000 }).expect(200);
    await w.planner.post(`/products/${id}/cards`).expect(201);
    const after = await get();
    expect(after.released.spec).toMatchObject({ ...printing, shape: "Circle", labelsPerRoll: 2000, rollsPerCarton: 12 });
    expect(after.released.qpa[0].qpa).toBe(0.0005);
    expect(after.draft.qpa[0].qpa).toBe(0.001);
    // The next draft starts with the typed die code and the machines.
    expect(after.draft.spec).toMatchObject({ dieRef: "D-2001", processDetail: [{ seq: 1, defaultMachineIds: [fp] }] });
    expect(after.draft.spec).toEqual({ ...base, dieRef: "D-2001", processDetail: [{ ...many, defaultMachineIds: [fp] }], labelsPerRoll: 1000, rollsPerCarton: 12 });
  });
});
