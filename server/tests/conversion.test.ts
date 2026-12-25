import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { CONVERT_UNITS, convertQuantity, type ConversionFacts } from "../src/modules/bom/conversion";
import { setupDb } from "./db-helpers";

/**
 * Unit conversion (labels, web metres, m², finished rolls, kg): the rules, and
 * the Master Card / Job Order endpoints that supply their data.
 */

// Die 3 × 2 = 6 UPS, 254 mm feed; 330 mm web of 160 gsm; 2,000 labels per roll.
const FACTS: ConversionFacts = { feedLengthMm: 254, actualUps: 6, labelsPerRoll: 2000, webWidthMm: 330, gsm: 160 };
const values = (r: { unit: string; value: string | null }[]) => Object.fromEntries(r.map((x) => [x.unit, x.value]));

describe("conversion rules", () => {
  it("converts labels to every unit and shows the working", () => {
    const r = convertQuantity(60_000, "PCS", FACTS);
    // 60,000 ÷ 6 × 0.254 m = 2,540 m; × 0.33 m = 838.2 m²; × 0.16 kg = 134.112 kg.
    expect(values(r)).toEqual({ PCS: "60000", M: "2540", M2: "838.2", ROLL: "30", KG: "134.112" });
    expect(r.find((x) => x.unit === "M")!.formula).toBe("60,000 labels ÷ 6 UPS × feed length 254 mm ÷ 1,000 = 2,540 m");
  });

  it("gives the same figures whichever unit was entered", () => {
    const expected = values(convertQuantity(60_000, "PCS", FACTS));
    for (const unit of CONVERT_UNITS) expect(values(convertQuantity(expected[unit]!, unit, FACTS))).toEqual(expected);
  });

  it("keeps part labels instead of rounding them away", () => {
    // 80 m of setup web ÷ 254 mm × 6 = 1,889.7638 labels.
    const r = convertQuantity(80, "M", FACTS);
    expect(values(r).PCS).toBe("1889.7638");
    expect(r.find((x) => x.unit === "PCS")!.formula).toBe("80 m × 1,000 ÷ feed length 254 mm × 6 UPS = 1,889.7638 labels");
  });

  it("never guesses: says which data is missing and still converts the rest", () => {
    const r = convertQuantity(4000, "PCS", { ...FACTS, gsm: null, feedLengthMm: null });
    expect(values(r)).toEqual({ PCS: "4000", M: null, M2: null, ROLL: "2", KG: null });
    expect(r.find((x) => x.unit === "KG")).toMatchObject({ missing: ["feed length", "gsm"], formula: "Needs feed length, gsm" });
    // Metres, m² and kg are the same web: no feed length or UPS needed between them.
    const web = convertQuantity(80, "M", { feedLengthMm: null, actualUps: null, labelsPerRoll: 2000, webWidthMm: 330, gsm: 160 });
    expect(values(web)).toEqual({ PCS: null, M: "80", M2: "26.4", ROLL: null, KG: "4.224" });
    expect(web.find((x) => x.unit === "KG")!.formula).toBe("80 m × width 330 mm ÷ 1,000 × 160 gsm ÷ 1,000 = 4.224 kg");
    expect(web.find((x) => x.unit === "PCS")!.missing).toEqual(["feed length", "actual UPS"]);
    // An entered unit that can't be read leaves every other unit empty.
    expect(values(convertQuantity(10, "KG", { ...FACTS, gsm: null }))).toEqual({ PCS: null, M: null, M2: null, ROLL: null, KG: "10" });
    // Zero is missing data, not a divisor.
    expect(values(convertQuantity(10, "M", { ...FACTS, feedLengthMm: 0 })).PCS).toBeNull();
  });
});

