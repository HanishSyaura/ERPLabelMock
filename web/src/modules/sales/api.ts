import { useQuery } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import type { PjoStatus, WoStatus } from "@/modules/planning/api";

/** Demo Sales windows (user request 2026-12-23): they stand in for the real Sales module. */
export type QuotationStatus = "DRAFT" | "ISSUED" | "SUPERSEDED" | "CANCELLED";
export type SalesOrderStatus = "DRAFT" | "CONFIRMED" | "CANCELLED";
export type LabelForm = "ROLL" | "SHEET";
export interface PriceTier {
  moq: string;
  unitPrice: string;
}
export type DemoModule = "SALES" | "MES" | "WMS" | "PURCHASE";
export interface TransferEntry {
  id: string;
  from: DemoModule;
  to: DemoModule;
  message: string;
  source: { type: string; id: string; ref: string };
  target: { type: string; id: string; ref: string } | null;
  detail: string | null;
  at: string;
  by: string | null;
}

export interface QuotationRow {
  id: string;
  quotationNo: string;
  revisionNo: number;
  status: QuotationStatus;
  quoteDate: string;
  customerName: string;
  salesPerson: string | null;
  partCodes: string[];
}
export interface QuotationItem {
  id: string;
  lineNo: number;
  bomId: string;
  partCode: string;
  labelDescription: string;
  materials: string[];
  colourCount: number | null;
  measurement: string | null;
  artworkChanged: boolean;
  form: LabelForm;
  uom: string;
  remarks: string | null;
  prices: PriceTier[];
  masterCard: { productId: string; state: "RELEASED" | "DRAFT" | "NONE" } | null;
}
export interface Quotation extends Omit<QuotationRow, "partCodes"> {
  customerId: string;
  customerCode: string;
  attn: string | null;
  tel: string | null;
  mobile: string | null;
  email: string | null;
  address: string | null;
  preparedBy: string | null;
  salesMobile: string | null;
  salesEmail: string | null;
  remarks: string | null;
  revisions: { id: string; revisionNo: number; status: QuotationStatus; quoteDate: string }[];
  items: QuotationItem[];
  log: TransferEntry[];
}

export interface SalesLabel {
  bomId: string;
  partCode: string;
  labelDescription: string;
  uom: string | null;
  measurement: string | null;
  materials: string[];
  colourCount: number | null;
  /** null = not released yet, so it can't be ordered. */
  masterCard: { productId: string; revisionNo: number; form: string | null; packing: string | null; routine: string | null; pcsPerRoll: string | null } | null;
  quotation: { id: string; ref: string; prices: PriceTier[] } | null;
}
export interface SalesOrderRow {
  id: string;
  soNo: string;
  status: SalesOrderStatus;
  orderDate: string;
  customerName: string;
  customerPoNo: string | null;
  partCodes: string[];
  pjoNos: string[];
  nextDelivery: string | null;
}
export interface SalesOrderLine {
  id: string;
  lineNo: number;
  bomId: string;
  quantity: string;
  uom: string;
  deliveryDate: string;
  /** The day production could be ready when the line was saved. */
  suggestedDate: string | null;
  urgent: boolean;
  urgentReason: string | null;
  unitPrice: string;
  amount: string;
  priceSource: string | null;
  label: SalesLabel;
  pjo: { id: string; pjoNo: string; status: PjoStatus; jobStatus: WoStatus | null; estimatedStart: string | null; estimatedEnd: string | null; estimateNote: string | null } | null;
}
/** What production says about a quantity, worked out from the released Master Card and the orders already there. */
export interface DeliverySuggestion {
  /** "YYYY-MM-DD"; null = can't be worked out, see `note`. */
  date: string | null;
  readyAt: string | null;
  steps: { process: string; machine: string; start: string; end: string; setupMinutes: number; runMinutes: number }[];
  /** Orders on the first machine before this one, in turn. */
  ahead: { no: string; end: string }[];
  /** QC and packing after the last process, part of `readyAt`. */
  finishHours: number;
  /** When it is put before every order not started yet. */
  urgentDate: string | null;
  /** Orders that end later when it is put first, the ones that become late first. */
  pushed: { no: string; from: string; to: string; becomesLate: boolean }[];
  /** `free` = at the WMS now, not booked. `need` null = can't be worked out, see `note`. */
  materials: { code: string; description: string; uom: string; need: string | null; free: string; short: string | null; note: string | null }[];
  note: string | null;
}
export interface SalesOrder {
  id: string;
  soNo: string;
  status: SalesOrderStatus;
  orderDate: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  customerPoNo: string | null;
  remarks: string | null;
  lines: SalesOrderLine[];
  deliveryOrders: { id: string; doNo: string; status: DeliveryStatus; deliveryDate: string | null; cartons: number }[];
  log: TransferEntry[];
}

