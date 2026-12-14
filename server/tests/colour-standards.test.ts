import { beforeEach, describe, expect, it } from "vitest";
import { compareColour, deltaE2000, screenPreview } from "../src/modules/masterdata/colour";
import { setupDb } from "./db-helpers";

/** CIEDE2000 and the Colour Standard Master (targets as immutable revisions). */

// Test data published with the formula (Sharma, Wu, Dalal 2005): L a b, L a b, ΔE00.
const PAIRS = [
  [50, 2.6772, -79.7751, 50, 0, -82.7485, 2.0425],
  [50, 3.1571, -77.2803, 50, 0, -82.7485, 2.8615],
  [50, 2.8361, -74.02, 50, 0, -82.7485, 3.4412],
  [50, -1.3802, -84.2814, 50, 0, -82.7485, 1.0],
  [50, -1.1848, -84.8006, 50, 0, -82.7485, 1.0],
  [50, -0.9009, -85.5211, 50, 0, -82.7485, 1.0],
  [50, 0, 0, 50, -1, 2, 2.3669],
  [50, -1, 2, 50, 0, 0, 2.3669],
  [50, 2.49, -0.001, 50, -2.49, 0.0009, 7.1792],
  [50, 2.49, -0.001, 50, -2.49, 0.001, 7.1792],
  [50, 2.49, -0.001, 50, -2.49, 0.0011, 7.2195],
  [50, 2.49, -0.001, 50, -2.49, 0.0012, 7.2195],
  [50, -0.001, 2.49, 50, 0.0009, -2.49, 4.8045],
  [50, -0.001, 2.49, 50, 0.001, -2.49, 4.8045],
  [50, -0.001, 2.49, 50, 0.0011, -2.49, 4.7461],
  [50, 2.5, 0, 50, 0, -2.5, 4.3065],
  [50, 2.5, 0, 73, 25, -18, 27.1492],
  [50, 2.5, 0, 61, -5, 29, 22.8977],
  [50, 2.5, 0, 56, -27, -3, 31.903],
  [50, 2.5, 0, 58, 24, 15, 19.4535],
  [50, 2.5, 0, 50, 3.1736, 0.5854, 1.0],
  [50, 2.5, 0, 50, 3.2972, 0, 1.0],
  [50, 2.5, 0, 50, 1.8634, 0.5757, 1.0],
  [50, 2.5, 0, 50, 3.2592, 0.335, 1.0],
  [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
  [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.263],
  [61.2901, 3.7196, -5.3901, 61.4292, 2.248, -4.962, 1.8731],
  [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
  [22.7233, 20.0904, -46.694, 23.0331, 14.973, -42.5619, 2.0373],
  [36.4612, 47.858, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
  [90.8027, -2.0831, 1.441, 91.1528, -1.6435, 0.0447, 1.4441],
  [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
  [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
  [2.0776, 0.0795, -1.135, 0.9033, -0.0636, -0.5514, 0.9082],
] as const;

describe("colour difference", () => {
  it("gives the published ΔE2000 for every test pair, in both directions", () => {
    for (const [l1, a1, b1, l2, a2, b2, expected] of PAIRS) {
      const x = { l: l1, a: a1, b: b1 };
      const y = { l: l2, a: a2, b: b2 };
      expect(deltaE2000(x, y).dE.toFixed(4)).toBe(expected.toFixed(4));
      expect(deltaE2000(y, x).dE.toFixed(4)).toBe(expected.toFixed(4));
    }
  });

  it("says which way the colour moved, and judges the figure that is shown", () => {
    const target = { l: 50, a: 10, b: -20 };
    expect(compareColour(target, target, 2)).toMatchObject({ deltaE: 0, direction: [], pass: true });
    const r = compareColour(target, { l: 51, a: 9, b: -18 }, 2);
    expect(r).toMatchObject({ dL: 1, da: -1, db: 2, direction: ["lighter", "greener", "yellower"] });
    expect(compareColour(target, { l: 51, a: 9, b: -18 }, r.deltaE).pass).toBe(true);
    expect(compareColour(target, { l: 51, a: 9, b: -18 }, r.deltaE - 0.01).pass).toBe(false);
    // No agreed tolerance: a figure, but no verdict.
    expect(compareColour(target, { l: 80, a: 9, b: -18 }, null).pass).toBeNull();
  });

  it("makes a screen swatch and says when the screen can't show the colour", () => {
    expect(screenPreview({ l: 100, a: 0, b: 0 })).toEqual({ rgb: "rgb(255, 255, 255)", inGamut: true });
    expect(screenPreview({ l: 0, a: 0, b: 0 })).toEqual({ rgb: "rgb(0, 0, 0)", inGamut: true });
    expect(screenPreview({ l: 50, a: -100, b: 0 }).inGamut).toBe(false);
  });
});

describe("Colour Standard Master", () => {
  const t = setupDb();
  type Api = Awaited<ReturnType<typeof t.login>>;
  let qc: Api;
  const RED = { code: "fv-red", name: "Fresh Valley red", customerName: "Fresh Valley", labL: 45.5, labA: "62.10", labB: 38, illuminant: "D50", observer: "2" };
  const TARGET = { labL: 45.5, labA: 62.1, labB: 38, illuminant: "D50", observer: "2" };

  beforeEach(async () => {
    await t.createAdmin();
    await t.createUser("qcs", ["QC_SUPERVISOR"]);
    qc = await t.login("qcs");
  });

  it("stores the target with its conditions, and refuses a target that can't be used", async () => {
    const admin = await t.login("admin");
    const part = (await admin.post("/materials", { code: "PP330", description: "PP white", uom: "M2" }).expect(201)).body.data.id;
    const made = (await qc.post("/colour-standards", { ...RED, tolerance: "2.50", measureMode: "M1", backing: "BLACK", substrateId: part }).expect(201)).body.data;
    expect(made).toMatchObject({ code: "FV-RED", currentRevNo: 1, status: "ACTIVE" });
    const s = (await qc.get(`/colour-standards/${made.id}`).expect(200)).body.data;
    expect(s.current).toMatchObject({ labL: "45.5", labA: "62.1", labB: "38", tolerance: "2.5", illuminant: "D50", observer: "2", geometry: null, measureMode: "M1", substrate: { code: "PP330" }, createdBy: expect.any(String) });

    const path = async (x: object) => (await qc.post("/colour-standards", { ...RED, code: "X", ...x }).expect(422)).body.issues.map((i: { path: string }) => i.path);
    expect((await qc.post("/colour-standards", RED).expect(422)).body.issues[0].message).toBe("This colour code already exists");
    expect(await path({ labL: 101 })).toEqual(["labL"]);
    expect(await path({ labA: "1.234" })).toEqual(["labA"]);
    expect(await path({ labB: "" })).toEqual(["labB"]);
    expect(await path({ tolerance: 0 })).toEqual(["tolerance"]);
    expect(await path({ illuminant: "", observer: undefined })).toEqual(["illuminant", "observer"]);
    expect(await path({ substrateId: made.id })).toEqual(["substrateId"]);
  });

  it("checks a reading against the tolerance of a revision", async () => {
    const id = (await qc.post("/colour-standards", { ...RED, tolerance: 2 }).expect(201)).body.data.id;
    const same = (await qc.get(`/colour-standards/${id}/compare?labL=45.5&labA=62.1&labB=38`).expect(200)).body.data;
    expect(same).toMatchObject({ code: "FV-RED", revisionNo: 1, deltaE: 0, tolerance: 2, pass: true });
    const far = (await qc.get(`/colour-standards/${id}/compare?labL=50&labA=55&labB=-3`).expect(200)).body.data;
    expect(far).toMatchObject({ pass: false, direction: ["lighter", "greener", "bluer"] });
    await qc.get(`/colour-standards/${id}/compare?labL=50&labA=55`).expect(422);
    await qc.get(`/colour-standards/${id}/compare?labL=50&labA=55&labB=1&revisionNo=9`).expect(404);
  });

  it("changes a target only by a new revision with a reason; the old one stays", async () => {
    const id = (await qc.post("/colour-standards", RED).expect(201)).body.data.id;
    const revise = (x: object, code: number) => qc.post(`/colour-standards/${id}/revisions`, { ...TARGET, expectedRevision: 1, changeNote: "New customer sample", ...x }).expect(code);
    expect((await revise({ labL: 46, changeNote: "" }, 422)).body.issues[0].path).toBe("changeNote");
    expect((await revise({}, 422)).body.code).toBe("NO_CHANGE");
    await revise({ labL: 46, tolerance: 2 }, 201);
    // Someone still looking at Rev 1 can't overwrite Rev 2.
    await revise({ labL: 47 }, 409);
    const s = (await qc.get(`/colour-standards/${id}`).expect(200)).body.data;
    expect(s.revisions.map((r: { revisionNo: number; labL: string; tolerance: string | null }) => [r.revisionNo, r.labL, r.tolerance])).toEqual([[2, "46", "2"], [1, "45.5", null]]);
    expect((await qc.get(`/colour-standards/${id}/compare?labL=45.5&labA=62.1&labB=38&revisionNo=1`).expect(200)).body.data).toMatchObject({ deltaE: 0, pass: null });

    await expect(t.db.colourStandardRevision.updateMany({ where: { standardId: id }, data: { labL: 1 } })).rejects.toThrow();
    await expect(t.db.colourStandardRevision.deleteMany({ where: { standardId: id } })).rejects.toThrow();
    const audit = await t.db.auditLog.findFirstOrThrow({ where: { action: "COLOUR_STANDARD_REVISED" } });
    expect(audit).toMatchObject({ remarks: "New customer sample", previous: { revisionNo: 1, labL: 45.5 }, next: { revisionNo: 2, labL: 46, tolerance: 2 } });
  });

  it("edits the description without a revision, retires with a reason, and limits who may change it", async () => {
    const id = (await qc.post("/colour-standards", RED).expect(201)).body.data.id;
    const named = (await qc.patch(`/colour-standards/${id}`, { name: "FV red (front)" }).expect(200)).body.data;
    // Only what was sent changes.
    expect(named).toMatchObject({ name: "FV red (front)", customerName: "Fresh Valley", currentRevNo: 1 });
    await qc.put(`/colour-standards/${id}/status`, { status: "INACTIVE" }).expect(422);
    await qc.put(`/colour-standards/${id}/status`, { status: "INACTIVE", reason: "Label discontinued" }).expect(200);
    expect((await qc.post(`/colour-standards/${id}/revisions`, { ...TARGET, labL: 40, expectedRevision: 1, changeNote: "Darker" }).expect(422)).body.code).toBe("COLOUR_STANDARD_RETIRED");
    expect((await qc.get("/colour-standards?status=ACTIVE").expect(200)).body.data).toHaveLength(0);
    expect((await qc.get("/colour-standards?q=fresh").expect(200)).body.data[0]).toMatchObject({ code: "FV-RED", current: { revisionNo: 1 } });

    await t.createUser("insp", ["QC_INSPECTOR"]);
    await t.createUser("op", ["PRODUCTION_OPERATOR"]);
    const insp = await t.login("insp");
    await insp.get(`/colour-standards/${id}`).expect(200);
    await insp.patch(`/colour-standards/${id}`, { name: "x" }).expect(403);
    await (await t.login("op")).get("/colour-standards").expect(403);
  });
});
