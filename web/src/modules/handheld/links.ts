import type { Notification } from "@/modules/notifications/api";

/** The handheld screen where a notification can be handled; null = only on the web. */
export function handheldLink(n: Notification): string | null {
  if (n.detail?.kind === "down") return `/hh/m/${n.detail.down.machineId}`;
  if (n.detail?.kind === "cut") return `/hh/m/${n.detail.cut.machine.id}`;
  if (n.key.startsWith("mc-")) return "/hh/changes";
  if (n.key.startsWith("sho-")) return "/hh/handover";
  if (n.key.startsWith("mrs-cancelled-")) return `/hh/material/return?code=${encodeURIComponent(n.record)}`;
  if (n.key.startsWith("mrs-")) return `/hh/material/issue?code=${encodeURIComponent(n.record)}`;
  const lot = /^\/qc\/(iqc|oqc)-check-in-out\/([^/?]+)/.exec(n.path);
  if (lot) return `/hh/qc/${lot[1]}?insp=${lot[2]}`;
  return null;
}