describe("conversion endpoints", () => {
  const t = setupDb();

  async function world() {
    await t.createAdmin();
    const admin = await t.login("admin");
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f80" } }).png().toBuffer();
    const bom = async (label: string, parts: string[]) => {
      const fileId = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
      const id = (await admin.post("/boms", { customerCode: "A012", fileId, labelDescription: label }).expect(201)).body.data.id as string;
      await admin.post(`/boms/${id}/son-codes`, { lines: parts.map((materialId) => ({ materialId, quantity: 1 })) }).expect(201);
      return id;
    };
    const ls = (await admin.post("/parts/categories", { code: "LS", name: "Label stock", kind: "LABEL_STOCK" }).expect(201)).body.data.id;
    const lam = (await admin.post("/parts/categories", { code: "LAM", name: "Laminate", kind: "LAMINATE" }).expect(201)).body.data.id;
    const film = (await admin.post("/materials", { code: "LAM300", description: "Gloss laminate", uom: "M2", categoryId: lam, widthMm: 300, gsm: 20 }).expect(201)).body.data.id;
    const stock = (await admin.post("/materials", { code: "PP330", description: "PP 330 mm", uom: "M2", categoryId: ls, widthMm: 330, gsm: 160 }).expect(201)).body.data.id;
    const ink = (await admin.post("/materials", { code: "INKC", description: "Ink cyan", uom: "KG" }).expect(201)).body.data.id;
    const process = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing", sequence: 10 }).expect(201)).body.data.id;
    const die = (await admin.post("/die-cuts", { code: "D-1", description: "80 x 120", dieType: "ROTARY_SOLID", labelWidthMm: 80, labelHeightMm: 120, across: 3, around: 2, gearTeeth: 80 }).expect(201)).body.data.id;

    const bomId = await bom("Mango front", [film, stock, ink]);
    const productId = (await admin.post("/materials", { description: "Mango", uom: "PCS", partType: "FINISHED_GOOD", bomId }).expect(201)).body.data.product.id as string;
    const spec = { labelWidthMm: 80, labelHeightMm: 120, customerCode: "C1", endUser: "Retail", across: 3, coreMm: 76, labelsPerRoll: 2000, winding: "3", dieCutId: die };
    const card = async (s: object, release = true) => {
      const id = (await admin.post(`/products/${productId}/cards`).expect(201)).body.data.id as string;
      await admin.patch(`/products/${productId}/cards/${id}`, { spec: s }).expect(200);
      if (release) await admin.post(`/products/${productId}/cards/${id}/release`).expect(200);
      return id;
    };
    const jobOrder = async (forBom: string) => {
      const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId: forBom, orderQty: 60_000, uom: "PCS" }).expect(201)).body.data.id;
      return (await admin.post("/planning/work-orders", { pjoId: pjo, quantity: 60_000, processIds: [process] }).expect(201)).body.data.id as string;
    };
    return { admin, bom, bomId, productId, spec, card, jobOrder, stock };
  }

  it("uses the label stock by default, another web part when asked, and refuses parts that aren't a web", async () => {
    const w = await world();
    const cardId = await w.card(w.spec);
    const url = `/products/${w.productId}/cards/${cardId}/conversion`;
    const r = (await w.admin.get(`${url}?qty=60000&unit=PCS`).expect(200)).body.data;
    expect(r).toMatchObject({ masterCard: { productCode: "A012-00001", revisionNo: 1 }, basis: { feedLengthMm: 254, actualUps: 6, labelsPerRoll: 2000 }, qty: "60000", unit: "PCS" });
    expect(r.webs.map((x: { materialCode: string }) => x.materialCode)).toEqual(["LAM300", "PP330"]);
    expect(r.webs.find((x: { sonCode: string }) => x.sonCode === r.sonCode).materialCode).toBe("PP330");
    expect(values(r.results)).toEqual({ PCS: "60000", M: "2540", M2: "838.2", ROLL: "30", KG: "134.112" });

    // Laminate: 2,540 m × 0.3 m = 762 m² × 20 gsm = 15.24 kg.
    const lam = (await w.admin.get(`${url}?qty=60000&unit=PCS&sonCode=${r.webs[0].sonCode}`).expect(200)).body.data;
    expect(values(lam.results)).toMatchObject({ M2: "762", KG: "15.24" });
    const bad = await w.admin.get(`${url}?qty=1&unit=PCS&sonCode=NOPE`).expect(422);
    expect(bad.body.issues[0].path).toBe("sonCode");

    for (const query of ["qty=0&unit=PCS", "qty=-5&unit=PCS", "qty=abc&unit=PCS", "qty=1&unit=LITRE"]) await w.admin.get(`${url}?${query}`).expect(422);
    await w.admin.get(`/products/${crypto.randomUUID()}/cards/${cardId}/conversion?qty=1&unit=PCS`).expect(404);
  });

  it("converts a Job Order with the Master Card revision frozen on its order, for handheld users too", async () => {
    const w = await world();
    await w.card(w.spec);
    const wo = await w.jobOrder(w.bomId);
    // A later revision with other rolls and UPS must not change the running order.
    await w.card({ ...w.spec, labelsPerRoll: 500, actualUps: 3 });
    await t.createUser("op", ["PRODUCTION_OPERATOR"]);
    const op = await t.login("op");
    const r = (await op.get(`/planning/work-orders/${wo}/conversion?qty=80&unit=M`).expect(200)).body.data;
    expect(r.masterCard.revisionNo).toBe(1);
    expect(values(r.results)).toMatchObject({ PCS: "1889.7638", M: "80", ROLL: "0.9449" });
    // The Master Card endpoint needs BOM access.
    await t.createUser("nobody", []);
    await (await t.login("nobody")).get(`/planning/work-orders/${wo}/conversion?qty=80&unit=M`).expect(403);
  });

  it("says plainly when the order has no Master Card", async () => {
    const w = await world();
    const wo = await w.jobOrder(await w.bom("No product", [w.stock]));
    const r = await w.admin.get(`/planning/work-orders/${wo}/conversion?qty=1&unit=PCS`).expect(422);
    expect(r.body.code).toBe("NO_MASTER_CARD");
  });
});
