import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { D } from "../src/lib/qty";
import { allowanceProblems, allowanceSteps, materialNeed, type RequirementLine } from "../src/modules/bom/requirement";
import { setupDb } from "./db-helpers";

/**
 * Waste allowance per process on the Master Card (setup metres, running %) and
 * the material an MRS asks for: net + setup + running.
 */

const DIE = { feedLengthMm: 254, actualUps: 6 };
const ALLOWANCE = [
  { seq: 1, setupWasteM: 80, runningWastePct: 2 },
  { seq: 2, setupWasteM: 20, runningWastePct: 1 },
];
const line = (x: Partial<RequirementLine>): RequirementLine => ({ sonCode: "S1", materialCode: "FILM-1", uom: "M2", qpa: 0.01397, isWeb: true, widthMm: 330, usedFromSeq: null, ...x });
const need = (l: Partial<RequirementLine>, steps = ALLOWANCE, labels = 60_000) => materialNeed(line(l), { value: D(labels), missing: [] }, allowanceSteps(steps), DIE);

describe("material requirement rules", () => {
  it("adds the setup metres and the running % of every process to a web part", () => {
    // Net 60,000 × 0.01397 = 838.2 m². Setup 100 m × 0.33 = 33. Running 3% = 25.146.
    expect(need({})).toEqual({
      net: "838.2",
      setup: "33",
      running: "25.146",
      total: "896.346",
      missing: [],
      formula: "Net 60,000 labels × QPA 0.01397 = 838.2; setup 100 m × width 330 mm ÷ 1,000 = 33; running 3% of net = 25.146; total 896.346 M2",
    });
    expect(need({ uom: "M", qpa: 0.0423333333 })).toMatchObject({ setup: "100" });
    expect(need({ uom: "RM", qpa: 0.0423333333 })).toMatchObject({ setup: "100" });
  });

  it("counts only the processes from the one the part is first used in", () => {
    expect(need({ usedFromSeq: 2 })).toMatchObject({ setup: "6.6", running: "8.382", total: "853.182" });
    expect(need({ usedFromSeq: 3 })).toMatchObject({ setup: "0", running: "0", total: "838.2" });
  });

  it("gives ink, cores and cartons no allowance until their process is chosen", () => {
    const ink = { uom: "KG", qpa: 0.00005, isWeb: false, widthMm: null };
    expect(need(ink)).toMatchObject({ net: "3", setup: "0", running: "0", total: "3" });
    // 100 m ÷ 0.254 m × 6 = 2,362.2047 labels × 0.00005 = 0.11811 → rounded up.
    expect(need({ ...ink, usedFromSeq: 1 })).toMatchObject({ net: "3", setup: "0.1182", running: "0.09", total: "3.2082" });
  });

  it("is exactly QPA × quantity, rounded up, when the card has no allowance", () => {
    expect(need({}, [])).toMatchObject({ net: "838.2", setup: "0", running: "0", total: "838.2", formula: "Net 60,000 labels × QPA 0.01397 = 838.2" });
    for (const [qpa, labels] of [[0.01397, 1], [0.00033333, 1234], [0.0005, 2001]] as const) {
      expect(Number(need({ qpa }, [], labels).total)).toBe(Math.ceil(qpa * labels * 10000 - 1e-9) / 10000);
    }
  });

  it("gives no total instead of a wrong one when data is missing", () => {
    expect(need({ widthMm: null })).toMatchObject({ net: "838.2", setup: null, total: null, missing: ["web width"], formula: "Needs web width" });
    expect(need({ qpa: null })).toMatchObject({ net: null, total: null, missing: ["QPA"] });
    expect(materialNeed(line({}), { value: null, missing: ["labels per roll"] }, [], DIE)).toMatchObject({ net: null, running: null, total: null, formula: "Needs labels per roll" });
  });

  it("names what stops a card with an allowance from being released", () => {
    expect(allowanceProblems(ALLOWANCE, [line({})], DIE, [1, 2])).toEqual([]);
    expect(allowanceProblems(undefined, [line({ widthMm: null })], DIE, null)).toEqual([]);
    expect(allowanceProblems(ALLOWANCE, [], DIE, null)).toEqual(["Choose a routine: the waste allowance is per process"]);
    expect(allowanceProblems(ALLOWANCE, [line({ widthMm: null, usedFromSeq: 9 })], DIE, [1])).toEqual(["Waste allowance is set for step 2, which is not in the routine", "FILM-1 is used from step 9, which is not in the routine"]);
    expect(allowanceProblems(ALLOWANCE, [line({ widthMm: null })], DIE, [1, 2])).toEqual(["Setup waste of FILM-1 needs the web width"]);
  });
});

