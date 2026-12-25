import { statusLabel } from "@/components/status";
import { api } from "@/lib/api";
import { formatDate, formatDateTime, humanize } from "@/lib/utils";
import { fileUrl, thumbUrl, type FileInfo } from "@/modules/bom/api";
import { groupQty, needParts } from "@/modules/bom/material-need";
import type { ProductDetail } from "@/modules/bom/product-api";
import { windingImage } from "@/modules/bom/winding-icon";
import { jobCustomerLines, type JobCustomer, type ProductionSheet, type WoView } from "@/modules/planning/api";
import type { MrsDetail } from "@/modules/planning/ops-api";
import { DEFECT_CATEGORY_LABEL, DISPOSITION_LABEL, type InspectionDetail } from "@/modules/qc/api";
import type { DocType } from "./config";

/**
 * Document content: each section's block, built on demand from the same
 * detail endpoints the screens use. Nothing here is stored.
 */
export type Block =
  | { kind: "fields"; items: { label: string; value: string; image?: string }[] }
  | { kind: "table"; caption?: string; rows: Record<string, string>[] }
  | { kind: "revision"; revisionNo: number | null; preparedBy: string; approvedBy: string }
  /** "Label : value" lines in two columns; `rule` = a line to sign or write on. */
  | { kind: "lines"; left: Line[]; right: Line[] }
  | { kind: "winding"; position: number | null; note: string }
  /** The route of one Job Order with its single barcode (null = a split order without Job Orders). */
  | { kind: "route"; jobNo: string | null; steps: { seq: string; process: string; machine: string }[] }
  | { kind: "text"; text: string }
  | { kind: "image"; src: string | null; caption: string };
export interface Line {
  label: string;
  value: string;
  bold?: boolean;
  rule?: boolean;
}
export interface DocData {
  docNo: string;
  docDate: string;
  barcode?: string;
  blocks: Record<string, Block | undefined>;
}

const n = (v: string | number | null | undefined, unit?: string | null) => (v === null || v === undefined || v === "" ? "—" : `${Number(v).toLocaleString(undefined, { maximumFractionDigits: 4 })}${unit ? ` ${unit}` : ""}`);
const t = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "—" : String(v));
const rev = (r: number | null | undefined) => (r == null ? "—" : `Rev ${String(r).padStart(2, "0")}`);
const fields = (items: [string, string][]): Block => ({ kind: "fields", items: items.map(([label, value]) => ({ label, value })) });
const art = (file: FileInfo | null | undefined, caption: string): Block => ({
  kind: "image",
  src: file ? (file.hasThumbnail ? thumbUrl(file.id) : file.previewKind === "image" ? fileUrl(file.id) : null) : null,
  caption,
});
const text = (v: string | null | undefined): Block | undefined => (v?.trim() ? { kind: "text", text: v } : undefined);

/** The documents one record prints: a Production Job Order has a sheet per Job Order, everything else one. */
export async function loadDocuments(type: DocType, id: string): Promise<DocData[]> {
  if (type !== "PJO") return [await loadDocument(type, id)];
  const p = await api.get<ProductionSheet>(`/planning/production-job-orders/${id}/sheet`);
  return p.sheets.map((s) => productionOrder(p, s));
}

