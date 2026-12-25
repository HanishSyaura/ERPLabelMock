import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { dateColumn } from "../src/lib/day";
import { setupDb } from "./db-helpers";

/** Dashboards of Sales, WMS and Configuration (clock: 2026-11-10). */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
const get = async (api: Api, area: string) => (await api.get(`/dashboard/${area}`).expect(200)).body.data;

async function partCode(admin: Api) {
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f80" } }).png().toBuffer();
  const fileId = (await admin.upload("label.png", png).expect(201)).body.data.file.id;
  return (await admin.post("/boms", { customerCode: "A012", fileId, labelDescription: "Lid label" }).expect(201)).body.data as { id: string; fatherCode: string };
}

describe("sales dashboard", () => {
  it("counts drafts and says which open lines are overdue, late or not in production", async () => {
    const user = await t.createAdmin();
    const admin = await t.login("admin");
    const bom = await partCode(admin);
    const customerId = (await t.db.customer.findUniqueOrThrow({ where: { code: "A012" } })).id;
    const by = { createdById: user.id, updatedById: user.id };
    await admin.post("/sales/quotations", { customerId, quoteDate: "2026-11-10", items: [{ bomId: bom.id, form: "SHEET", uom: "PCS", prices: [{ moq: 1, unitPrice: "0.08" }] }] }).expect(201);
    const made: { id: string; estimatedEnd: Date; status?: "CLOSED" | "CANCELLED" }[] = [];
    const pjo = async (estimatedEnd: string, status?: "CLOSED" | "CANCELLED") => {
      const { id } = (await admin.post("/planning/production-job-orders", { bomId: bom.id, orderQty: 100, uom: "PCS" }).expect(201)).body.data;
      made.push({ id, estimatedEnd: new Date(estimatedEnd), ...(status ? { status } : {}) });
      return id as string;
    };
    const line = (lineNo: number, day: string, pjoId: string) => ({ lineNo, bomId: bom.id, quantity: 100, uom: "PCS", deliveryDate: dateColumn(day), unitPrice: "0.08", pjoId });
    const order = (soNo: string, status: "DRAFT" | "CONFIRMED", lines: object[]) => t.db.salesOrder.create({ data: { soNo, status, orderDate: dateColumn("2026-11-01"), customerId, ...by, lines: { create: lines as never } } });
    await order("SO-1", "DRAFT", []);
    await order("SO-2", "CONFIRMED", [
      line(1, "2026-11-20", await pjo("2026-11-18T04:00:00")),
      line(2, "2026-11-15", await pjo("2026-11-17T04:00:00")),
      line(3, "2026-11-09", await pjo("2026-11-08T04:00:00")),
      line(4, "2026-11-25", await pjo("2026-11-18T04:00:00", "CANCELLED")),
      line(5, "2026-11-01", await pjo("2026-11-01T04:00:00", "CLOSED")),
    ]);
    // Last: every new order works out the estimates of the others again.
    for (const { id, ...data } of made) await t.db.productionJobOrder.update({ where: { id }, data });
    await t.db.deliveryOrder.create({ data: { doNo: "DO-1", customerName: "Test", createdAt: t.clock.now(), ...by } });

    const d = await get(admin, "sales");
    expect(d.quotations).toEqual({ draft: 1, issued: 0 });
    expect(d.orders).toMatchObject({ draft: 1, open: 4, overdue: 1, late: 1, notSent: 1 });
    expect(d.orders.rows.map((x: { deliveryDate: string; state: string }) => [x.deliveryDate, x.state])).toEqual([["2026-11-09", "OVERDUE"], ["2026-11-15", "LATE"], ["2026-11-20", "ON_TIME"], ["2026-11-25", "NOT_SENT"]]);
    expect(d.orders.rows[0]).toMatchObject({ soNo: "SO-2", partCode: bom.fatherCode, quantity: "100" });
    expect(d.deliveries).toMatchObject({ draft: 1, issuedToday: 0, rows: [{ doNo: "DO-1", cartons: 0 }] });
    expect(JSON.stringify(d)).not.toContain("rice");
  });
});