describe("Master Card to MRS", () => {
  const t = setupDb();

  async function world() {
    await t.createAdmin();
    const a = await t.login("admin");
    const post = async (path: string, body: object = {}, code = 201) => (await a.post(path, body).expect(code)).body.data;
    const ls = (await post("/parts/categories", { code: "LS", name: "Label stock", kind: "LABEL_STOCK" })).id;
    const lamCat = (await post("/parts/categories", { code: "LAM", name: "Laminate", kind: "LAMINATE" })).id;
    const stock = (await post("/materials", { code: "PP330", description: "PP 330", uom: "M2", categoryId: ls, widthMm: 330 })).id;
    const lam = (await post("/materials", { code: "LAM300", description: "Laminate", uom: "M2", categoryId: lamCat, widthMm: 300 })).id;
    const print = (await post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 })).id;
    const cut = (await post("/planning/processes", { code: "CUT", name: "Die cutting", sequence: 20 })).id;
    const routineId = (await post("/shopfloor/routines", { code: "R1", name: "Print and cut", processIds: [print, cut] })).id;
    const die = (await post("/die-cuts", { code: "D-1", description: "80 x 120", dieType: "ROTARY_SOLID", labelWidthMm: 80, labelHeightMm: 120, across: 3, around: 2, gearTeeth: 80 })).id;
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f80" } }).png().toBuffer();
    const fileId = (await a.upload("label.png", png).expect(201)).body.data.file.id;
    const bomId = (await post("/boms", { customerCode: "A012", fileId, labelDescription: "Mango front" })).id;
    const sons = (await post(`/boms/${bomId}/son-codes`, { lines: [{ materialId: stock, quantity: 1 }, { materialId: lam, quantity: 1 }] })).sonCodes as string[];
    const productId = (await post("/materials", { description: "Mango", uom: "PCS", partType: "FINISHED_GOOD", bomId })).product.id as string;
    const spec = { labelWidthMm: 80, labelHeightMm: 120, customerCode: "C1", endUser: "Retail", across: 3, coreMm: 76, labelsPerRoll: 2000, winding: "3", dieCutId: die };
    const draft = async (s: object, withRoutine = true) => {
      const id = (await post(`/products/${productId}/cards`)).id as string;
      await a.patch(`/products/${productId}/cards/${id}`, { spec: s, ...(withRoutine ? { routineId } : {}) }).expect(200);
      return id;
    };
    const release = (id: string, code = 200) => a.post(`/products/${productId}/cards/${id}/release`).expect(code);
    const order = async (qty: number, uom = "PCS") => {
      const pjo = (await post("/planning/production-job-orders", { splitJobs: true, bomId, orderQty: qty, uom })).id;
      await a.post(`/planning/production-job-orders/${pjo}/release`).expect(200);
      return (await post("/planning/work-orders", { pjoId: pjo, quantity: qty })).id as string;
    };
    const template = async (wo: string) => (await a.get(`/material/work-orders/${wo}/mrs-template`).expect(200)).body.data;
    return { a, post, productId, spec, sons, draft, release, order, template };
  }
  const ALLOWED = (sons: string[]) => ({ processDetail: ALLOWANCE, bomDetail: [{ sonCode: sons[1], usedFromSeq: 2 }] });

  it("suggests net + setup + running from the card frozen on the order, and keeps the calculation on the MRS", async () => {
    const w = await world();
    await w.release(await w.draft(w.spec));
    const before = await w.order(60_000);
    await w.release(await w.draft({ ...w.spec, ...ALLOWED(w.sons) }));
    const after = await w.order(60_000);

    // The order released on the earlier card keeps its quantities.
    const old = await w.template(before);
    expect(old.requirement).toMatchObject({ masterCard: { revisionNo: 1 }, allowance: [] });
    expect(old.lines.map((l: { suggestedQty: string }) => l.suggestedQty)).toEqual(["838.2", "762"]);
    expect(old.lines[0].need.qpaSource).toBe("CALCULATED");

    const tpl = await w.template(after);
    expect(tpl.requirement).toEqual({
      masterCard: { productCode: "A012-00001", revisionNo: 2, status: "RELEASED" },
      labels: "60000",
      allowance: [{ seq: 1, process: "Printing", setupWasteM: "80", runningWastePct: "2" }, { seq: 2, process: "Die cutting", setupWasteM: "20", runningWastePct: "1" }],
    });
    // Laminate joins at die cutting: 20 m × 0.3 = 6; 1% of 762 = 7.62.
    expect(tpl.lines.map((l: { suggestedQty: string; need: { setup: string; running: string } }) => [l.need.setup, l.need.running, l.suggestedQty])).toEqual([["33", "25.146", "896.346"], ["6", "7.62", "775.62"]]);

    // The planner may ask for less; the calculation stays visible and the rest is suggested next.
    const mrs = await w.post("/material/requisitions", { workOrderId: after, lines: [{ sonCodeId: tpl.lines[0].sonCodeId, requestedQty: 800 }] });
    const detail = (await w.a.get(`/material/requisitions/${mrs.id}`).expect(200)).body.data;
    expect(detail.lines[0]).toMatchObject({ requested: "800", calculated: { net: "838.2", setup: "33", running: "25.146", total: "896.346" } });
    expect((await w.template(after)).lines.map((l: { suggestedQty: string }) => l.suggestedQty)).toEqual(["96.346", "775.62"]);
  });

  it("turns an order in rolls into labels, and suggests nothing for a unit it can't convert", async () => {
    const w = await world();
    await w.release(await w.draft(w.spec));
    const rolls = await w.template(await w.order(30, "ROLL"));
    expect(rolls.requirement.labels).toBe("60000");
    expect(rolls.lines[0].suggestedQty).toBe("838.2");
    const sets = await w.template(await w.order(30, "SET"));
    expect(sets.lines[0]).toMatchObject({ suggestedQty: null, need: { total: null, formula: "Needs a conversion from SET to labels" } });
  });

  it("previews a card before it is ordered and validates the query and the allowance", async () => {
    const w = await world();
    const id = await w.draft({ ...w.spec, ...ALLOWED(w.sons) });
    const url = `/products/${w.productId}/cards/${id}/material-requirement`;
    const r = (await w.a.get(`${url}?qty=60000`).expect(200)).body.data;
    expect(r.lines.map((l: { total: string }) => l.total)).toEqual(["896.346", "775.62"]);
    await w.a.get(`${url}?qty=0`).expect(422);
    await w.a.get(`${url}?qty=5&uom=YARD`).expect(422);
    for (const bad of [{ setupWasteM: -1 }, { runningWastePct: 101 }, { runningWastePct: 1.00001 }]) {
      const e = await w.a.patch(`/products/${w.productId}/cards/${id}`, { spec: { ...w.spec, processDetail: [{ seq: 1, ...bad }] } }).expect(422);
      expect(e.body.issues[0].path).toBe(`spec.processDetail.0.${Object.keys(bad)[0]}`);
    }
  });

  it("refuses to release an allowance for a step the routine doesn't have", async () => {
    const w = await world();
    const id = await w.draft({ ...w.spec, processDetail: [{ seq: 5, setupWasteM: 10 }] });
    const e = await w.release(id, 422);
    expect(e.body.code).toBe("CARD_INCOMPLETE");
    expect(e.body.title).toContain("step 5, which is not in the routine");
    const draft = (await w.a.get(`/products/${w.productId}`).expect(200)).body.data.draft;
    expect(draft.releaseProblems).toEqual(["Waste allowance is set for step 5, which is not in the routine"]);
  });
});
