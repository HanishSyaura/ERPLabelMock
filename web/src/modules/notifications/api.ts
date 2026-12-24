import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { SHOW_CUSTOMER_APPROVAL, SHOW_SAMPLE } from "@/config/features";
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
  /** Put away by this user (only in the ?all=1 list): until it changes (null) or the snooze ends. */
  hidden?: { until: string | null };
}

/** Handheld: its own screen for a notification, null when it is handled on the web only. */
export type LinkFor = (n: Notification) => string | null;

/** One row per type, in the order of its worst item. Critical ones always keep their own row. */
export function groupByType(list: Notification[]) {
  const rows = new Map<string, Notification[]>();
  for (const n of list) {
    const id = n.severity === "critical" ? n.key : n.type;
    rows.set(id, [...(rows.get(id) ?? []), n]);
  }
  return [...rows.values()];
}

const HIDDEN = [...(SHOW_CUSTOMER_APPROVAL ? [] : ["Customer approval"]), ...(SHOW_SAMPLE ? [] : ["Sample request", "Sample to approve", "Sample to send"])];
/** Rows of a hidden feature stay on the server and are not shown. */
const visible = (list: Notification[]) => list.filter((n) => !HIDDEN.includes(n.type));

/** Under "planning", so every planning or shopfloor action refreshes it. */
export const useNotifications = () => useQuery({ queryKey: ["planning", "notifications"], queryFn: () => api.get<Notification[]>("/dashboard/notifications"), refetchInterval: 60_000, select: visible });

/** Put away (hours null = until it changes) or show again; the list refreshes after. */
export function useHideNotification() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { key: string; hours: number | null } | { show: string | null }) =>
      "show" in v ? api.post("/dashboard/notifications/show", v.show ? { key: v.show } : {}) : api.post("/dashboard/notifications/hide", v),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["planning", "notifications"] }),
  });
}
