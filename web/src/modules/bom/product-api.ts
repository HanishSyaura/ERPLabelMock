import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import type { FileInfo } from "./api";

export type CardStatus = "DRAFT" | "SAMPLE" | "RELEASED" | "SUPERSEDED";

/** The card's entries, plus what older revisions still hold (not shown or entered any more, see FORMAT_KEYS on the server). */
export interface CardSpec {
  labelWidthMm?: number;
  labelHeightMm?: number;
  shape?: string;
  cornerRadiusMm?: number;
  across?: number;
  gapAcrossMm?: number;
  gapAroundMm?: number;
  coreMm?: number;
  labelsPerRoll?: number;
  winding?: string;
  maxRollDiameterMm?: number;
  rollsPerCarton?: number;
  printMethod?: string;
  colours?: string;
  varnish?: string;
  finishing?: string;
  dieRef?: string;
  plateRef?: string;
  customerRequirements?: string;
  // Header
  customerCode?: string;
  customerPartCode?: string;
  endUser?: string;
  // AFRF-CS
  afrfMaterial?: string;
  afrfColor?: string;
  afrfDetail?: string;
  packingInstruction?: string;
  afrfForm?: string;
  supplierCode?: string;
  afrfRemark?: string;
  printingDirection?: string;
  specialInstruction?: string;
  // Die Cut Spec
  /** Die of the Die Cut Master (cards before 2026-12-23); the code is typed in `dieRef` now. */
  dieCutId?: string;
  feedLengthMm?: number;
  sampleCount?: number;
  feedUps?: number;
  actualUps?: number;
  // Material Spec / Process Detail
  bomDetail?: BomDetailRow[];
  processDetail?: ProcessDetailRow[];
  // Printing Machine block, on cards before 2026-12-23
  printingMachines?: { machineCategoryId?: string | null; machineId?: string | null }[];
  printNoOfPrint?: number;
  printSetupMins?: number;
  printOutputPerPress?: number;
  printSpeed?: number;
  printSpeedUom?: string;
  /** Colours in print order; a released card keeps the revision of each standard. */
  colourSpec?: { name: string; standardId?: string | null; standardRevisionId?: string | null; anilox?: string | null; remark?: string | null }[];
}
/** Customer's latest answer to one artwork or colour revision. */
export interface ApprovalView {
  state: "APPROVED" | "REJECTED" | "WAITING" | "NONE";
  approvalNo: string | null;
}
export interface CardColour {
  name: string;
  anilox: string | null;
  remark: string | null;
  standard: { id: string; code: string; name: string; active: boolean; revisionId: string; revisionNo: number; current: boolean; tolerance: string | null; preview: { rgb: string; inGamut: boolean } } | null;
  approval: ApprovalView | null;
}
export interface BomDetailRow {
  sonCode: string;
  widthMm?: number | null;
  lengthMm?: number | null;
  heightMm?: number | null;
  manualQpa?: number | null;
  /** Routine step the part is first used in; its waste allowance counts from here. */
  usedFromSeq?: number | null;
}
export interface ProcessDetailRow {
  seq: number;
  machineCategoryId?: string | null;
  /** One machine, on cards before 2026-12-23; read with `defaultMachines()`. */
  defaultMachineId?: string | null;
  defaultMachineIds?: string[];
  setupMins?: number | null;
  outputPerPress?: number | null;
  noOfPrint?: number | null;
  speed?: number | null;
  speedUom?: string | null;
  setupWasteM?: number | null;
  runningWastePct?: number | null;
}
export const defaultMachines = (r: ProcessDetailRow | undefined) => r?.defaultMachineIds ?? (r?.defaultMachineId ? [r.defaultMachineId] : []);
export interface QpaLine {
  sonCode: string;
  materialCode: string;
  materialDescription: string;
  uom: string;
  widthMm: number | null;
  lengthMm: number | null;
  heightMm: number | null;
  bomQty: number | null;
  calculated: number | null;
  formula: string;
  manualQpa: number | null;
  qpa: number | null;
  source: "MANUAL" | "CALCULATED" | "BOM" | "MISSING";
}
export interface DieSpecView {
  feedLengthMm: number | null;
  feedLengthFrom: string | null;
  feedUps: number | null;
  feedUpsFormula: string | null;
  actualUps: number | null;
  qpa: number | null;
  formula: string;
}

