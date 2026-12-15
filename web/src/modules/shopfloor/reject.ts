/** Reject of a route step against its process's limits, as computed by the server. */
export interface RejectLimit {
  level: "NONE" | "OK" | "WARN" | "APPROVED" | "HOLD";
  pct: string;
  warnPct: string | null;
  approvalPct: string | null;
  approvedPct: string | null;
}

/** What an operator or supervisor needs to know now; null when there is nothing to act on. */
export function rejectNotice(process: string, r: RejectLimit | undefined): { tone: "danger" | "warning"; text: string } | null {
  if (r?.level === "HOLD") return { tone: "danger", text: `Reject of ${process} is ${r.pct}%, above the ${Number(r.approvedPct) > Number(r.approvalPct) ? `approved ${r.approvedPct}%` : `${r.approvalPct}% limit`}. Call a supervisor: no new Check In on this process or the next one until it is approved.` };
  if (r?.level === "WARN") return { tone: "warning", text: `Reject of ${process} is ${r.pct}%, above the ${r.warnPct}% warning.${r.approvalPct ? ` Above ${r.approvalPct}% a supervisor must approve.` : ""}` };
  return null;
}
