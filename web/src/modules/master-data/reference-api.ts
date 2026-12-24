import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import type { RecordStatus } from "./api";

/**
 * Supporting references (Master Data): Unit of Measure, Customer, Supplier,
 * Warehouse + storage locations. Server: /master-data/* (references.routes.ts).
 * Forms pick from these lists; records already saved keep their text.
 */

export type UomKind = "COUNT" | "LENGTH" | "AREA" | "WEIGHT" | "VOLUME" | "PACK";
export const UOM_KIND_LABEL: Record<UomKind, string> = { COUNT: "Count", LENGTH: "Length", AREA: "Area", WEIGHT: "Weight", VOLUME: "Volume", PACK: "Pack / container" };

export type WarehouseKind = "RAW_MATERIAL" | "WIP" | "FINISHED_GOODS" | "QUARANTINE" | "OTHER";
export const WAREHOUSE_KIND_LABEL: Record<WarehouseKind, string> = { RAW_MATERIAL: "Raw material", WIP: "Work in progress", FINISHED_GOODS: "Finished goods", QUARANTINE: "Quarantine / QC hold", OTHER: "Other" };

interface Base {
  id: string;
  code: string;
  status: RecordStatus;
  updatedAt: string;
}
export interface UnitOfMeasure extends Base {
  name: string;
  kind: UomKind;
  decimals: number;
}
export interface Customer extends Base {
  name: string;
  shortName: string | null;
  address: string | null;
  country: string | null;
  area: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  paymentTerms: string | null;
  packingNote: string | null;
  salesMayApproveSample: boolean;
  overDeliveryPct: string | null;
  underDeliveryPct: string | null;
  aql: string | null;
  coaRequired: boolean;
  labelsPerRoll: number | null;
  coreMm: number | null;
  winding: string | null;
  maxSplicesPerRoll: number | null;
  remarks: string | null;
}
export interface EndUser extends Base {
  name: string;
  customerId: string | null;
  customer: { id: string; code: string; name: string } | null;
  industry: string | null;
  requirements: string | null;
  remarks: string | null;
}
export interface Supplier extends Base {
  name: string;
  supplies: string | null;
  address: string | null;
  country: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  leadTimeDays: number | null;
  remarks: string | null;
}
export interface StorageLocation {
  id: string;
  warehouseId: string;
  code: string;
  description: string | null;
  status: RecordStatus;
}
export interface Warehouse extends Base {
  name: string;
  kind: WarehouseKind;
  description: string | null;
  locations: StorageLocation[];
}

export type ReferencePath = "uoms" | "customers" | "end-users" | "suppliers" | "warehouses";

const useRef = <T,>(path: ReferencePath, p: { q?: string; status?: RecordStatus } = {}) =>
  useQuery({ queryKey: ["master-data", path, p], queryFn: () => api.get<T[]>(`/master-data/${path}${qs(p)}`), placeholderData: (prev) => prev });

export const useUnitsOfMeasure = (p?: { q?: string; status?: RecordStatus }) => useRef<UnitOfMeasure>("uoms", p);
export const useCustomers = (p?: { q?: string; status?: RecordStatus }) => useRef<Customer>("customers", p);
export const useEndUsers = (p?: { q?: string; status?: RecordStatus }) => useRef<EndUser>("end-users", p);
export const useSuppliers = (p?: { q?: string; status?: RecordStatus }) => useRef<Supplier>("suppliers", p);
export const useWarehouses = (p?: { q?: string; status?: RecordStatus }) => useRef<Warehouse>("warehouses", p);

/** Mutation that refreshes the reference lists (and the unit pickers) afterwards. */
export function useReferenceMutation<V, R = unknown>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ["master-data"] }), qc.invalidateQueries({ queryKey: ["uoms"] })]),
  });
}
