import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Paged, SearchInput } from "@/components/common";
import { Badge, Button } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, formatDate, formatDateTime } from "@/lib/utils";

/**
 * Delivery check on the Machine Schedule: which open Job Orders will be late if
 * the plan goes on from now, why, and what to do. Every figure and cause comes
 * from the server (`delivery.service.ts`).
 */

export type DeliveryState = "LATE" | "AT_RISK" | "NO_DATE" | "ON_TIME";
export interface DeliveryIssue {
  code: string;
  severity: "late" | "risk" | "info";
  text: string;
  action: string;
  path: string | null;
}
export interface DeliveryJob {
  workOrderId: string;
  woNo: string;
  pjoNo: string;
  customerRef: string | null;
  fatherCode: string;
  requiredDate: string | null;
  productionEnd: string | null;
  readyAt: string | null;
  lateMinutes: number | null;
  state: DeliveryState;
  issues: DeliveryIssue[];
}
/** A machine that can't work now, the steps tied to it and the steps only planned on it. */
export interface DownMachine {
  machineId: string;
  machineCode: string;
  status: "BREAKDOWN" | "MAINTENANCE" | "OFFLINE";
  since: string;
  breakdown: { id: string; breakdownNo: string; reason: string; status: string } | null;
  expectedReadyAt: string | null;
  estimatePassed: boolean;
  stuck: { workOrderId: string; woNo: string; woProcessId: string; process: string; made: string; left: string; uom: string; waitEnd: string | null; best: { machineId: string; code: string; end: string; move: boolean } | null; changePending: boolean }[];
  waiting: { workOrderId: string; woNo: string; woProcessId: string; process: string }[];
}
interface Delivery {
  checkedAt: string;
  workingTime: boolean;
  finishHours: number;
  counts: Record<DeliveryState, number>;
  jobs: DeliveryJob[];
  down: DownMachine[];
  /** Machine categories in the plan that no active operator is qualified for. */
  unstaffed: string[];
  orders: { id: string; pjoNo: string; customerRef: string | null; requiredDate: string | null; released: boolean; missing: string; uom: string }[];
}
export const useDelivery = () => useQuery({ queryKey: ["planning", "schedule", "delivery"], queryFn: () => api.get<Delivery>("/planning/schedule/delivery"), refetchInterval: 60_000 });

const LOOK: Record<DeliveryState, { label: string; tone: "danger" | "warning" | "neutral" | "success"; fill: string }> = {
  LATE: { label: "Late", tone: "danger", fill: "bg-danger-soft" },
  AT_RISK: { label: "At risk", tone: "warning", fill: "bg-warning-soft" },
  ON_TIME: { label: "On time", tone: "success", fill: "bg-success-soft" },
  NO_DATE: { label: "No required date", tone: "neutral", fill: "bg-neutral-soft" },
};
const DOT = { late: "bg-danger-fill", risk: "bg-warning-fill", info: "bg-surface" };

