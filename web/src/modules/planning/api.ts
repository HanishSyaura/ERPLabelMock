import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import type { FileInfo } from "@/modules/bom/api";
import type { RejectLimit } from "@/modules/shopfloor/reject";
import type { WmsStatus } from "@/modules/wms/api";

export type RecordStatus = "ACTIVE" | "INACTIVE";
export type MachineStatus = "AVAILABLE" | "RUNNING" | "IDLE" | "BREAKDOWN" | "MAINTENANCE" | "OFFLINE";
export type WoStatus = "PLANNED" | "RELEASED" | "IN_PROGRESS" | "PARTIALLY_COMPLETED" | "COMPLETED" | "ON_HOLD" | "CANCELLED";
export type PjoStatus = "DRAFT" | "RELEASED" | "CLOSED" | "CANCELLED";
export type SessionStatus = "RUNNING" | "COMPLETED" | "PAUSED" | "BREAKDOWN" | "TRANSFERRED" | "CLOSED";
export type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";

export interface ProcessRef {
  id: string;
  code: string;
  name: string;
  status?: RecordStatus;
}
export interface Process extends ProcessRef {
  description: string | null;
  sequence: number;
  usesDie: boolean;
  requireFirstArticle: boolean;
  /** Set-up sheet the operator is offered while this process runs. */
  setupTemplateId: string | null;
  /** Process parameters recorded during the run; null = none. */
  parameterTemplateId: string | null;
  status: RecordStatus;
  /** Reject % that warns / needs a supervisor's approval; null = no limit. */
  rejectWarnPct: string | null;
  rejectApprovalPct: string | null;
  /** Reconciliation: warn above this % of input not accounted for; null = no warning. */
  unaccountedWarnPct: string | null;
  categoryCount: number;
}
export interface MachineCategory {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: RecordStatus;
  processes: ProcessRef[];
  machineCount: number;
  qualifiedOperatorCount: number;
}
export interface Machine {
  id: string;
  code: string;
  name: string;
  categoryId: string;
  category: { id: string; code: string; name: string; processes?: string[] };
  description: string | null;
  location: string | null;
  remarks: string | null;
  maxWebWidthMm: number | null;
  colourStations: number | null;
  minRepeatMm: string | null;
  maxRepeatMm: string | null;
  isActive: boolean;
  status: MachineStatus;
  statusChangedAt: string;
  devices: { id: string; name: string | null }[];
  /** Processes of the category / of them with a speed set (scheduling). */
  processCount: number;
  rateCount: number;
}
export interface Device {
  id: string;
  name: string | null;
  assignedMachine: { id: string; code: string; name: string } | null;
  lastSeenAt: string;
  lastUserName: string | null;
}
export interface Routine {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: RecordStatus;
  steps: { seq: number; process: ProcessRef }[];
  /** Master Card revisions that use this routine. */
  masterCardCount: number;
}

