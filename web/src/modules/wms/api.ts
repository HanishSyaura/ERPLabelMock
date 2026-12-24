import { useQuery } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import type { TransferEntry } from "@/modules/sales/api";
import type { Priority } from "@/modules/planning/api";
import type { MrsStatus } from "@/modules/planning/ops-api";

/** Demo WMS windows (user request 2026-12-23): they stand in for the real WMS and Purchase modules. */
export type WmsStatus = "REQUESTED" | "SHORT" | "WAITING" | "READY" | "RELEASED";
export type LotStatus = "QC_HOLD" | "AVAILABLE" | "REJECTED";
export type PrStatus = "OPEN" | "PARTIALLY_RECEIVED" | "RECEIVED" | "CANCELLED";
export interface BookedLot {
  lotRef: string;
  qty: string;
}

export interface CoverageLine {
  lineId: string;
  lineNo: number;
  materialCode: string;
  materialDescription: string;
  uom: string;
  requireIqc: boolean;
  requested: string;
  issued: string;
  booked: string;
  lots: BookedLot[];
  /** Still to issue and not booked. */
  short: string;
  free: string;
  onOrder: string;
  atIqc: string;
  /** Short and not coming: goes on a purchase request. */
  toOrder: string;
}
/** What the WMS knows about one MRS. */
export interface WmsView {
  lines: CoverageLine[];
  purchaseRequests: { id: string; prNo: string; status: PrStatus }[];
  log: TransferEntry[];
}
export interface RequestRow {
  id: string;
  mrsNo: string;
  status: MrsStatus;
  wmsStatus: WmsStatus;
  pjoNo: string;
  partCode: string;
  requiredDate: string | null;
  priority: Priority;
  materials: string[];
  prNos: string[];
  createdAt: string;
}
export interface MaterialRequest extends WmsView {
  id: string;
  mrsNo: string;
  status: MrsStatus;
  wmsStatus: WmsStatus;
  createdAt: string;
  pjo: { id: string; pjoNo: string; requiredDate: string | null };
  priority: Priority;
  partCode: string;
  labelDescription: string;
}
export interface StockLot {
  id: string;
  materialCode: string;
  materialDescription: string;
  lotRef: string;
  uom: string;
  status: LotStatus;
  onHand: string;
  booked: string;
  free: string;
  bookedFor: string[];
  prNo: string | null;
  receivedAt: string;
}
/** Labelled cartons kept in stock, per OQC lot. */
export interface FinishedLot {
  id: string;
  inspNo: string;
  partCode: string;
  labelDescription: string;
  customerName: string | null;
  pjoNo: string;
  cartons: number;
  firstLabel: string;
  lastLabel: string;
  qty: string;
  uom: string;
}
export interface PrRow {
  id: string;
  prNo: string;
  status: PrStatus;
  mrsNo: string;
  pjoNo: string;
  requiredDate: string | null;
  lines: { materialCode: string; qty: string; uom: string }[];
  createdAt: string;
}
export interface PrLine {
  id: string;
  lineNo: number;
  materialCode: string;
  materialDescription: string;
  requireIqc: boolean;
  uom: string;
  qty: string;
  received: string;
  remaining: string;
  lots: { lotRef: string; qty: string; status: LotStatus }[];
}
export interface PurchaseRequest {
  id: string;
  prNo: string;
  status: PrStatus;
  cancelReason: string | null;
  createdAt: string;
  createdBy: string | null;
  mrs: { id: string; mrsNo: string };
  pjo: { id: string; pjoNo: string; requiredDate: string | null };
  lines: PrLine[];
  log: TransferEntry[];
}

type ListParams = { page: number; q?: string; status?: string };
export const useRequests = (p: ListParams) => useQuery({ queryKey: ["wms", "requests", p], queryFn: () => api.list<RequestRow>(`/wms/requests${qs(p)}`), placeholderData: (prev) => prev });
export const useRequest = (id: string) => useQuery({ queryKey: ["wms", "requests", "detail", id], queryFn: () => api.get<MaterialRequest>(`/wms/requests/${id}`), enabled: !!id });
export const useStock = (p: ListParams) => useQuery({ queryKey: ["wms", "stock", p], queryFn: () => api.list<StockLot>(`/wms/stock${qs(p)}`), placeholderData: (prev) => prev });
export const useFinishedGoods = (p: { page: number; q?: string }) => useQuery({ queryKey: ["wms", "finished", p], queryFn: () => api.list<FinishedLot>(`/wms/finished-goods${qs(p)}`), placeholderData: (prev) => prev });
export const usePurchaseRequests = (p: ListParams) => useQuery({ queryKey: ["wms", "prs", p], queryFn: () => api.list<PrRow>(`/wms/purchase-requests${qs(p)}`), placeholderData: (prev) => prev });
export const usePurchaseRequest = (id: string) => useQuery({ queryKey: ["wms", "prs", "detail", id], queryFn: () => api.get<PurchaseRequest>(`/wms/purchase-requests/${id}`), enabled: !!id });
/** What a WMS button changes on other pages. */
export const WMS_REFRESH = ["wms", "planning", "qc", "dashboard"];
