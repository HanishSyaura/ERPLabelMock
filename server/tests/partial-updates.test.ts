import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, dayKey } from "../src/lib/day";
import { setupDb } from "./db-helpers";

/**
 * An update changes only what it was sent (`changes()`, lib/http.ts): a field left out keeps its
 * value, never its default and never empty. One test per record type: every optional field is
 * filled with something other than its default, one field is updated, the stored row is compared.
 */
const t = setupDb();
type Api = Awaited<ReturnType<typeof t.login>>;
type Row = Record<string, unknown>;
let admin: Api;

beforeEach(async () => {
  await t.createAdmin();
  admin = await t.login("admin");
});

const create = async (path: string, body: object) => (await admin.post(path, body).expect(201)).body.data as { id: string };
const plain = (row: unknown) => {
  const { updatedAt: _at, updatedById: _by, ...rest } = JSON.parse(JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) as Row;
  return rest;
};
/** `filled` = fields that must hold a value first, so the comparison can't pass on empty ones. */
async function keepsTheRest(read: () => Promise<unknown>, filled: string[], path: string, change: Row) {
  const before = plain(await read());
  for (const k of filled) expect(before[k], `${k} must be filled before the update`).not.toBeNull();
  await admin.patch(path, change).expect(200);
  const after = plain(await read());
  for (const k of Object.keys(change)) expect(after[k], k).toEqual(change[k]);
  expect(after).toEqual({ ...before, ...change });
}

const process = (code = "PRINT") => create("/planning/processes", { code, name: code, sequence: 10 });
const category = async () => create("/planning/machine-categories", { code: "FLEXO", name: "Flexo", description: "Presses", processIds: [(await process()).id] });
const machine = async () => create("/planning/machines", { code: "FX-01", name: "Press 1", categoryId: (await category()).id, description: "8 colours", location: "Hall A", remarks: "Serviced", maxWebWidthMm: 330, colourStations: 8, minRepeatMm: 200, maxRepeatMm: 600 });
async function label() {
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#f00" } }).png().toBuffer();
  const fileId = (await admin.upload("label.png", png).expect(201)).body.data.file.id as string;
  const stock = await create("/materials", { code: "PP330", description: "PP white", uom: "M2" });
  const bom = await create("/boms", { customerCode: "A012", fileId, labelDescription: "Juice label" });
  await admin.post(`/boms/${bom.id}/son-codes`, { lines: [{ materialId: stock.id, quantity: 12, uom: "M2", remarks: "Face" }] }).expect(201);
  return bom.id;
}