describe("wms dashboard", () => {
  it("lists requests by the day they are needed and what the supplier still owes", async () => {
    const user = await t.createAdmin();
    const admin = await t.login("admin");
    const bom = await partCode(admin);
    const materialId = (await admin.post("/materials", { code: "PP-80", description: "PP white 80", uom: "M2" }).expect(201)).body.data.id;
    const by = { createdById: user.id, updatedById: user.id };
    const mrs = async (mrsNo: string, wmsStatus: "REQUESTED" | "SHORT" | "READY", requiredDate?: string) => {
      const pjo = (await admin.post("/planning/production-job-orders", { splitJobs: true, bomId: bom.id, orderQty: 100, uom: "PCS", requiredDate }).expect(201)).body.data;
      const w = await t.db.workOrder.create({ data: { woNo: `WO-${mrsNo}`, pjoId: pjo.id, quantity: 100, uom: "PCS", ...by } as never });
      return t.db.materialRequisition.create({ data: { mrsNo, workOrderId: w.id, wmsStatus, ...by } });
    };
    await mrs("MRS-A", "REQUESTED");
    const b = await mrs("MRS-B", "SHORT", "2026-11-20");
    await mrs("MRS-C", "REQUESTED", "2026-11-12");
    await mrs("MRS-D", "READY", "2026-11-11");
    await t.db.demoStockLot.createMany({ data: [
      { materialId, lotRef: "L1", uom: "M2", status: "AVAILABLE", receivedQty: 10, onHandQty: 10, receivedAt: t.clock.now(), receivedById: user.id },
      { materialId, lotRef: "L2", uom: "M2", status: "AVAILABLE", receivedQty: 10, onHandQty: 0, receivedAt: t.clock.now(), receivedById: user.id },
      { materialId, lotRef: "L3", uom: "M2", status: "QC_HOLD", receivedQty: 5, onHandQty: 5, receivedAt: t.clock.now(), receivedById: user.id },
    ] });
    await t.db.purchaseRequest.create({ data: { prNo: "PR-1", mrsId: b.id, status: "OPEN", createdAt: t.clock.now(), ...by } });
    await t.db.purchaseRequest.create({ data: { prNo: "PR-2", mrsId: b.id, status: "RECEIVED", createdAt: t.clock.now(), ...by } });

    const d = await get(admin, "wms");
    expect(d.requests).toMatchObject({ requested: 2, short: 1, waiting: 0, ready: 1 });
    expect(d.requests.rows.map((x: { mrsNo: string }) => x.mrsNo)).toEqual(["MRS-C", "MRS-B", "MRS-A"]);
    expect(d.stock).toEqual({ available: 1, qcHold: 1, cartons: 0 });
    expect(d.purchaseRequests).toMatchObject({ open: 1, partlyReceived: 0, rows: [{ prNo: "PR-1", mrsNo: "MRS-B" }] });
    // The counts are those of the lists they open.
    expect((await admin.get("/wms/requests?status=REQUESTED").expect(200)).body.data).toHaveLength(2);
  });
});

describe("configuration dashboard", () => {
  it("shows users who can't work, failed sign-ins and changes without sign-ins", async () => {
    await t.createAdmin();
    const admin = await t.login("admin");
    await t.createUser("norole");
    await t.createUser("op1", ["PRODUCTION_OPERATOR"]);
    await t.anonymous.post("/auth/login").send({ username: "ghost", password: "x" });
    await t.db.user.update({ where: { username: "op1" }, data: { lockedUntil: new Date(t.clock.now().getTime() + 60_000) } });
    const role = (await admin.get("/roles").expect(200)).body.data.find((x: { code: string }) => x.code === "PRODUCTION_OPERATOR").id;
    await admin.post("/users", { username: "new1", fullName: "New one", password: "Test-password-123", roleIds: [role] }).expect(201);

    const d = await get(admin, "configuration");
    expect(d.users).toMatchObject({ active: 4, inactive: 0, signedIn: 1, noRole: [{ username: "norole" }], locked: [{ username: "op1" }] });
    expect(d.roles.find((x: { id: string }) => x.id === role)).toMatchObject({ users: 2 });
    expect(d.failedSignIns).toBe(1);
    expect(d.changes).toMatchObject([{ action: "USER_CREATED", recordRef: "new1", page: "users" }]);
    expect(Object.keys(d.changes[0])).not.toContain("next");

    // A session left alone counts until the idle time is over.
    await t.login("norole");
    expect((await get(admin, "configuration")).users.signedIn).toBe(2);
    t.clock.advance((t.config.SESSION_IDLE_MINUTES + 1) * 60_000);
    expect((await get(await t.login("admin"), "configuration")).users.signedIn).toBe(1);
  });

  it("leaves out what the user may not view", async () => {
    await t.createAdmin();
    await t.createUser("qc", ["QC_SUPERVISOR"]);
    await t.createUser("nobody");
    const qc = await t.login("qc");
    const d = await get(qc, "configuration");
    expect(Object.keys(d)).toEqual(expect.arrayContaining(["templates"]));
    expect(d.users ?? d.roles ?? d.failedSignIns ?? d.templates.documents).toBeUndefined();
    await qc.get("/dashboard/sales").expect(403);
    const nobody = await t.login("nobody");
    for (const area of ["sales", "wms", "configuration"]) await nobody.get(`/dashboard/${area}`).expect(403);
  });
});
