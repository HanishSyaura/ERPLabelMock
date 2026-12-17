import { withParams } from "@/components/forms";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, Tabs, type Column } from "@/components/common";
import { checkoutLabel, StatusBadge } from "@/components/status";
import { Button, Checkbox, Dialog, Field, Input, Select } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { formatDateTime, cn, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { ChangeMachineDialog, type MovableStep } from "@/modules/planning/order-dialogs";
import { useMachines, usePlanningMutation, type MachineStatus } from "@/modules/planning/api";
import { DowntimeList, type OpenStop } from "./downtime";

export interface BoardMachine {
  stop: OpenStop | null;
  id: string;
  code: string;
  name: string;
  category: { code: string; name: string };
  status: MachineStatus;
  statusChangedAt: string;
  openBreakdown: { id: string; breakdownNo: string; reason: string; status: string; reportedAt: string } | null;
  session: { id: string; sessionNo: string; woNo: string; workOrderId: string; process: string; operator: string | null; checkInAt: string; machineGood: string; machineReject: string; processGood: string; target: string; uom: string } | null;
}
export interface Breakdown {
  id: string;
  breakdownNo: string;
  machine: { id: string; code: string; name: string };
  woNo: string | null;
  workOrderId: string | null;
  reason: string;
  remarks: string | null;
  status: "OPEN" | "UNDER_MAINTENANCE" | "RESOLVED";
  reportedAt: string;
  reportedBy: string | null;
  lastConfirmedGood: string | null;
  expectedReadyAt: string | null;
  maintenanceNote: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  downtimeMinutes: number;
}
export interface Change {
  id: string;
  workOrderId: string;
  woNo: string;
  process: string;
  from: { code: string } | null;
  to: { id: string; code: string } | null;
  prevMachineGood: string;
  prevMachineReject: string;
  outstandingQty: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  requestedBy: string | null;
  requestedAt: string;
  decidedBy: string | null;
  decisionNote: string | null;
}

const reasonLabel = (r: string) => r.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
const minutes = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

type Tab = "board" | "output" | "utilization" | "stops" | "breakdowns" | "changes" | "history";

/** Shopfloor › Machine Output Control: consolidated monitoring for supervisors and planners. */
export function MachineOutputControlPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  // WIP Check In/Check Out history is a tab here (merged 2026-12-04); some roles only see that tab.
  const monitor = can("shopfloor.output.view");
  const history = can("shopfloor.wip.view");
  // Everybody on the floor may request a machine change, so operators get that tab too.
  const changes = monitor || can("shopfloor.machine.change");
  const allowed: Tab[] = [...(monitor ? (["board", "output", "utilization", "stops", "breakdowns"] as const) : []), ...(changes ? (["changes"] as const) : []), ...(history ? (["history"] as const) : [])];
  const asked = params.get("tab") as Tab;
  const tab = allowed.includes(asked) ? asked : allowed[0]!;
  const summary = useQuery({
    enabled: monitor,
    queryKey: ["shopfloor", "summary"],
    queryFn: () => api.get<{ machinesByStatus: Record<string, number>; runningSessions: number; pendingMachineChanges: number; openBreakdowns: number; activeWorkOrders: number }>("/shopfloor/summary"),
    refetchInterval: 30_000,
  });
  const s = summary.data;
  return (
    <>
      <PageHeader
        title="Machine Output Control"
        description="What every machine is doing now, and what it has produced."
        crumbs={[{ label: "Machine Output Control" }]}
      />
      {s && (
        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {(
            [
              ["Running", s.machinesByStatus.RUNNING ?? 0, "primary"],
              ["Available", s.machinesByStatus.AVAILABLE ?? 0, "success"],
              ["Idle (work paused)", s.machinesByStatus.IDLE ?? 0, "info"],
              ["Breakdown / Maintenance", (s.machinesByStatus.BREAKDOWN ?? 0) + (s.machinesByStatus.MAINTENANCE ?? 0), "danger"],
              ["Machine changes waiting", s.pendingMachineChanges, "warning"],
              ["Active Job Orders", s.activeWorkOrders, "neutral"],
            ] as const
          ).map(([label, n, tone]) => (
            <div key={label} className={cn("rounded-md edge px-3 py-2", n > 0 && tone === "danger" ? "bg-danger-fill text-on-fill" : n > 0 && tone === "warning" ? "bg-warning-fill text-on-fill" : "bg-surface")}>
              <p className="text-xs">{label}</p>
              <p className="text-2xl font-bold tabular-nums">{n}</p>
            </div>
          ))}
        </div>
      )}
      <Tabs<Tab>
        value={tab}
        onChange={(t) => setParams(withParams({ tab: t === allowed[0] ? null : t }))}
        tabs={[
          ...(monitor
            ? [
                { id: "board" as const, label: "Machines" },
                { id: "output" as const, label: "Output" },
                { id: "utilization" as const, label: "Utilisation & downtime" },
                { id: "stops" as const, label: "Stops" },
                { id: "breakdowns" as const, label: `Breakdowns${s?.openBreakdowns ? ` (${s.openBreakdowns} open)` : ""}` },
              ]
            : []),
          ...(changes ? [{ id: "changes" as const, label: `Machine changes${s?.pendingMachineChanges ? ` (${s.pendingMachineChanges})` : ""}` }] : []),
          ...(history ? [{ id: "history" as const, label: "WIP Check In/Check Out" }] : []),
        ]}
      />
      {tab === "board" && <MachineBoard />}
      {tab === "output" && <OutputSummary />}
      {tab === "utilization" && <Utilization />}
      {tab === "stops" && <DowntimeList />}
      {tab === "breakdowns" && <Breakdowns />}
      {tab === "changes" && <MachineChanges />}
      {tab === "history" && <CheckInOutHistory />}
    </>
  );
}

