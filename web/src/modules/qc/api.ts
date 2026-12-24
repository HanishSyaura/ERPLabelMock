import type { BarcodeKind, LabelOptions, LabelType } from "@/modules/labels/config";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeliveryStatus } from "@/modules/sales/api";
import { api, qs } from "@/lib/api";

/** Phase 5 QC: Defect Master, inspection / label templates, IQC, OQC, shipping labels. */

export type QcType = "IQC" | "OQC";
/** IPQC = first article and in-process checks, SETUP = machine set-up sheet; they have templates but no lot. */
export type TemplateType = QcType | "IPQC" | "SETUP" | "PARAMETERS";
export type QcStatus = "IN_INSPECTION" | "PASSED" | "PENDING_DISPOSITION" | "ACCEPTED" | "REJECTED" | "REWORK" | "RETURNED";
export type Disposition = "USE_AS_IS" | "REJECT" | "REWORK" | "RETURN_TO_SUPPLIER";
export type Severity = "MINOR" | "MAJOR" | "CRITICAL";
export type DefectCategory = "PRINT" | "COLOUR" | "REGISTRATION" | "DIE_CUT" | "MATERIAL" | "ADHESIVE" | "LAMINATION" | "SLITTING" | "WINDING" | "CONTAMINATION" | "PACKAGING" | "OTHER";

export const DEFECT_CATEGORY_LABEL: Record<DefectCategory, string> = {
  PRINT: "Print",
  COLOUR: "Colour",
  REGISTRATION: "Registration",
  DIE_CUT: "Die cut",
  MATERIAL: "Material",
  ADHESIVE: "Adhesive",
  LAMINATION: "Lamination",
  SLITTING: "Slitting",
  WINDING: "Winding / rewind",
  CONTAMINATION: "Contamination",
  PACKAGING: "Packaging",
  OTHER: "Other",
};
export const DISPOSITION_LABEL: Record<Disposition, string> = { USE_AS_IS: "Use as is (concession)", REJECT: "Reject", REWORK: "Rework, then reinspect", RETURN_TO_SUPPLIER: "Return to supplier" };
export const DISPOSITIONS: Record<QcType, Disposition[]> = { IQC: ["USE_AS_IS", "REJECT", "RETURN_TO_SUPPLIER"], OQC: ["USE_AS_IS", "REJECT", "REWORK"] };

export interface DefectCode {
  id: string;
  code: string;
  name: string;
  category: DefectCategory;
  severity: Severity;
  appliesIqc: boolean;
  appliesOqc: boolean;
  appliesProduction: boolean;
  description: string | null;
  status: "ACTIVE" | "INACTIVE";
  findingCount: number;
}

export interface TemplateItem {
  label: string;
  kind: "PASS_FAIL" | "MEASURE";
  target: string | null;
  min: number | null;
  max: number | null;
  unit: string | null;
  required: boolean;
  /** Target from this Master Card field of the job; limits = value − tolMinus … value + tolPlus (server: qc/checks.ts). */
  cardField?: CardTarget | null;
  tolMinus?: number | null;
  tolPlus?: number | null;
}
/** Same keys as CARD_TARGETS in server/src/modules/qc/checks.ts. */
export const CARD_TARGETS = {
  labelWidthMm: "Label width (mm)",
  labelHeightMm: "Label height (mm)",
  cornerRadiusMm: "Corner radius (mm)",
  gapAcrossMm: "Gap across (mm)",
  gapAroundMm: "Gap around (mm)",
  coreMm: "Core (mm)",
  maxRollDiameterMm: "Max. roll diameter (mm)",
  labelsPerRoll: "Labels per roll",
} as const;
export type CardTarget = keyof typeof CARD_TARGETS;
export interface InspectionTemplate {
  id: string;
  code: string;
  name: string;
  type: TemplateType;
  partCategoryId: string | null;
  partCategory: { id: string; code: string; name: string } | null;
  items: TemplateItem[];
  /** IQC / OQC: up to this reject qty the lot passes (null = any reject fails). */
  acceptRejectQty: string | null;
  status: "ACTIVE" | "INACTIVE";
  inspectionCount: number;
}

export interface LabelTemplate {
  id: string;
  code: string;
  name: string;
  type: LabelType;
  widthMm: number;
  heightMm: number;
  fields: string[];
  barcode: BarcodeKind;
  barcodeField: string;
  options: LabelOptions | null;
  isDefault: boolean;
  status: "ACTIVE" | "INACTIVE";
}