export type PjoStage = "planned" | "in_progress" | "to_finish" | "completed";
export type FloorState = "RUNNING" | "ON_HOLD" | "PAUSED";
/** A sample's order or Job Order points back to its Sample Request. */
export interface SampleLink {
  requestId: string;
  requestNo: string;
  roundNo: number;
}
export interface PjoRow {
  id: string;
  pjoNo: string;
  kind: "PRODUCTION" | "SAMPLE";
  sample: SampleLink | null;
  status: PjoStatus;
  stage: PjoStage;
  fatherCode: string;
  labelDescription: string;
  artworkRevision: number;
  componentRevision: number | null;
  artworkFile: FileInfo;
  customerRef: string | null;
  orderQty: string;
  uom: string;
  allocatedQty: string;
  jobOrderCount: number;
  /** Orders from before 2026-12-23: several Job Orders made by hand. */
  splitJobs: boolean;
  salesOrderRef: string | null;
  estimatedStart: string | null;
  estimatedEnd: string | null;
  estimateNote: string | null;
  job: { status: WoStatus; currentProcess: string | null; processCount: number; completedProcesses: number } | null;
  /** The shopfloor side of an order that has started. */
  progress: {
    state: FloorState | "DONE";
    holdReason: string | null;
    stepsDone: number;
    stepsTotal: number;
    current: { process: string; machines: { code: string; name: string }[] }[];
    outputToday: { process: string; good: string; reject: string }[];
    finishedQty: string;
    completedAt: string | null;
  } | null;
  /** Material at the WMS; null = nothing requested there. */
  material: WmsStatus | null;
  requiredDate: string | null;
  priority: Priority;
  createdAt: string;
}
export interface PjoDetail {
  id: string;
  pjoNo: string;
  kind: "PRODUCTION" | "SAMPLE";
  sample: SampleLink | null;
  status: PjoStatus;
  customerRef: string | null;
  productRef: string | null;
  salesOrderRef: string | null;
  customerPoRef: string | null;
  soItemRemark: string | null;
  orderType: string | null;
  wmsReceiptRef: string | null;
  orderQty: string;
  uom: string;
  requiredDate: string | null;
  priority: Priority;
  remarks: string | null;
  releasedAt: string | null;
  createdAt: string;
  allocatedQty: string;
  splitJobs: boolean;
  salesOrder: { id: string; soNo: string } | null;
  /** Processes of the Master Card's routine; null = chosen at release. */
  route: string[] | null;
  estimate: { start: string | null; end: string | null; note: string | null; at: string | null };
  plan: { runNo: string; start: string; end: string } | null;
  /** `notRequested` = materials of a released order that no MRS asks for. */
  material: { waiting: string | null; mrs: { id: string; mrsNo: string; status: string; wmsStatus: WmsStatus | null }[]; notRequested: string[] };
  masterCard: { productCode: string; revisionNo: number; newerAvailable: boolean } | null;
  product: { id: string; productCode: string; name: string; currentCardRevNo: number } | null;
  bom: {
    id: string;
    fatherCode: string;
    status: string;
    labelDescription: string;
    artworkRevision: number;
    componentRevision: number | null;
    newerRevisionAvailable: boolean;
    artworkFile: FileInfo;
    components: { sonCode: string; materialCode: string; materialDescription: string; quantity: string | null; uom: string | null }[];
  };
  workOrders: { id: string; woNo: string; status: WoStatus; quantity: string; plannedDate: string | null; priority: Priority }[];
}
/** Content of the printed Production Order (`GET …/sheet`): one sheet, or one per Job Order of a split order. */
export interface ProductionSheet {
  pjoNo: string;
  customerName: string | null;
  area: string | null;
  salesOrderRef: string | null;
  customerPoRef: string | null;
  createdAt: string;
  requiredDate: string | null;
  uom: string;
  soQty: string;
  soUom: string;
  soItemRemark: string | null;
  orderType: string | null;
  remarks: string | null;
  preparedBy: string | null;
  partCode: string;
  description: string;
  artworkFileId: string;
  heightMm: number | null;
  widthMm: number | null;
  colours: string | null;
  pcsPerRoll: number | null;
  packQty: number | null;
  form: string | null;
  cartonsPerPallet: number | null;
  winding: number | null;
  printingDirection: string | null;
  dieLocation: string | null;
  sheets: {
    /** Printed as the single barcode; null = a split order without Job Orders. */
    woNo: string | null;
    quantity: string;
    productionDate: string | null;
    remarks: string | null;
    steps: { seq: number; process: string; machines: string[] }[];
    materials: { materialCode: string; description: string; uom: string; required: string | null }[];
  }[];
}
export interface WoRow {
  id: string;
  woNo: string;
  status: WoStatus;
  pjoNo: string;
  sample: boolean;
  fatherCode: string;
  labelDescription: string;
  artworkFile: FileInfo;
  quantity: string;
  uom: string;
  plannedDate: string | null;
  requiredDate: string | null;
  customerRef: string | null;
  priority: Priority;
  currentProcess: { name: string; status: string; seq: number } | null;
  processCount: number;
  completedProcesses: number;
  finalGood: string;
}
export interface Quantities {
  target: string;
  authorized: string;
  good: string;
  reject: string;
  outstanding: string;
  available: string;
  acceptedByNext: string | null;
}
export interface WoProcess {
  id: string;
  seq: number;
  process: { id: string; code: string; name: string };
  status: "PENDING" | "RUNNING" | "PAUSED" | "COMPLETED";
  assignedMachine: { id: string; code: string; name: string; status: MachineStatus } | null;
  /** Machine in the applied plan (only while no machine is assigned). */
  plannedMachine: { id: string; code: string; name: string; status: MachineStatus } | null;
  allowPartialTransfer: boolean;
  allowSplit: boolean;
  extraAllowedQty: string;
  startedAt: string | null;
  completedAt: string | null;
  completionNote: string | null;
  pendingMachineChange: { id: string; toMachineId: string } | null;
  /** Stopped (or to be stopped) for this urgent Job Order. */
  cutQueue: { urgentWoNo: string; status: "REQUESTED" | "WAITING" } | null;
  quantities: Quantities;
  rejectLimit: RejectLimit;
}
export interface WoView {
  id: string;
  woNo: string;
  status: WoStatus;
  quantity: string;
  uom: string;
  plannedDate: string | null;
  priority: Priority;
  remarks: string | null;
  holdReason: string | null;
  releasedAt: string | null;
  completedAt: string | null;
  completionNote: string | null;
  /** Why the first Check In has to wait. */
  startBlockers: { code: "WAITING_FOR_MATERIAL" | "NOT_PLANNED_YET"; message: string }[];
  earlyStart: { at: string; by: string | null; note: string | null } | null;
  pjo: {
    id: string;
    pjoNo: string;
    kind: "PRODUCTION" | "SAMPLE";
    splitJobs: boolean;
    sample: SampleLink | null;
    status: PjoStatus;
    customerRef: string | null;
    fatherCode: string;
    bomId: string;
    labelDescription: string;
    artworkRevision: number;
    componentRevision: number | null;
    artworkFile: FileInfo;
  };
  currentSeq: number | null;
  processes: WoProcess[];
}
interface WasteRow {
  id: string;
  type: string;
  qty: string;
  unit: string;
  rejectQty: string;
  formula: string | null;
  defect: { id: string; code: string; name: string } | null;
  remark: string | null;
}
/** One recorded output entry; `correction` = it was replaced by these figures. */
export interface OutputEntry {
  id: string;
  kind: "INTERIM" | "CHECKOUT" | "BREAKDOWN" | "CORRECTION";
  recordedAt: string;
  goodQty: string;
  rejectQty: string;
  waste: WasteRow[];
  unexplainedReject: string;
  correction: { reason: string; by: string | null; at: string; goodQty: string; rejectQty: string } | null;
}
export interface Journey {
  sessions: {
    id: string;
    sessionNo: string;
    woProcessId: string;
    machine: { code: string; name: string };
    operator: string | null;
    checkInAt: string;
    checkOutAt: string | null;
    status: SessionStatus;
    checkOutType: string | null;
    goodQty: string;
    rejectQty: string;
    entries: OutputEntry[];
    waste: WasteRow[];
    unexplainedReject: string;
    remarks: string | null;
  }[];
  machineChanges: {
    id: string;
    woProcessId: string;
    from: { code: string; name: string } | null;
    to: { code: string; name: string } | null;
    prevMachineGood: string;
    prevMachineReject: string;
    outstandingQty: string;
    reason: string;
    status: "PENDING" | "APPROVED" | "REJECTED";
    requestedBy: string | null;
    requestedAt: string;
    decidedBy: string | null;
    decidedAt: string | null;
  }[];
  breakdowns: { id: string; breakdownNo: string; woProcessId: string | null; machine: { code: string; name: string }; reason: string; remarks: string | null; status: string; reportedAt: string; reportedBy: string | null; resolvedAt: string | null }[];
  rejectApprovals: { id: string; woProcessId: string; goodQty: string; rejectQty: string; pct: string; limitPct: string; maxPct: string; reason: string; by: string | null; at: string }[];
}

