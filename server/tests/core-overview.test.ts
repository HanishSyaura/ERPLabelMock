import { describe, expect, it } from "vitest";
import { setupDb } from "./db-helpers";

/**
 * Core Dashboard (GET /master-data/overview): counts per master, what is missing and
 * stops another function, latest changes; each only for masters the user may view.
 */
const t = setupDb();
type Item = { key: string; page: string; count: number; records: { id: string | null; label: string }[] };

describe("core overview", () => {
  it("counts masters and lists only what stops another function, until it is fixed", async () => {
    await t.createAdmin();
    const admin = await t.login("admin");
    const op = await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
    const get = async () => (await admin.get("/master-data/overview").expect(200)).body.data;
    const item = async (key: string) => ((await get()).attention as Item[]).find((a) => a.key === key);
    const count = async (page: string) => (await get()).masters.find((m: { page: string }) => m.page === page);

    // Nothing set up yet.
    expect(await item("no-shift")).toMatchObject({ page: "shift-calendar", count: 1, records: [] });
    expect(await item("no-production-defect")).toMatchObject({ count: 1 });
    expect((await item("no-inspection-template"))?.records.map((r) => r.label)).toEqual(["IQC", "OQC"]);
    expect((await item("reason-empty"))?.records.length).toBeGreaterThan(0);
    expect(await item("machine-no-speed")).toBeUndefined();

    const print = (await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201)).body.data.id;
    expect((await item("process-no-machine"))?.records).toEqual([{ id: null, label: "Printing" }]);
    const flexo = (await admin.post("/planning/machine-categories", { code: "FLEXO", name: "Flexo press", processIds: [print] }).expect(201)).body.data.id;
    // A category without a machine still can't do it, and needs no operator yet.
    expect(await item("process-no-machine")).toBeDefined();
    expect(await item("category-no-operator")).toBeUndefined();
    const fx1 = (await admin.post("/planning/machines", { code: "FX-01", name: "Flexo 1", categoryId: flexo }).expect(201)).body.data.id;
    expect(await item("process-no-machine")).toBeUndefined();
    expect((await item("machine-no-speed"))?.records).toEqual([{ id: null, label: "FX-01" }]);
    expect((await item("category-no-operator"))?.records).toEqual([{ id: null, label: "Flexo press" }]);
    await admin.put(`/planning/machines/${fx1}/rates`, { rates: [{ processId: print, rate: 100, rateUom: "PCS", ratePer: "MINUTE" }] }).expect(200);
    await admin.put(`/planning/machine-categories/${flexo}/operators`, { userIds: [op.id] }).expect(200);
    expect(await item("machine-no-speed")).toBeUndefined();
    expect(await item("category-no-operator")).toBeUndefined();

    await admin.post("/planning/shifts", { code: "DAY", name: "Day", startTime: "08:00", endTime: "17:00", weekdays: [1, 2, 3, 4, 5] }).expect(201);
    await admin.post("/qc/defects", { code: "D1", name: "Smudge", category: "PRINT", severity: "MAJOR" }).expect(201);
    expect(await item("no-shift")).toBeUndefined();
    expect(await item("no-production-defect")).toBeUndefined();

    const colour = { name: "Cyan", labL: 55, labA: -37, labB: -50, illuminant: "D50", observer: "2" };
    const std = (await admin.post("/colour-standards", { ...colour, code: "CY-1" }).expect(201)).body.data.id;
    await admin.post("/colour-standards", { ...colour, code: "CY-2", tolerance: 2 }).expect(201);
    expect((await item("colour-no-tolerance"))?.records).toEqual([{ id: std, label: "CY-1" }]);

    // Every record is counted, five are named; finished goods need no category here.
    for (let i = 1; i <= 6; i++) await admin.post("/materials", { code: `PP-${i}`, description: "PP white", uom: "M2" }).expect(201);
    await admin.post("/materials", { code: "FG-1", description: "Label", uom: "PCS", partType: "FINISHED_GOOD" }).expect(201);
    const parts = await item("material-no-category");
    expect(parts).toMatchObject({ count: 6 });
    expect(parts?.records.map((r) => r.label)).toEqual(["PP-1", "PP-2", "PP-3", "PP-4", "PP-5"]);
    expect(await count("product-master")).toEqual({ page: "product-master", active: 7, inactive: 0 });
    expect(await count("machine")).toEqual({ page: "machine", active: 1, inactive: 0 });
    expect(await count("handheld-device")).toEqual({ page: "handheld-device", active: 0, inactive: null });
  });

  it("shows the latest master changes, without old and new values or daily work", async () => {
    const adminUser = await t.createAdmin();
    const admin = await t.login("admin");
    await admin.post("/master-data/suppliers", { code: "S1", name: "Supplier one" }).expect(201);
    await admin.post("/materials", { code: "PP", description: "PP white", uom: "M2" }).expect(201);
    await t.db.auditLog.create({ data: { userId: adminUser.id, module: "masterdata", action: "PRINT_TOOL_USED", entityType: "print_tool", recordRef: "PL-1" } });
    const { changes } = (await admin.get("/master-data/overview").expect(200)).body.data;
    expect(changes.map((c: { action: string; page: string; recordRef: string }) => [c.action, c.page, c.recordRef])).toEqual([
      ["PART_CREATED", "product-master", "PP"],
      ["SUPPLIER_CREATED", "supplier-master", "S1"],
    ]);
    expect(changes[0]).toMatchObject({ userName: "User admin" });
    expect(Object.keys(changes[0])).not.toEqual(expect.arrayContaining(["previous"]));
    expect(Object.keys(changes[0])).not.toEqual(expect.arrayContaining(["next"]));
  });

  it("shows only the masters the user may view", async () => {
    await t.createAdmin();
    const admin = await t.login("admin");
    await admin.post("/planning/processes", { code: "PRINT", name: "Printing" }).expect(201);
    await admin.post("/master-data/suppliers", { code: "S1", name: "Supplier one" }).expect(201);
    await t.createUser("op1", ["PRODUCTION_OPERATOR"]); // bom.view only
    const op = await t.login("op1");
    const d = (await op.get("/master-data/overview").expect(200)).body.data;
    const pages = d.masters.map((m: { page: string }) => m.page);
    expect(pages).toContain("product-master");
    expect(pages).not.toContain("machine");
    expect(d.attention.every((a: Item) => pages.includes(a.page))).toBe(true);
    expect(d.changes.map((c: { page: string }) => c.page)).toEqual(["supplier-master"]);

    await t.createUser("nobody");
    await (await t.login("nobody")).get("/master-data/overview").expect(403);
    await t.anonymous.get("/master-data/overview").expect(401);
  });
});
