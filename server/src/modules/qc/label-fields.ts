import { z } from "zod";

/**
 * What each kind of label can print (the web keeps the names and samples in
 * web/src/modules/labels/config.ts). Machine and Job Order labels are scanned
 * by the handheld, so their barcode always holds the code itself.
 */
export const LABEL_TYPES = ["SHIPPING", "MACHINE", "JOB_ORDER", "ROLL", "EPC"] as const;
export type LabelType = (typeof LABEL_TYPES)[number];

export const LABEL_FIELDS = {
  SHIPPING: [
    "customerName", "productName", "productCode", "customerPartNo", "customerRef", "woNo", "lotNo", "packedDate", "qty", "cartonNo",
    "pjoNo", "fatherCode", "artworkRevision", "labelDescription", "endUser", "supplierCode", "labelsPerRoll", "inspector", "labelNo",
  ],
  MACHINE: ["machineCode", "machineName", "category", "processes"],
  JOB_ORDER: ["woNo", "labelDescription", "qty", "plannedDate", "customerRef", "fatherCode", "artworkRevision", "pjoNo", "priority", "route"],
  ROLL: ["rollNo", "woNo", "process", "qty", "labelDescription", "fatherCode", "location", "createdAt", "remarks"],
  EPC: ["epcNo", "materialCode", "description", "serialNo", "qty", "lotNo", "supplier", "wmsReceiptRef", "receivedAt", "remarks"],
} as const satisfies Record<LabelType, readonly string[]>;
export type ShippingField = (typeof LABEL_FIELDS.SHIPPING)[number];

export const SCAN_FIELD: Partial<Record<LabelType, string>> = { MACHINE: "machineCode", JOB_ORDER: "woNo", ROLL: "rollNo", EPC: "epcNo" };

export const LABEL_SIZES = ["half", "full", "halfLarge", "fullLarge"] as const;

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
export const labelOptionsSchema = z.object({
  showLogo: z.boolean().default(false),
  showCompany: z.boolean().default(true),
  title: line(40),
  footer: line(120),
  hideEmpty: z.boolean().default(true),
  barcodeText: z.boolean().default(true),
  fields: z.record(z.string().max(30), z.object({ caption: line(30), size: z.enum(LABEL_SIZES).optional() })).default({}),
});
export type LabelOptions = z.infer<typeof labelOptionsSchema>;

const TYPE_NAME: Record<LabelType, string> = { SHIPPING: "shipping", MACHINE: "machine", JOB_ORDER: "Job Order", ROLL: "roll", EPC: "EPC" };

/** Fields, barcode and per-field look must belong to the label type. */
export function labelTemplateIssues(type: LabelType, t: { fields?: string[]; barcode?: string; barcodeField?: string; options?: LabelOptions | null }) {
  const allowed: readonly string[] = LABEL_FIELDS[type];
  const issues: { path: string; message: string }[] = [];
  const unknown = t.fields?.filter((k) => !allowed.includes(k)) ?? [];
  if (unknown.length) issues.push({ path: "fields", message: `A ${TYPE_NAME[type]} label can't print ${unknown.join(", ")}` });
  if (t.fields && new Set(t.fields).size !== t.fields.length) issues.push({ path: "fields", message: "A field is listed twice" });
  const scan = SCAN_FIELD[type];
  if (scan) {
    if (t.barcode === "NONE") issues.push({ path: "barcode", message: "This label is scanned, so it needs a barcode or QR code" });
    if (t.barcodeField && t.barcodeField !== scan) issues.push({ path: "barcodeField", message: `The barcode of a ${TYPE_NAME[type]} label holds its ${scan === "woNo" ? "Job Order no." : scan === "rollNo" ? "roll no." : scan === "epcNo" ? "EPC no." : "machine code"}` });
  } else if (t.barcodeField && !allowed.includes(t.barcodeField)) issues.push({ path: "barcodeField", message: "Choose a field this label can print" });
  const stray = Object.keys(t.options?.fields ?? {}).filter((k) => !allowed.includes(k));
  if (stray.length) issues.push({ path: "options", message: `Unknown field ${stray.join(", ")}` });
  return issues;
}