function productionOrder(p: ProductionSheet, s: ProductionSheet["sheets"][number]): DocData {
  const line = (label: string, value: string | null | undefined, more: Partial<Line> = {}): Line => ({ label, value: value ?? "", ...more });
  const qty = (v: string | number | null, unit = "") => (v == null ? "" : `${n(v)}${unit}`);
  /** Dates as on the customer's sheet: 2026/12/23. */
  const day = (v: string | null | undefined) => v?.slice(0, 10).replaceAll("-", "/");
  const mm = (v: number) => `${v.toFixed(2)}MM`;
  const form = p.form?.toLowerCase() ?? "";
  const piece = form.includes("sheet") ? "SHEET" : "ROLL";
  return {
    docNo: p.pjoNo,
    docDate: formatDate(p.createdAt),
    barcode: s.woNo ?? undefined,
    blocks: {
      order: {
        kind: "lines",
        left: [line("To", p.customerName), line("Area", p.area)],
        right: [
          line("Prod No", p.pjoNo, { bold: true }),
          line("SO No", p.salesOrderRef),
          line("PO No", p.customerPoRef),
          line("Production Date", day(s.productionDate)),
          line("Delivery Date", day(p.requiredDate)),
          line("Page No", "Page {page} of {pages}"),
        ],
      },
      product: {
        kind: "lines",
        left: [
          line("Part Code", p.partCode),
          line("Part Description", p.description),
          line("SO item remark", p.soItemRemark),
          line("Measurement (H x W)", p.heightMm != null && p.widthMm != null ? `${mm(p.heightMm)}(H) X ${mm(p.widthMm)}(W)` : ""),
          line("Col", p.colours),
          line(`Pcs per ${piece === "SHEET" ? "sheet" : "roll/ sheet"}`, qty(p.pcsPerRoll, ` PCS / ${piece}`)),
          line("Roll/Pcs per pack", qty(p.packQty, piece === "SHEET" ? " PCS / PACK" : " ROLL / PACK")),
          line("Carton per Pallet", qty(p.cartonsPerPallet)),
        ],
        right: [line("Diecut Location", p.dieLocation), line("Plan QTY", qty(s.quantity, ` ${p.uom}`)), line("SO QTY", qty(p.soQty, ` ${p.soUom}`))],
      },
      direction: { kind: "winding", position: p.winding, note: p.printingDirection ?? "" },
      artwork: { kind: "image", src: thumbUrl(p.artworkFileId), caption: p.partCode },
      pickList: { kind: "table", rows: s.materials.map((m, i) => ({ no: String(i + 1), materialCode: m.materialCode, description: m.description, uom: m.uom, required: qty(m.required) })) },
      // Steps are numbered in tens, as on the customer's sheet.
      route: { kind: "route", jobNo: s.woNo, steps: s.steps.map((x) => ({ seq: String(x.seq * 10), process: x.process, machine: x.machines.join(", ") })) },
      remarks: { kind: "text", text: [p.remarks, s.remarks].filter(Boolean).join("\n") },
      signoff: { kind: "lines", left: [line("Prepared By", p.preparedBy, { bold: true, rule: true })], right: [line("Approved By", "", { bold: true, rule: true }), line("Type", p.orderType, { bold: true, rule: true })] },
    },
  };
}

