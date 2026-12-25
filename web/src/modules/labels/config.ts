/**
 * Printed labels (shipping, machine, Job Order, roll, EPC): what each type can print and
 * the layout a template without its own settings gets. The server keeps the
 * same field lists (`server/src/modules/qc/label-fields.ts`).
 */
export type LabelType = "SHIPPING" | "MACHINE" | "JOB_ORDER" | "ROLL" | "EPC";
export const LABEL_TYPES: { id: LabelType; label: string; hint: string }[] = [
  { id: "SHIPPING", label: "Shipping", hint: "On every carton of a released lot" },
  { id: "MACHINE", label: "Machine", hint: "On the machine; the handheld scans it" },
  { id: "JOB_ORDER", label: "Job Order", hint: "Travels with the job; the handheld scans it" },
  { id: "ROLL", label: "Roll", hint: "On a printed or slit roll between processes" },
  { id: "EPC", label: "EPC", hint: "On every received unit; scanned when it is issued" },
];

export type LabelSize = "half" | "full" | "halfLarge" | "fullLarge";
export const LABEL_SIZES: [LabelSize, string][] = [
  ["half", "Half width"],
  ["full", "Full width"],
  ["halfLarge", "Half, large"],
  ["fullLarge", "Full, large"],
];

export type BarcodeKind = "CODE128" | "QR" | "NONE";

export interface LabelOptions {
  showLogo: boolean;
  showCompany: boolean;
  title: string | null;
  footer: string | null;
  /** Leave out a field that has no value instead of printing "—". */
  hideEmpty: boolean;
  /** Print the code under the barcode. */
  barcodeText: boolean;
  fields: Record<string, { caption?: string | null; size?: LabelSize }>;
}

/** key, name, sample value, default size. */
type FieldDef = [key: string, name: string, sample: string, size?: LabelSize];
export const LABEL_FIELDS: Record<LabelType, FieldDef[]> = {
  SHIPPING: [
    ["customerName", "Customer", "Fresh Valley Sdn Bhd", "full"],
    ["productName", "Product name", "Mango Juice 1L front label", "fullLarge"],
    ["productCode", "Product code", "FG-10482"],
    ["customerPartNo", "Customer part no.", "FV-MJ1L-F"],
    ["customerRef", "Customer PO / ref", "PO-4471"],
    ["woNo", "Job Order", "JO-2026-00045"],
    ["lotNo", "Lot (OQC no.)", "OQC-2026-00012"],
    ["packedDate", "Packed date", "2026-11-23"],
    ["qty", "Quantity", "2000 PCS", "halfLarge"],
    ["cartonNo", "Carton", "1 / 6", "halfLarge"],
    ["pjoNo", "PJO no.", "P26-16182-02"],
    ["fatherCode", "Part Code", "A012-00012"],
    ["artworkRevision", "Artwork rev.", "02"],
    ["labelDescription", "Label description", "Mango juice 1L front", "full"],
    ["endUser", "End user", "Fresh Valley Retail"],
    ["supplierCode", "Supplier code", "SUP-0183"],
    ["labelsPerRoll", "Labels per roll", "1000"],
    ["inspector", "Inspector", "QC Inspector"],
    ["labelNo", "Label no.", "LBL-2026-0000001"],
  ],
  MACHINE: [
    ["machineCode", "Machine", "FP-01", "fullLarge"],
    ["machineName", "Name", "Nilpeter FA-17 (8 colour)", "full"],
    ["category", "Category", "Flexo press", "full"],
    ["processes", "Can do", "Printing, Lamination", "full"],
  ],
  JOB_ORDER: [
    ["woNo", "Job Order", "JO-2026-00045", "fullLarge"],
    ["labelDescription", "Label description", "Mango juice 1L front", "full"],
    ["qty", "Quantity", "10000 PCS", "halfLarge"],
    ["plannedDate", "Planned date", "09 Dec 2026"],
    ["customerRef", "Customer PO / ref", "PO-4471"],
    ["fatherCode", "Part Code", "A012-00012"],
    ["artworkRevision", "Artwork rev.", "02"],
    ["pjoNo", "PJO no.", "P26-16182-02"],
    ["priority", "Priority", "High"],
    ["route", "Processes", "1\u00a0Printing, 2\u00a0Die Cutting, 3\u00a0Slitting", "full"],
  ],
  ROLL: [
    ["rollNo", "Roll", "ROL-2026-0000012", "fullLarge"],
    ["woNo", "Job Order", "JO-2026-00045"],
    ["process", "Made by", "Printing"],
    ["qty", "Quantity", "2500 PCS", "halfLarge"],
    ["labelDescription", "Label description", "Mango juice 1L front", "full"],
    ["fatherCode", "Part Code", "A012-00012"],
    ["location", "Location", "WIP rack A1"],
    ["createdAt", "Registered", "09 Dec 2026, 10:15"],
    ["remarks", "Remarks", "Splice at 400 m", "full"],
  ],
  EPC: [
    ["epcNo", "EPC", "PPWG80-330-000012", "fullLarge"],
    ["materialCode", "Material Code", "PPWG80-330", "fullLarge"],
    ["description", "Description", "PP white gloss 80 µm 330 mm", "full"],
    ["serialNo", "Serial no.", "12"],
    ["qty", "Quantity", "330 M2", "halfLarge"],
    ["lotNo", "Lot", "L-26-1187"],
    ["supplier", "Supplier", "Avery Dennison", "full"],
    ["wmsReceiptRef", "WMS receipt", "GRN-10293"],
    ["receivedAt", "Received", "24 Dec 2026"],
    ["remarks", "Remarks", "Keep dry", "full"],
  ],
};

export const fieldDef = (type: LabelType, key: string) => LABEL_FIELDS[type].find(([k]) => k === key);
export const labelFieldName = (type: LabelType, key: string) => fieldDef(type, key)?.[1] ?? key;
/** The handheld scans these, so their barcode always holds the code itself. */
export const SCAN_FIELD: Partial<Record<LabelType, string>> = { MACHINE: "machineCode", JOB_ORDER: "woNo", ROLL: "rollNo", EPC: "epcNo" };

export const DEFAULT_OPTIONS: LabelOptions = { showLogo: false, showCompany: true, title: null, footer: null, hideEmpty: true, barcodeText: true, fields: {} };

export const SIZE_PRESETS: Record<LabelType, [number, number][]> = {
  SHIPPING: [[100, 75], [100, 50], [100, 150], [70, 50]],
  MACHINE: [[100, 75], [100, 50], [70, 50]],
  JOB_ORDER: [[100, 75], [100, 100], [100, 150]],
  ROLL: [[100, 75], [100, 50], [70, 50]],
  EPC: [[100, 50], [100, 75], [70, 50]],
};

/** Everything needed to draw one label. */
export interface LabelContent {
  type: LabelType;
  widthMm: number;
  heightMm: number;
  fields: string[];
  values: Record<string, string | null | undefined>;
  barcode: BarcodeKind;
  barcodeValue: string;
  options: LabelOptions;
  companyName?: string | null;
}