/** Made as a draft by shipping labels for direct delivery. */
export type DeliveryStatus = "DRAFT" | "ISSUED" | "CANCELLED";
export interface DeliveryRow {
  id: string;
  doNo: string;
  status: DeliveryStatus;
  customerName: string | null;
  customerPoNo: string | null;
  deliveryDate: string | null;
  soNo: string | null;
  partCodes: string[];
  cartons: number;
  createdAt: string;
}
export interface DeliveryLine {
  lot: { id: string; inspNo: string };
  pjo: { id: string; pjoNo: string };
  partCode: string;
  labelDescription: string;
  ordered: string;
  orderedUom: string;
  qty: string;
  uom: string;
  cartons: { labelNo: string; qty: string }[];
}
export interface DeliveryOrder extends Omit<DeliveryRow, "soNo" | "partCodes" | "cartons"> {
  address: string | null;
  attn: string | null;
  tel: string | null;
  remarks: string | null;
  issuedAt: string | null;
  issuedBy: string | null;
  createdBy: string | null;
  cancelReason: string | null;
  salesOrder: { id: string; soNo: string } | null;
  pjo: { id: string; pjoNo: string } | null;
  lines: DeliveryLine[];
  log: TransferEntry[];
}

type ListParams = { page: number; q?: string; status?: string };
export const useQuotations = (p: ListParams) => useQuery({ queryKey: ["sales", "quotations", p], queryFn: () => api.list<QuotationRow>(`/sales/quotations${qs(p)}`), placeholderData: (prev) => prev });
export const useQuotation = (id: string) => useQuery({ queryKey: ["sales", "quotations", "detail", id], queryFn: () => api.get<Quotation>(`/sales/quotations/${id}`), enabled: !!id });
export const useSalesOrders = (p: ListParams) => useQuery({ queryKey: ["sales", "orders", p], queryFn: () => api.list<SalesOrderRow>(`/sales/orders${qs(p)}`), placeholderData: (prev) => prev });
export const useSalesOrder = (id: string) => useQuery({ queryKey: ["sales", "orders", "detail", id], queryFn: () => api.get<SalesOrder>(`/sales/orders/${id}`), enabled: !!id });
export const useDeliveries = (p: ListParams) => useQuery({ queryKey: ["sales", "deliveries", p], queryFn: () => api.list<DeliveryRow>(`/sales/delivery-orders${qs(p)}`), placeholderData: (prev) => prev });
export const useDelivery = (id: string) => useQuery({ queryKey: ["sales", "deliveries", "detail", id], queryFn: () => api.get<DeliveryOrder>(`/sales/delivery-orders/${id}`), enabled: !!id });
export const useSalesLabels = (customerId: string) => useQuery({ queryKey: ["sales", "labels", customerId], queryFn: () => api.get<SalesLabel[]>(`/sales/labels${qs({ customerId })}`), enabled: !!customerId });
/** Reads only: a POST because it takes every line at once (they wait for the same machines). */
export const useDeliveryDates = (lines: { bomId: string; quantity: string }[]) =>
  useQuery({ queryKey: ["sales", "delivery-dates", lines], queryFn: () => api.post<DeliverySuggestion[]>("/sales/delivery-dates", { lines }), enabled: lines.length > 0, staleTime: 60_000 });

export const quotationRef = (x: { quotationNo: string; revisionNo: number }) => (x.revisionNo ? `${x.quotationNo} (R${x.revisionNo})` : x.quotationNo);
/** "0.08" -> "0.080": prices show at least three decimals, like the customer's quotation. */
export const formatPrice = (v: string) => Number(v).toLocaleString("en-MY", { minimumFractionDigits: 3, maximumFractionDigits: 6 });
/** Today in the plant's own calendar, for a date input. */
export const todayInput = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
