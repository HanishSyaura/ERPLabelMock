import { demoLabel } from "./seed-demo-labels";
import { demoOrder, digitalCards, MIN, txn, type Coded, type StoryDeps } from "./seed-demo-cut-queue";

/**
 * DEVELOPMENT ONLY: demo data for the pages the order scenarios leave empty –
 * shift calendar days, print tooling, ink formulas and batches, machine
 * maintenance, NCR / CAPA, customer approvals, more sample requests and a live
 * job on DP-04 with a set-up sheet, first article, waste lines, a stop and an
 * output correction. Everything goes through the API. Each part runs once (it
 * is skipped when its records exist), so rerunning db:seed:demo is safe.
 */
export interface FloorDeps extends StoryDeps {
  /** Upload a small generated picture; returns the file id. */
  artwork: (title: string, sub: string, bg: string, fg?: string) => Promise<string>;
}

const DAY = 24 * 60 * MIN;
const dayText = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const inDays = (now: Date, n: number) => dayText(new Date(now.getTime() + n * DAY));

export async function loadFloor(deps: FloorDeps) {
  const { db, get, post, put, patch, setClock, artwork } = deps;
  const now = new Date();
  const done: string[] = [];
  const productOf = (code: string) => db.product.findFirst({ where: demoLabel(code), select: { id: true, bomId: true, customerName: true } });
  const machine = async (code: string) => (await db.machine.findUnique({ where: { code }, select: { id: true } }))?.id;
  const supervisor = await db.user.findUnique({ where: { username: "dev.supervisor" }, select: { id: true } });
  const qcUser = await db.user.findUnique({ where: { username: "dev.qcsupervisor" }, select: { id: true } });
  const completedJob = await db.workOrder.findFirst({ where: { status: "COMPLETED", pjo: { kind: "PRODUCTION" } }, orderBy: { woNo: "asc" }, select: { id: true, woNo: true, uom: true } });

  // ===== Shift calendar: a public holiday and a Saturday with overtime ==========
  if (!(await db.plantCalendarDay.count())) {
    const shifts = await get<{ id: string }[]>("/planning/shifts");
    const xmas = new Date(now.getFullYear(), 11, 25) > now ? new Date(now.getFullYear(), 11, 25) : new Date(now.getFullYear() + 1, 11, 25);
    await put(`/planning/calendar/days/${dayText(xmas)}`, { kind: "CLOSED", note: "Christmas Day (public holiday)" });
    await put(`/planning/calendar/days/${dayText(new Date(xmas.getFullYear() + 1, 0, 1))}`, { kind: "CLOSED", note: "New Year's Day (public holiday)" });
    const saturday = new Date(now.getTime() + ((6 - now.getDay() + 7) % 7 || 7) * DAY);
    if (shifts[0]) await put(`/planning/calendar/days/${dayText(saturday)}`, { kind: "WORKING", shiftIds: [shifts[0].id], note: "Overtime for the Fresh Valley order" });
    done.push("shift calendar days");
  }

  // ===== Print tooling: plates per colour of an artwork, anilox rollers ===========
  if (!(await db.printTool.count())) {
    const fv = await productOf("FG-10501");
    if (fv?.bomId) {
      const [art] = await get<{ id: string }[]>(`/boms/${fv.bomId}/artwork-revisions`);
      if (art) {
        for (const [i, colour] of ["Cyan", "Magenta", "Yellow", "Black"].entries()) {
          const plate = await post<{ id: string }>("/print-tools", { code: `PL-10501-${colour[0]}`, toolType: "PLATE", description: `Flexo plate ${colour}, 1.14 mm`, artworkRevisionId: art.id, colourName: colour, maxImpressions: 1_500_000, location: null });
          // Black is still waiting for its pre-press check.
          if (i < 3) await post(`/print-tools/${plate.id}/verify`, { note: "Checked against the signed proof" });
        }
      }
    }
    await post("/print-tools", { code: "AX-800", toolType: "ANILOX", description: "Anilox 800 lpi for process colours", lineCount: 800, cellVolume: "3.5", maxImpressions: 50_000_000 });
    const worn = await post<{ id: string }>("/print-tools", { code: "AX-360", toolType: "ANILOX", description: "Anilox 360 lpi for whites and varnish", lineCount: 360, cellVolume: "8", maxImpressions: 1_000_000 });
    // Close to the end of its life: the page warns.
    await post(`/print-tools/${worn.id}/usages`, { impressions: 920_000, clientTxnId: txn(), remarks: "Counted at the last service" });
    done.push("print tools");
  }

  // ===== Ink: formulas and mixed batches with colour readings ===================
  if (!(await db.inkFormula.count())) {
    const inks = await db.material.findMany({ where: { code: { startsWith: "INK" }, status: "ACTIVE" }, select: { id: true, code: true }, orderBy: { code: "asc" } });
    const std = await db.colourStandard.findFirst({ where: { status: "ACTIVE" }, orderBy: { code: "asc" }, include: { revisions: { orderBy: { revisionNo: "desc" }, take: 1 } } });
    if (inks.length) {
      const lines = inks.length > 1 ? [{ materialId: inks[0]!.id, sharePct: 85 }, { materialId: inks[1]!.id, sharePct: 15 }] : [{ materialId: inks[0]!.id, sharePct: 100 }];
      const formula = await post<{ id: string }>("/ink/formulas", { code: "F-CYAN-01", name: "Process cyan UV", colourStandardId: std?.id ?? null, remarks: "Mix 3 minutes, check viscosity before use", lines });
      await post("/ink/formulas", { code: "F-VARN-01", name: "Matt varnish UV", colourStandardId: null, remarks: null, lines: [{ materialId: inks[inks.length - 1]!.id, sharePct: 100 }] });
      const batch = (lot: string, qty: number, expiry: string, extra: object = {}) =>
        post<{ id: string; batchNo: string }>("/ink/batches", { name: "Process cyan UV", colourStandardId: std?.id ?? null, uom: "KG", components: lines.map((l, i) => ({ materialId: l.materialId, lotRef: `${lot}-${i + 1}`, qty: Math.round((qty * l.sharePct) / 100 * 10) / 10 })), expiryDate: expiry, location: null, formulaId: formula.id, remarks: null, clientTxnId: txn(), ...extra });
      const good = await batch("LOT-C24", 5, inDays(now, 60));
      const rev = std?.revisions[0];
      if (rev) await post(`/ink/batches/${good.id}/readings`, { labL: Number(rev.labL) + 0.4, labA: Number(rev.labA) - 0.3, labB: Number(rev.labB) + 0.2 });
      const job = await db.workOrder.findFirst({ where: { status: { in: ["RELEASED", "IN_PROGRESS"] }, pjo: { kind: "PRODUCTION" } }, orderBy: { woNo: "desc" }, select: { id: true } });
      if (job) {
        await post(`/ink/batches/${good.id}/transactions`, { type: "ISSUE", qty: 2, workOrderId: job.id, remarks: "To press", clientTxnId: txn() });
        await post(`/ink/batches/${good.id}/transactions`, { type: "RETURN", qty: 0.4, workOrderId: job.id, remarks: "Left in the duct", clientTxnId: txn() });
      }
      done.push("ink formulas and batches");
    }
  }
  // An older batch, mixed two months ago and now past its expiry date: it can't be issued any more.
  const cyan = await db.inkFormula.findUnique({ where: { code: "F-CYAN-01" }, include: { lines: true } });
  if (cyan && (await db.inkBatch.count()) < 2) {
    setClock(new Date(now.getTime() - 63 * DAY));
    try {
      const old = await post<{ id: string }>("/ink/batches", { name: cyan.name, colourStandardId: cyan.colourStandardId, uom: "KG", components: cyan.lines.map((l, i) => ({ materialId: l.materialId, lotRef: `LOT-C23-${i + 1}`, qty: Math.round(2 * Number(l.sharePct)) / 100 })), expiryDate: inDays(now, -3), location: null, formulaId: cyan.id, remarks: null, clientTxnId: txn() });
      await post(`/ink/batches/${old.id}/transactions`, { type: "SCRAP", qty: 0.5, workOrderId: null, remarks: "Skinned over in the pot", clientTxnId: txn() });
    } finally {
      setClock(null);
    }
    done.push("expired ink batch");
  }

  // ===== Machine maintenance: an overdue plan, a finished service, a plan ahead ===
  if (!(await db.maintenancePlan.count())) {
    const [fp1, dc1, sr1] = [await machine("FP-01"), await machine("DC-01"), await machine("SR-01")];
    if (fp1) {
      const p = await post<{ id: string }>("/maintenance/plans", { machineId: fp1, title: "Monthly press service", intervalDays: 30, checklist: ["Grease the bearings", "Check the doctor blades", "Clean the anilox rollers", "Check the UV lamp hours"], nextDueDate: inDays(now, -2) });
      await post("/maintenance/orders", { planId: p.id });
    }
    if (dc1) {
      const p = await post<{ id: string }>("/maintenance/plans", { machineId: dc1, title: "Die station alignment", intervalDays: 14, checklist: ["Check the anvil roller", "Align the magnetic cylinder"], nextDueDate: inDays(now, -1) });
      const order = await post<{ id: string }>("/maintenance/orders", { planId: p.id });
      await post(`/maintenance/orders/${order.id}/start`, { stopsMachine: false });
      await post(`/maintenance/orders/${order.id}/finish`, { workDone: "Anvil roller cleaned, cylinder aligned to 0.02 mm", checklist: [{ done: true }, { done: true }] });
    }
    if (sr1) await post("/maintenance/plans", { machineId: sr1, title: "Slitter knife change", intervalDays: 60, checklist: ["Change the top knives", "Check the rewind tension"], nextDueDate: inDays(now, 12) });
    done.push("maintenance plans and orders");
  }

  // ===== NCR / CAPA: a closed customer complaint and an open internal one ========
  const owner = supervisor?.id ?? qcUser?.id;
  if (!(await db.ncr.count({ where: { source: "CUSTOMER" } }))) {
    const closed = await post<{ id: string }>("/qc/ncrs", { source: "CUSTOMER", severity: "MAJOR", title: "Labels lift on cold bottles", description: "Customer reports corners lifting after 24 h in the chiller", customerName: "Fresh Valley Sdn Bhd", qty: 1200, uom: completedJob?.uom ?? "PCS", workOrderId: completedJob?.id ?? null });
    await patch(`/qc/ncrs/${closed.id}`, { rootCause: "Adhesive lot for ambient use was issued instead of the chiller grade" });
    if (owner) {
      const a = await post<{ actions: { id: string }[] }>(`/qc/ncrs/${closed.id}/actions`, { kind: "CORRECTIVE", description: "Replace the 1,200 labels with chiller-grade stock", ownerId: owner, dueDate: inDays(now, -5) });
      await post(`/qc/ncrs/${closed.id}/actions/${a.actions[0]!.id}/complete`, { note: "Replacement delivered" });
      const b = await post<{ actions: { id: string }[] }>(`/qc/ncrs/${closed.id}/actions`, { kind: "PREVENTIVE", description: "Require IQC on chiller-grade face stock", ownerId: owner, dueDate: inDays(now, -2) });
      await post(`/qc/ncrs/${closed.id}/actions/${b.actions.at(-1)!.id}/complete`, { note: "IQC switched on for the part" });
      await post(`/qc/ncrs/${closed.id}/close`, { note: "Peel test passed on three rolls of the new stock" });
    }
    done.push("customer NCR");
  }
  if (!(await db.ncr.count({ where: { source: "IN_PROCESS" } }))) {
    const open = await post<{ id: string }>("/qc/ncrs", { source: "IN_PROCESS", severity: "MINOR", title: "Colour drift on the second roll", description: "Cyan ΔE went from 1.2 to 2.6 during the run", customerName: null, qty: 300, uom: "PCS", workOrderId: null });
    if (owner) await post(`/qc/ncrs/${open.id}/actions`, { kind: "CORRECTIVE", description: "Check the anilox and the ink viscosity at the next set-up", ownerId: owner, dueDate: inDays(now, 3) });
    done.push("in-process NCR");
  }

  // ===== Customer approvals: proofs sent, approved, rejected and waiting ========
  if ((await db.customerApproval.count({ where: { status: { not: "WAITING" } } })) < 3) {
    // Sent three days ago, answered yesterday. A proof already sent is answered, never sent twice.
    const send = async (code: string, kind: "DIGITAL_PROOF" | "PHYSICAL_PROOF", answer?: { decision: string; note?: string }) => {
      const p = await productOf(code);
      if (!p) return;
      const { revisions } = await get<{ revisions: { id: string }[] }>(`/products/${p.id}/artwork-revisions`);
      if (!revisions[0]) return;
      const sent = await db.customerApproval.findFirst({ where: { productId: p.id, kind, artworkRevisionId: revisions[0].id }, select: { id: true, status: true } });
      setClock(new Date(now.getTime() - 3 * DAY));
      const id = sent?.id ?? (await post<{ id: string }>("/approvals", { productId: p.id, kind, artworkRevisionId: revisions[0].id, colourStandardId: null, customerName: p.customerName ?? "Customer", sentNote: kind === "DIGITAL_PROOF" ? "PDF proof by e-mail" : "Printed proof by courier" })).id;
      setClock(null);
      if (answer && (!sent || sent.status === "WAITING")) await post(`/approvals/${id}/decision`, { decidedBy: "Customer purchasing", decidedOn: sent ? dayText(now) : inDays(now, -1), reference: null, note: answer.note ?? null, ...answer });
    };
    await send("FG-10501", "DIGITAL_PROOF", { decision: "APPROVED" });
    await send("FG-10501", "PHYSICAL_PROOF", { decision: "APPROVED" });
    await send("BP-PCM500", "DIGITAL_PROOF", { decision: "REJECTED", note: "Batch area too small, make it 25 mm" });
    await send("KLC-ALOE200", "PHYSICAL_PROOF");
    done.push("customer approvals");
  }

  // ===== Sample requests: a new artwork from the customer, one declined =========
  if ((await db.sampleRequest.count()) < 3) {
    const customer = (await db.customer.findFirst({ where: { status: "ACTIVE" }, orderBy: { code: "asc" }, select: { name: true } }))?.name ?? "Customer";
    const fresh = await post<{ id: string }>("/samples", { source: "CUSTOMER", reason: "NEW_PRODUCT", sampleType: "ARTWORK", description: "Mango juice 1 L, new label", customerName: customer, quantity: 30, uom: "PCS" });
    await post(`/samples/${fresh.id}/files`, { fileId: await artwork("Mango 1 L", "customer draft", "#f59e0b"), kind: "CUSTOMER_ARTWORK", roundId: null, note: "From the customer's designer" });
    await post(`/samples/${fresh.id}/decision`, { decision: "ACCEPTED" });
    const declined = await post<{ id: string }>("/samples", { source: "CUSTOMER", reason: "NEW_PRODUCT", sampleType: "PRE_PRODUCTION", description: "Metallic silver wine label", customerName: customer, quantity: 20, uom: "PCS" });
    await post(`/samples/${declined.id}/decision`, { decision: "DECLINED", note: "We have no cold-foil unit for this effect" });
    done.push("sample requests");
  }

  // ===== A live job on DP-04: set-up sheet, first article, waste, a stop, a correction =
  const DP4 = "DP-04";
  if (!(await db.productionSession.count({ where: { machine: { code: DP4 } } }))) {
    const proc = (await get<Coded[]>("/planning/processes")).find((p) => p.code === "PRINT");
    const category = (await get<Coded[]>("/planning/machine-categories")).find((c) => c.code === "DIGITAL");
    if (proc && category) {
      await digitalCards(deps, category.id);
      const m = (await get<Coded[]>("/planning/machines")).find((x) => x.code === DP4) ?? (await post<Coded>("/planning/machines", { code: DP4, name: "Digital press 4 (floor demo)", categoryId: category.id }));
      await put(`/planning/machines/${m.id}/rates`, { rates: [{ processId: proc.id, rate: 1, rateUom: "M", ratePer: "MINUTE", setupMinutes: 10, efficiencyPct: 100 }] });

      // Set-up sheet of the printing process and a first article check.
      const templates = await db.inspectionTemplate.findMany({ where: { status: "ACTIVE" }, select: { id: true, type: true } });
      const setupTpl = templates.find((x) => x.type === "SETUP")?.id ?? (await post<{ id: string }>("/qc/inspection-templates", { code: "SU-PRINT", name: "Press set-up", type: "SETUP", items: [{ label: "Web tension", kind: "MEASURE", unit: "N", required: true }, { label: "Impression", kind: "MEASURE", unit: "mm", required: true }, { label: "Plates clean", kind: "PASS_FAIL", required: false }] })).id;
      const procRow = await db.process.findUniqueOrThrow({ where: { id: proc.id }, select: { setupTemplateId: true } });
      if (!procRow.setupTemplateId) await patch(`/planning/processes/${proc.id}`, { setupTemplateId: setupTpl });
      const faTpl = (await post<{ id: string }>("/qc/inspection-templates", { code: "FA-PRINT", name: "First article (printing)", type: "IPQC", items: [{ label: "Text and barcode match the artwork", kind: "PASS_FAIL", required: true }, { label: "Label width", kind: "MEASURE", min: 99.5, max: 100.5, unit: "mm", required: true }] })).id;
      const setupNow = (await db.process.findUniqueOrThrow({ where: { id: proc.id }, include: { setupTemplate: { select: { items: true } } } })).setupTemplate;
      const setupItems = (setupNow?.items as { kind: string }[] | null) ?? [];

      const defect = await db.defectCode.findFirst({ where: { appliesProduction: true, status: "ACTIVE" }, orderBy: { code: "asc" }, select: { id: true } });
      const stopReason = await db.reasonCode.findFirst({ where: { category: "DOWNTIME", status: "ACTIVE" }, select: { id: true } })
        ?? (await post<{ id: string }>("/material/reasons", { category: "DOWNTIME", code: "INK-WAIT", description: "Waiting for ink" }));

      const at = (minutesAgo: number) => setClock(new Date(now.getTime() - minutesAgo * MIN));
      try {
        at(150);
        const job = await demoOrder(deps, { prefix: "DEMO-FLOOR", part: "", product: "FG-20101", qty: 6000, dueDays: 2, priority: "NORMAL", now });
        at(120);
        const { sessionId } = await post<{ sessionId: string }>("/shopfloor/check-in", { machineId: m.id, workOrderId: job.id, clientTxnId: txn() });
        at(115);
        if (setupItems.length) await post(`/shopfloor/sessions/${sessionId}/setup`, { results: setupItems.map((it, index) => (it.kind === "PASS_FAIL" ? { index, pass: true } : { index, value: index === 0 ? 180 : 1.4 })), clientTxnId: txn() });
        at(110);
        await post("/qc/process-inspections", { kind: "FIRST_ARTICLE", sessionId, templateId: faTpl, results: [{ index: 0, pass: true }, { index: 1, value: 100.1 }], clientTxnId: txn() });
        at(90);
        const waste = [{ type: "SETUP", qty: 60, unit: "PCS" }, ...(defect ? [{ type: "RUNNING", qty: 25, unit: "PCS", defectCodeId: defect.id, remark: "Ink spots" }] : []), { type: "MATRIX", qty: 3, unit: "M" }];
        await post(`/shopfloor/sessions/${sessionId}/outputs`, { goodQty: 1500, waste, clientTxnId: txn() });
        at(70);
        await post(`/shopfloor/sessions/${sessionId}/downtime`, { reasonCodeId: stopReason.id, note: "Cyan ran low", clientTxnId: txn() });
        at(55);
        await post(`/shopfloor/sessions/${sessionId}/resume`, { clientTxnId: txn() });
        at(40);
        await post(`/shopfloor/sessions/${sessionId}/outputs`, { goodQty: 1200, waste: [{ type: "SPLICE", qty: 15, unit: "PCS" }], clientTxnId: txn() });
        // The counter was misread: the supervisor corrects the last entry.
        at(30);
        const last = await db.productionOutput.findFirstOrThrow({ where: { sessionId }, orderBy: { id: "desc" }, select: { id: true } });
        await post(`/shopfloor/outputs/${last.id}/corrections`, { goodQty: 1150, waste: [{ type: "SPLICE", qty: 15, unit: "PCS" }], reason: "Counter misread, 50 labels counted twice", clientTxnId: txn() });
        console.log(`  Floor demo: ${job.woNo} running on ${DP4} with set-up sheet, first article, waste lines, a stop and a correction`);
        done.push(`live job on ${DP4}`);
      } finally {
        setClock(null);
      }
    }
  }

  console.log(done.length ? `  Added: ${done.join(", ")}` : "  Floor, quality and tooling demo already loaded.");
}
