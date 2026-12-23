import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { renumberLabels } from "../src/modules/bom/art-no";
import { setupDb } from "./db-helpers";

const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let admin: Api;
let stock: string;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  await admin.post("/master-data/customers", { code: "B005", name: "Borneo Foods" }).expect(201);
  stock = (await admin.post("/materials", { code: "PP", description: "PP white", uom: "M2" }).expect(201)).body.data.id;
});

let shade = 0;
const artwork = async () => {
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: ++shade % 256, g: 9, b: 9 } } }).png().toBuffer();
  return (await admin.upload("a.png", png).expect(201)).body.data.file.id as string;
};
const newBom = async (customerCode: string | undefined, labelDescription: string) => admin.post("/boms", { customerCode, fileId: await artwork(), labelDescription });
const made = async (customerCode: string, name: string) => (await newBom(customerCode, name).then((r) => (expect(r.status).toBe(201), r))).body.data as { id: string; fatherCode: string };
const fg = (body: object) => admin.post("/materials", { description: "Label", uom: "PCS", partType: "FINISHED_GOOD", ...body });

describe("Art No = Part Code = customer code + running number", () => {
  it("counts per customer and needs an active customer of the Customer Master", async () => {
    expect((await made("A012", "One")).fatherCode).toBe("A012-00001");
    expect((await made("a012", "Two")).fatherCode).toBe("A012-00002");
    expect((await made("B005", "Three")).fatherCode).toBe("B005-00001");
    expect((await newBom("NOPE", "Four").then((r) => (expect(r.status).toBe(422), r))).body.issues[0].path).toBe("customerCode");
    expect((await newBom(undefined, "Four")).status).toBe(422);
    await t.db.customer.update({ where: { code: "B005" }, data: { status: "INACTIVE" } });
    expect((await newBom("B005", "Four")).status).toBe(422);
  });

  it("shows the next Part Code without taking it", async () => {
    const next = async (c: string) => (await admin.get(`/boms/next-part-code?customerCode=${c}`).expect(200)).body.data.partCode as string;
    expect(await next("B005")).toBe("B005-00001");
    expect(await next("B005")).toBe("B005-00001");
    expect((await made("B005", "One")).fatherCode).toBe("B005-00001");
    await admin.post("/materials", { code: "B005-00002", description: "Typed", uom: "PCS" }).expect(201);
    expect(await next("B005")).toBe("B005-00003");
    expect((await made("B005", "Two")).fatherCode).toBe("B005-00003");
    await admin.get("/boms/next-part-code?customerCode=NOPE").expect(422);
  });

  it("filters the labels by customer, Part Code, description and Master Card", async () => {
    await admin.post("/master-data/customers", { code: "A012-X", name: "Longer code" }).expect(201);
    const one = await made("A012", "Mango front");
    await made("A012", "Aloe tube");
    await made("B005", "Mango back");
    await made("A012-X", "Mango side");
    const product = (await fg({ bomId: one.id }).expect(201)).body.data.product.id as string;
    const codes = async (q: string) => ((await admin.get(`/boms?${q}&sort=fatherCode:asc`).expect(200)).body.data as { fatherCode: string }[]).map((b) => b.fatherCode);
    expect(await codes("customer=A012")).toEqual(["A012-00001", "A012-00002"]);
    expect(await codes("customer=A012-X")).toEqual(["A012-X-00001"]);
    expect(await codes("customer=A012&label=mango")).toEqual(["A012-00001"]);
    expect(await codes("partCode=00002")).toEqual(["A012-00002"]);
    expect(await codes("customer=A012&product=without")).toEqual(["A012-00002"]);
    expect(await codes("customer=NOPE")).toEqual([]);
    // One filter per column of the list.
    expect(await codes("product=unreleased")).toEqual(["A012-00001"]);
    expect(await codes("product=ready")).toEqual([]);
    expect(await codes("product=draft")).toEqual([]);
    expect(await codes("artworkRev=1&customer=B005")).toEqual(["B005-00001"]);
    expect(await codes("artworkRev=2")).toEqual([]);
    const pp = (await admin.post("/materials", { code: "PP-CLEAR", description: "Clear film", uom: "M2" }).expect(201)).body.data;
    await admin.post(`/boms/${one.id}/son-codes`, { lines: [{ materialId: pp.id }] }).expect(201);
    expect(await codes("material=clear film")).toEqual(["A012-00001"]);
    expect(await codes("material=pp-clear&customer=B005")).toEqual([]);
    const card = (await admin.post(`/products/${product}/cards`).expect(201)).body.data.id;
    expect(await codes("endUser=retail")).toEqual([]);
    await admin.patch(`/products/${product}/cards/${card}`, { spec: { endUser: "Retail shops" } }).expect(200);
    expect(await codes("endUser=retail")).toEqual(["A012-00001"]);
    expect(await codes("product=draft")).toEqual(["A012-00001"]);
    expect(await codes("uom=PCS")).toEqual(["A012-00001"]);
    expect(await codes("uom=ROLL")).toEqual([]);
    const shown = (await admin.get("/boms?partCode=A012-00001").expect(200)).body.data[0];
    expect(shown).toMatchObject({ product: { uom: "PCS", endUser: "Retail shops" }, materials: [{ sonCode: "A012-00001-01", code: "PP-CLEAR" }] });
    expect((await admin.get("/boms?partCode=A012-X").expect(200)).body.data[0]).toMatchObject({ customerName: "Longer code", product: null, materials: [] });
    await t.db.bom.update({ where: { id: one.id }, data: { updatedAt: new Date(2026, 0, 5, 23, 30) } });
    expect(await codes("updatedFrom=2026-01-05&updatedTo=2026-01-05")).toEqual(["A012-00001"]);
    expect(await codes("updatedTo=2026-01-04")).toEqual([]);
    await admin.get("/boms?updatedTo=yesterday").expect(422);
    await t.db.product.updateMany({ where: { bomId: one.id }, data: { status: "INACTIVE" } });
    expect(await codes("status=INACTIVE")).toEqual(["A012-00001"]);
    expect(await codes("status=ACTIVE&customer=A012")).toEqual(["A012-00002"]);
  });

  it("skips a number somebody already typed as a part code", async () => {
    await admin.post("/materials", { code: "A012-00001", description: "Typed", uom: "PCS" }).expect(201);
    expect((await made("A012", "One")).fatherCode).toBe("A012-00002");
  });

  it("gives the finished-good part the Art No, at once or when it is linked later", async () => {
    const a = await made("A012", "One");
    expect((await fg({ code: "FG-9", bomId: a.id }).expect(422)).body.issues[0].path).toBe("code");
    const part = (await fg({ bomId: a.id }).expect(201)).body.data;
    expect(part).toMatchObject({ code: a.fatherCode });
    expect(await t.db.product.findUniqueOrThrow({ where: { id: part.product.id } })).toMatchObject({ productCode: a.fatherCode });
    // The first card starts with the customer.
    await admin.post(`/products/${part.product.id}/cards`).expect(201);
    expect((await admin.get(`/products/${part.product.id}`).expect(200)).body.data.draft.spec).toMatchObject({ customerCode: "A012" });

    expect((await fg({}).expect(422)).body.issues[0].path).toBe("code");
    const b = await made("A012", "Two");
    const later = (await fg({ code: "FG-LATER" }).expect(201)).body.data;
    await admin.patch(`/materials/${later.id}`, { bomId: b.id }).expect(200);
    expect(await t.db.material.findUniqueOrThrow({ where: { id: later.id }, include: { product: true } })).toMatchObject({ code: b.fatherCode, product: { productCode: b.fatherCode } });
  });
});