describe("an update keeps what it wasn't sent: master data", () => {
  it("unit of measure", async () => {
    const body = { name: "Drum", kind: "WEIGHT", decimals: 3 };
    const { id } = await create("/master-data/uoms", { code: "DRUM", ...body });
    await keepsTheRest(() => t.db.unitOfMeasure.findUniqueOrThrow({ where: { id } }), Object.keys(body), `/master-data/uoms/${id}`, { name: "Drum 200 L" });
  });

  it("customer", async () => {
    const body = { name: "Acme", shortName: "AC", address: "1 Road", country: "MY", contactName: "Aina", phone: "123", email: "a@example.com", paymentTerms: "30 days", packingNote: "Pallet", salesMayApproveSample: true, overDeliveryPct: 5, underDeliveryPct: 2, aql: "0.65", coaRequired: true, labelsPerRoll: 1000, coreMm: 76, winding: "3", maxSplicesPerRoll: 1, remarks: "Key account" };
    const { id } = await create("/master-data/customers", { code: "ACME", ...body });
    const read = () => t.db.customer.findUniqueOrThrow({ where: { id } });
    await keepsTheRest(read, Object.keys(body), `/master-data/customers/${id}`, { phone: "456" });
    // Sent empty = cleared, as before.
    await admin.patch(`/master-data/customers/${id}`, { remarks: "", email: null, coaRequired: false }).expect(200);
    expect(await read()).toMatchObject({ remarks: null, email: null, coaRequired: false, salesMayApproveSample: true, address: "1 Road" });
  });

  it("end user", async () => {
    const customerId = (await t.db.customer.findFirstOrThrow()).id;
    const body = { name: "Retail", customerId, industry: "Food", requirements: "Halal logo", remarks: "North" };
    const { id } = await create("/master-data/end-users", { code: "EU1", ...body });
    await keepsTheRest(() => t.db.endUser.findUniqueOrThrow({ where: { id } }), Object.keys(body), `/master-data/end-users/${id}`, { name: "Retail shops" });
  });

  it("supplier", async () => {
    const body = { name: "Films", supplies: "PP film", address: "2 Road", country: "MY", contactName: "Lee", phone: "123", email: "s@example.com", leadTimeDays: 14, remarks: "Approved" };
    const { id } = await create("/master-data/suppliers", { code: "SUP1", ...body });
    await keepsTheRest(() => t.db.supplier.findUniqueOrThrow({ where: { id } }), Object.keys(body), `/master-data/suppliers/${id}`, { leadTimeDays: 21 });
  });

  it("warehouse and storage location", async () => {
    const { id } = await create("/master-data/warehouses", { code: "TOOL", name: "Tool room", kind: "OTHER", description: "Dies" });
    await keepsTheRest(() => t.db.warehouse.findUniqueOrThrow({ where: { id } }), ["kind", "description"], `/master-data/warehouses/${id}`, { name: "Tool store" });
    const loc = await create(`/master-data/warehouses/${id}/locations`, { code: "R-1", description: "Top shelf" });
    await keepsTheRest(() => t.db.storageLocation.findUniqueOrThrow({ where: { id: loc.id } }), ["description"], `/master-data/locations/${loc.id}`, { status: "INACTIVE" });
  });

  it("part category and part group", async () => {
    const cat = await create("/parts/categories", { code: "FOILS", name: "Foils", kind: "FOIL", description: "Hot foil" });
    await keepsTheRest(() => t.db.partCategory.findUniqueOrThrow({ where: { id: cat.id } }), ["description"], `/parts/categories/${cat.id}`, { name: "Foil" });
    const group = await create("/parts/groups", { code: "GOLD", name: "Gold", categoryId: cat.id, description: "Gold foils" });
    await keepsTheRest(() => t.db.partGroup.findUniqueOrThrow({ where: { id: group.id } }), ["description"], `/parts/groups/${group.id}`, { name: "Gold foil" });
  });

  it("product (a section of its page saves only its own fields)", async () => {
    const body = { description: "PP white", uom: "M2", specification: "80 µm", source: "Import", remarks: "Dry store", faceFinish: "Gloss", adhesive: "Acrylic", liner: "Glassine", colour: "White", system: "UV", supplierName: "Films", supplierPartNo: "F-80", certifications: "FSC", materialType: "PP", tariffCode: "3919", customCode: "C-1", controlPoint: "IQC", widthMm: 330, lengthM: 1000, thicknessMicron: 80, gsm: 72, coreIdMm: 76, shelfLifeDays: 365, pcsPerRoll: 1000, packQty: 10, cartonsPerPallet: 40, overReceivePct: 5, requireIqc: true, leadTimeDays: 14 };
    const { id } = await create("/materials", { code: "PP80", ...body });
    await keepsTheRest(() => t.db.material.findUniqueOrThrow({ where: { id } }), Object.keys(body), `/materials/${id}`, { leadTimeDays: 21 });
  });

  it("die", async () => {
    const wh = await create("/master-data/warehouses", { code: "TOOL", name: "Tool room", kind: "OTHER" });
    await create(`/master-data/warehouses/${wh.id}/locations`, { code: "R-1" });
    const body = { description: "80 x 50", dieType: "ROTARY_SOLID", cutType: "THROUGH_CUT", shape: "ROUNDED_RECTANGLE", labelWidthMm: 80, labelHeightMm: 50, cornerRadiusMm: 3, across: 3, around: 6, gapAcrossMm: 3, gapAroundMm: 3.175, gearTeeth: 96, repeatMm: 304.8, condition: "WORN", location: "TOOL/R-1", supplierName: "Dies Ltd", remarks: "Sharpened once" };
    const { id } = await create("/die-cuts", { code: "D-1", ...body });
    await keepsTheRest(() => t.db.dieCut.findUniqueOrThrow({ where: { id } }), Object.keys(body), `/die-cuts/${id}`, { condition: "GOOD" });
  });

  it("print tool", async () => {
    const body = { description: "Anilox 400", lineCount: 400, cellVolume: 3.5, thicknessMm: 2, repeatMm: 300, condition: "WORN", colourName: "Cyan", supplierName: "Rolls Ltd", maxImpressions: 1_000_000, remarks: "Cleaned" };
    const { id } = await create("/print-tools", { code: "AX-1", toolType: "ANILOX", ...body });
    const read = () => t.db.printTool.findUniqueOrThrow({ where: { id } });
    const kept = Object.entries(plain(await read())).flatMap(([k, v]) => (k in body && v !== null ? [k] : []));
    expect(kept).toEqual(expect.arrayContaining(["lineCount", "cellVolume", "supplierName", "remarks"]));
    await keepsTheRest(read, kept, `/print-tools/${id}`, { condition: "GOOD" });
  });

  it("colour standard", async () => {
    const { id } = await create("/colour-standards", { code: "CY", name: "Cyan", reference: "Pantone C", customerName: "Acme", remarks: "Front", labL: 55, labA: -37, labB: -50, illuminant: "D50", observer: "2" });
    await keepsTheRest(() => t.db.colourStandard.findUniqueOrThrow({ where: { id } }), ["reference", "customerName", "remarks"], `/colour-standards/${id}`, { name: "Cyan front" });
  });
});