export const useProcesses = (status?: RecordStatus) =>
  useQuery({ queryKey: ["planning", "processes", status], queryFn: () => api.get<Process[]>(`/planning/processes${qs({ status })}`) });
export const useMachineCategories = () => useQuery({ queryKey: ["planning", "categories"], queryFn: () => api.get<MachineCategory[]>("/planning/machine-categories") });
/** Categories in use that can do a process (plus the one already chosen). */
export const categoriesFor = (list: MachineCategory[] | undefined, processId: string | undefined, chosen: string) =>
  (list ?? []).filter((c) => c.id === chosen || (c.status === "ACTIVE" && c.processes.some((p) => p.id === processId)));
export const useMachines = (p: { q?: string; status?: string; categoryId?: string } = {}) =>
  useQuery({ queryKey: ["planning", "machines", p], queryFn: () => api.get<Machine[]>(`/planning/machines${qs(p)}`) });
export const useDevices = (enabled = true) => useQuery({ queryKey: ["planning", "devices"], queryFn: () => api.get<Device[]>("/planning/handheld-devices"), enabled });
export const useRoutines = () => useQuery({ queryKey: ["shopfloor", "routines"], queryFn: () => api.get<Routine[]>("/shopfloor/routines") });
/** Filters of the Production Job Order list, one per column, in the order of its columns; the server applies them. */
export const PJO_FILTERS = ["pjoNo", "customer", "salesOrder", "customerPo", "partCode", "label", "qtyFrom", "qtyTo", "startFrom", "startTo", "endFrom", "endTo", "requiredFrom", "requiredTo", "priority", "processId", "material", "artworkRev", "bomRev"] as const;
export type PjoFilter = (typeof PJO_FILTERS)[number];
export const usePjos = (p: Partial<Record<PjoFilter, string>> & { page: number; pageSize?: number; q?: string; status?: string; stage?: PjoStage | "started"; floor?: string; jobStatus?: string; due?: string; completedFrom?: string; completedOn?: string }) =>
  useQuery({ queryKey: ["planning", "pjos", p], queryFn: () => api.list<PjoRow>(`/planning/production-job-orders${qs(p)}`), placeholderData: (prev) => prev });
