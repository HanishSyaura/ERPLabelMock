import { demoLabel } from "./seed-demo-labels";
import { randomUUID } from "node:crypto";
import type { createPrisma } from "../lib/prisma";

/**
 * DEVELOPMENT ONLY (called by seed-demo.ts): a busy plant for demos. Ten more
 * products, ~30 orders and the last 12 days of production replayed shift by
 * shift through the real API (the API clock is set to each event's time), so
 * output, sessions, breakdowns, material movements, IQC / OQC, labels and the
 * schedule all have history. Durations follow the machine speeds and the
 * shift calendar: make-ready + metres ÷ (speed × efficiency), breaks excluded.
 */

type Body = Record<string, unknown>;
type Prio = "LOW" | "NORMAL" | "HIGH" | "URGENT";
export interface VolumeDeps {
  db: ReturnType<typeof createPrisma>;
  get: <T = Body>(p: string) => Promise<T>;
  post: <T = Body>(p: string, b?: object) => Promise<T>;
  patch: <T = Body>(p: string, b: object) => Promise<T>;
  setClock: (d: Date | null) => void;
  artwork: (title: string, sub: string, bg: string) => Promise<string>;
  speedOf: (machine: string, process: string) => [string, number, number, number] | undefined;
  part: Record<string, string>;
  mcat: Record<string, string>;
  mach: Record<string, string>;
  proc: Record<string, string>;
  routine: Record<string, string>;
  defect: Record<string, string>;
  ctnLabel: string;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const txn = () => randomUUID();
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// ----- Working time: day shift Mon–Sat, night shift Mon–Fri, breaks removed -----
const DAY_WIN = [[480, 600], [615, 750], [810, 960], [975, 1200]] as const; // 08:00–20:00, tea 10:00, lunch 12:30, tea 16:00
const NIGHT_WIN = [[1200, 1320], [1335, 1470], [1530, 1680], [1695, 1920]] as const; // 20:00–08:00, tea 22:00, supper 00:30, tea 04:00
function workWindows(fromDay: number, toDay: number) {
  const out: { s: number; e: number }[] = [];
  for (let d = fromDay; d <= toDay; d++) {
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    base.setDate(base.getDate() + d);
    const wd = base.getDay();
    const t0 = base.getTime();
    if (wd >= 1 && wd <= 6) for (const [a, b] of DAY_WIN) out.push({ s: t0 + a * MIN, e: t0 + b * MIN });
    if (wd >= 1 && wd <= 5) for (const [a, b] of NIGHT_WIN) out.push({ s: t0 + a * MIN, e: t0 + b * MIN });
  }
  return out.sort((x, y) => x.s - y.s);
}

// ----- Products --------------------------------------------------------------------
const SPEC = { winding: "3", coreMm: 76, maxRollDiameterMm: 300, printMethod: "UV flexo" };
/** Web per label = die repeat ÷ (across × around). */
const DIE_MM: Record<string, number> = { "D-1001": 254 / 6, "D-1003": 254 / 16, "D-1004": 279.4 / 5, "D-1005": 266.7 / 48, "D-1006": 266.7 / 15, "D-1007": 260.35 / 42 };
interface Product {
  code: string;
  name: string;
  customer: string;
  cpn: string;
  art: [string, string, string];
  die: string;
  routine: "STD-3" | "LAM-4" | "FOIL-4";
  lines: [string, number][];
  spec: Body;
  sampleTitle: string;
}
const PRODUCTS: Product[] = [
  { code: "FG-20101", name: "Chilli Sauce 340g front label", customer: "Dapur Rasa Sdn Bhd", cpn: "DR-CS340-F", art: ["CHILLI SAUCE", "340 g · Extra hot", "#b91c1c"], die: "D-1006", routine: "STD-3", lines: [["PPWG80-330", 6], ["INK-UV-M", 0.08], ["INK-UV-Y", 0.08], ["INK-UV-K", 0.04], ["CORE-76-330", 1]], spec: { labelWidthMm: 100, labelHeightMm: 50, shape: "Rectangle", across: 3, gapAcrossMm: 3, gapAroundMm: 3.3, labelsPerRoll: 3000, rollsPerCarton: 12, colours: "CMYK", varnish: "Gloss UV" }, sampleTitle: "PP white gloss 80 µm" },
  { code: "FG-20102", name: "Soy Sauce 625ml label", customer: "Kicap Emas Sdn Bhd", cpn: "KE-SS625", art: ["KICAP EMAS", "625 ml · Soy sauce", "#78350f"], die: "D-1006", routine: "LAM-4", lines: [["PPWG80-330", 6], ["BOPP-G-25", 6], ["INK-UV-K", 0.05], ["INK-UV-Y", 0.05], ["CORE-76-330", 1]], spec: { labelWidthMm: 100, labelHeightMm: 50, shape: "Rectangle", across: 3, gapAcrossMm: 3, gapAroundMm: 3.3, labelsPerRoll: 3000, rollsPerCarton: 12, colours: "Black + yellow", varnish: "Gloss laminate" }, sampleTitle: "PP white gloss + BOPP" },
  { code: "FG-20201", name: "Hand Sanitizer 500ml label", customer: "CleanCare Malaysia Sdn Bhd", cpn: "CC-HS500", art: ["HAND SANITIZER", "500 ml · 70% alcohol", "#0369a1"], die: "D-1001", routine: "LAM-4", lines: [["PPCL50-330", 14], ["BOPP-G-25", 14], ["INK-UV-C", 0.12], ["INK-UV-K", 0.06], ["CORE-76-330", 1]], spec: { labelWidthMm: 80, labelHeightMm: 120, shape: "Rounded rectangle", cornerRadiusMm: 3, across: 3, gapAcrossMm: 3, gapAroundMm: 3.175, labelsPerRoll: 2000, rollsPerCarton: 12, colours: "Cyan + black", varnish: "Gloss laminate" }, sampleTitle: "PP clear 50 µm" },
  { code: "FG-20202", name: "Shampoo 400ml front label (gold foil)", customer: "Herba Rambut Sdn Bhd", cpn: "HR-SH400-F", art: ["HERBA RAMBUT", "Shampoo · 400 ml", "#166534"], die: "D-1001", routine: "FOIL-4", lines: [["PPWG80-330", 14], ["FOIL-G-100", 0.02], ["INK-UV-C", 0.1], ["INK-UV-Y", 0.1], ["CORE-76-330", 1]], spec: { labelWidthMm: 80, labelHeightMm: 120, shape: "Rounded rectangle", cornerRadiusMm: 3, across: 3, gapAcrossMm: 3, gapAroundMm: 3.175, labelsPerRoll: 2000, rollsPerCarton: 12, colours: "CMY + gold foil", varnish: "UV matt" }, sampleTitle: "PP white gloss 80 µm" },
  { code: "FG-20301", name: "Vitamin C 1000mg bottle label", customer: "Borneo Pharma Sdn Bhd", cpn: "BPH-VC1000", art: ["VITAMIN C", "1000 mg · 30 tablets", "#ea580c"], die: "D-1005", routine: "STD-3", lines: [["SGP80-330", 2], ["INK-UV-Y", 0.02], ["INK-UV-K", 0.02], ["CORE-76-330", 1]], spec: { labelWidthMm: 50, labelHeightMm: 30, shape: "Rounded rectangle", cornerRadiusMm: 2, across: 6, gapAcrossMm: 3, gapAroundMm: 3.3, labelsPerRoll: 10000, rollsPerCarton: 24, colours: "Yellow + black", varnish: "UV matt" }, sampleTitle: "Semi-gloss paper 80 gsm" },
  { code: "FG-20302", name: "Cough Syrup 120ml label", customer: "Borneo Pharma Sdn Bhd", cpn: "BPH-CS120", art: ["COUGH SYRUP", "120 ml · Honey lemon", "#7c3aed"], die: "D-1006", routine: "STD-3", lines: [["SGP80-330", 6], ["INK-UV-M", 0.05], ["INK-UV-K", 0.04], ["VAR-UV-M", 0.1], ["CORE-76-330", 1]], spec: { labelWidthMm: 100, labelHeightMm: 50, shape: "Rectangle", across: 3, gapAcrossMm: 3, gapAroundMm: 3.3, labelsPerRoll: 3000, rollsPerCarton: 12, colours: "Magenta + black", varnish: "UV matt" }, sampleTitle: "Semi-gloss paper 80 gsm" },
  { code: "FG-20401", name: "Mineral Water 1.5L wrap label", customer: "AirMurni Sdn Bhd", cpn: "AM-MW1500", art: ["AIR MURNI", "1.5 L · Natural mineral", "#0284c7"], die: "D-1004", routine: "STD-3", lines: [["PPCL50-330", 12], ["INK-UV-C", 0.1], ["INK-UV-K", 0.03], ["CORE-76-330", 1]], spec: { labelWidthMm: 200, labelHeightMm: 50, shape: "Rectangle", across: 1, gapAroundMm: 3.5, labelsPerRoll: 2500, rollsPerCarton: 8, colours: "Cyan + black" }, sampleTitle: "PP clear 50 µm" },
  { code: "FG-20402", name: "Coffee 3in1 jar lid label (gold foil)", customer: "Kopi Pagi Sdn Bhd", cpn: "KP-JAR-LID", art: ["KOPI PAGI", "3 in 1 · Jar lid", "#451a03"], die: "D-1003", routine: "FOIL-4", lines: [["PPWG80-330", 4], ["FOIL-G-100", 0.01], ["INK-UV-K", 0.03], ["INK-UV-M", 0.02], ["CORE-76-330", 1]], spec: { labelWidthMm: 60, labelHeightMm: 60, shape: "Circle", across: 4, gapAcrossMm: 3, gapAroundMm: 3, labelsPerRoll: 5000, rollsPerCarton: 12, colours: "Black + magenta + gold foil" }, sampleTitle: "PP white gloss 80 µm" },
  { code: "FG-20501", name: "Price sticker 40mm round", customer: "MyMart Retail Sdn Bhd", cpn: "MM-PS40", art: ["MYMART", "Price sticker · Ø 40", "#dc2626"], die: "D-1007", routine: "STD-3", lines: [["SGP80-330", 1.5], ["INK-UV-M", 0.01], ["CORE-76-330", 1]], spec: { labelWidthMm: 40, labelHeightMm: 40, shape: "Circle", across: 7, gapAcrossMm: 3, gapAroundMm: 3.3, labelsPerRoll: 10000, rollsPerCarton: 24, colours: "Magenta" }, sampleTitle: "Semi-gloss paper 80 gsm" },
  { code: "FG-20502", name: "SKU barcode label 50x30", customer: "MyLogistics Sdn Bhd", cpn: "MLG-SKU-5030", art: ["SKU LABEL", "50 × 30 · Barcode", "#334155"], die: "D-1005", routine: "STD-3", lines: [["SGP80-330", 2], ["INK-UV-K", 0.02], ["CORE-76-330", 1]], spec: { labelWidthMm: 50, labelHeightMm: 30, shape: "Rounded rectangle", cornerRadiusMm: 2, across: 6, gapAcrossMm: 3, gapAroundMm: 3.3, labelsPerRoll: 10000, rollsPerCarton: 24, colours: "Black" }, sampleTitle: "Semi-gloss paper 80 gsm" },
];

/** [product, quantity, released hours ago, priority, days to required date, start production?, OQC result]. */
type Oqc = "pass" | "pass, part labelled" | "pass, no labels" | "rework" | "hold" | "inspecting" | "none";
const JOBS: [string, number, number, Prio, number, boolean, Oqc][] = [
  ["FG-20101", 240000, 290, "NORMAL", 7, true, "pass"],
  ["FG-20301", 600000, 284, "HIGH", 6, true, "pass"],
  ["FG-20401", 150000, 270, "NORMAL", 7, true, "pass"],
  ["FG-20201", 90000, 258, "NORMAL", 8, true, "rework"],
  ["FG-20501", 800000, 246, "LOW", 10, true, "pass"],
  ["FG-20102", 180000, 230, "NORMAL", 7, true, "pass"],
  ["FG-20202", 60000, 214, "HIGH", 5, true, "pass"],
  ["FG-20302", 200000, 196, "NORMAL", 7, true, "hold"],
  ["FG-20402", 250000, 180, "NORMAL", 7, true, "pass"],
  ["FG-20502", 500000, 166, "NORMAL", 6, true, "pass"],
  ["FG-20101", 240000, 150, "NORMAL", 7, true, "pass"],
  ["FG-20401", 150000, 130, "HIGH", 4, true, "pass, part labelled"],
  ["FG-20301", 600000, 112, "NORMAL", 7, true, "inspecting"],
  ["FG-20201", 120000, 94, "NORMAL", 7, true, "pass, no labels"],
  ["FG-20102", 180000, 76, "NORMAL", 6, true, "pass, part labelled"],
  ["FG-20202", 80000, 60, "URGENT", 3, true, "none"],
  ["FG-20501", 800000, 46, "NORMAL", 8, true, "none"],
  ["FG-20302", 200000, 30, "NORMAL", 6, true, "none"],
  ["FG-20402", 250000, 18, "HIGH", 4, true, "none"],
  ["FG-20101", 300000, 9, "NORMAL", 5, true, "none"],
  ["FG-20401", 200000, 6, "NORMAL", 5, true, "none"],
  ["FG-20502", 500000, 4, "NORMAL", 6, true, "none"],
  ["FG-20301", 400000, 3, "NORMAL", 7, true, "none"],
  ["FG-20201", 100000, 2, "NORMAL", 5, true, "none"],
  // Released, waiting for the schedule (not started).
  ["FG-20102", 150000, 1.5, "NORMAL", 4, false, "none"],
  ["FG-20202", 60000, 1.4, "NORMAL", 5, false, "none"],
  ["FG-20302", 150000, 1.3, "LOW", 9, false, "none"],
  ["FG-20402", 120000, 1.2, "NORMAL", 3, false, "none"],
  ["FG-20501", 600000, 1.1, "NORMAL", 6, false, "none"],
  ["FG-20101", 200000, 1.0, "HIGH", 3, false, "none"],
  ["FG-20401", 180000, 0.9, "NORMAL", 2, false, "none"],
  ["FG-20502", 400000, 0.8, "NORMAL", 8, false, "none"],
];
/** Reject share per process (make-ready waste, splices, cut-outs). */
const REJECT: Record<string, number> = { PRINT: 0.008, LAMI: 0.003, FOIL: 0.005, DIECUT: 0.005, SLIT: 0.003 };
const CAN: Record<string, string[]> = { PRINT: ["FP-01", "FP-02", "FX-01"], DIECUT: ["DC-01", "DC-02"], SLIT: ["SR-01", "SR-02", "SL-01"] };
const LOT: Record<string, string> = { PPWG80: "AD-24-12", PPCL50: "RAF-24-33", SGP80: "UPM-24-55", BOPP: "TAG-24-07", INK: "FG-24-1", VAR: "FG-V-24-0", FOIL: "KURZ-24-", CORE: "SNP-24-" };
const lotFor = (code: string, i: number) => `${Object.entries(LOT).find(([k]) => code.startsWith(k))?.[1] ?? "LOT-"}${String(100 + (i % 40)).padStart(3, "0")}`;

export async function loadVolume(d: VolumeDeps) {
  const { db, get, post, patch } = d;
  /** Reject goes in as waste lines: setup scrap, then running waste with the usual defect of the process. */
  const wasteFor = (process: string, setup: number, running: number) => [
    ...(setup > 0 ? [{ type: "SETUP", qty: setup, unit: "PCS" }] : []),
    ...(running > 0 ? [{ type: "RUNNING", qty: running, unit: "PCS", defectCodeId: d.defect[process === "PRINT" ? "CL-01" : process === "DIECUT" ? "DC-01" : "WD-01"] }] : []),
  ];
  if (await db.product.findFirst({ where: demoLabel(PRODUCTS[0]!.code, PRODUCTS[0]!.name) })) {
    console.log("Volume demo already loaded.");
    return;
  }
  const now = Date.now();
  console.log("Volume demo: products…");
  const dies = await get<{ id: string; code: string }[]>("/die-cuts?pageSize=100");
  const dieId = (code: string) => dies.find((x) => x.code === code)?.id;
  const routines = await db.routine.findMany({ where: { code: { in: ["STD-3", "LAM-4", "FOIL-4"] } }, include: { steps: { orderBy: { seq: "asc" }, include: { process: true } } } });
  const routeOf = (code: string) => routines.find((r) => r.code === code)!.steps;
  const CAT: Record<string, [string, string]> = { PRINT: ["PRESS", "FP-01"], LAMI: ["PRESS", "FP-01"], FOIL: ["PRESS", "FP-01"], DIECUT: ["DIESTN", "DC-01"], SLIT: ["REWIND", "SR-01"] };

  const bomOf: Record<string, string> = {};
  for (const [i, p] of PRODUCTS.entries()) {
    const { code: customerCode } = await db.customer.findFirstOrThrow({ where: { name: p.customer }, select: { code: true } });
    const fileId = await d.artwork(...p.art);
    const bom = await post<{ id: string }>("/boms", { fileId, labelDescription: p.name, customerCode });
    bomOf[p.code] = bom.id;
    await post(`/boms/${bom.id}/son-codes`, { lines: p.lines.map(([code, quantity]) => ({ materialId: d.part[code], quantity })) });
    const fg = await post<{ id: string; product: { id: string } }>("/materials", { description: p.name, uom: "PCS", partType: "FINISHED_GOOD", bomId: bom.id, source: "Manufactured" });
    await patch(`/materials/${fg.id}`, { nmiNo: `NMI-25-${String(501 + i).padStart(4, "0")}`, specification: `${p.name}. Customer artwork per Master Card.`, pcsPerRoll: p.spec.labelsPerRoll, packQty: p.spec.rollsPerCarton, cartonsPerPallet: 40, materialType: "Self-adhesive label", tariffCode: "4821.10.1000", leadTimeDays: 10, overReceivePct: 5 });
    const productId = fg.product.id;
    const card = await post<{ id: string }>(`/products/${productId}/cards`);
    const steps = routeOf(p.routine);
    await patch(`/products/${productId}/cards/${card.id}`, {
      spec: {
        ...SPEC,
        ...p.spec,
        customerCode,
        customerPartCode: p.cpn,
        endUser: `${p.customer.replace(/ Sdn Bhd$/, "")} consumers`,
        afrfMaterial: p.sampleTitle,
        afrfColor: p.spec.colours,
        afrfForm: "Roll",
        printingDirection: "Head first, wound out (3)",
        packingInstruction: `${p.spec.labelsPerRoll} labels per roll, ${p.spec.rollsPerCarton} rolls per carton`,
        supplierCode: "IN-HOUSE",
        dieCutId: dieId(p.die),
        sampleCount: 2,
        processDetail: steps.map((st, k) => {
          const [c] = CAT[st.process.code]!;
          return { seq: st.seq, machineCategoryId: d.mcat[c], outputPerPress: k === 0 ? 6 : null, noOfPrint: k === 0 ? 4 : null };
        }),
      },
      routineId: d.routine[p.routine],
      changeNote: "First issue",
    });
    await post(`/products/${productId}/cards/${card.id}/release`);
    console.log(`  ${p.code} · ${p.name}`);
  }

  // ----- Plan the history on the machines ------------------------------------------
  const windows = workWindows(-14, 30);
  const nextWorking = (t: number) => {
    const w = windows.find((x) => x.e > t);
    return w ? Math.max(t, w.s) : t;
  };
  const addWork = (start: number, minutes: number) => {
    let t = start;
    let left = minutes;
    for (const w of windows) {
      if (w.e <= t) continue;
      const from = Math.max(t, w.s);
      const avail = (w.e - from) / MIN;
      if (avail >= left) return from + left * MIN;
      left -= avail;
      t = w.e;
    }
    return t + left * MIN;
  };
  const running = await db.productionSession.findMany({ where: { status: "RUNNING" }, select: { machineId: true } });
  const busy = new Set(running.map((r) => r.machineId));
  const usable = (code: string) => !!d.mach[code] && !busy.has(d.mach[code]!);
  const free: Record<string, number> = {};
  // Breakdowns: two repaired in the past, one machine under maintenance now.
  const day = (offset: number, h: number, m = 0) => {
    const x = new Date();
    x.setHours(h, m, 0, 0);
    x.setDate(x.getDate() + offset);
    return x.getTime();
  };
  const downMachine = usable("SL-01") ? "SL-01" : "SR-02";
  const blocks = [
    { m: "DC-01", s: day(-4, 10, 30), e: day(-4, 13, 10), reason: "MECHANICAL", remarks: "Anvil roll bearing noise, die stopped", fix: "Bearing replaced, anvil checked" },
    { m: "FP-02", s: day(-2, 21, 0), e: day(-2, 23, 40), reason: "ELECTRICAL", remarks: "UV lamp unit 4 tripped", fix: "UV power supply fuse replaced, lamp output checked" },
    { m: downMachine, s: now - 2 * HOUR, e: now + 30 * 24 * HOUR, reason: "SENSOR_CONTROL", remarks: "Web guide sensor faulty, web wandering", fix: "" },
  ].filter((b) => usable(b.m));
  const place = (m: string, ready: number, minutes: number) => {
    let s = nextWorking(Math.max(free[m] ?? 0, ready));
    for (;;) {
      const e = addWork(s, minutes);
      const blk = blocks.find((b) => b.m === m && b.s < e && b.e > s);
      if (!blk) return { s, e };
      s = nextWorking(blk.e);
    }
  };
  const minutesFor = (m: string, process: string, qty: number, mmPerPc: number) => {
    const std = d.speedOf(m, process)!;
    return Math.round(std[2] + (qty * mmPerPc) / 1000 / ((std[1] * std[3]) / 100));
  };

  type Ev = { t: number; o: number; run: () => Promise<void> };
  const events: Ev[] = [];
  const at = (t: number, o: number, run: () => Promise<void>) => events.push({ t, o, run });
  const reasons = async (category: string) => (await get<{ id: string; code: string }[]>(`/material/reasons?category=${category}`)).reduce<Record<string, string>>((a, r) => ((a[r.code] = r.id), a), {});
  const scrapR = await reasons("SCRAP");
  const addR = await reasons("ADDITIONAL_ISSUE");

  interface JobState {
    i: number;
    p: Product;
    qty: number;
    pjoId?: string;
    woId?: string;
    woNo?: string;
    face?: string;
    lines: { id: string; requested: string; materialCode: string }[];
    sessions: string[];
    good: number;
    oqcId?: string;
    started: boolean;
    finished: boolean;
  }
  const jobs: JobState[] = [];
  const sampleSize = (q: number) => (q >= 150000 ? 500 : q >= 35000 ? 315 : 200);
  const passAll = (n: number, colour = 1.1) => Array.from({ length: n }, (_, index) => ({ index, pass: true, value: index === 1 ? colour : index === 2 ? 0.1 : null }));

  for (const [i, [code, qty, hoursAgo, priority, leadDays, start, oqc]] of JOBS.entries()) {
    const p = PRODUCTS.find((x) => x.code === code)!;
    const j: JobState = { i, p, qty, lines: [], sessions: [], good: qty, started: false, finished: false };
    jobs.push(j);
    const tRel = now - hoursAgo * HOUR;
    const po = `${p.cpn.split("-")[0]}-PO-${5100 + i}`;
    at(tRel - 3 * HOUR, 1, async () => {
      const r = await post<{ id: string }>("/planning/production-job-orders", { bomId: bomOf[code], orderQty: qty, uom: "PCS", customerRef: po, requiredDate: ymd(tRel + leadDays * 24 * HOUR), priority });
      await post(`/planning/production-job-orders/${r.id}/release`);
      j.pjoId = r.id;
    });
    at(tRel, 1, async () => {
      const w = await post<{ id: string; woNo: string }>("/planning/work-orders", { pjoId: j.pjoId, quantity: qty, plannedDate: ymd(tRel) });
      await post(`/planning/work-orders/${w.id}/release`);
      j.woId = w.id;
      j.woNo = w.woNo;
      const tpl = await get<{ lines: { sonCodeId: string; bomQty: string | null }[] }>(`/material/work-orders/${w.id}/mrs-template`);
      const m = await post<{ id: string }>("/material/requisitions", { workOrderId: w.id, lines: tpl.lines.map((l) => ({ sonCodeId: l.sonCodeId, requestedQty: Math.max(1, Math.round(Number(l.bomQty ?? 1) * (qty / 1000))) })) });
      j.lines = (await get<{ lines: { id: string; requested: string; materialCode: string }[] }>(`/material/requisitions/${m.id}`)).lines;
      j.face = j.lines[0]?.id;
      // Store issues the full requisition (the last few orders wait for the store).
      if (start) for (const l of j.lines) await post(`/material/lines/${l.id}/issue`, { qty: Number(l.requested), lotRef: lotFor(l.materialCode, i), clientTxnId: txn() });
      else if (i % 2 === 0 && j.lines[0]) await post(`/material/lines/${j.lines[0].id}/issue`, { qty: Math.round(Number(j.lines[0].requested) / 2), lotRef: lotFor(j.lines[0].materialCode, i), clientTxnId: txn() });
    });
    if (!start) continue;

    // Route: print (+ laminate / foil on the same press), die cut, slit.
    const steps = routeOf(p.routine).map((s) => s.process.code);
    let ready = tRel + 90 * MIN; // material to the press
    let input = qty;
    let press = "";
    let lastEnd = 0;
    let done = true;
    for (const [k, process] of steps.entries()) {
      let m: string;
      let slot: { s: number; e: number };
      if (process === "LAMI" || process === "FOIL") {
        m = process === "FOIL" && press === "FX-01" ? "FP-01" : press;
        slot = place(m, ready, minutesFor(m, process, input, DIE_MM[p.die]!));
      } else {
        const options = (CAN[process] ?? []).filter(usable).filter((x) => !(process === "PRINT" && p.routine === "FOIL-4" && x === "FX-01"));
        const tries = options.map((x) => ({ x, slot: place(x, ready, minutesFor(x, process, input, DIE_MM[p.die]!)) }));
        tries.sort((a, b) => a.slot.e - b.slot.e);
        m = tries[0]!.x;
        slot = tries[0]!.slot;
      }
      if (process === "PRINT") press = m;
      if (slot.s >= now) {
        done = false;
        break; // later steps are left to the schedule
      }
      free[m] = slot.e;
      const reject = Math.round(input * REJECT[process]!);
      const good = input - reject;
      const machineId = d.mach[m]!;
      const sIn = slot.s;
      const sOut = slot.e;
      j.started = true;
      at(sIn, 2, async () => {
        const s = await post<{ sessionId: string }>("/shopfloor/check-in", { machineId, workOrderId: j.woId, clientTxnId: txn() });
        j.sessions[k] = s.sessionId;
        if (process === "PRINT" && i % 5 === 1 && j.face) {
          await post(`/material/lines/${j.face}/additional-issue`, { qty: Math.max(5, Math.round(Number(j.lines[0]!.requested) * 0.02)), reasonCodeId: addR.SETUP, lotRef: lotFor(j.lines[0]!.materialCode, i), clientTxnId: txn() });
        }
      });
      if (sOut <= now) {
        const mid = sIn + (sOut - sIn) / 2;
        at(mid, 1, async () => {
          await post(`/shopfloor/sessions/${j.sessions[k]}/outputs`, { goodQty: Math.round(good / 2), waste: wasteFor(process, Math.round(reject / 2), 0), clientTxnId: txn() });
        });
        at(sOut, 0, async () => {
          await post(`/shopfloor/sessions/${j.sessions[k]}/check-out`, { type: "COMPLETED", totalGood: good, waste: wasteFor(process, 0, reject - Math.round(reject / 2)), remarks: `${process === "PRINT" ? "Printed" : process === "SLIT" ? "Slit and rewound" : "Done"}: ${good.toLocaleString("en-MY")} good`, clientTxnId: txn() });
          if (process === "PRINT" && j.face) await post(`/material/lines/${j.face}/scrap`, { qty: Math.max(2, Math.round(Number(j.lines[0]!.requested) * 0.015)), reasonCodeId: scrapR.MKR, machineId, clientTxnId: txn() });
        });
        input = good;
        ready = sOut + 20 * MIN; // move rolls to the next machine
        lastEnd = sOut;
      } else {
        // Running now: an output so far, no Check Out.
        const share = (now - sIn) / (sOut - sIn);
        if (share > 0.1) at(now - 5 * MIN, 1, async () => void (await post(`/shopfloor/sessions/${j.sessions[k]}/outputs`, { goodQty: Math.round(good * share), waste: wasteFor(process, Math.round(reject * share), 0), clientTxnId: txn() })));
        done = false;
        break;
      }
    }
    if (!done) continue;
    j.good = input;
    const t = lastEnd;
    // Finish: close the Job Order, return unused face stock, OQC, labels.
    if (t + 45 * MIN < now)
      at(t + 30 * MIN, 1, async () => {
        await post(`/planning/work-orders/${j.woId}/complete`, { note: `${j.good.toLocaleString("en-MY")} good of ${qty.toLocaleString("en-MY")} ordered.` });
        j.finished = true;
        if (j.face) await post(`/material/lines/${j.face}/return`, { qty: Math.max(1, Math.round(Number(j.lines[0]!.requested) * 0.01)), lotRef: lotFor(j.lines[0]!.materialCode, i), clientTxnId: txn() });
        if (oqc !== "none") j.oqcId = (await post<{ id: string }>("/qc/oqc", { workOrderId: j.woId, qty: j.good, sampleSize: sampleSize(j.good) })).id;
      });
    // Part labelled: about half the full cartons, so "Make labels" has a lot to finish.
    const labels = (id: () => string | undefined) => async () => {
      const perCarton = Number(p.spec.labelsPerRoll) * Number(p.spec.rollsPerCarton);
      const totalQty = oqc === "pass, part labelled" ? Math.min(j.good, Math.max(1, Math.floor(j.good / perCarton / 2)) * perCarton) : j.good;
      const r = await post<{ ids: string[] }>("/qc/labels", { inspectionId: id(), templateId: d.ctnLabel, totalQty, qtyPerCarton: perCarton });
      await post("/qc/labels/print", { ids: r.ids });
    };
    if (oqc.startsWith("pass") && t + 3 * HOUR < now) {
      at(t + 2 * HOUR, 1, async () => void (await post(`/qc/inspections/${j.oqcId}/check-out`, { results: passAll(6, 0.8 + (i % 5) * 0.2) })));
      if (oqc !== "pass, no labels") at(t + 3 * HOUR, 1, labels(() => j.oqcId));
    }
    if (oqc === "hold" && t + 2 * HOUR < now)
      at(t + 2 * HOUR, 1, async () => {
        await post(`/qc/inspections/${j.oqcId}/check-out`, { results: [{ index: 0, pass: false, note: "Magenta heavy vs approved proof" }, { index: 1, value: 3.4 }, { index: 2, value: 0.2 }, { index: 3, pass: true }, { index: 4, pass: true }], defects: [{ defectCodeId: d.defect["CL-01"], qty: 40, remark: "ΔE 3.4 on 40 sampled labels" }] });
      });
    if (oqc === "rework" && t + 8 * HOUR < now) {
      let re: string | undefined;
      at(t + 2 * HOUR, 1, async () => {
        await post(`/qc/inspections/${j.oqcId}/check-out`, { results: [{ index: 0, pass: true }, { index: 1, value: 1.2 }, { index: 2, value: 0.1 }, { index: 3, pass: true }, { index: 4, pass: false, note: "Some rolls 1,950 labels" }], defects: [{ defectCodeId: d.defect["DC-02"], qty: 25, remark: "Matrix tags, short rolls" }] });
      });
      at(t + 2.5 * HOUR, 1, async () => void (await post(`/qc/inspections/${j.oqcId}/disposition`, { disposition: "REWORK", note: "Rewind short rolls and remove matrix tags" })));
      at(t + 7 * HOUR, 1, async () => void (re = (await post<{ id: string }>(`/qc/inspections/${j.oqcId}/reinspect`, {})).id));
      at(t + 7.5 * HOUR, 1, async () => void (await post(`/qc/inspections/${re}/check-out`, { results: passAll(6) })));
      at(t + 8 * HOUR, 1, labels(() => re));
    }
  }

  // Breakdown events.
  for (const b of blocks) {
    let no = "";
    at(b.s, 1, async () => void (no = (await post<{ breakdownNo: string }>(`/shopfloor/machines/${d.mach[b.m]}/breakdowns`, { reason: b.reason, remarks: b.remarks, clientTxnId: txn() })).breakdownNo));
    const id = async () => (await db.machineBreakdown.findUniqueOrThrow({ where: { breakdownNo: no } })).id;
    at(b.s + 25 * MIN, 1, async () => void (await post(`/shopfloor/breakdowns/${await id()}/maintenance`, { note: "Maintenance technician on site" })));
    if (b.e < now) at(b.e, 0, async () => void (await post(`/shopfloor/breakdowns/${await id()}/release`, { resolutionNote: b.fix, safetyConfirmed: true })));
  }

  // IQC deliveries.
  const ls = (w: number, th: number, pass = true) => [{ index: 0, pass: true }, { index: 1, value: w }, { index: 2, value: th }, { index: 3, pass }, { index: 4, pass: true }];
  const iqc: [string, string, number, string, number, (id: string) => Promise<void>][] = [
    ["PPWG80-330", "AD-24-1201", 6000, "DO-AD-55190", 300, async (id) => void (await post(`/qc/inspections/${id}/check-out`, { results: ls(0.2, 1) }))],
    ["SGP80-330", "UPM-24-5530", 8000, "DO-UPM-8860", 260, async (id) => void (await post(`/qc/inspections/${id}/check-out`, { results: ls(-0.3, 2) }))],
    ["PPCL50-330", "RAF-24-3310", 5000, "DO-RAF-1120", 220, async (id) => void (await post(`/qc/inspections/${id}/check-out`, { results: ls(0.1, -1) }))],
    ["INK-UV-K", "FG-K-24130", 40, "DO-FG-0440", 200, async (id) => void (await post(`/qc/inspections/${id}/check-out`, { results: [{ index: 0, pass: true }, { index: 1, value: 0.6 }] }))],
    ["INK-UV-Y", "FG-Y-24131", 40, "DO-FG-0441", 150, async (id) => {
      await post(`/qc/inspections/${id}/check-out`, { results: [{ index: 0, pass: true }, { index: 1, value: 2.4 }] });
      await post(`/qc/inspections/${id}/disposition`, { disposition: "USE_AS_IS", note: "ΔE 2.4 accepted for black-text jobs only (QA manager)" });
    }],
    ["PPWG80-330", "AD-24-1215", 6000, "DO-AD-55230", 96, async (id) => void (await post(`/qc/inspections/${id}/check-out`, { results: ls(0.4, 2) }))],
    ["SGP80-330", "UPM-24-5561", 8000, "DO-UPM-8891", 50, async (id) => void (await post(`/qc/inspections/${id}/check-out`, { results: ls(0, 0) }))],
    ["PPCL50-330", "RAF-24-3342", 5000, "DO-RAF-1161", 6, async (id) => void (await post(`/qc/inspections/${id}/check-out`, { results: ls(0.2, 1, false), defects: [{ defectCodeId: d.defect["MT-01"], qty: 3, remark: "Wrinkles on 3 rolls" }] }))],
    ["INK-UV-C", "FG-C-24150", 30, "DO-FG-0460", 1, async () => {}],
  ];
  for (const [code, lotRef, qty, deliveryRef, hoursAgo, after] of iqc) {
    if (!d.part[code]) continue;
    at(now - hoursAgo * HOUR, 1, async () => {
      const r = await post<{ id: string }>("/qc/iqc", { materialId: d.part[code], lotRef, qty, deliveryRef, sampleSize: 5 });
      await after(r.id);
    });
  }

  console.log(`Volume demo: replaying ${events.length} shopfloor / material / QC events…`);
  events.sort((a, b) => a.t - b.t || a.o - b.o);
  for (const e of events) {
    if (e.t > now) continue;
    d.setClock(new Date(e.t));
    await e.run();
  }
  d.setClock(null);

  // ----- Now: orders waiting, hold, cancel, machine changes, schedule ----------------
  console.log("Volume demo: orders, machine changes and the schedule…");
  const waiting = jobs.filter((j) => !j.started && j.woId);
  // Draft orders and Job Orders not released yet.
  for (const [k, [code, qty, lead]] of ([["FG-20301", 500000, 14], ["FG-20201", 80000, 12], ["FG-20402", 150000, 18]] as const).entries()) {
    const r = await post<{ id: string }>("/planning/production-job-orders", { bomId: bomOf[code], orderQty: qty, uom: "PCS", customerRef: `FC-${7700 + k}`, requiredDate: ymd(now + lead * 24 * HOUR), priority: "NORMAL" });
    if (k === 0) {
      await post(`/planning/production-job-orders/${r.id}/release`);
      await post("/planning/work-orders", { pjoId: r.id, quantity: qty / 2, plannedDate: ymd(now + 3 * 24 * HOUR) });
      const c = await post<{ id: string }>("/planning/work-orders", { pjoId: r.id, quantity: qty / 2, plannedDate: ymd(now + 5 * 24 * HOUR) });
      await post(`/planning/work-orders/${c.id}/cancel`, { reason: "Customer reduced the call-off; second half moved to next month's forecast" });
    }
  }
  const soft = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      console.warn(`  skipped ${label}: ${(e as Error).message.slice(0, 200)}`);
    }
  };
  const [hold, changed, urgent] = [waiting[2], waiting[4], waiting[3]];
  if (hold) await soft("hold", () => post(`/planning/work-orders/${hold.woId}/hold`, { reason: "Customer artwork change pending (new barcode)" }));
  const firstStep = async (j: JobState) => (await db.workOrderProcess.findFirstOrThrow({ where: { workOrderId: j.woId }, orderBy: { seq: "asc" } })).id;
  // A step not started yet moves at once (no supervisor decision needed).
  if (changed && d.mach["FP-02"]) await soft("machine change", async () => post("/shopfloor/machine-changes", { woProcessId: await firstStep(changed), toMachineId: d.mach["FP-02"], reason: "FP-01 loaded with long pharma runs; 6-colour job fits FP-02", clientTxnId: txn() }));

  await soft("auto schedule", async () => {
    const run = await post<{ id: string }>("/planning/schedule/runs", { horizonDays: 14, frozenHours: 0 });
    await post(`/planning/schedule/runs/${run.id}/apply`);
  });
  if (urgent)
    await soft("cut queue", async () => {
      const run = await post<{ id: string }>("/planning/schedule/urgent", { workOrderId: urgent.woId, reason: "Customer line stop – labels needed for tomorrow's filling run (air freight booked)", horizonDays: 14, frozenHours: 0 });
      await post(`/planning/schedule/runs/${run.id}/apply`);
    });

  // Close orders whose Job Order is finished and labelled.
  for (const j of jobs.filter((x) => x.finished && x.i < 3)) await soft(`complete ${j.woNo}`, () => post(`/planning/completion/${j.pjoId}/complete`, { override: true, note: "Delivered in full; small over / under run accepted." }));
}