async function loadDocument(type: Exclude<DocType, "PJO">, id: string): Promise<DocData> {
  switch (type) {
    case "JOB_ORDER": {
      const [w, c] = await Promise.all([api.get<WoView>(`/planning/work-orders/${id}`), api.get<JobCustomer>(`/planning/work-orders/${id}/customer`)]);
      const lines = jobCustomerLines(c);
      return {
        docNo: w.woNo,
        docDate: formatDate(w.releasedAt ?? w.plannedDate),
        barcode: w.woNo,
        blocks: {
          job: fields([
            ["Job Order", w.woNo],
            ["Status", statusLabel("wo", w.status)],
            ["Quantity", n(w.quantity, w.uom)],
            ["Planned date", formatDate(w.plannedDate)],
            ["Priority", statusLabel("priority", w.priority)],
            ["Production Job Order", w.pjo.pjoNo],
            ["Customer ref.", t(w.pjo.customerRef)],
            ["Released", formatDateTime(w.releasedAt)],
          ]),
          product: fields([
            ["Part Code", w.pjo.fatherCode],
            ["Label description", w.pjo.labelDescription],
            ["Artwork", rev(w.pjo.artworkRevision)],
            ["BOM revision", rev(w.pjo.componentRevision)],
          ]),
          spec: fields(lines.spec),
          customer: fields(lines.customer),
          artwork: art(w.pjo.artworkFile, `${w.pjo.fatherCode} · Artwork ${rev(w.pjo.artworkRevision)}`),
          route: {
            kind: "table",
            rows: w.processes.map((p) => ({
              seq: String(p.seq),
              process: p.process.name,
              machine: p.assignedMachine?.code ?? p.plannedMachine?.code ?? "",
              target: n(p.quantities.target),
              good: Number(p.quantities.good) ? n(p.quantities.good) : "",
              reject: Number(p.quantities.reject) ? n(p.quantities.reject) : "",
              status: statusLabel("process", p.status),
              operator: "",
              date: "",
            })),
          },
          remarks: text([w.remarks, w.holdReason ? `On hold: ${w.holdReason}` : null].filter(Boolean).join("\n")),
        },
      };
    }
    case "MRS": {
      const m = await api.get<MrsDetail>(`/material/requisitions/${id}`);
      return {
        docNo: m.mrsNo,
        docDate: formatDate(m.createdAt),
        barcode: m.mrsNo,
        blocks: {
          details: fields([
            ["MRS No.", m.mrsNo],
            ["Status", statusLabel("mrs", m.status)],
            ["Job Order", `${m.workOrder.woNo} (${n(m.workOrder.quantity, m.workOrder.uom)})`],
            ["Production Job Order", m.pjo.pjoNo],
            ["Part Code", m.pjo.fatherCode],
            ["Label description", m.pjo.labelDescription],
            ["Raised", `${formatDateTime(m.createdAt)}${m.createdBy ? ` by ${m.createdBy}` : ""}`],
            ["Route", m.workOrder.processes.map((p) => p.name).join(" → ") || "—"],
          ]),
          lines: {
            kind: "table",
            rows: m.lines.map((l) => ({
              lineNo: String(l.lineNo),
              materialCode: l.materialCode,
              description: l.materialDescription,
              uom: l.uom,
              requested: n(l.requested),
              calculated: l.calculated ? needParts(l.calculated) || `${groupQty(l.calculated.total)} net` : "—",
              issued: n(l.issued),
              additional: Number(l.additional) ? n(l.additional) : "",
              returned: Number(l.returned) ? n(l.returned) : "",
              rejected: Number(l.rejected) ? n(l.rejected) : "",
              remaining: n(l.remainingToIssue),
              lot: "",
            })),
          },
          movements: { kind: "table", rows: m.transactions.map((x) => ({ txnNo: x.txnNo, type: humanize(x.type), material: t(x.materialCode), qty: n(x.qty, x.uom), lot: t(x.lotRef), by: t(x.by), at: formatDateTime(x.at) })) },
          remarks: text(m.remarks),
        },
      };
    }
    case "MASTER_CARD": {
      const p = await api.get<ProductDetail>(`/products/${id}`);
      // The same revision as the Master Card page: in production, else frozen for a sample, else the draft.
      const c = p.released ?? p.samples[0] ?? p.draft;
      const s = c?.spec ?? {};
      const mm = (v: number | null | undefined, digits = 2) => (v == null ? "" : `${v.toFixed(digits)} mm`);
      const qty = (v: string | number | null | undefined, unit = "") => (v == null || v === "" ? "" : `${n(v)}${unit}`);
      const form = s.afrfForm?.toLowerCase() ?? "";
      // Roll or sheet comes from the card's Form; the units stay out when it says neither.
      const piece = form.includes("sheet") ? "SHEET" : form.includes("roll") ? "ROLL" : null;
      const colours = c?.colours.map((x) => x.name).join(", ");
      return {
        docNo: `${p.productCode} ${rev(c?.revisionNo)}`,
        docDate: formatDate(c?.releasedAt ?? c?.createdAt),
        barcode: p.productCode,
        blocks: {
          general: fields([
            ["Art No", p.fatherCode.fatherCode],
            ["Part Code", p.part.code],
            ["Customer Code", s.customerCode ?? ""],
            ["Customer Part Code", s.customerPartCode ?? ""],
            ["End User", s.endUser ?? ""],
            ["Part Description", p.name],
            ["Measurement (H x W)", s.labelHeightMm != null && s.labelHeightMm === s.labelWidthMm && c?.artwork.round ? `${mm(s.labelHeightMm)} diameter` : s.labelHeightMm != null && s.labelWidthMm != null ? `${mm(s.labelHeightMm)} (H) x ${mm(s.labelWidthMm)} (W)` : ""],
          ]),
          artwork: art(c?.artwork.file ?? p.artworkFile, `${p.fatherCode.fatherCode} · ${c?.artwork.labelDescription ?? p.fatherCode.labelDescription}`),
          productSpec: {
            kind: "fields",
            items: [
              { label: "Material", value: s.afrfMaterial ?? "" },
              { label: "Packing Instruction", value: s.packingInstruction ?? "" },
              { label: "Color", value: s.afrfColor || colours || "" },
              { label: "Supplier Code", value: s.supplierCode ?? "" },
              { label: "Detail", value: s.afrfDetail ?? "" },
              { label: "Remark", value: s.afrfRemark ?? "" },
              { label: "Roll Pattern", value: [s.winding && `Position ${s.winding}`, s.printingDirection].filter(Boolean).join("\n"), image: s.winding ? windingImage(Number(s.winding)) : undefined },
              { label: "Special Instruction", value: s.specialInstruction ?? "" },
            ],
          },
          materials: {
            kind: "table",
            rows: (c?.qpa ?? []).map((l) => ({ materialCode: l.materialCode, description: l.materialDescription, qpa: l.qpa == null ? "" : `${l.qpa} ${l.uom}`, width: mm(l.widthMm), length: mm(l.lengthMm), height: mm(l.heightMm) })),
          },
          die: fields([
            ["Die Cut Code", c?.die?.code ?? s.dieRef ?? ""],
            ["Sample Count", qty(s.sampleCount)],
            ["Feed Length", mm(c?.dieSpec.feedLengthMm, 3)],
            ["Feed UPS", qty(c?.dieSpec.feedUps, " UPS")],
            ["Actual UPS", qty(c?.dieSpec.actualUps, " UPS")],
          ]),
          process: {
            kind: "table",
            caption: `Routine Code : ${c?.routine?.code ?? ""}`,
            rows: (c?.routine?.stepDetail ?? []).map((st) => {
              const d = s.processDetail?.find((x) => x.seq === st.seq);
              // One line per machine that can run the step, the same line in each machine column.
              const each = (f: (m: (typeof st.machines)[number]) => string) => st.machines.map(f).join("\n");
              return {
                seq: String(st.seq),
                process: st.process,
                category: st.machineCategory?.code ?? "",
                machine: each((m) => m.code),
                setup: each((m) => (m.rate ? n(m.rate.setupMinutes) : "—")),
                output: qty(d?.outputPerPress),
                prints: qty(d?.noOfPrint),
                speed: each((m) => (m.rate ? n(m.rate.rate) : "—")),
                speedUom: each((m) => (m.rate ? `${m.rate.rateUom} / ${m.rate.ratePer === "HOUR" ? "hour" : "min"}` : "—")),
              };
            }),
          },
          packing: fields([
            ["Packing Type", s.afrfForm ?? ""],
            ["Pcs per roll / sheet", qty(s.labelsPerRoll ?? p.part.pcsPerRoll, ` ${p.uom}${piece ? ` / ${piece}` : ""}`)],
            ["Roll / Pcs per pack", qty(p.part.packQty, piece ? ` ${piece === "ROLL" ? "ROLL" : p.uom} / PACK` : " / PACK")],
            ["Carton per Pallet", qty(p.part.cartonsPerPallet)],
          ]),
          revision: { kind: "revision", revisionNo: c?.revisionNo ?? null, preparedBy: c?.createdBy ?? "", approvedBy: c?.releasedBy ?? "" },
        },
      };
    }
    case "IQC_REPORT":
    case "OQC_REPORT": {
      const i = await api.get<InspectionDetail>(`/qc/inspections/${id}`);
      const iqc = i.type === "IQC";
      return {
        docNo: i.inspNo,
        docDate: formatDate(i.checkedOutAt ?? i.checkedInAt),
        barcode: i.inspNo,
        blocks: {
          details: fields([
            ["Inspection No.", i.inspNo],
            ["Status", statusLabel("qc", i.status)],
            ["Result", i.result ?? "Pending"],
            ...(iqc
              ? ([
                  ["Part", i.part ? `${i.part.code} – ${i.part.description}` : "—"],
                  ["Lot / roll", t(i.lotRef)],
                  ["Supplier", t(i.supplierName)],
                  ["DO / delivery ref.", t(i.deliveryRef)],
                ] as [string, string][])
              : ([
                  ["Job Order", i.workOrder ? `${i.workOrder.woNo} (${i.workOrder.pjoNo})` : "—"],
                  ["Part Code", i.workOrder ? `${i.workOrder.fatherCode} – ${i.workOrder.labelDescription}` : "—"],
                  ["Customer ref.", t(i.workOrder?.customerRef)],
                ] as [string, string][])),
            ["Lot quantity", n(i.qty, i.uom)],
            ["Sample size", n(i.sampleSize, i.uom)],
            ["Good / reject", `${n(i.goodQty)} / ${n(i.rejectQty)} ${i.uom}`],
            ["Template", i.template ? `${i.template.code} – ${i.template.name}` : "—"],
            ["Checked in", `${formatDateTime(i.checkedInAt)}${i.checkedInBy ? ` · ${i.checkedInBy}` : ""}`],
            ["Checked out", i.checkedOutAt ? `${formatDateTime(i.checkedOutAt)}${i.checkedOutBy ? ` · ${i.checkedOutBy}` : ""}` : "—"],
          ]),
          checks: {
            kind: "table",
            rows: i.checks.map((c, k) => ({
              no: String(k + 1),
              check: c.label,
              spec: [c.target, c.min != null ? `min ${c.min}` : null, c.max != null ? `max ${c.max}` : null].filter(Boolean).join(" · ") + (c.unit ? ` ${c.unit}` : "") || "—",
              result: c.kind === "MEASURE" ? `${c.value ?? "—"}${c.pass === false ? " (OUT)" : ""}` : c.pass == null ? "—" : c.pass ? "Pass" : "Fail",
              note: t(c.note),
            })),
          },
          defects: { kind: "table", rows: i.defects.map((d) => ({ code: d.code, name: d.name, category: DEFECT_CATEGORY_LABEL[d.category], severity: humanize(d.severity), qty: n(d.qty), remark: t(d.remark) })) },
          disposition: fields([
            ["Disposition", i.disposition ? DISPOSITION_LABEL[i.disposition] : i.status === "PENDING_DISPOSITION" ? "Pending" : "Not required"],
            ["Reason", t(i.dispositionNote)],
            ["Decided", i.dispositionAt ? `${formatDateTime(i.dispositionAt)}${i.dispositionBy ? ` · ${i.dispositionBy}` : ""}` : "—"],
          ]),
          remarks: text(i.remarks),
        },
      };
    }
  }
}