export const usePjo = (id: string) => useQuery({ queryKey: ["planning", "pjos", "detail", id], queryFn: () => api.get<PjoDetail>(`/planning/production-job-orders/${id}`) });
export const useWorkOrders = (p: { page: number; q?: string; status?: string; pjoId?: string; due?: string; completedFrom?: string }) =>
  useQuery({ queryKey: ["planning", "wos", p], queryFn: () => api.list<WoRow>(`/planning/work-orders${qs(p)}`), placeholderData: (prev) => prev });
export const useWorkOrder = (id: string) => useQuery({ queryKey: ["planning", "wos", "detail", id], queryFn: () => api.get<WoView>(`/planning/work-orders/${id}`) });
export const useJourney = (id: string) => useQuery({ queryKey: ["planning", "wos", "detail", id, "journey"], queryFn: () => api.get<Journey>(`/planning/work-orders/${id}/journey`) });

/** Mutation that refreshes every Planning / Shopfloor query. */
export function usePlanningMutation<V, R = unknown>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ["planning"] }), qc.invalidateQueries({ queryKey: ["shopfloor"] }), qc.invalidateQueries({ queryKey: ["wms"] })]),
  });
}

export const PRIORITIES: Priority[] = ["LOW", "NORMAL", "HIGH", "URGENT"];