describe("an update keeps what it wasn't sent: production masters", () => {
  it("process", async () => {
    const { id } = await create("/planning/processes", { code: "CUT", name: "Cut", description: "Die cutting", sequence: 30, rejectWarnPct: 2, rejectApprovalPct: 5, unaccountedWarnPct: 3, usesDie: true, requireFirstArticle: true });
    await keepsTheRest(() => t.db.process.findUniqueOrThrow({ where: { id } }), ["description", "rejectWarnPct"], `/planning/processes/${id}`, { name: "Die cut" });
  });

  it("machine category", async () => {
    const { id } = await category();
    const read = () => t.db.machineCategory.findUniqueOrThrow({ where: { id }, include: { processes: true } });
    expect((await read()).processes).toHaveLength(1);
    await keepsTheRest(read, ["description"], `/planning/machine-categories/${id}`, { name: "Flexo press" });
  });

  it("machine", async () => {
    const { id } = await machine();
    await keepsTheRest(() => t.db.machine.findUniqueOrThrow({ where: { id } }), ["description", "location", "remarks", "maxWebWidthMm", "colourStations", "minRepeatMm", "maxRepeatMm"], `/planning/machines/${id}`, { name: "Press one" });
  });

  it("shift", async () => {
    const { id } = await create("/planning/shifts", { code: "DAY", name: "Day", startTime: "08:00", endTime: "20:00", weekdays: [1, 2, 3, 4, 5, 6], breaks: [{ name: "Lunch", start: "12:30", end: "13:30", machineRuns: true }] });
    await keepsTheRest(() => t.db.shift.findUniqueOrThrow({ where: { id } }), ["breaks", "weekdays"], `/planning/shifts/${id}`, { name: "Day shift" });
  });

  it("handheld device", async () => {
    const m = await machine();
    const id = "dev-handheld-0001";
    await admin.get("/shopfloor/device").set("X-Device-Id", id).expect(200);
    const read = () => t.db.handheldDevice.findUniqueOrThrow({ where: { id } });
    await admin.patch(`/planning/handheld-devices/${id}`, { name: "Press handheld" }).expect(200);
    await keepsTheRest(read, ["name"], `/planning/handheld-devices/${id}`, { assignedMachineId: m.id });
    await keepsTheRest(read, ["assignedMachineId"], `/planning/handheld-devices/${id}`, { name: "FX handheld" });
  });

  it("routine", async () => {
    const { id } = await create("/shopfloor/routines", { code: "R1", name: "Print", description: "Standard route", processIds: [(await process()).id] });
    const read = () => t.db.routine.findUniqueOrThrow({ where: { id }, include: { steps: true } });
    expect((await read()).steps).toHaveLength(1);
    await keepsTheRest(read, ["description"], `/shopfloor/routines/${id}`, { status: "INACTIVE" });
  });

  it("maintenance plan", async () => {
    const m = await machine();
    const { id } = await create("/maintenance/plans", { machineId: m.id, title: "Service", intervalDays: 30, intervalHours: 200, checklist: ["Grease"], nextDueDate: addDays(dayKey(t.clock.now()), 10) });
    await keepsTheRest(() => t.db.maintenancePlan.findUniqueOrThrow({ where: { id } }), ["intervalHours", "hoursFrom", "nextDueDate"], `/maintenance/plans/${id}`, { title: "Monthly service" });
  });
});