/** Sample content for the template designer preview (clearly marked as a sample). */
export function sampleDocument(type: DocType): DocData {
  const rows = (n: number, f: (i: number) => Record<string, string>) => Array.from({ length: n }, (_, i) => f(i));
  const base = { docDate: formatDate(new Date()), barcode: "SAMPLE-0001" };
  const f = (items: string[]) => fields(items.map((l, i) => [l, `Sample ${i + 1}`] as [string, string]));
  const img: Block = { kind: "image", src: null, caption: "Artwork appears here" };
  const remarks: Block = { kind: "text", text: "Sample remarks text from the record." };
  switch (type) {
    case "PJO":
      return productionOrder(
        {
          pjoNo: "P26-16182-02", customerName: "Sample customer", area: "RAWANG", salesOrderRef: "SO2600016182", customerPoRef: "PO-000000", createdAt: new Date().toISOString(), requiredDate: new Date().toISOString(), uom: "PCS", soQty: "5000", soUom: "SET", soItemRemark: null, orderType: "SAMPLE",
          remarks: "Sample remarks text from the record.", preparedBy: "Sample name", partCode: "X000-00000", description: "Sample label", artworkFileId: "", heightMm: 100, widthMm: 80, colours: "4 COL + VARNISH", pcsPerRoll: 2000, packQty: 2, form: "Roll", cartonsPerPallet: null, winding: 3, printingDirection: null, dieLocation: "F3",
          sheets: [],
        },
        { woNo: "SAMPLE-0001", quantity: "10000", productionDate: new Date().toISOString(), remarks: null, steps: ["PRINTING", "DIECUT", "SLITTING"].map((process, i) => ({ seq: i + 1, process, machines: [`M-0${i + 1}`] })), materials: [{ materialCode: "MAT-100", description: "Sample material", uom: "ROLL", required: "7.1" }] },
      );
    case "JOB_ORDER":
      return { ...base, docNo: "WO-SAMPLE", blocks: { job: f(["Job Order", "Status", "Quantity", "Planned date", "Production Job Order"]), product: f(["Part Code", "Label description", "Artwork"]), artwork: img, route: { kind: "table", rows: ["Printing", "Lamination", "Die cutting", "Slitting", "Packing"].map((p, i) => ({ seq: String(i + 1), process: p, machine: `M-0${i + 1}`, target: "10,000", good: "", reject: "", status: "Pending", operator: "", date: "" })) }, remarks } };
    case "MRS":
      return { ...base, docNo: "MRS-SAMPLE", blocks: { details: f(["MRS No.", "Status", "Job Order", "Production Job Order", "Part Code"]), lines: { kind: "table", rows: rows(5, (i) => ({ lineNo: String(i + 1), materialCode: `MAT-${100 + i}`, description: "Sample material", uom: "M2", requested: "120", issued: "100", additional: "", returned: "", rejected: "", remaining: "20", lot: "" })) }, movements: { kind: "table", rows: rows(3, (i) => ({ txnNo: `TX-${i + 1}`, type: "Issue", material: `MAT-${100 + i}`, qty: "50 M2", lot: `LOT-${i + 1}`, by: "Store", at: base.docDate })) }, remarks } };
    case "MASTER_CARD":
      return {
        ...base,
        docNo: "FG-SAMPLE Rev 01",
        blocks: {
          general: f(["Art No", "Part Code", "Customer Code", "Customer Part Code", "End User", "Part Description", "Measurement (H x W)"]),
          artwork: img,
          productSpec: f(["Material", "Packing Instruction", "Color", "Supplier Code", "Detail", "Remark", "Roll Pattern", "Special Instruction"]),
          materials: { kind: "table", rows: rows(3, (i) => ({ materialCode: `MAT-${100 + i}`, description: "Sample material", qpa: "0.0140 M2", width: "330.00 mm", length: "", height: "" })) },
          die: f(["Die Cut Code", "Sample Count", "Feed Length", "Feed UPS", "Actual UPS"]),
          process: { kind: "table", caption: "Routine Code : SAMPLE", rows: rows(3, (i) => ({ seq: String(i + 1), process: ["Printing", "Die cutting", "Slitting"][i]!, category: "FLEXO", machine: `M-0${i + 1}`, setup: "30", output: "6", prints: "4", speed: "60", speedUom: "M / min" })) },
          packing: f(["Packing Type", "Pcs per roll / sheet", "Roll / Pcs per pack", "Carton per Pallet"]),
          revision: { kind: "revision", revisionNo: 1, preparedBy: "Sample name", approvedBy: "Sample name" },
        },
      };
    default:
      return { ...base, docNo: "QC-SAMPLE", blocks: { details: f(["Inspection No.", "Status", "Result", "Lot quantity", "Sample size", "Good / reject", "Checked in"]), checks: { kind: "table", rows: rows(4, (i) => ({ no: String(i + 1), check: `Sample check ${i + 1}`, spec: "min 1 · max 2 mm", result: i === 2 ? "Fail" : "Pass", note: "" })) }, defects: { kind: "table", rows: [{ code: "PR-01", name: "Ink smear", category: "Print", severity: "Minor", qty: "3", remark: "" }] }, disposition: f(["Disposition", "Reason", "Decided"]), remarks } };
  }
}