/** Customer, their quality requirements (Customer Master) and the label spec from the frozen Master Card. */
export interface JobCustomer {
  customer: { id: string; code: string; name: string } | null;
  customerName: string | null;
  customerRef: string | null;
  card: {
    productCode: string | null;
    revisionNo: number;
    customerPartCode: string | null;
    size: string | null;
    shape: string | null;
    across: number | null;
    die: { code: string; repeatMm: string | null; across: number | null; around: number | null } | null;
    plateRef: string | null;
    printMethod: string | null;
    colours: string | null;
    varnish: string | null;
    finishing: string | null;
    coreMm: number | null;
    winding: string | null;
    labelsPerRoll: number | null;
    rollsPerCarton: number | null;
    maxRollDiameterMm: number | null;
    packingInstruction: string | null;
    specialInstruction: string | null;
  } | null;
  requirements: {
    overDeliveryPct: string | null;
    underDeliveryPct: string | null;
    aql: string | null;
    coaRequired: boolean;
    labelsPerRoll: number | null;
    coreMm: number | null;
    winding: string | null;
    maxSplicesPerRoll: number | null;
    packingNote: string | null;
  } | null;
}
export const useJobCustomer = (workOrderId: string | undefined) =>
  useQuery({ queryKey: ["planning", "wo-customer", workOrderId], queryFn: () => api.get<JobCustomer>(`/planning/work-orders/${workOrderId}/customer`), enabled: !!workOrderId });

/** Label lines for the Job Order page and traveller: [label, value] with blanks left out. */
export function jobCustomerLines(c: JobCustomer): { spec: [string, string][]; customer: [string, string][] } {
  const k = c.card;
  const r = c.requirements;
  const spec: [string, string | null | undefined][] = k
    ? [
        ["Master Card", `${k.productCode ?? ""} Rev ${String(k.revisionNo).padStart(2, "0")}`.trim()],
        ["Customer part code", k.customerPartCode],
        ["Label size", k.size],
        ["Shape", k.shape],
        ["Across", k.across != null ? String(k.across) : null],
        ["Die", k.die ? `${k.die.code}${k.die.repeatMm ? ` · repeat ${k.die.repeatMm} mm` : ""}${k.die.across ? ` · ${k.die.across} × ${k.die.around}` : ""}` : null],
        ["Plate", k.plateRef],
        ["Print method", k.printMethod],
        ["Colours", k.colours],
        ["Varnish", k.varnish],
        ["Finishing", k.finishing],
        ["Core", k.coreMm != null ? `${k.coreMm} mm` : null],
        ["Winding", k.winding],
        ["Labels per roll", k.labelsPerRoll != null ? k.labelsPerRoll.toLocaleString("en-MY") : null],
        ["Rolls per carton", k.rollsPerCarton != null ? String(k.rollsPerCarton) : null],
        ["Max roll diameter", k.maxRollDiameterMm != null ? `${k.maxRollDiameterMm} mm` : null],
        ["Packing", k.packingInstruction],
        ["Special instruction", k.specialInstruction],
      ]
    : [];
  const customer: [string, string | null | undefined][] = [
    ["Customer", c.customer ? `${c.customer.name} (${c.customer.code})` : c.customerName],
    ["Customer ref.", c.customerRef],
    ...(r
      ? ([
          ["Delivery tolerance", r.overDeliveryPct || r.underDeliveryPct ? `+${r.overDeliveryPct ?? "0"}% / −${r.underDeliveryPct ?? "0"}%` : null],
          ["AQL", r.aql],
          ["CoA", r.coaRequired ? "Required with every delivery" : null],
          ["Customer labels per roll", r.labelsPerRoll != null ? r.labelsPerRoll.toLocaleString("en-MY") : null],
          ["Customer core", r.coreMm != null ? `${r.coreMm} mm` : null],
          ["Customer winding", r.winding],
          ["Splices per roll", r.maxSplicesPerRoll != null ? `at most ${r.maxSplicesPerRoll}` : null],
          ["Packing (customer)", r.packingNote],
        ] as [string, string | null][])
      : []),
  ];
  const keep = (l: [string, string | null | undefined][]) => l.filter((x): x is [string, string] => !!x[1]);
  return { spec: keep(spec), customer: keep(customer) };
}