function MachineBoard() {
  const { can } = useAuth();
  const board = useQuery({ queryKey: ["shopfloor", "board"], queryFn: () => api.get<BoardMachine[]>("/shopfloor/machine-board"), refetchInterval: 15_000 });
  const [statusFor, setStatusFor] = useState<BoardMachine | null>(null);
  if (board.isPending) return <LoadingState />;
  if (board.error) return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
  if (!board.data.length) return <p className="py-10 text-center text-sm text-muted">No active machines. Add machines under Master Data › Machine.</p>;
  return (
    <>
      <div className="mb-2 flex items-center justify-end gap-2 text-xs text-muted">
        Refreshes every 15 seconds
        <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => void board.refetch()} aria-label="Refresh now" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {board.data.map((m) => {
          const pct = m.session && Number(m.session.target) ? Math.min(100, Math.round((Number(m.session.processGood) / Number(m.session.target)) * 100)) : 0;
          return (
            <div key={m.id} className="flex min-w-0 flex-col rounded-md edge lift bg-surface p-3 sm:p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-lg leading-tight font-bold">{m.code}</p>
                  <p className="truncate text-xs text-muted">{m.name}</p>
                </div>
                <StatusBadge kind="machine" value={m.status} />
              </div>
              {m.session ? (
                <div className="mt-3 space-y-1 text-sm">
                  <p>
                    <Link to={`/planning/job-order/${m.session.workOrderId}`} className="font-medium text-primary hover:underline">
                      {m.session.woNo}
                    </Link>
                    , {m.session.process}
                  </p>
                  <p className="text-xs text-muted">
                    {m.session.operator}, since {formatDateTime(m.session.checkInAt)}
                  </p>
                  {m.stop && (
                    <p className="text-xs font-medium text-warning">
                      Stopped since {formatDateTime(m.stop.startedAt)}: {m.stop.reason}
                    </p>
                  )}
                  <p className="text-xs">
                    This machine: <span className="font-semibold tabular-nums">{formatQty(m.session.machineGood)}</span> good / {formatQty(m.session.machineReject)} reject
                  </p>
                  <p className="text-xs text-muted">
                    {formatQty(m.session.processGood)} of {formatQty(m.session.target)} {m.session.uom}
                  </p>
                  <div className="h-3 overflow-hidden rounded-sm edge bg-surface">
                    <div className="h-full bg-action" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              ) : m.openBreakdown ? (
                <p className="mt-3 text-sm text-danger">
                  {reasonLabel(m.openBreakdown.reason)} since {formatDateTime(m.openBreakdown.reportedAt)} ({m.openBreakdown.breakdownNo})
                </p>
              ) : (
                <p className="mt-3 text-sm text-muted">No job running.</p>
              )}
              {can("shopfloor.breakdown.release") && !m.session && !m.openBreakdown && (
                <div className="mt-auto pt-3">
                  <Button size="sm" onClick={() => setStatusFor(m)}>
                    Set status
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {statusFor && <MachineStatusDialog machine={statusFor} onClose={() => setStatusFor(null)} />}
    </>
  );
}

export function MachineStatusDialog({ machine, onClose }: { machine: BoardMachine; onClose: () => void }) {
  const toast = useToast();
  const [status, setStatus] = useState<"OFFLINE" | "MAINTENANCE" | "AVAILABLE">(machine.status === "AVAILABLE" || machine.status === "IDLE" ? "MAINTENANCE" : "AVAILABLE");
  const [note, setNote] = useState("");
  const [safety, setSafety] = useState(false);
  const { field, handle } = useFormError();
  const save = usePlanningMutation(() => api.put(`/shopfloor/machines/${machine.id}/status`, { status, note, safetyConfirmed: safety }));
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Machine status – ${machine.code}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => (toast.success("Machine status updated."), onClose()), onError: handle })}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm">
          Now: <StatusBadge kind="machine" value={machine.status} />
        </p>
        <Field label="New status">
          {(p) => (
            <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="MAINTENANCE">Maintenance (planned)</option>
              <option value="OFFLINE">Offline</option>
              <option value="AVAILABLE">Available</option>
            </Select>
          )}
        </Field>
        <Field label="Reason" required error={field("note")}>{(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        {status === "AVAILABLE" && machine.status === "MAINTENANCE" && (
          <div>
            <Checkbox label="Physical inspection and safety clearance are done under the factory's procedure" checked={safety} onChange={(e) => setSafety(e.target.checked)} />
            {field("safetyConfirmed") && <p className="mt-1 text-xs text-danger">{field("safetyConfirmed")}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function useRange() {
  const [params, setParams] = useSearchParams();
  const from = params.get("from") ?? daysAgo(7);
  const to = params.get("to") ?? today();
  const set = useCallback(
    (k: "from" | "to", v: string) =>
      setParams((prev) => {
        const n = new URLSearchParams(prev);
        n.set(k, v);
        return n;
      }),
    [setParams],
  );
  const iso = { from: new Date(`${from}T00:00:00`).toISOString(), to: new Date(`${to}T23:59:59.999`).toISOString() };
  const controls = (
    <div className="flex items-center gap-2">
      <Input type="date" value={from} onChange={(e) => set("from", e.target.value)} className="sm:w-40" aria-label="From" />
      <span className="text-muted">–</span>
      <Input type="date" value={to} onChange={(e) => set("to", e.target.value)} className="sm:w-40" aria-label="To" />
    </div>
  );
  return { iso, controls };
}

export function OutputSummary() {
  const { iso, controls } = useRange();
  const [groupBy, setGroupBy] = useState<"machine" | "workOrder" | "process" | "operator">("machine");
  const rows = useQuery({
    queryKey: ["shopfloor", "output", groupBy, iso],
    queryFn: () => api.get<{ key: string; label: string; sub: string | null; good: string; reject: string; entries: number }[]>(`/shopfloor/output-summary${qs({ groupBy, ...iso })}`),
  });
  const label = { machine: "Machine", workOrder: "Job Order", process: "Process", operator: "Operator" }[groupBy];
  type Row = NonNullable<typeof rows.data>[number];
  const columns: Column<Row>[] = [
    {
      key: "label",
      header: label,
      cell: (r) => (
        <div>
          <p className="font-medium">{r.label}</p>
          {r.sub && <p className="text-xs text-muted">{r.sub}</p>}
        </div>
      ),
    },
    { key: "good", header: "Good output", className: "text-right", cell: (r) => <span className="tabular-nums">{formatQty(r.good)}</span> },
    { key: "reject", header: "Reject", className: "text-right", cell: (r) => <span className="tabular-nums">{formatQty(r.reject)}</span> },
    {
      key: "rate",
      header: "Reject %",
      className: "text-right",
      cell: (r) => {
        const total = Number(r.good) + Number(r.reject);
        return <span className="tabular-nums">{total ? `${((Number(r.reject) / total) * 100).toFixed(1)}%` : "—"}</span>;
      },
    },
    { key: "entries", header: "Entries", hideOnMobile: true, className: "text-right", cell: (r) => r.entries },
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows.data}
      rowKey={(r) => r.key}
      loading={rows.isPending}
      error={rows.error}
      onRetry={() => void rows.refetch()}
      toolbar={
        <>
          <Select value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)} className="sm:w-48" aria-label="Group by">
            <option value="machine">Machine-wise</option>
            <option value="workOrder">Job Order-wise</option>
            <option value="process">Process-wise</option>
            <option value="operator">Operator-wise</option>
          </Select>
          {controls}
          <p className="text-xs text-muted sm:ml-auto">Output entries recorded in the period. Job Order rows add up every process.</p>
        </>
      }
      empty={<p className="px-4 py-12 text-center text-sm text-muted">No output recorded in this period.</p>}
    />
  );
}

function Utilization() {
  const { iso, controls } = useRange();
  const data = useQuery({
    queryKey: ["shopfloor", "utilization", iso],
    queryFn: () =>
      api.get<{ periodHours: number; basis: string; machines: { id: string; code: string; name: string; status: MachineStatus; runningHours: number; downtimeHours: number; breakdowns: number; utilizationPct: number | null }[] }>(`/shopfloor/utilization${qs(iso)}`),
  });
  type Row = NonNullable<typeof data.data>["machines"][number];
  const columns: Column<Row>[] = [
    { key: "m", header: "Machine", cell: (m) => <span className="font-medium">{m.code}</span> },
    { key: "s", header: "Status now", cell: (m) => <StatusBadge kind="machine" value={m.status} /> },
    { key: "run", header: "Running hours", className: "text-right", cell: (m) => <span className="tabular-nums">{m.runningHours}</span> },
    { key: "down", header: "Breakdown downtime (h)", className: "text-right", cell: (m) => <span className="tabular-nums">{m.downtimeHours}</span> },
    { key: "bd", header: "Breakdowns", className: "text-right", hideOnMobile: true, cell: (m) => m.breakdowns },
    {
      key: "u",
      header: "Utilisation",
      cell: (m) => (
        <div className="flex min-w-32 items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-soft">
            <div className="h-full bg-action" style={{ width: `${Math.min(100, m.utilizationPct ?? 0)}%` }} />
          </div>
          <span className="w-12 text-right text-xs tabular-nums">{m.utilizationPct === null ? "—" : `${m.utilizationPct}%`}</span>
        </div>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={data.data?.machines}
      rowKey={(m) => m.id}
      loading={data.isPending}
      error={data.error}
      onRetry={() => void data.refetch()}
      toolbar={
        <>
          {controls}
          {data.data && (
            <p className="text-xs text-muted sm:ml-auto">
              Out of {data.data.periodHours} h. {data.data.basis}
            </p>
          )}
        </>
      }
    />
  );
}

function Breakdowns() {
  const { can } = useAuth();
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ["shopfloor", "breakdowns", status, page], queryFn: () => api.list<Breakdown>(`/shopfloor/breakdowns${qs({ page, ...(status === "open" ? { open: "1" } : { status }) })}`), placeholderData: (prev) => prev });
  const [acting, setActing] = useState<{ b: Breakdown; kind: BreakdownAction } | null>(null);
  const columns: Column<Breakdown>[] = [
    {
      key: "no",
      header: "Breakdown",
      cell: (b) => (
        <div>
          <p className="font-medium whitespace-nowrap">{b.breakdownNo}</p>
          <p className="text-xs text-muted">{formatDateTime(b.reportedAt)}</p>
        </div>
      ),
    },
    { key: "m", header: "Machine", cell: (b) => b.machine.code },
    {
      key: "r",
      header: "Reason",
      cell: (b) => (
        <div>
          <p>{reasonLabel(b.reason)}</p>
          {b.remarks && <p className="text-xs text-muted">{b.remarks}</p>}
        </div>
      ),
    },
    { key: "wo", header: "Job Order", hideOnMobile: true, cell: (b) => (b.workOrderId ? <Link className="text-primary hover:underline" to={`/planning/job-order/${b.workOrderId}`}>{b.woNo}</Link> : "—") },
    { key: "down", header: "Downtime", hideOnMobile: true, cell: (b) => minutes(b.downtimeMinutes) },
    {
      key: "st",
      header: "Status",
      cell: (b) => (
        <div>
          <StatusBadge kind="breakdown" value={b.status} />
          {b.status !== "RESOLVED" && b.expectedReadyAt && <p className="mt-0.5 text-xs text-muted">Expected back {formatDateTime(b.expectedReadyAt)}</p>}
          {b.resolutionNote && <p className="mt-0.5 text-xs text-muted">{b.resolutionNote} · {b.resolvedBy}</p>}
        </div>
      ),
    },
    ...(can("shopfloor.breakdown.release")
      ? [
          {
            key: "a",
            header: "",
            className: "text-right",
            cell: (b: Breakdown) =>
              b.status === "RESOLVED" ? null : (
                <div className="flex flex-wrap justify-end gap-1">
                  <Button size="sm" onClick={() => setActing({ b, kind: "estimate" })}>
                    Repair time
                  </Button>
                  {b.status === "OPEN" && (
                    <Button size="sm" onClick={() => setActing({ b, kind: "maintenance" })}>
                      Start maintenance
                    </Button>
                  )}
                  <Button size="sm" variant="primary" onClick={() => setActing({ b, kind: "release" })}>
                    Release machine
                  </Button>
                </div>
              ),
          },
        ]
      : []),
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(b) => b.id}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={setPage}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        toolbar={
          <Select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="sm:w-48" aria-label="Status">
            <option value="open">Open + under maintenance</option>
            <option value="RESOLVED">Resolved</option>
            <option value="">All</option>
          </Select>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No breakdowns.</p>}
      />
      {acting && <BreakdownActionDialog {...acting} onClose={() => setActing(null)} />}
    </>
  );
}

type BreakdownAction = "maintenance" | "release" | "estimate";
const ACTION_TEXT: Record<BreakdownAction, { title: (code: string) => string; button: string; done: string }> = {
  maintenance: { title: (c) => `Start maintenance – ${c}`, button: "Start maintenance", done: "Machine is under maintenance." },
  release: { title: (c) => `Release ${c}`, button: "Release machine", done: "Machine released for production." },
  estimate: { title: (c) => `Repair time – ${c}`, button: "Save repair time", done: "Repair time saved. Run Auto schedule to use it." },
};
/** ISO time -> value of a datetime-local input (browser time). */
const localInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "");

export function BreakdownActionDialog({ b, kind, onClose }: { b: Pick<Breakdown, "id" | "breakdownNo" | "reason" | "expectedReadyAt"> & { machine: { code: string } }; kind: BreakdownAction; onClose: () => void }) {
  const toast = useToast();
  const text = ACTION_TEXT[kind];
  // An expected time that has passed has to be entered again.
  const [ready, setReady] = useState(() => (b.expectedReadyAt && new Date(b.expectedReadyAt) > new Date() ? localInput(b.expectedReadyAt) : ""));
  const [note, setNote] = useState("");
  const [safety, setSafety] = useState(false);
  const { field, handle } = useFormError();
  const save = usePlanningMutation(() =>
    kind === "estimate"
      ? api.put(`/shopfloor/breakdowns/${b.id}/expected-ready`, { expectedReadyAt: ready ? new Date(ready).toISOString() : null })
      : kind === "maintenance"
        ? api.post(`/shopfloor/breakdowns/${b.id}/maintenance`, { note, expectedReadyAt: ready ? new Date(ready).toISOString() : undefined })
        : api.post(`/shopfloor/breakdowns/${b.id}/release`, { resolutionNote: note, safetyConfirmed: safety }),
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title={text.title(b.machine.code)}
      description={`${b.breakdownNo}: ${reasonLabel(b.reason)}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => save.mutate(undefined, { onSuccess: () => (toast.success(text.done), onClose()), onError: handle })}
          >
            {text.button}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {kind !== "estimate" && (
          <Field label={kind === "maintenance" ? "Maintenance note" : "Repair / inspection done"} required={kind === "release"} error={field("resolutionNote") ?? field("note")}>
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        )}
        {kind !== "release" && (
          <Field label="Expected back in production" error={field("expectedReadyAt")} hint="Auto schedule plans on this machine from then, and compares waiting with moving the job. Leave empty if not known.">
            {(p) => <Input {...p} type="datetime-local" value={ready} onChange={(e) => setReady(e.target.value)} />}
          </Field>
        )}
        {kind === "release" && (
          <div className="rounded-lg edge bg-warning-soft p-3 text-sm">
            <Checkbox label="The physical inspection and safety clearance are done under the factory's procedure." checked={safety} onChange={(e) => setSafety(e.target.checked)} />
            <p className="mt-2 text-xs text-muted">The system records your confirmation. It does not replace the factory's machine safety procedure.</p>
            {field("safetyConfirmed") && <p className="mt-1 text-xs text-danger">{field("safetyConfirmed")}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export type Candidate = MovableStep & { woNo: string; uom: string; good: string; down: boolean; started: boolean; assignedMachine: { id: string; code: string; name: string } };

/** Pick the step to move (stopped, or planned and not started), then the new machine. */
function RequestChange({ onClose }: { onClose: () => void }) {
  const { can } = useAuth();
  const [step, setStep] = useState<Candidate | null>(null);
  const [find, setFind] = useState("");
  const list = useQuery({ queryKey: ["shopfloor", "changes", "candidates"], queryFn: () => api.get<Candidate[]>("/shopfloor/machine-changes/candidates") });
  const rows = list.data?.filter((s) => `${s.woNo} ${s.process.name} ${s.assignedMachine.code}`.toLowerCase().includes(find.trim().toLowerCase()));
  if (step) return <ChangeMachineDialog step={step} canApprove={can("shopfloor.machine.change.approve")} why={step.down ? `${step.assignedMachine.code} is down` : ""} onClose={onClose} />;
  return (
    <Dialog open onClose={onClose} title="Which job has to move?" description="Stopped jobs and jobs planned next. A running job must be checked out first (type Machine Change).">
      {list.isPending ? (
        <LoadingState />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data.length ? (
        <p className="py-6 text-center text-sm text-muted">No job can be moved now.</p>
      ) : (
        <>
        <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a Job Order, process or machine" aria-label="Find a job" className="mb-2" />
        {!rows!.length && <p className="py-6 text-center text-sm text-muted">No job matches.</p>}
        <ul className="divide-y divide-line">
          {rows!.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => setStep(s)} className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-2.5 text-left text-sm hover:bg-neutral-soft">
                <span className="min-w-0">
                  <span className="block font-semibold">
                    {s.woNo}, {s.process.name}
                  </span>
                  <span className="block text-muted">
                    {s.started ? `${formatQty(s.good)} ${s.uom} made, ${formatQty(s.quantities.outstanding)} left` : `Not started, ${formatQty(s.quantities.outstanding)} ${s.uom} to make`}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  {s.assignedMachine.code}
                  {s.down && <span className="block font-semibold text-danger">Machine down</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        </>
      )}
    </Dialog>
  );
}

function MachineChanges() {
  const { can } = useAuth();
  const [requesting, setRequesting] = useState(false);
  const toast = useToast();
  const [status, setStatus] = useState("PENDING");
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ["shopfloor", "changes", status, page], queryFn: () => api.list<Change>(`/shopfloor/machine-changes${qs({ status, page })}`), placeholderData: (prev) => prev });
  const decide = usePlanningMutation((v: { id: string; approve: boolean }) => api.post(`/shopfloor/machine-changes/${v.id}/decision`, { approve: v.approve }));
  const columns: Column<Change>[] = [
    {
      key: "wo",
      header: "Job Order",
      cell: (c) => (
        <div>
          <Link to={`/planning/job-order/${c.workOrderId}`} className="font-medium text-primary hover:underline">
            {c.woNo}
          </Link>
          <p className="text-xs text-muted">{c.process}</p>
        </div>
      ),
    },
    { key: "mv", header: "Machine", cell: (c) => `${c.from?.code ?? "—"} → ${c.to?.code ?? "—"}` },
    { key: "out", header: "Previous machine output", hideOnMobile: true, cell: (c) => `${formatQty(c.prevMachineGood)} good / ${formatQty(c.prevMachineReject)} reject` },
    { key: "os", header: "Outstanding", className: "text-right", cell: (c) => <span className="tabular-nums">{formatQty(c.outstandingQty)}</span> },
    {
      key: "why",
      header: "Reason",
      cell: (c) => (
        <div>
          <p>{c.reason}</p>
          <p className="text-xs text-muted">
            {c.requestedBy} · {formatDateTime(c.requestedAt)}
          </p>
        </div>
      ),
    },
    { key: "st", header: "Status", cell: (c) => <StatusBadge kind="change" value={c.status} /> },
    ...(can("shopfloor.machine.change.approve")
      ? [
          {
            key: "a",
            header: "",
            className: "text-right",
            cell: (c: Change) =>
              c.status === "PENDING" ? (
                <div className="flex justify-end gap-1">
                  <Button size="sm" onClick={() => decide.mutate({ id: c.id, approve: false }, { onSuccess: () => toast.success("Request rejected."), onError: toast.error })}>
                    Reject
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => decide.mutate({ id: c.id, approve: true }, { onSuccess: () => toast.success(`Approved. ${c.woNo} can start on ${c.to?.code}.`), onError: toast.error })}>
                    Approve
                  </Button>
                </div>
              ) : (
                <span className="text-xs text-muted">{c.decidedBy}</span>
              ),
          },
        ]
      : []),
  ];
  return (
    <>
    <DataTable
      columns={columns}
      rows={list.data?.data}
      rowKey={(c) => c.id}
      page={page}
      pageCount={list.data?.meta.pageCount}
      total={list.data?.meta.total}
      onPage={setPage}
      loading={list.isPending}
      error={list.error}
      onRetry={() => void list.refetch()}
      toolbar={
        <>
          <Select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="sm:w-48" aria-label="Status">
            <option value="PENDING">Waiting approval</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
            <option value="">All</option>
          </Select>
          {can("shopfloor.machine.change") && (
            <Button variant="primary" className="sm:ml-auto" onClick={() => setRequesting(true)}>
              {can("shopfloor.machine.change.approve") ? "Change machine" : "Request machine change"}
            </Button>
          )}
        </>
      }
      empty={<p className="px-4 py-12 text-center text-sm text-muted">No machine changes.</p>}
    />
    {requesting && <RequestChange onClose={() => setRequesting(false)} />}
    </>
  );
}

interface SessionRow {
  id: string;
  sessionNo: string;
  workOrderId: string;
  woNo: string;
  process: string;
  machine: { code: string; name: string };
  operator: string | null;
  checkInAt: string;
  checkOutAt: string | null;
  durationMinutes: number;
  status: string;
  checkOutType: string | null;
  goodQty: string;
  rejectQty: string;
  uom: string;
  remarks: string | null;
}

/** Shopfloor › WIP Check In/Check Out: every production session (Check In = start, Check Out = end). */
/** Check In / Check Out history (Machine Output Control › WIP Check In/Check Out tab). */
function CheckInOutHistory() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page") ?? 1);
  const q = params.get("q") ?? "";
  const status = params.get("status") ?? "";
  const machineId = params.get("machineId") ?? "";
  const machines = useMachines();
  const set = useCallback(
    (patch: Record<string, string>) =>
      setParams((prev) => {
        const n = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
        if (!("page" in patch)) n.delete("page");
        return n;
      }),
    [setParams],
  );
  const list = useQuery({
    queryKey: ["shopfloor", "sessions", page, q, status, machineId],
    queryFn: () => api.list<SessionRow>(`/shopfloor/sessions${qs({ page, q, status, machineId })}`),
    placeholderData: (prev) => prev,
    refetchInterval: 30_000,
  });
  const columns: Column<SessionRow>[] = [
    {
      key: "s",
      header: "Session",
      cell: (s) => (
        <div>
          <p className="font-medium whitespace-nowrap">{s.sessionNo}</p>
          <p className="text-xs text-muted">{s.operator}</p>
        </div>
      ),
    },
    {
      key: "wo",
      header: "Job Order / Process",
      cell: (s) => (
        <div>
          <Link to={`/planning/job-order/${s.workOrderId}`} className="font-medium text-primary hover:underline">
            {s.woNo}
          </Link>
          <p className="text-xs text-muted">{s.process}</p>
        </div>
      ),
    },
    { key: "m", header: "Machine", cell: (s) => s.machine.code },
    {
      key: "t",
      header: "Check In → Check Out",
      hideOnMobile: true,
      cell: (s) => (
        <div className="text-xs whitespace-nowrap">
          <p>{formatDateTime(s.checkInAt)}</p>
          <p className="text-muted">{s.checkOutAt ? `${formatDateTime(s.checkOutAt)} · ${minutes(s.durationMinutes)} worked` : `running, ${minutes(s.durationMinutes)} worked`}</p>
        </div>
      ),
    },
    { key: "g", header: "Good", className: "text-right", cell: (s) => <span className="tabular-nums">{formatQty(s.goodQty)}</span> },
    { key: "r", header: "Reject", className: "text-right", cell: (s) => <span className="tabular-nums">{formatQty(s.rejectQty)}</span> },
    {
      key: "st",
      header: "Status",
      cell: (s) => (
        <div>
          <StatusBadge kind="session" value={s.status} />
          {s.checkOutType && <p className="mt-0.5 text-xs text-muted">{checkoutLabel(s.checkOutType)}</p>}
        </div>
      ),
    },
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">Every production session: Check In starts work on a Job Order at a machine, Check Out ends it with the output. Recorded from the handheld.</p>
        <a href="/hh" target="_blank" rel="noreferrer">
          <Button>Open handheld app</Button>
        </a>
      </div>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(s) => s.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(p) => set({ page: String(p) })}
        toolbar={
          <>
            <SearchInput value={q} onChange={(v) => set({ q: v })} placeholder="Session or Job Order no." />
            <Select value={machineId} onChange={(e) => set({ machineId: e.target.value })} className="sm:w-44" aria-label="Machine">
              <option value="">All machines</option>
              {machines.data?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code}
                </option>
              ))}
            </Select>
            <Select value={status} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All sessions</option>
              {["RUNNING", "COMPLETED", "PAUSED", "CLOSED", "TRANSFERRED", "BREAKDOWN"].map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0) + s.slice(1).toLowerCase()}
                </option>
              ))}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No sessions yet. Operators Check In with the handheld app.</p>}
      />
    </>
  );
}

