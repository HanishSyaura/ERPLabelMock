import { beforeEach, describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/** Supporting references: Unit of Measure, Customer, Supplier, Warehouse + locations. */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
let admin: Api;
let op: Api;
let qc: Api;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
  await t.createUser("op", ["PRODUCTION_OPERATOR"]);
  op = await t.login("op");
  await t.createUser("qc", ["QC_INSPECTOR"]);
  qc = await t.login("qc");
});

describe("Unit of Measure", () => {
  it("starts with the default units, adds new ones and blocks unknown or inactive units on new records", async () => {
    const list = (await admin.get("/master-data/uoms").expect(200)).body.data;
    expect(list.map((u: { code: string }) => u.code)).toEqual(expect.arrayContaining(["PCS", "ROLL", "M2", "KG", "CTN"]));

    // Unknown unit on a part / PJO is refused.
    expect((await admin.post("/materials", { code: "P1", description: "x", uom: "BAG" }).expect(422)).body.issues[0]).toMatchObject({ path: "uom", message: expect.stringContaining("not in the Unit of Measure master") });
    const bag = (await admin.post("/master-data/uoms", { code: "bag", name: "Bags", kind: "PACK" }).expect(201)).body.data;
    expect(bag).toMatchObject({ code: "BAG", decimals: 0, status: "ACTIVE" });
    const part = (await admin.post("/materials", { code: "P1", description: "x", uom: "bag" }).expect(201)).body.data;
    expect(part.uom).toBe("BAG");
    expect((await admin.get("/materials/uoms").expect(200)).body.data.map((u: { code: string }) => u.code)).toContain("BAG");

    // Inactive: not offered, refused on new records, kept on the part that has it.
    await admin.put(`/master-data/uoms/${bag.id}/status`, { status: "INACTIVE" }).expect(200);
    expect((await admin.get("/materials/uoms").expect(200)).body.data.map((u: { code: string }) => u.code)).not.toContain("BAG");
    expect((await admin.post("/materials", { code: "P2", description: "y", uom: "BAG" }).expect(422)).body.issues[0].message).toContain("inactive");
    await admin.patch(`/materials/${part.id}`, { uom: "BAG", description: "x2" }).expect(200);
    expect((await admin.patch(`/materials/${part.id}`, { uom: "BAGS" }).expect(422)).body.issues[0].path).toBe("uom");

    // Codes are unique and immutable.
    expect((await admin.post("/master-data/uoms", { code: "PCS", name: "Again" }).expect(422)).body.issues[0].path).toBe("code");
    const edited = (await admin.patch(`/master-data/uoms/${bag.id}`, { code: "SACK", name: "Bag (25 kg)" }).expect(200)).body.data;
    expect(edited).toMatchObject({ code: "BAG", name: "Bag (25 kg)" });

    // Viewing is broad; maintaining needs bom.material.manage.
    await op.get("/master-data/uoms").expect(200);
    await op.post("/master-data/uoms", { code: "X", name: "X" }).expect(403);
    const audit = await t.db.auditLog.findMany({ where: { entityType: "uom" }, orderBy: { id: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(["UOM_CREATED", "UOM_DEACTIVATED", "UOM_UPDATED"]);
  });
});

describe("Customer and Supplier", () => {
  it("keeps codes unique, validates contacts, searches and audits", async () => {
    const c = (await admin.post("/master-data/customers", { code: "c-fv", name: "Fresh Valley Sdn Bhd", shortName: "Fresh Valley", email: "", packingNote: "12 rolls per carton" }).expect(201)).body.data;
    expect(c).toMatchObject({ code: "C-FV", email: null, status: "ACTIVE" });
    expect((await admin.post("/master-data/customers", { code: "C-FV", name: "Other" }).expect(422)).body.issues[0].path).toBe("code");
    expect((await admin.post("/master-data/customers", { code: "C-2", name: "Other", email: "not-an-email" }).expect(422)).body.issues[0].path).toBe("email");
    await admin.patch(`/master-data/customers/${c.id}`, { phone: "+60 3-1234 5678" }).expect(200);
    expect((await qc.get("/master-data/customers?q=fresh").expect(200)).body.data).toHaveLength(1);
    expect((await qc.get("/master-data/customers?status=INACTIVE").expect(200)).body.data).toHaveLength(0);

    const s = (await admin.post("/master-data/suppliers", { code: "AD", name: "Avery Dennison", supplies: "Label stock", leadTimeDays: 21 }).expect(201)).body.data;
    expect(s).toMatchObject({ code: "AD", leadTimeDays: 21 });
    expect((await admin.post("/master-data/suppliers", { code: "UPM", name: "UPM", leadTimeDays: -1 }).expect(422)).body.issues[0].path).toBe("leadTimeDays");
    await admin.put(`/master-data/suppliers/${s.id}/status`, { status: "INACTIVE" }).expect(200);
    expect((await admin.get("/master-data/suppliers?status=ACTIVE").expect(200)).body.data).toHaveLength(0);

    const audit = await t.db.auditLog.findMany({ where: { module: "masterdata" }, orderBy: { id: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(["CUSTOMER_CREATED", "CUSTOMER_UPDATED", "SUPPLIER_CREATED", "SUPPLIER_DEACTIVATED"]);
  });
});

describe("Warehouse and locations", () => {
  it("holds locations per warehouse and only lets Location Qty use active ones", async () => {
    const wh = (await admin.post("/master-data/warehouses", { code: "wh1", name: "Main store", kind: "RAW_MATERIAL" }).expect(201)).body.data;
    expect(wh).toMatchObject({ code: "WH1", locations: [] });
    const a1 = (await admin.post(`/master-data/warehouses/${wh.id}/locations`, { code: "a-01-01", description: "Rack A, level 1" }).expect(201)).body.data;
    expect(a1.code).toBe("A-01-01");
    expect((await admin.post(`/master-data/warehouses/${wh.id}/locations`, { code: "A-01-01" }).expect(422)).body.issues[0].path).toBe("code");
    // The same location code in another warehouse is fine.
    const wh2 = (await admin.post("/master-data/warehouses", { code: "QA", name: "Quarantine", kind: "QUARANTINE" }).expect(201)).body.data;
    await admin.post(`/master-data/warehouses/${wh2.id}/locations`, { code: "A-01-01" }).expect(201);
    const listed = (await qc.get("/master-data/warehouses").expect(200)).body.data;
    expect(listed.find((w: { code: string }) => w.code === "WH1").locations).toEqual([expect.objectContaining({ code: "A-01-01", status: "ACTIVE" })]);

    const part = (await admin.post("/materials", { code: "PP80", description: "PP 80", uom: "M2" }).expect(201)).body.data;
    const row = (await admin.post(`/materials/${part.id}/locations`, { warehouseCode: "WH1", locationCode: "A-01-01", lotNo: "L1", qty: 100 }).expect(201)).body.data.id;

    // An inactive location can't take new stock rows; the existing row stays editable.
    await admin.patch(`/master-data/locations/${a1.id}`, { status: "INACTIVE" }).expect(200);
    expect((await admin.post(`/materials/${part.id}/locations`, { warehouseCode: "WH1", locationCode: "A-01-01", lotNo: "L2", qty: 5 }).expect(422)).body.issues[0].message).toContain("inactive");
    await admin.patch(`/materials/${part.id}/locations/${row}`, { qty: 90 }).expect(200);
    // Moving the row to another warehouse checks the target.
    expect((await admin.patch(`/materials/${part.id}/locations/${row}`, { warehouseCode: "NOPE" }).expect(422)).body.issues[0].path).toBe("warehouseCode");
    await admin.patch(`/materials/${part.id}/locations/${row}`, { warehouseCode: "QA" }).expect(200);

    await admin.put(`/master-data/warehouses/${wh2.id}/status`, { status: "INACTIVE" }).expect(200);
    expect((await admin.post(`/materials/${part.id}/locations`, { warehouseCode: "QA", locationCode: "A-01-01", lotNo: "L3", qty: 1 }).expect(422)).body.issues[0].message).toContain("inactive");
    await op.post(`/master-data/warehouses/${wh.id}/locations`, { code: "B-01" }).expect(403);
  });
});

describe("End User", () => {
  it("lists end users, optionally under an active customer", async () => {
    const fv = (await admin.post("/master-data/customers", { code: "C-FV", name: "Fresh Valley Sdn Bhd" }).expect(201)).body.data;
    const eu = (await admin.post("/master-data/end-users", { code: "fv-retail", name: "Fresh Valley retail", customerId: fv.id, industry: "Food & beverage" }).expect(201)).body.data;
    expect(eu).toMatchObject({ code: "FV-RETAIL", customer: { code: "C-FV" } });
    expect((await admin.post("/master-data/end-users", { code: "FV-RETAIL", name: "Again" }).expect(422)).body.issues[0].path).toBe("code");
    expect((await admin.post("/master-data/end-users", { code: "X1", name: "X", customerId: "00000000-0000-4000-8000-000000000000" }).expect(422)).body.issues[0].path).toBe("customerId");
    // Without a customer is fine (e.g. a general market).
    await admin.post("/master-data/end-users", { code: "HOSP", name: "Hospitals and clinics", industry: "Pharmaceutical" }).expect(201);

    // An inactive customer can't take new end users; the existing link stays editable.
    await admin.put(`/master-data/customers/${fv.id}/status`, { status: "INACTIVE" }).expect(200);
    expect((await admin.post("/master-data/end-users", { code: "FV-2", name: "FV export", customerId: fv.id }).expect(422)).body.issues[0].message).toContain("inactive");
    await admin.patch(`/master-data/end-users/${eu.id}`, { customerId: fv.id, requirements: "Halal logo on every label" }).expect(200);

    expect((await qc.get("/master-data/end-users?q=retail").expect(200)).body.data).toHaveLength(1);
    await op.post("/master-data/end-users", { code: "Y", name: "Y" }).expect(403);
  });
});