describe("an update keeps what it wasn't sent: orders and materials", () => {
  it("material of a Part Code", async () => {
    const bomId = await label();
    const line = async () => (await admin.get(`/boms/${bomId}`).expect(200)).body.data.components[0] as Row;
    const before = await line();
    expect(before).toMatchObject({ quantity: "12", uom: "M2", remarks: "Face" });
    const path = `/boms/${bomId}/son-codes/${before.sonCodeId}`;
    await admin.patch(path, { remarks: "Face stock" }).expect(200);
    expect(await line()).toMatchObject({ quantity: "12", uom: "M2", remarks: "Face stock", materialId: before.materialId });
    await admin.patch(path, { quantity: null }).expect(200);
    expect(await line()).toMatchObject({ quantity: null, uom: "M2", remarks: "Face stock" });
  });

  it("Production Job Order and Job Order", async () => {
    const bomId = await label();
    const step = await process();
    const body = { orderQty: 1000, uom: "PCS", requiredDate: "2026-12-01", priority: "HIGH", customerRef: "Acme", productRef: "Juice", salesOrderRef: "SO-1", customerPoRef: "PO-1", remarks: "Rush" };
    const pjo = await create("/planning/production-job-orders", { splitJobs: true, bomId, ...body });
    await keepsTheRest(() => t.db.productionJobOrder.findUniqueOrThrow({ where: { id: pjo.id } }), Object.keys(body), `/planning/production-job-orders/${pjo.id}`, { customerPoRef: "PO-2" });
    const wo = await create("/planning/work-orders", { pjoId: pjo.id, quantity: 500, plannedDate: "2026-11-20", priority: "URGENT", remarks: "First half", processIds: [step.id] });
    const read = () => t.db.workOrder.findUniqueOrThrow({ where: { id: wo.id }, include: { processes: true } });
    expect((await read()).processes).toHaveLength(1);
    await keepsTheRest(read, ["plannedDate", "remarks"], `/planning/work-orders/${wo.id}`, { priority: "LOW" });
  });

  it("sample request", async () => {
    const body = { source: "CUSTOMER", reason: "COLOUR_MATCHING", sampleType: "COLOUR_PROOF", description: "Match the red", customerName: "Acme", customerRef: "REF-1", quantity: 20, uom: "PCS", requiredDate: "2026-12-01", priority: "URGENT", requirements: "Gloss" };
    const { id } = await create("/samples", body);
    await keepsTheRest(() => t.db.sampleRequest.findUniqueOrThrow({ where: { id } }), Object.keys(body), `/samples/${id}`, { description: "Match the old red" });
  });
});

describe("an update keeps what it wasn't sent: quality and users", () => {
  it("defect", async () => {
    const { id } = await create("/qc/defects", { code: "SCUFF", name: "Scuffing", category: "PRINT", severity: "CRITICAL", appliesIqc: false, appliesOqc: true, appliesProduction: false, description: "Rubbed ink" });
    await keepsTheRest(() => t.db.defectCode.findUniqueOrThrow({ where: { id } }), ["description"], `/qc/defects/${id}`, { name: "Scuffed" });
  });

  it("inspection template", async () => {
    const cat = await create("/parts/categories", { code: "FOILS", name: "Foils", kind: "FOIL" });
    const { id } = await create("/qc/inspection-templates", { code: "IQC-1", name: "Incoming", type: "IQC", partCategoryId: cat.id, acceptRejectQty: 2, items: [{ label: "Clean", kind: "PASS_FAIL", required: false }] });
    await keepsTheRest(() => t.db.inspectionTemplate.findUniqueOrThrow({ where: { id } }), ["partCategoryId", "acceptRejectQty", "items"], `/qc/inspection-templates/${id}`, { name: "Incoming film" });
  });

  it("label template", async () => {
    const { id } = await create("/qc/label-templates", { code: "MC-1", name: "Machine", type: "MACHINE", widthMm: 60, heightMm: 40, fields: ["machineCode"], barcode: "QR", isDefault: true });
    await keepsTheRest(() => t.db.labelTemplate.findUniqueOrThrow({ where: { id } }), ["barcodeField", "fields"], `/qc/label-templates/${id}`, { name: "Machine label" });
  });

  it("NCR", async () => {
    const body = { severity: "CRITICAL", title: "Labels peel", description: "Adhesive fails", customerName: "Acme", customerRef: "C-1", containment: "Lot held", qty: 200, uom: "PCS" };
    const { id } = await create("/qc/ncrs", { source: "CUSTOMER", ...body });
    await keepsTheRest(() => t.db.ncr.findUniqueOrThrow({ where: { id } }), Object.keys(body), `/qc/ncrs/${id}`, { rootCause: "Wrong adhesive lot" });
  });

  it("user", async () => {
    const { id } = await t.createUser("aina");
    await admin.patch(`/users/${id}`, { email: "aina@example.com", employeeNo: "E-1" }).expect(200);
    await keepsTheRest(() => t.db.user.findUniqueOrThrow({ where: { id } }), ["email", "employeeNo"], `/users/${id}`, { fullName: "Aina B" });
  });
});