export interface ProductRow {
  id: string;
  productCode: string;
  name: string;
  customerName: string | null;
  customerPartNo: string | null;
  uom: string;
  status: "ACTIVE" | "INACTIVE";
  bomId: string;
  partId: string;
  fatherCode: string;
  labelDescription: string;
  artworkFile: FileInfo | null;
  currentCardRevNo: number;
  draftRevNo: number | null;
  releasedAt: string | null;
}

export interface StepDetail {
  seq: number;
  processId: string;
  process: string;
  machineCategory: { code: string; name: string } | null;
  /** Active machines of the category (auto schedule picks one per Job Order). */
  machines: { code: string; rate: { setupMinutes: number; rate: string; rateUom: string; ratePer: "MINUTE" | "HOUR" } | null }[];
}

export interface CardView {
  id: string;
  revisionNo: number;
  status: CardStatus;
  spec: CardSpec;
  changeNote: string | null;
  artwork: {
    id: string;
    revisionNo: number;
    labelDescription: string;
    /** Round label: H and W are its diameter. */
    round: boolean;
    file: FileInfo;
    current: boolean;
    approval: ApprovalView;
  };
  component: {
    revisionNo: number;
    current: boolean;
    lines: {
      sonCode: string;
      materialCode: string;
      materialDescription: string;
      quantity: string | null;
      uom: string | null;
    }[];
  } | null;
  routine: { id: string; code: string; name: string; steps: string[]; stepDetail: StepDetail[] } | null;
  die: { id: string; code: string; description: string; across: number; around: number; repeatMm: string | null; labelWidthMm: string; labelHeightMm: string } | null;
  dieSpec: DieSpecView;
  qpa: QpaLine[];
  releaseProblems: string[];
  colours: CardColour[];
  /** What the customer has not approved yet (blocks a release only when the label requires it). */
  approvalGaps: string[];
  /** A sample of this revision was approved (golden sample). */
  goldenSample: boolean;
  createdBy: string | null;
  createdAt: string;
  releasedBy: string | null;
  releasedAt: string | null;
  supersededAt: string | null;
}

export interface ProductDetail {
  id: string;
  productCode: string;
  name: string;
  part: { id: string; code: string; description: string; pcsPerRoll: string | null; packQty: string | null; cartonsPerPallet: number | null };
  customerName: string | null;
  customerPartNo: string | null;
  uom: string;
  status: "ACTIVE" | "INACTIVE";
  requireApproval: boolean;
  requireSample: boolean;
  remarks: string | null;
  currentCardRevNo: number;
  createdAt: string;
  fatherCode: {
    id: string;
    fatherCode: string;
    status: string;
    labelDescription: string;
    currentArtworkRevNo: number;
    currentComponentRevNo: number;
    newerThanReleased: boolean;
  };
  artworkFile: FileInfo | null;
  released: CardView | null;
  draft: CardView | null;
  /** Revisions frozen for a sample and not released yet (newest first). */
  samples: CardView[];
  cards: {
    id: string;
    revisionNo: number;
    status: CardStatus;
    goldenSample: boolean;
    artworkRevision: number;
    componentRevision: number | null;
    changeNote: string | null;
    releasedAt: string | null;
    releasedBy: string | null;
    supersededAt: string | null;
    createdAt: string;
  }[];
  orders: {
    id: string;
    pjoNo: string;
    status: string;
    orderQty: string;
    uom: string;
    requiredDate: string | null;
    cardRevisionNo: number | null;
  }[];
}

export interface AvailableFatherCode {
  id: string;
  fatherCode: string;
  labelDescription: string;
  artworkRevision: number;
  componentRevision: number;
  artworkFile: FileInfo | null;
}

export const useProducts = (p: { page: number; pageSize?: number; q?: string; status?: string; card?: string }) =>
  useQuery({
    queryKey: ["products", p],
    queryFn: () => api.list<ProductRow>(`/products${qs(p)}`),
    placeholderData: (prev) => prev,
  });
export const useProduct = (id: string) =>
  useQuery({
    queryKey: ["products", "detail", id],
    queryFn: () => api.get<ProductDetail>(`/products/${id}`),
    enabled: !!id,
  });