describe("renumbering older labels", () => {
  /** A label as it was before the rule: BOM number, own part code, card rows with the old Component Codes. */
  async function oldLabel(artNo: string, partCode: string, customerCode: string | null) {
    const bom = await made("A012", `Label ${artNo}`);
    await admin.post(`/boms/${bom.id}/son-codes`, { lines: [{ materialId: stock, quantity: 1 }] }).expect(201);
    const part = (await fg({ bomId: bom.id }).expect(201)).body.data;
    await t.db.bom.update({ where: { id: bom.id }, data: { fatherCode: artNo } });
    await t.db.bomSonCode.updateMany({ where: { bomId: bom.id }, data: { sonCode: `${artNo}-01` } });
    await t.db.material.update({ where: { id: part.id }, data: { code: partCode } });
    await t.db.product.update({ where: { id: part.product.id }, data: { productCode: partCode } });
    const card = (await admin.post(`/products/${part.product.id}/cards`).expect(201)).body.data.id;
    await admin.patch(`/products/${part.product.id}/cards/${card}`, { spec: { customerCode, labelWidthMm: 10, labelHeightMm: 10, bomDetail: [{ sonCode: `${artNo}-01`, manualQpa: 0.02 }] } }).expect(200);
    return { bomId: bom.id, partId: part.id as string, productId: part.product.id as string, cardId: card as string };
  }

  it("shows first, then changes every code together, keeps the card and its quantities, and is safe to run again", async () => {
    const old = await oldLabel("BOM-000001", "FG-1", "B005");
    // Locked card: its rows can never be rewritten.
    await t.db.masterCardRevision.update({ where: { id: old.cardId }, data: { status: "RELEASED", releasedAt: t.clock.now() } });
    const frozen = (await t.db.masterCardRevision.findUniqueOrThrow({ where: { id: old.cardId } })).spec;

    const dry = await renumberLabels(t.db, t.clock.now(), false);
    expect(dry.changed).toEqual([{ from: "BOM-000001", partFrom: "FG-1", to: "B005-00001", label: "Label BOM-000001" }]);
    expect(await t.db.bom.findUniqueOrThrow({ where: { id: old.bomId } })).toMatchObject({ fatherCode: "BOM-000001" });
    expect(await t.db.numberSequence.findUnique({ where: { key: "ART:B005" } })).toBeNull();

    await renumberLabels(t.db, t.clock.now(), true);
    expect(await t.db.bom.findUniqueOrThrow({ where: { id: old.bomId }, include: { sonCodes: true, finishedPart: true, product: true } })).toMatchObject({
      fatherCode: "B005-00001",
      sonCodes: [{ sonCode: "B005-00001-01" }],
      finishedPart: { code: "B005-00001" },
      product: { productCode: "B005-00001" },
    });
    expect((await t.db.masterCardRevision.findUniqueOrThrow({ where: { id: old.cardId } })).spec).toEqual(frozen);
    const released = (await admin.get(`/products/${old.productId}`).expect(200)).body.data.released;
    expect(released.qpa).toEqual([expect.objectContaining({ sonCode: "B005-00001-01", qpa: 0.02, source: "MANUAL" })]);
    expect(await t.db.auditLog.count({ where: { action: "ART_NO_RENUMBERED" } })).toBe(2);

    expect((await renumberLabels(t.db, t.clock.now(), true)).changed).toEqual([]);
    expect((await made("B005", "Next")).fatherCode).toBe("B005-00002");
  });

  it("leaves a label alone when its customer is not in the Customer Master", async () => {
    const old = await oldLabel("BOM-000001", "FG-1", "Somebody else");
    const r = await renumberLabels(t.db, t.clock.now(), true);
    expect(r).toEqual({ changed: [], skipped: [{ artNo: "BOM-000001", partCode: "FG-1", label: "Label BOM-000001", customer: "Somebody else" }] });
    expect(await t.db.material.findUniqueOrThrow({ where: { id: old.partId } })).toMatchObject({ code: "FG-1" });
  });
});
