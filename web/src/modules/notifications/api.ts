import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { DownMachine } from "@/modules/planning/delivery-check";
import type { Interruption } from "@/modules/planning/schedule-api";

export type Severity = "critical" | "high" | "medium" | "low";
export type Area = "SCHEDULE" | "MACHINES" | "ORDERS" | "MATERIAL" | "QUALITY";
export interface Notification {
  /** Changes when the situation changes. */
  key: string;
  area: Area;
  severity: Severity;
  type: string;
  record: string;
  reason: string;
  at: string | null;
  role: string;
  action: string;
  path: string;
  detail?: { kind: "down"; down: DownMachine } | { kind: "cut"; cut: Interruption } | { kind: "draft"; id: string };
}

/** One row per type, in the order of its worst item. Critical ones always keep their own row. */
export function groupByType(list: Notification[]) {
  const rows = new Map<string, Notification[]>();
  for (const n of list) {
    const id = n.severity === "critical" ? n.key : n.type;
    rows.set(id, [...(rows.get(id) ?? []), n]);
  }
  return [...rows.values()];
}

/** Under "planning", so every planning or shopfloor action refreshes it. */
export const useNotifications = () => useQuery({ queryKey: ["planning", "notifications"], queryFn: () => api.get<Notification[]>("/dashboard/notifications"), refetchInterval: 60_000 });
