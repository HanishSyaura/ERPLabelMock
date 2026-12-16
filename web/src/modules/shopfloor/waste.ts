import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, ApiError, qs } from "@/lib/api";

/** Waste lines of an output entry: shared by the handheld forms and the desktop correction. */
export interface WasteTypeInfo {
  code: string;
  label: string;
  hint: string;
  /** Matrix / trim: measured, never counted as reject. */
  planned: boolean;
  needsDefect: boolean;
}
export interface ShopfloorReference {
  breakdownReasons: { code: string; label: string }[];
  /** Reason Code master, category MACHINE_CHANGE (optional pick). */
  machineChangeReasons: { id: string; code: string; description: string }[];
  wasteTypes: WasteTypeInfo[];
  productionDefects: { id: string; code: string; name: string }[];
}
export const useShopfloorReference = () => useQuery({ queryKey: ["hh", "reference"], queryFn: () => api.get<ShopfloorReference>("/shopfloor/reference"), staleTime: 5 * 60_000 });

export interface WasteDraft {
  key: number;
  type: string;
  qty: string;
  unit: string;
  defectCodeId: string;
  remark: string;
}
let nextKey = 1;
export const newWasteLine = (line: Partial<Omit<WasteDraft, "key">> & { type: string; unit: string }): WasteDraft => ({ key: nextKey++, qty: "", defectCodeId: "", remark: "", ...line });

/** What the API takes; the server converts, rounds and adds up. */
export const wastePayload = (lines: WasteDraft[]) => lines.map((l) => ({ type: l.type, qty: l.qty, unit: l.unit, defectCodeId: l.defectCodeId || null, remark: l.remark || null }));

/** Every line has a quantity and, where needed, a cause. */
export function useWasteReady(lines: WasteDraft[]) {
  const ref = useShopfloorReference();
  return lines.every((l) => {
    if (!(Number(l.qty) > 0)) return false;
    if (!ref.data?.wasteTypes.find((t) => t.code === l.type)?.needsDefect) return true;
    return ref.data.productionDefects.length ? !!l.defectCodeId : !!l.remark.trim();
  });
}

/** The server's conversion of an entered quantity into the Job Order's unit (never worked out here). */
export function useConverted(workOrderId: string, qty: string, unit: string, uom: string): { status: "pending" | "failed" | "ok"; text: string } {
  const [asked, setAsked] = useState(qty);
  useEffect(() => {
    const t = setTimeout(() => setAsked(qty), 400);
    return () => clearTimeout(t);
  }, [qty]);
  const c = useQuery({
    queryKey: ["hh", "convert", workOrderId, asked, unit],
    queryFn: () => api.get<{ results: { unit: string; value: string | null; formula: string }[] }>(`/planning/work-orders/${workOrderId}/conversion${qs({ qty: asked, unit })}`),
    enabled: Number(asked) > 0,
    retry: false,
  });
  if (c.error) return { status: "failed", text: `${c.error instanceof ApiError ? c.error.message : "Can't convert this unit."} Enter the waste in ${uom}.` };
  const r = c.data?.results.find((x) => x.unit === uom);
  if (!c.data || asked !== qty) return { status: "pending", text: "Converting…" };
  if (!r || r.value === null) return { status: "failed", text: `Can't convert to ${uom}${r ? `. ${r.formula}` : ""}. Enter the waste in ${uom}.` };
  return { status: "ok", text: `${r.formula}${uom === "PCS" && r.value.includes(".") ? ". Part labels are rounded up." : ""}` };
}