export interface InspectionRow {
  id: string;
  inspNo: string;
  type: QcType;
  status: QcStatus;
  result: "PASS" | "FAIL" | null;
  disposition: Disposition | null;
  qty: string;
  uom: string;
  sampleSize: string | null;
  goodQty: string | null;
  rejectQty: string | null;
  part: { id: string; code: string; description: string; category: string | null } | null;
  lotRef: string | null;
  supplierName: string | null;
  deliveryRef: string | null;
  purchaseOrderRef: string | null;
  workOrder: { id: string; woNo: string; pjoId: string; pjoNo: string; customerRef: string | null; fatherCode: string; labelDescription: string } | null;
  template: { id: string; code: string; name: string } | null;
  reinspection: { id: string; inspNo: string; status: QcStatus } | null;
  reinspectionOf: { id: string; inspNo: string } | null;
  checkedInAt: string;
  checkedInBy: string | null;
  checkedOutAt: string | null;
  checkedOutBy: string | null;
}
export interface CheckResult extends TemplateItem {
  pass: boolean | null;
  value: number | null;
  note: string | null;
}
export interface ShippingLabelRow {
  id: string;
  labelNo: string;
  cartonNo: number;
  cartonCount: number;
  qty: string;
  uom: string;
  status: "ACTIVE" | "VOID";
  printCount: number;
  lastPrintedAt: string | null;
  voidReason: string | null;
  createdBy?: string | null;
  data?: LabelData;
  inspection?: { id: string; inspNo: string };
  template?: { code: string; name: string };
  /** null = made before the choice existed. */
  destination?: LabelDestination | null;
  deliveryOrder?: { id: string; doNo: string; status: DeliveryStatus } | null;
}
export type LabelDestination = "STOCK" | "DELIVERY";
/** Answer of making labels; the delivery order they are on, null = kept in stock. */
export interface MadeLabels {
  ids: string[];
  cartons: number;
  deliveryOrder: { id: string; doNo: string } | null;
}
/** Values and layout frozen when the label was made (older labels have no options or company). */
export interface LabelData extends Record<string, unknown> {
  fields: string[];
  barcode: BarcodeKind;
  barcodeValue: string;
  widthMm: number;
  heightMm: number;
  options?: LabelOptions | null;
  companyName?: string | null;
}
export interface InspectionDetail extends InspectionRow {
  checks: CheckResult[];
  remarks: string | null;
  dispositionNote: string | null;
  dispositionAt: string | null;
  dispositionBy: string | null;
  defects: { id: string; qty: string; remark: string | null; code: string; name: string; category: DefectCategory; severity: Severity }[];
  releasedQty: string;
  labelledQty: string;
  labels: ShippingLabelRow[];
}
export interface OqcCandidate {
  id: string;
  woNo: string;
  status: string;
  pjoNo: string;
  fatherCode: string;
  uom: string;
  finishedQty: string;
  offeredQty: string;
  availableQty: string;
}
export interface ReadyLot {
  id: string;
  inspNo: string;
  status: QcStatus;
  woNo: string | null;
  pjoNo: string | null;
  salesOrderRef: string | null;
  fatherCode: string | null;
  uom: string;
  releasedQty: string;
  labelledQty: string;
  remainingQty: string;
  /** From the Master Card (labels per roll × rolls per carton); null = not on the card. */
  suggestedPerCarton?: string | null;
}

/** What waits on the Shipping Label page; `ready` is null without permission to make labels. */
export interface LabelSummary {
  ready: number | null;
  toPrint: number;
  held: number;
  /** The oldest held lots (at most 20). */
  heldLots: { id: string; inspNo: string; status: QcStatus; qty: string; uom: string; woNo: string | null }[];
}

export const useDefects = (p: { status?: string; type?: QcType } = {}) => useQuery({ queryKey: ["qc", "defects", p], queryFn: () => api.get<DefectCode[]>(`/qc/defects${qs(p)}`) });
/** With workOrderId, Master Card targets come back filled from that job's card. */
export const useInspectionTemplates = (p: { type?: TemplateType; status?: string; workOrderId?: string } = {}) =>
  useQuery({ queryKey: ["qc", "inspection-templates", p], queryFn: () => api.get<InspectionTemplate[]>(`/qc/inspection-templates${qs(p)}`) });
export const useLabelTemplates = (p: { status?: string; type?: LabelType } = {}) => useQuery({ queryKey: ["qc", "label-templates", p], queryFn: () => api.get<LabelTemplate[]>(`/qc/label-templates${qs(p)}`) });
export const useInspections = (type: QcType, p: { page: number; pageSize?: number; q?: string; view: string }) =>
  useQuery({
    queryKey: ["qc", "inspections", type, p],
    queryFn: () => api.list<InspectionRow>(`/qc/${type.toLowerCase()}${qs(p)}`),
    placeholderData: (prev) => prev,
  });
export const useInspection = (id: string) => useQuery({ queryKey: ["qc", "inspection", id], queryFn: () => api.get<InspectionDetail>(`/qc/inspections/${id}`) });
export const useOqcCandidates = (q: string, enabled = true) => useQuery({ queryKey: ["qc", "oqc-candidates", q], queryFn: () => api.get<OqcCandidate[]>(`/qc/oqc-candidates${qs({ q })}`), enabled });
export const useReadyLots = (enabled = true) => useQuery({ queryKey: ["qc", "labels-ready"], queryFn: () => api.get<ReadyLot[]>("/qc/labels/ready"), enabled });
export const useLabelSummary = () => useQuery({ queryKey: ["qc", "labels-summary"], queryFn: () => api.get<LabelSummary>("/qc/labels/summary") });
export const useLabels = (p: { page: number; q?: string; status?: string; printed?: "yes" | "no"; ids?: string; pageSize?: number }) =>
  useQuery({ queryKey: ["qc", "labels", p], queryFn: () => api.list<ShippingLabelRow>(`/qc/labels${qs(p)}`), placeholderData: (prev) => prev });

/** Mutation that refreshes every QC query afterwards. */
export function useQcMutation<V, R = unknown>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all(["qc", "wms", "sales", "planning", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] }))) });
}