const lateBy = (min: number) => (min < 60 ? `${min} min` : min < 2880 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} days`);

export function Issues({ issues }: { issues: DeliveryIssue[] }) {
  return (
    <ul className="space-y-2">
      {issues.map((i, n) => (
        <li key={n} className="flex gap-2">
          <span className={cn("mt-1 size-3 shrink-0 rounded-sm border-[1.5px] border-edge", DOT[i.severity])} aria-hidden />
          <span className="min-w-0">
            <span className="block">{i.text}</span>
            {i.path ? (
              <Link to={i.path} className="text-primary hover:underline">
                {i.action}
              </Link>
            ) : (
              <span className="text-muted">{i.action}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function DeliveryCheck({ onOpen }: { onOpen: (workOrderId: string) => void }) {
  const check = useDelivery();
  const [show, setShow] = useState<DeliveryState | null>(null);
  const [q, setQ] = useState("");
  const d = check.data;
  if (check.error)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md edge bg-danger-soft px-3 py-2 text-sm">
        <span className="min-w-0 flex-1">The delivery check could not be loaded: {check.error.message}</span>
        <Button size="sm" onClick={() => void check.refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!d) return null;
  const s = q.trim().toLowerCase();
  const rows = d.jobs.filter((j) => j.state === show && (!s || [j.woNo, j.pjoNo, j.fatherCode, j.customerRef].some((v) => v?.toLowerCase().includes(s))));
  return (
    <section className="space-y-3" aria-label="Delivery check">
      <div className="rounded-md edge bg-surface p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 className="text-[0.9375rem] font-semibold">Will the orders be ready on time?</h2>
          <p className="text-xs text-muted">
            Checked {formatDateTime(d.checkedAt)} with real progress{d.finishHours ? `, including ${d.finishHours} h for QC and packing` : ", without time for QC and packing"}
          </p>
        </div>
        {!d.workingTime && <p className="mt-1 text-sm text-danger">No working time in the Shift Calendar, so nothing can be forecast.</p>}
        <div className="mt-2 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          {(["LATE", "AT_RISK", "ON_TIME", "NO_DATE"] as const)
            .filter((k) => k !== "NO_DATE" || d.counts.NO_DATE > 0)
            .map((k) => (
              <button
                key={k}
                type="button"
                aria-expanded={show === k}
                onClick={() => setShow(show === k ? null : k)}
                className={cn("flex min-h-11 items-center gap-2 rounded-md border-[1.5px] border-edge px-3 text-left text-sm sm:min-w-36", LOOK[k].fill, show === k && "underline underline-offset-4 outline-2 outline-edge")}
              >
                <b className="text-lg tabular-nums">{d.counts[k]}</b> {LOOK[k].label}
              </button>
            ))}
        </div>
      </div>
      {show && (
        <div className="rounded-md edge bg-surface p-3 text-sm">
          <SearchInput value={q} onChange={setQ} placeholder="Search Job Order, order, customer" />
          {!rows.length && <p className="py-8 text-center text-muted">No Job Order here.</p>}
          <Paged key={show} rows={rows}>
            {(shown) => (
              <ul className="mt-2 divide-y divide-line">
                {shown.map((j) => (
                  <li key={j.workOrderId} className="grid gap-x-6 gap-y-2 py-3 sm:grid-cols-[13rem_1fr]">
                    <div className="min-w-0">
                      <button type="button" onClick={() => onOpen(j.workOrderId)} className="font-semibold text-primary hover:underline">
                        {j.woNo}
                      </button>
                      <p className="text-muted">{j.customerRef ?? j.pjoNo}</p>
                      <p>{j.requiredDate ? `Required ${formatDate(j.requiredDate)}` : "No required date"}</p>
                      {j.readyAt && <p>Ready {formatDateTime(j.readyAt)}</p>}
                      {!!j.lateMinutes && <p className="font-medium text-danger">{lateBy(j.lateMinutes)} late</p>}
                    </div>
                    <div className="min-w-0">{j.issues.length ? <Issues issues={j.issues} /> : <p className="text-muted">Nothing in the way.</p>}</div>
                  </li>
                ))}
              </ul>
            )}
          </Paged>
        </div>
      )}
    </section>
  );
}

/** The same check for one Job Order (progress window). */
export function DeliveryOf({ workOrderId }: { workOrderId: string }) {
  const j = useDelivery().data?.jobs.find((x) => x.workOrderId === workOrderId);
  if (!j) return null;
  return (
    <section className="text-sm">
      <h3 className="mb-2 font-semibold">Delivery</h3>
      <div className="space-y-3 rounded-md border border-line p-3">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge tone={LOOK[j.state].tone}>{LOOK[j.state].label}</Badge>
          {j.requiredDate && <span>Required {formatDate(j.requiredDate)}</span>}
          {j.readyAt && <span>Expected ready {formatDateTime(j.readyAt)}</span>}
          {!!j.lateMinutes && <span className="text-danger">{lateBy(j.lateMinutes)} late</span>}
        </p>
        {j.issues.length > 0 && <Issues issues={j.issues} />}
      </div>
    </section>
  );
}
