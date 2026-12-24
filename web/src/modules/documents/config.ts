/**
 * Printed documents: what each one can contain (sections, table columns) and
 * its built-in default layout. End users change the layout in Document
 * Templates (System); the server stores only the layout, never a printed copy.
 */
export type DocType = "PJO" | "JOB_ORDER" | "MRS" | "MASTER_CARD" | "IQC_REPORT" | "OQC_REPORT";
export type Accent = "primary" | "neutral" | "success" | "warning" | "danger" | "info";

export interface DocLayout {
  page: { size: "A4" | "A5" | "LETTER"; orientation: "portrait" | "landscape"; marginMm: number; fontSizePt: number; accent: Accent; density: "compact" | "comfortable" };
  header: {
    /** The letterhead picture, when there is one, in place of logo and company text. */
    showLetterhead: boolean;
    showLogo: boolean;
    logoAlign: "left" | "right";
    showCompanyName: boolean;
    showAddress: boolean;
    showContact: boolean;
    showRegistration: boolean;
    title: string;
    subtitle: string;
    showDocNo: boolean;
    showDocDate: boolean;
    showBarcode: boolean;
    repeat: "all" | "first";
    divider: boolean;
    extraText: string;
  };
  sections: { key: string; enabled: boolean; title: string; columns?: string[] }[];
  notes: { title: string; text: string };
  signatures: { label: string }[];
  footer: { left: string; center: string; right: string; showPageNumbers: boolean; divider: boolean };
}

export interface SectionDef {
  key: string;
  label: string;
  kind: "fields" | "table" | "text" | "image" | "revision";
  /** Table columns, in the default order. */
  columns?: { key: string; label: string; align?: "right" | "center"; blank?: boolean; off?: boolean }[];
  /** Off by default (the user can turn it on). */
  off?: boolean;
  /** Printed without a heading unless the template gives it one. */
  untitled?: boolean;
}
export interface DocTypeDef {
  type: DocType;
  label: string;
  title: string;
  hint: string;
  sections: SectionDef[];
  signatures: string[];
  notes?: string;
  /** Print a barcode of the document number by default. */
  barcode?: boolean;
  orientation?: "portrait" | "landscape";
  /** Built-in layout is the title and the sections only (under the letterhead picture, when there is one): no company text, document no. / date or footer. */
  bare?: boolean;
  /** Section that came with the present content: a template saved without it takes the built-in content. */
  since?: string;
}

const col = (key: string, label: string, align?: "right" | "center", blank?: boolean) => ({ key, label, align, blank });
/** A column the user can add; not in the built-in layout. */
const optional = (key: string, label: string, align?: "right" | "center") => ({ key, label, align, off: true });