export const useProductHistory = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: ["products", "detail", id, "history"],
    queryFn: () =>
      api.get<
        {
          id: string;
          occurredAt: string;
          userName: string | null;
          action: string;
          previous: unknown;
          next: unknown;
          remarks: string | null;
        }[]
      >(`/products/${id}/history`),
    enabled,
  });
export const useAvailableFatherCodes = (q: string) =>
  useQuery({
    queryKey: ["products", "available", q],
    queryFn: () =>
      api.get<AvailableFatherCode[]>(
        `/products/available-father-codes${qs({ q })}`,
      ),
  });

/** Mutation that refreshes products, BOM and planning queries. */
export function useProductMutation<V, R = unknown>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["products"] }),
        qc.invalidateQueries({ queryKey: ["boms"] }),
        qc.invalidateQueries({ queryKey: ["planning"] }),
        qc.invalidateQueries({ queryKey: ["materials"] }),
      ]),
  });
}

/** Winding positions on the standard rewind chart. */
export const WINDINGS: { value: string; label: string }[] = [
  { value: "1", label: "1 – outside wound, top off first" },
  { value: "2", label: "2 – outside wound, bottom off first" },
  { value: "3", label: "3 – outside wound, right side first" },
  { value: "4", label: "4 – outside wound, left side first" },
  { value: "5", label: "5 – inside wound, top off first" },
  { value: "6", label: "6 – inside wound, bottom off first" },
  { value: "7", label: "7 – inside wound, right side first" },
  { value: "8", label: "8 – inside wound, left side first" },
];

type FieldKind = "number" | "int" | "text" | "winding" | "long" | "customer" | "end-user" | "supplier" | "choice";
export interface SpecField {
  key: keyof CardSpec;
  label: string;
  unit?: string;
  kind: FieldKind;
  /** What a `choice` offers. */
  options?: string[];
  required?: boolean;
  /** Columns taken out of 4 (default 2 = half of the card). */
  span?: 1 | 2 | 4;
  rows?: number;
}
/** The Master Card format (user request 2026-12-22, places as on the customer's screens 2026-12-23): these entries, in this order, and no others. */
export const SPEC_GROUPS: { title: string; fields: SpecField[] }[] = [
  {
    title: "Header",
    fields: [
      { key: "labelHeightMm", label: "Measurement H", unit: "mm", kind: "number", required: true, span: 1 },
      { key: "labelWidthMm", label: "Measurement W", unit: "mm", kind: "number", required: true, span: 1 },
      { key: "customerPartCode", label: "Customer Part Code", kind: "text" },
      { key: "customerCode", label: "Customer", kind: "customer", required: true },
      { key: "endUser", label: "End User", kind: "end-user" },
    ],
  },
  {
    title: "Product Specification",
    fields: [
      { key: "afrfMaterial", label: "Material", kind: "long" },
      { key: "packingInstruction", label: "Packing Instruction", kind: "long", span: 1 },
      { key: "afrfForm", label: "Form", kind: "choice", options: ["Roll", "Sheet"], span: 1 },
      { key: "afrfColor", label: "Color", kind: "long" },
      { key: "supplierCode", label: "Supplier", kind: "supplier" },
      { key: "afrfDetail", label: "Detail", kind: "long", rows: 4 },
      { key: "afrfRemark", label: "Remark", kind: "long", rows: 4 },
      { key: "winding", label: "Printing Direction", kind: "winding", required: true, span: 4 },
      { key: "specialInstruction", label: "Special Instruction", kind: "long", span: 4, rows: 4 },
    ],
  },
  {
    title: "Die Cut Spec",
    fields: [
      { key: "dieRef", label: "Die Cut Code", kind: "text" },
      { key: "sampleCount", label: "Sample Count", kind: "int" },
      { key: "feedLengthMm", label: "Feed Length", unit: "mm", kind: "number" },
      { key: "feedUps", label: "Feed UPS", unit: "UPS", kind: "int" },
      { key: "actualUps", label: "Actual UPS", unit: "UPS", kind: "int" },
    ],
  },
];

export const specValue = (f: SpecField, v: unknown) => {
  if (v === undefined || v === null || v === "") return "—";
  if (f.kind === "winding")
    return WINDINGS.find((w) => w.value === v)?.label ?? String(v);
  return f.unit ? `${v} ${f.unit}` : String(v);
};