export const DOC_TYPES: DocTypeDef[] = [
  {
    type: "PJO",
    label: "Production Job Order",
    title: "Production Job Order",
    hint: "Order sheet: order details, product, artwork, materials and its Job Orders.",
    sections: [
      { key: "order", label: "Order details", kind: "fields" },
      { key: "product", label: "Product", kind: "fields" },
      { key: "artwork", label: "Artwork", kind: "image" },
      { key: "components", label: "Materials (BOM)", kind: "table", columns: [col("materialCode", "Material Code"), col("description", "Description"), col("quantity", "Qty", "right"), col("uom", "UOM")] },
      { key: "jobOrders", label: "Job Orders", kind: "table", columns: [col("woNo", "Job Order"), col("status", "Status"), col("quantity", "Qty", "right"), col("plannedDate", "Planned"), col("priority", "Priority")] },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    signatures: ["Prepared by", "Approved by"],
    barcode: true,
  },
  {
    type: "JOB_ORDER",
    label: "Job Order traveller",
    title: "Job Order",
    hint: "Travels with the job on the floor: barcode, product, artwork and the process route with sign-off columns.",
    sections: [
      { key: "job", label: "Job details", kind: "fields" },
      { key: "product", label: "Product", kind: "fields" },
      { key: "spec", label: "Label specification", kind: "fields" },
      { key: "customer", label: "Customer requirements", kind: "fields" },
      { key: "artwork", label: "Artwork", kind: "image" },
      {
        key: "route",
        label: "Process route",
        kind: "table",
        columns: [col("seq", "#", "center"), col("process", "Process"), col("machine", "Machine"), col("target", "Target", "right"), col("good", "Good", "right"), col("reject", "Reject", "right"), col("status", "Status"), col("operator", "Operator", undefined, true), col("date", "Date / time", undefined, true)],
      },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    signatures: ["Issued by", "Supervisor", "QC"],
    barcode: true,
    orientation: "landscape",
  },
  {
    type: "MRS",
    label: "Material Requisition Sheet",
    title: "Material Requisition Sheet",
    hint: "Store picking and issue record: lines with requested / issued balances and movements.",
    sections: [
      { key: "details", label: "Requisition", kind: "fields" },
      {
        key: "lines",
        label: "Material lines",
        kind: "table",
        columns: [col("lineNo", "#", "center"), col("materialCode", "Material Code"), col("description", "Description"), col("uom", "UOM"), col("requested", "Requested", "right"), col("issued", "Issued", "right"), col("additional", "Additional", "right"), col("returned", "Returned", "right"), col("rejected", "Rejected", "right"), col("remaining", "To issue", "right"), col("lot", "Lot / roll", undefined, true), optional("calculated", "Calculated need")],
      },
      { key: "movements", label: "Movements", kind: "table", off: true, columns: [col("txnNo", "Txn"), col("type", "Type"), col("material", "Material"), col("qty", "Qty", "right"), col("lot", "Lot"), col("by", "By"), col("at", "At")] },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    signatures: ["Requested by", "Issued by (store)", "Received by"],
    barcode: true,
    orientation: "landscape",
  },
  {
    type: "MASTER_CARD",
    label: "Master Card",
    title: "MASTER CARD",
    hint: "One engineering sheet: product, specification, materials, die cut, process detail, packing and revision.",
    sections: [
      { key: "general", label: "Label details", kind: "fields", untitled: true },
      { key: "artwork", label: "Artwork", kind: "image", off: true },
      { key: "productSpec", label: "Product Specification", kind: "fields" },
      { key: "materials", label: "Material Spec - Engineering", kind: "table", columns: [col("materialCode", "Material"), col("description", "Description"), col("qpa", "QPA", "right"), col("width", "Width", "right"), col("length", "Length", "right"), col("height", "Height / Diameter", "right")] },
      { key: "die", label: "Die cut", kind: "fields", untitled: true },
      {
        key: "process",
        label: "Process Detail - Engineering",
        kind: "table",
        columns: [col("seq", "Seq No", "center"), col("process", "Process"), col("category", "Machine Category"), col("machine", "Machine"), col("setup", "Setup Time (mins)", "right"), col("output", "Output Per Press", "right"), col("prints", "No of Print", "right"), col("speed", "Speed Time", "right"), col("speedUom", "Speed Uom")],
      },
      { key: "packing", label: "Packing", kind: "fields", untitled: true },
      { key: "revision", label: "Revision and approval", kind: "revision", untitled: true },
    ],
    signatures: [],
    bare: true,
    since: "general",
  },
  {
    type: "IQC_REPORT",
    label: "IQC inspection report",
    title: "Incoming Inspection Report",
    hint: "Incoming lot: details, check results, defects and disposition.",
    sections: [
      { key: "details", label: "Lot details", kind: "fields" },
      { key: "checks", label: "Check results", kind: "table", columns: [col("no", "#", "center"), col("check", "Check"), col("spec", "Specification"), col("result", "Result", "center"), col("note", "Note")] },
      { key: "defects", label: "Defects", kind: "table", columns: [col("code", "Code"), col("name", "Defect"), col("category", "Category"), col("severity", "Severity"), col("qty", "Qty", "right"), col("remark", "Remark")] },
      { key: "disposition", label: "Disposition", kind: "fields" },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    signatures: ["Inspected by", "Approved by (QC)"],
    barcode: true,
  },
  {
    type: "OQC_REPORT",
    label: "OQC inspection report",
    title: "Outgoing Quality Report",
    hint: "Finished lot: Job Order, check results, defects, disposition – usable as a certificate of conformance.",
    sections: [
      { key: "details", label: "Lot details", kind: "fields" },
      { key: "checks", label: "Check results", kind: "table", columns: [col("no", "#", "center"), col("check", "Check"), col("spec", "Specification"), col("result", "Result", "center"), col("note", "Note")] },
      { key: "defects", label: "Defects", kind: "table", columns: [col("code", "Code"), col("name", "Defect"), col("category", "Category"), col("severity", "Severity"), col("qty", "Qty", "right"), col("remark", "Remark")] },
      { key: "disposition", label: "Disposition", kind: "fields" },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    signatures: ["Inspected by", "Approved by (QC)"],
    notes: "We certify that the goods above were inspected and conform to the agreed specification unless stated otherwise.",
    barcode: true,
  },
];

export const docTypeDef = (t: DocType) => DOC_TYPES.find((d) => d.type === t)!;

export const FOOTER_TOKENS = ["{docNo}", "{printedBy}", "{printedAt}", "{page}", "{pages}", "{company}"];

export function defaultLayout(t: DocType): DocLayout {
  const d = docTypeDef(t);
  const full = !d.bare;
  return {
    page: { size: "A4", orientation: d.orientation ?? "portrait", marginMm: full ? 12 : 10, fontSizePt: full ? 9 : 8, accent: full ? "primary" : "neutral", density: full ? "comfortable" : "compact" },
    header: {
      showLetterhead: true,
      showLogo: full,
      logoAlign: full ? "left" : "right",
      showCompanyName: full,
      showAddress: full,
      showContact: full,
      showRegistration: false,
      title: d.title,
      subtitle: "",
      showDocNo: full,
      showDocDate: full,
      showBarcode: !!d.barcode,
      repeat: "all",
      divider: true,
      extraText: "",
    },
    sections: d.sections.map((s) => ({ key: s.key, enabled: !s.off, title: s.untitled ? "" : s.label, ...(s.columns ? { columns: s.columns.filter((c) => !c.off).map((c) => c.key) } : {}) })),
    notes: { title: d.notes ? "Declaration" : "", text: d.notes ?? "" },
    signatures: d.signatures.map((label) => ({ label })),
    footer: full ? { left: "{company}", center: "Printed {printedAt} by {printedBy}", right: "", showPageNumbers: true, divider: true } : { left: "", center: "", right: "", showPageNumbers: false, divider: false },
  };
}

/** A stored layout with any section added since it was saved (appended, off). */
export function normalizeLayout(t: DocType, stored: DocLayout | null | undefined): DocLayout {
  const base = defaultLayout(t);
  if (!stored) return base;
  const { sections: known, since } = docTypeDef(t);
  if (since && !stored.sections.some((s) => s.key === since)) return base;
  // Component Codes (once Son Codes) are not shown (user request 2026-12-23): a title saved before that takes the new words.
  const sections = stored.sections.filter((s) => known.some((k) => k.key === s.key)).map((s) => ({ ...s, title: s.title.replace(/(son|component) codes?/i, "Materials") }));
  for (const k of known) if (!sections.some((s) => s.key === k.key)) sections.push({ key: k.key, enabled: false, title: k.untitled ? "" : k.label, ...(k.columns ? { columns: k.columns.filter((c) => !c.off).map((c) => c.key) } : {}) });
  return { ...base, ...stored, page: { ...base.page, ...stored.page }, header: { ...base.header, ...stored.header }, footer: { ...base.footer, ...stored.footer }, notes: { ...base.notes, ...stored.notes }, sections };
}

export const PAPER_MM: Record<DocLayout["page"]["size"], [number, number]> = { A4: [210, 297], A5: [148, 210], LETTER: [216, 279] };
export const pageMm = (p: DocLayout["page"]): [number, number] => {
  const [w, h] = PAPER_MM[p.size];
  return p.orientation === "landscape" ? [h, w] : [w, h];
};
