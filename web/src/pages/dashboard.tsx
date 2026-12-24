import { useQuery } from "@tanstack/react-query";
import {
  Activity as ActivityIcon,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Cog,
  Factory,
  Info,
  Layers,
  Package,
  PlayCircle,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Truck,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { ErrorState, Paged } from "@/components/common";
import { StatusBadge, statusLabel } from "@/components/status";
import { Badge, Button, Card, Checkbox, Dialog, Select, Spinner } from "@/components/ui";
import { GUIDED_FLOWS } from "@/config/flows";
import { FLOW_GROUPS, SYSTEM_FLOWS } from "@/config/user-flows";
import { FlowCard } from "@/pages/flows-page";
import { api, qs } from "@/lib/api";
import { cn, formatDateTime } from "@/lib/utils";
import { useProcesses } from "@/modules/planning/api";
import { useAuth } from "@/stores/auth";

/**
 * Production Whiteboard (formerly Dashboard). Every figure comes from GET /dashboard, which counts
 * live transactions on request (definitions are in dashboard.routes.ts);
 * nothing is computed or invented here. Sections show only for modules the
 * user may view (the server leaves the others out), so every role gets the
 * page with its own sections. Each user orders and hides the sections
 * (Arrange; kept in this browser per user). Module navigation stays in the sidebar.
 */
type Period = "today" | "7d" | "30d";
interface Dash {
  generatedAt: string;
  period: { key: Period; from: string; to: string; days: number };
  kpis: Partial<Record<"activeOrders" | "releasedWorkOrders" | "inProgress" | "completed" | "overdue" | "pendingMrs" | "activeWip" | "pendingQc", number>>;
  orders?: { byStatus: Record<string, number>; releasedWithoutJobs: number };
  jobs?: {
    byStatus: Record<string, number>;
    overdue: number;
    dueToday: number;
    dueWeek: number;
    unscheduled: number;
    progress: { uom: string; planned: number; output: number; remaining: number; workOrders: number }[];
    completedInPeriod: { uom: string; workOrders: number; good: number }[];
    schedule: ScheduleRow[];
  };
  wip?: { running: number; waiting: number; paused: number; rows: { kind: "running" | "waiting" | "paused"; woId: string; woNo: string; fatherCode: string; process: string; previous: string | null; machine: string | null; qty: string; uom: string; lastMovement: string | null }[] };
  floor?: {
    counts: Record<string, number>;
    runningSessions: number;
    output: { date: string; good: number; reject: number }[];
    machines: {
      id: string;
      code: string;
      name: string;
      category: string;
      status: string;
      statusSince: string;
      session: { sessionNo: string; woId: string; woNo: string; process: string; operator: string | null; since: string; good: string; uom: string } | null;
      breakdown: { breakdownNo: string; reason: string; status: string; since: string } | null;
      lastOutput: { at: string; good: number } | null;
    }[];
  };
  mine?: { sessionNo: string; since: string; good: string; machineId: string; machine: string; woId: string; woNo: string; uom: string; process: string }[];
  material?: {
    open: number;
    partiallyIssued: number;
    productionStartedWaiting: number;
    movements: Record<string, number>;
    waiting: { id: string; mrsNo: string; status: string; createdAt: string; woId: string; woNo: string; woStatus: string; lines: number; linesOpen: number }[];
    external: string;
  };
  quality?: { lots: { type: "IQC" | "OQC"; inInspection: number; onHold: number; inRework: number; passed: number; failed: number; rejected: number; concession: number }[] };
  activity: { at: string; kind: string; text: string; record: string; path: string; by: string | null }[];
}
interface ScheduleRow {
  id: string;
  woNo: string;
  status: string;
  priority: string;
  pjoId: string;
  pjoNo: string;
  customerRef: string | null;
  fatherCode: string;
  labelDescription: string;
  uom: string;
  planned: string;
  output: string;
  remaining: string;
  requiredDate: string | null;
  plannedDate: string | null;
  due: "overdue" | "today" | "week" | "later" | "none";
  scheduled: boolean;
  currentProcess: string;
}

const fmt = (n: number | string) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const PERIOD_LABEL: Record<Period, string> = { today: "Today", "7d": "Last 7 days", "30d": "Last 30 days" };
const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const ago = (iso: string | null) => {
  if (!iso) return "—";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
};
const day = (key: string | null) => (key ? new Date(`${key}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "—");

export function DashboardPage() {
  const { can, session } = useAuth();
  const [params, setParams] = useSearchParams();
  const period = (["today", "7d", "30d"].includes(params.get("period") ?? "") ? params.get("period") : "today") as Period;
  const processId = params.get("process") ?? "";
  const setFilter = (k: string, v: string) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      v ? n.set(k, v) : n.delete(k);
      return n;
    }, { replace: true });
  const dash = useQuery({ queryKey: ["dashboard", period, processId], queryFn: () => api.get<Dash>(`/dashboard${qs({ period, processId: processId || undefined })}`), refetchInterval: 60_000, placeholderData: (p) => p });
  const processes = useProcesses("ACTIVE");
  const showProcess = can("planning.master.view") && (processes.data?.length ?? 0) > 0;
  const d = dash.data;
  const [layout, setLayout] = useLayout(session?.user.id);
  const [arranging, setArranging] = useState(false);
  // Sections this user may view and that have something in them, in the user's order.
  const rendered = d ? SECTIONS.map((def) => ({ def, node: def.render({ d, period, filtered: !!processId }) })).filter((x) => x.node !== null) : [];
  const available = rendered.map((x) => x.def);
  const shown = layout.order.flatMap((id) => rendered.filter((x) => x.def.id === id && !layout.hidden.includes(id)));

  return (
    <div className="space-y-4">
      {/* Title + filters */}
      <section className="flex flex-col gap-3 2xl:flex-row 2xl:items-center">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-2xl leading-tight font-semibold tracking-[-0.03em] sm:text-[1.875rem]">Production Whiteboard</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted">
            {d ? <>Updated {formatDateTime(d.generatedAt)}, refreshes every minute</> : "Loading live figures…"}
            <button onClick={() => void dash.refetch()} className="inline-flex items-center gap-1 text-primary hover:underline" disabled={dash.isFetching}>
              <RefreshCw className={cn("size-3", dash.isFetching && "animate-spin")} /> Refresh
            </button>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md edge overflow-hidden bg-surface" role="group" aria-label="Period">
            {(["today", "7d", "30d"] as Period[]).map((p) => (
              <button key={p} onClick={() => setFilter("period", p === "today" ? "" : p)} aria-pressed={period === p} className={cn("h-10 px-3 text-sm sm:h-8", period === p ? "bg-action font-semibold text-on-fill" : "hover:bg-neutral-soft")}>
                {PERIOD_LABEL[p]}
              </button>
            ))}
          </div>
          {showProcess && (
            <Select value={processId} onChange={(e) => setFilter("process", e.target.value)} className="w-44" aria-label="Process">
              <option value="">All processes</option>
              {processes.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
          <div className="flex items-center gap-2">
            <Button onClick={() => setArranging(true)} icon={<SlidersHorizontal className="size-4" />} disabled={!d}>
              Arrange
            </Button>
            <StartMenu />
          </div>
        </div>
      </section>

      {dash.error && !d ? (
        <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />
      ) : !d ? (
        <div className="grid place-items-center py-16">
          <Spinner className="size-7" />
        </div>
      ) : (
        <Board sections={shown} />
      )}
      <ArrangeDialog open={arranging} onClose={() => setArranging(false)} available={available} layout={layout} onChange={setLayout} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sections and the user's arrangement
// ---------------------------------------------------------------------------

type SectionId = "mine" | "kpis" | "schedule" | "machines" | "output" | "progress" | "quality" | "wip" | "material" | "activity" | "journeys";
interface SectionCtx {
  d: Dash;
  period: Period;
  filtered: boolean;
}
interface SectionDef {
  id: SectionId;
  title: string;
  /** What it shows, in the Arrange list. */
  about: string;
  /** Half: two side by side on a wide screen. */
  half?: boolean;
  /** Off until the user turns it on (keeps the first view short). */
  offByDefault?: boolean;
  /** Null = the user may not view it (the server sent nothing) or there is nothing in it. */
  render: (c: SectionCtx) => ReactNode | null;
}

const SECTIONS: SectionDef[] = [
  { id: "mine", title: "Your running work", about: "Jobs you are running now", render: ({ d }) => (d.mine?.length ? <MyWork rows={d.mine} /> : null) },
  { id: "kpis", title: "Key figures", about: "Orders, Job Orders, overdue, MRS, QC lots", render: ({ d, period }) => (Object.keys(d.kpis).length ? <Kpis d={d} period={period} /> : null) },
  { id: "schedule", title: "Production schedule", about: "Job Orders by required date", render: ({ d }) => (d.jobs ? <Schedule rows={d.jobs.schedule} jobs={d.jobs} /> : null) },
  { id: "machines", title: "Machines", about: "Status and running job per machine", half: true, render: ({ d, filtered }) => (d.floor ? <Machines floor={d.floor} filtered={filtered} /> : null) },
  { id: "output", title: "Good output", about: "Good and reject per day", half: true, render: ({ d, period }) => (d.floor ? <OutputChart days={d.floor.output} period={period} /> : null) },
  { id: "progress", title: "Production progress", about: "Job Orders by status, finished against planned", half: true, render: ({ d, period }) => (d.jobs ? <ProductionProgress jobs={d.jobs} orders={d.orders} period={period} /> : null) },
  { id: "quality", title: "Quality", about: "IQC / OQC lots in inspection, on hold, passed", half: true, render: ({ d, period }) => (d.quality ? <Quality q={d.quality} period={period} /> : null) },
  { id: "wip", title: "Work in progress", about: "Running, waiting and paused steps", half: true, render: ({ d, filtered }) => (d.wip ? <Wip wip={d.wip} filtered={filtered} /> : null) },
  { id: "material", title: "Material", about: "MRS waiting and material movements", half: true, render: ({ d, period }) => (d.material ? <Material m={d.material} period={period} /> : null) },
  { id: "activity", title: "Recent activity", about: "Latest records made on the floor", offByDefault: true, render: ({ d }) => (d.activity.length ? <RecentActivity rows={d.activity} /> : null) },
  { id: "journeys", title: "User journeys", about: "Shortcuts to the step-by-step journeys", offByDefault: true, render: () => <FlowShortcuts /> },
];

interface Layout {
  order: SectionId[];
  hidden: SectionId[];
}
const DEFAULT_LAYOUT: Layout = { order: SECTIONS.map((x) => x.id), hidden: SECTIONS.filter((x) => x.offByDefault).map((x) => x.id) };
const layoutKey = (userId: string | undefined) => `whiteboard-layout:${userId ?? "anon"}`;

/** The user's order and hidden sections; a section added later joins at its default place. */
function readLayout(userId: string | undefined): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(layoutKey(userId)) ?? "null") as Partial<Layout> | null;
    if (!raw || !Array.isArray(raw.order)) return DEFAULT_LAYOUT;
    const known = new Set<string>(SECTIONS.map((x) => x.id));
    const order = raw.order.filter((id): id is SectionId => known.has(id));
    for (const def of SECTIONS) if (!order.includes(def.id)) order.splice(DEFAULT_LAYOUT.order.indexOf(def.id), 0, def.id);
    const hidden = (Array.isArray(raw.hidden) ? raw.hidden : []).filter((id): id is SectionId => known.has(id));
    for (const def of SECTIONS) if (def.offByDefault && !raw.order.includes(def.id)) hidden.push(def.id);
    return { order, hidden };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

function useLayout(userId: string | undefined) {
  const [layout, setState] = useState<Layout>(() => readLayout(userId));
  useEffect(() => setState(readLayout(userId)), [userId]);
  const setLayout = (next: Layout) => {
    setState(next);
    localStorage.setItem(layoutKey(userId), JSON.stringify(next));
  };
  return [layout, setLayout] as const;
}

interface Shown {
  def: SectionDef;
  node: ReactNode;
}

/**
 * Full-width sections across; a run of half-width ones packs into two columns
 * (each column fills down, so a short section never leaves a hole beside a tall one).
 */
function Board({ sections }: { sections: Shown[] }) {
  if (!sections.length)
    return (
      <Card>
        <p className="py-6 text-center text-sm text-muted">Nothing on your whiteboard. Use Arrange to show sections, or ask for view access to more modules.</p>
      </Card>
    );
  const runs: Shown[][] = [];
  for (const x of sections) {
    const last = runs.at(-1);
    if (x.def.half && last?.[0]?.def.half) last.push(x);
    else runs.push([x]);
  }
  return (
    <div className="space-y-4">
      {runs.map((run) =>
        run[0]!.def.half && run.length > 1 ? (
          <div key={run[0]!.def.id} className="gap-4 lg:columns-2">
            {run.map(({ def, node }) => (
              <div key={def.id} className="mb-4 min-w-0 break-inside-avoid last:mb-0">
                {node}
              </div>
            ))}
          </div>
        ) : (
          <div key={run[0]!.def.id} className="min-w-0">
            {run[0]!.node}
          </div>
        ),
      )}
    </div>
  );
}

function ArrangeDialog({ open, onClose, available, layout, onChange }: { open: boolean; onClose: () => void; available: SectionDef[]; layout: Layout; onChange: (l: Layout) => void }) {
  const ids = new Set(available.map((x) => x.id));
  const list = layout.order.filter((id) => ids.has(id)).map((id) => available.find((x) => x.id === id)!);
  const move = (id: SectionId, by: -1 | 1) => {
    // Move past the next section the user can see (others keep their place).
    const visible = layout.order.filter((x) => ids.has(x));
    const at = visible.indexOf(id);
    const other = visible[at + by];
    if (!other) return;
    const order = [...layout.order];
    const i = order.indexOf(id);
    const j = order.indexOf(other);
    [order[i], order[j]] = [order[j]!, order[i]!];
    onChange({ ...layout, order });
  };
  const toggle = (id: SectionId, show: boolean) => onChange({ ...layout, hidden: show ? layout.hidden.filter((x) => x !== id) : [...layout.hidden, id] });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Arrange your whiteboard"
      description="Order and show the sections you need. Only sections you may view are listed. Kept in this browser for your account."
      footer={
        <>
          <Button variant="ghost" onClick={() => onChange(DEFAULT_LAYOUT)}>
            Back to the standard layout
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <ol className="space-y-1.5">
        {list.map((def, i) => {
          const shown = !layout.hidden.includes(def.id);
          return (
            <li key={def.id} className={cn("flex items-center gap-2 rounded-md edge px-3 py-2", shown ? "bg-surface" : "bg-neutral-soft")}>
              <div className="min-w-0 flex-1">
                <Checkbox label={def.title} description={`${def.about}${def.half ? " · half width" : ""}`} checked={shown} onChange={(e) => toggle(def.id, e.target.checked)} />
              </div>
              <Button size="sm" variant="ghost" aria-label={`Move ${def.title} up`} disabled={i === 0} onClick={() => move(def.id, -1)} icon={<ArrowUp className="size-4" />} />
              <Button size="sm" variant="ghost" aria-label={`Move ${def.title} down`} disabled={i === list.length - 1} onClick={() => move(def.id, 1)} icon={<ArrowDown className="size-4" />} />
            </li>
          );
        })}
      </ol>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// KPIs
// ---------------------------------------------------------------------------

const TONE = { danger: "text-danger", warning: "text-warning", success: "text-success", primary: "text-primary" } as const;
function Kpis({ d, period }: { d: Dash; period: Period }) {
  const k = d.kpis;
  const qcPath = d.quality?.lots.some((l) => l.type === "IQC") ? "/qc/iqc-check-in-out?view=open" : "/qc/oqc-check-in-out?view=open";
  const cards: { show: boolean; icon: LucideIcon; label: string; value: number; hint: string; to: string; tone?: keyof typeof TONE }[] = [
    { show: k.activeOrders !== undefined, icon: Package, label: "Active production orders", value: k.activeOrders ?? 0, hint: `${d.orders?.byStatus.DRAFT ?? 0} draft`, to: "/planning/production-job-order?status=RELEASED" },
    { show: k.releasedWorkOrders !== undefined, icon: PlayCircle, label: "Orders ready", value: k.releasedWorkOrders ?? 0, hint: "Released, not started", to: "/planning/production-job-order?jobStatus=RELEASED" },
    { show: k.inProgress !== undefined, icon: Cog, label: "Orders in progress", value: k.inProgress ?? 0, hint: `${d.jobs?.byStatus.ON_HOLD ?? 0} on hold`, to: "/planning/production-job-order?jobStatus=IN_PROGRESS,PARTIALLY_COMPLETED", tone: "primary" },
    { show: k.completed !== undefined, icon: CheckCircle2, label: `Completed ${PERIOD_LABEL[period].toLowerCase()}`, value: k.completed ?? 0, hint: "Orders confirmed complete", to: `/planning/production-job-order?jobStatus=COMPLETED&completedFrom=${localDay(d.period.from)}`, tone: "success" },
    { show: k.overdue !== undefined, icon: CalendarClock, label: "Overdue orders", value: k.overdue ?? 0, hint: `${d.jobs?.dueToday ?? 0} due today, ${d.jobs?.dueWeek ?? 0} this week`, to: "/planning/production-job-order?due=overdue", tone: k.overdue ? "danger" : "success" },
    { show: k.pendingMrs !== undefined, icon: Truck, label: "MRS waiting for material", value: k.pendingMrs ?? 0, hint: `${d.material?.partiallyIssued ?? 0} partly issued`, to: "/planning/material-requisition-sheet?status=OPEN,PARTIALLY_ISSUED&activeJob=1", tone: k.pendingMrs ? "warning" : undefined },
    { show: k.activeWip !== undefined, icon: Layers, label: "Steps being worked on", value: k.activeWip ?? 0, hint: d.wip ? `${d.wip.running} running, ${d.wip.waiting} waiting` : "", to: "/shopfloor/machine-output-control?tab=history&status=RUNNING" },
    { show: k.pendingQc !== undefined, icon: ClipboardCheck, label: "QC lots pending", value: k.pendingQc ?? 0, hint: `${d.quality?.lots.reduce((a, l) => a + l.onHold, 0) ?? 0} on hold`, to: qcPath, tone: d.quality?.lots.some((l) => l.onHold) ? "warning" : undefined },
  ];
  const shown = cards.filter((c) => c.show);
  if (!shown.length) return null;
  return (
    <section className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4" aria-label="Key figures">
      {shown.map((c) => (
        <Link key={c.label} to={c.to} className={cn("min-w-0 rounded-md edge press px-3 py-2.5 transition-[translate,box-shadow] duration-100 sm:px-4 sm:py-3", c.value > 0 && c.tone === "danger" ? "bg-danger-fill text-on-fill" : c.value > 0 && c.tone === "warning" ? "bg-warning-fill text-on-fill" : "bg-surface")} title={`Open: ${c.label}`}>
          <p className="flex items-start gap-1.5 text-sm leading-tight font-medium">
            <c.icon className="size-4 shrink-0" />
            <span className="min-w-0">{c.label}</span>
          </p>
          <p className="mt-1 text-3xl font-bold tabular-nums">{fmt(c.value)}</p>
          <p className={cn("text-xs", !(c.value > 0 && (c.tone === "danger" || c.tone === "warning")) && "text-muted")}>{c.hint}</p>
        </Link>
      ))}
    </section>
  );
}

function MyWork({ rows }: { rows: NonNullable<Dash["mine"]> }) {
  return (
    <Card title="Your running work">
      <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((s) => (
          <li key={s.sessionNo}>
            <Link to={`/hh/m/${s.machineId}`} className="flex items-center gap-3 rounded-md edge bg-primary-soft px-3 py-2">
              <Factory className="size-5 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">
                  {s.woNo}, {s.process} on {s.machine}
                </span>
                <span className="block text-xs text-muted">
                  {fmt(s.good)} {s.uom} good since {formatDateTime(s.since)}
                </span>
              </span>
              <ChevronRight className="size-4 text-muted" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Production progress
// ---------------------------------------------------------------------------

const WO_ORDER = ["PLANNED", "RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED", "ON_HOLD"] as const;
const WO_BAR: Record<string, string> = { PLANNED: "bg-neutral-soft", RELEASED: "bg-info-fill", IN_PROGRESS: "bg-action", PARTIALLY_COMPLETED: "bg-warning-fill", ON_HOLD: "bg-danger-fill" };
function ProductionProgress({ jobs, orders, period }: { jobs: NonNullable<Dash["jobs"]>; orders?: Dash["orders"]; period: Period }) {
  const open = WO_ORDER.map((s) => [s, jobs.byStatus[s] ?? 0] as const);
  const total = open.reduce((a, [, n]) => a + n, 0);
  return (
    <Card title="Production progress">
      <div className="space-y-4">
        {!jobs.progress.length ? (
          <p className="text-sm text-muted">No released Job Orders in production.</p>
        ) : (
          jobs.progress.map((p) => {
            const pct = p.planned ? Math.min(100, (p.output / p.planned) * 100) : 0;
            return (
              <div key={p.uom}>
                <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                  <span className="font-medium">
                    {p.workOrders} open Job Order{p.workOrders === 1 ? "" : "s"} <span className="text-xs text-muted">({p.uom})</span>
                  </span>
                  <span className="text-xs text-muted">
                    <span className="font-semibold text-text tabular-nums">{fmt(p.output)}</span> of {fmt(p.planned)} finished
                  </span>
                </div>
                <div className="h-5 overflow-hidden rounded-md edge bg-surface" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`Finished output ${p.uom}`}>
                  <div className="h-full bg-action" style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-1 text-xs text-muted">
                  {pct.toFixed(0)}% done, {fmt(p.remaining)} to go. Counted from the good quantity of the last process.
                </p>
              </div>
            );
          })
        )}
        <div>
          <p className="mb-1.5 text-xs font-semibold text-muted">Open orders by status</p>
          {total === 0 ? (
            <p className="text-sm text-muted">None open.</p>
          ) : (
            <>
              <div className="flex h-5 overflow-hidden rounded-md edge [&>*+*]:border-l-(length:--edge-w) [&>*]:border-edge" role="img" aria-label={open.map(([s, n]) => `${s} ${n}`).join(", ")}>
                {open.filter(([, n]) => n).map(([s, n]) => (
                  <div key={s} className={WO_BAR[s]} style={{ width: `${(n / total) * 100}%` }} title={`${s}: ${n}`} />
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1.5 text-xs">
                {open.map(([s, n]) => (
                  <Link key={s} to={`/planning/production-job-order?jobStatus=${s}`} className="flex items-center gap-1.5 hover:text-primary">
                    <span className={cn("size-3 rounded-sm border border-edge", WO_BAR[s])} />
                    {statusLabel("wo", s)} <span className="font-semibold tabular-nums">{n}</span>
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-md bg-surface-2 px-3 py-2">
            <p className="text-xs text-muted">Completed {PERIOD_LABEL[period].toLowerCase()}</p>
            {jobs.completedInPeriod.length ? (
              jobs.completedInPeriod.map((c) => (
                <p key={c.uom} className="tabular-nums">
                  <span className="font-semibold">{c.workOrders}</span> Job Order{c.workOrders === 1 ? "" : "s"}, {fmt(c.good)} {c.uom}
                </p>
              ))
            ) : (
              <p className="font-semibold">0</p>
            )}
          </div>
          <div className="rounded-md bg-surface-2 px-3 py-2">
            <p className="text-xs text-muted">Planning gaps</p>
            <p>
              <span className="font-semibold">{jobs.unscheduled}</span> without a planned date
            </p>
            {orders && orders.releasedWithoutJobs > 0 && (
              <p>
                <span className="font-semibold">{orders.releasedWithoutJobs}</span> order{orders.releasedWithoutJobs === 1 ? "" : "s"} without Job Orders
              </p>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

type SortKey = "due" | "woNo" | "remaining" | "status";
const DUE_LABEL: Record<ScheduleRow["due"], { text: string; cls: string }> = {
  overdue: { text: "Overdue", cls: "bg-danger-soft text-danger" },
  today: { text: "Due today", cls: "bg-warning-soft text-warning" },
  week: { text: "This week", cls: "bg-info-soft text-info" },
  later: { text: "Later", cls: "bg-neutral-soft text-muted" },
  none: { text: "No date", cls: "bg-neutral-soft text-muted" },
};
function Schedule({ rows, jobs }: { rows: ScheduleRow[]; jobs: NonNullable<Dash["jobs"]> }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "due", dir: 1 });
  const sorted = useMemo(() => {
    if (sort.key === "due") return sort.dir === 1 ? rows : [...rows].reverse();
    const v = (r: ScheduleRow) => (sort.key === "remaining" ? Number(r.remaining) : sort.key === "woNo" ? r.woNo : r.status);
    return [...rows].sort((a, b) => (v(a) > v(b) ? 1 : v(a) < v(b) ? -1 : 0) * sort.dir);
  }, [rows, sort]);
  const Th = ({ k, children, className }: { k: SortKey; children: ReactNode; className?: string }) => (
    <th className={cn("py-2 font-medium", className)} aria-sort={sort.key === k ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button className="inline-flex items-center gap-1 hover:text-text" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? ((-s.dir) as 1 | -1) : 1 }))}>
        {children}
        {sort.key === k && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );
  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          Production schedule
          <span className="text-xs font-normal text-muted">
            {jobs.overdue} overdue, {jobs.dueToday} due today, {jobs.dueWeek} this week
          </span>
        </span>
      }
      actions={
        <Link to="/planning/production-job-order" className="text-sm text-primary hover:underline">
          All Production Job Orders
        </Link>
      }
    >
      {!rows.length ? (
        <p className="py-3 text-sm text-muted">No open orders.</p>
      ) : (
        <Paged key={`${sort.key}${sort.dir}`} rows={sorted}>
        {(shown) => (
        <div className="relative -mx-4 overflow-x-auto">
          <table className="w-full min-w-[56rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted">
                <Th k="woNo" className="pl-4">
                  Job Order
                </Th>
                <th className="py-2 font-medium">Customer ref.</th>
                <th className="py-2 font-medium">Product</th>
                <th className="py-2 text-right font-medium">Planned</th>
                <th className="py-2 text-right font-medium">Finished</th>
                <Th k="remaining" className="text-right">
                  Remaining
                </Th>
                <Th k="due" className="pl-4">
                  Required
                </Th>
                <Th k="status">Status</Th>
                <th className="py-2 pr-4 font-medium">Priority</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0 hover:bg-surface-2">
                  <td className="py-2 pl-4">
                    <Link to={`/planning/job-order/${r.id}`} className="font-medium text-primary hover:underline">
                      {r.woNo}
                    </Link>
                    <Link to={`/planning/production-job-order/${r.pjoId}`} className="block text-xs text-muted hover:text-primary">
                      {r.pjoNo}
                    </Link>
                  </td>
                  <td className="py-2 text-xs">{r.customerRef ?? <span className="text-muted">—</span>}</td>
                  <td className="max-w-60 py-2">
                    <span className="block truncate">{r.fatherCode}</span>
                    <span className="block truncate text-xs text-muted">{r.currentProcess}</span>
                  </td>
                  <td className="py-2 text-right tabular-nums">{fmt(r.planned)}</td>
                  <td className="py-2 text-right tabular-nums">{fmt(r.output)}</td>
                  <td className="py-2 text-right font-medium tabular-nums">
                    {fmt(r.remaining)} <span className="text-xs font-normal text-muted">{r.uom}</span>
                  </td>
                  <td className="py-2 pl-4 whitespace-nowrap">
                    {day(r.requiredDate)}
                    <span className={cn("ml-1.5 rounded px-1.5 py-0.5 text-xs font-medium", DUE_LABEL[r.due].cls)}>{DUE_LABEL[r.due].text}</span>
                    {!r.scheduled && <span className="block text-xs text-muted">No planned date</span>}
                  </td>
                  <td className="py-2">
                    <StatusBadge kind="wo" value={r.status} />
                  </td>
                  <td className="py-2 pr-4">
                    <StatusBadge kind="priority" value={r.priority} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}
        </Paged>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Shopfloor
// ---------------------------------------------------------------------------

const MACHINE_ORDER = ["RUNNING", "IDLE", "AVAILABLE", "BREAKDOWN", "MAINTENANCE", "OFFLINE"];
const MACHINE_TINT: Record<string, string> = { BREAKDOWN: "bg-danger-soft", MAINTENANCE: "bg-warning-soft" };
function Machines({ floor, filtered }: { floor: NonNullable<Dash["floor"]>; filtered: boolean }) {
  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          Machines {filtered && <Badge tone="info">Process filter</Badge>}
        </span>
      }
      actions={
        <Link to="/shopfloor/machine-output-control" className="text-sm text-primary hover:underline">
          Machine Output Control
        </Link>
      }
    >
      <div className="mb-3 flex flex-wrap gap-2">
        {MACHINE_ORDER.filter((s) => floor.counts[s]).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-2 py-1 text-sm">
            <StatusBadge kind="machine" value={s} /> <span className="font-semibold tabular-nums">{floor.counts[s]}</span>
          </span>
        ))}
        {!floor.machines.length && <span className="text-sm text-muted">No active machines{filtered ? " for this process" : ""}.</span>}
      </div>
      <ul className="grid max-h-[26rem] gap-2 overflow-y-auto sm:grid-cols-2">
        {floor.machines.map((m) => (
          <li key={m.id} className={cn("rounded-md border border-line px-3 py-2", MACHINE_TINT[m.status])}>
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0">
                <span className="font-semibold">{m.code}</span> <span className="text-xs text-muted">{m.category}</span>
              </span>
              <StatusBadge kind="machine" value={m.status} />
            </div>
            {m.session ? (
              <p className="mt-1 text-xs">
                <Link to={`/planning/job-order/${m.session.woId}`} className="font-medium text-primary hover:underline">
                  {m.session.woNo}
                </Link>
                , {m.session.process}
                <span className="block text-muted">
                  {m.session.operator ?? "Operator"}, {fmt(m.session.good)} {m.session.uom} good since {formatDateTime(m.session.since)}
                </span>
              </p>
            ) : m.breakdown ? (
              <p className="mt-1 text-xs text-danger">
                {m.breakdown.reason} ({m.breakdown.breakdownNo}, {ago(m.breakdown.since)})
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted">No job running, {ago(m.statusSince)}</p>
            )}
            {m.lastOutput && <p className="text-xs text-muted">Last output {ago(m.lastOutput.at)} ({fmt(m.lastOutput.good)} good)</p>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Good output per plant day – one series (no legend); hover shows good, reject and reject %. */
function OutputChart({ days, period }: { days: { date: string; good: number; reject: number }[]; period: Period }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((x) => x.good));
  const good = days.reduce((a, b) => a + b.good, 0);
  const reject = days.reduce((a, b) => a + b.reject, 0);
  const H = 150;
  const many = days.length > 10;
  const label = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, many ? { day: "numeric" } : { weekday: "short" });
  return (
    <Card title={`Good output, last ${days.length} days`}>
      <p className="mb-3 text-sm text-muted">
        <span className="text-2xl font-semibold text-text tabular-nums">{fmt(days[days.length - 1]?.good ?? 0)}</span> today, {fmt(good)} in {days.length} days, {good + reject ? ((reject / (good + reject)) * 100).toFixed(1) : "0.0"}% rejected
        {period !== "today" && <span className="block text-xs">All processes added together, in the units recorded.</span>}
      </p>
      {good + reject === 0 ? (
        <p className="py-8 text-center text-sm text-muted">No output recorded in this range.</p>
      ) : (
        <div className="relative">
          <div className="flex items-end gap-0.5 border-b border-line" style={{ height: H }} onMouseLeave={() => setHover(null)}>
            {days.map((x, i) => (
              <div key={x.date} tabIndex={0} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} className="flex h-full min-w-0 flex-1 items-end justify-center px-[1px]" aria-label={`${x.date}: ${fmt(x.good)} good, ${fmt(x.reject)} reject`}>
                <div className={cn("w-full max-w-9 border-x-2 border-t-2 border-edge bg-action transition-opacity", hover !== null && hover !== i && "opacity-45")} style={{ height: `${x.good ? Math.max(2, (x.good / max) * (H - 8)) : 0}px` }} />
              </div>
            ))}
          </div>
          <div className="mt-1 flex gap-0.5 text-center text-[10px] text-muted">
            {days.map((x, i) => (
              <span key={x.date} className={cn("min-w-0 flex-1 truncate", i === days.length - 1 && "font-semibold text-text")}>
                {i === days.length - 1 ? "Today" : many && i % 3 ? "" : label(x.date)}
              </span>
            ))}
          </div>
          {hover !== null && days[hover] && (
            <div className="pointer-events-none absolute top-0 w-36 rounded-md edge bg-surface px-2.5 py-1.5 text-xs" style={{ left: `clamp(0px, calc(${((hover + 0.5) / days.length) * 100}% - 4.5rem), calc(100% - 9rem))` }}>
              <p className="font-semibold">{day(days[hover].date)}</p>
              <p>Good {fmt(days[hover].good)}</p>
              <p className="text-muted">
                Reject {fmt(days[hover].reject)}
                {days[hover].good + days[hover].reject ? ` (${((days[hover].reject / (days[hover].good + days[hover].reject)) * 100).toFixed(1)}%)` : ""}
              </p>
            </div>
          )}
          <table className="sr-only">
            <caption>Good and reject output per day</caption>
            <thead>
              <tr>
                <th>Day</th>
                <th>Good</th>
                <th>Reject</th>
              </tr>
            </thead>
            <tbody>
              {days.map((x) => (
                <tr key={x.date}>
                  <td>{x.date}</td>
                  <td>{x.good}</td>
                  <td>{x.reject}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// WIP, material, quality
// ---------------------------------------------------------------------------

const WIP_KIND = { running: { text: "Running", cls: "bg-primary-soft text-primary" }, waiting: { text: "Waiting", cls: "bg-warning-soft text-warning" }, paused: { text: "Paused", cls: "bg-neutral-soft text-muted" } } as const;
function Wip({ wip, filtered, className }: { wip: NonNullable<Dash["wip"]>; filtered: boolean; className?: string }) {
  return (
    <Card
      className={className}
      title={
        <span className="flex flex-wrap items-center gap-2">
          Work in progress {filtered && <Badge tone="info">Process filter</Badge>}
        </span>
      }
      actions={
        <Link to="/shopfloor/machine-output-control?tab=history" className="text-sm text-primary hover:underline">
          Check In/Out
        </Link>
      }
    >
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        {(["running", "waiting", "paused"] as const).map((k) => (
          <div key={k} className="rounded-md bg-surface-2 py-1.5">
            <p className="text-lg font-semibold tabular-nums">{wip[k]}</p>
            <p className="text-xs text-muted">{k === "running" ? "Running" : k === "waiting" ? "Waiting for next process" : "Paused"}</p>
          </div>
        ))}
      </div>
      {!wip.rows.length ? (
        <p className="text-sm text-muted">No work in process.</p>
      ) : (
        <ul className="-my-1 max-h-[22rem] divide-y divide-line overflow-y-auto text-sm">
          {wip.rows.map((r, i) => (
            <li key={`${r.woId}-${r.process}-${i}`}>
              <Link to={`/planning/job-order/${r.woId}`} className="group flex items-center gap-2 py-2">
                <span className={cn("w-16 shrink-0 rounded px-1.5 py-0.5 text-center text-xs font-medium", WIP_KIND[r.kind].cls)}>{WIP_KIND[r.kind].text}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium group-hover:text-primary">
                    {r.woNo}, {r.process}
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {r.fatherCode}
                    {r.previous ? `, from ${r.previous}` : ""}
                    {r.machine ? `, ${r.machine}` : ""}, {r.lastMovement ? ago(r.lastMovement) : "no movement yet"}
                  </span>
                </span>
                <span className="shrink-0 text-right text-xs tabular-nums">
                  {fmt(r.qty)} <span className="text-muted">{r.uom}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Material({ m, period }: { m: NonNullable<Dash["material"]>; period: Period }) {
  const mv = (k: string) => m.movements[k] ?? 0;
  return (
    <Card
      title="Material"
      actions={
        <Link to="/planning/material-movement" className="text-sm text-primary hover:underline">
          Movements
        </Link>
      }
    >
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        <Link to="/planning/material-requisition-sheet?status=OPEN&activeJob=1" className="rounded-md bg-surface-2 py-1.5 hover:bg-primary-soft">
          <p className="text-lg font-semibold tabular-nums">{m.open}</p>
          <p className="text-xs text-muted">Not issued</p>
        </Link>
        <Link to="/planning/material-requisition-sheet?status=PARTIALLY_ISSUED&activeJob=1" className="rounded-md bg-surface-2 py-1.5 hover:bg-primary-soft">
          <p className="text-lg font-semibold tabular-nums">{m.partiallyIssued}</p>
          <p className="text-xs text-muted">Partly issued</p>
        </Link>
        <div className={cn("rounded-md py-1.5", m.productionStartedWaiting ? "bg-danger-soft text-danger" : "bg-surface-2")}>
          <p className="text-lg font-semibold tabular-nums">{m.productionStartedWaiting}</p>
          <p className="text-xs">Running short</p>
        </div>
      </div>
      <p className="mb-1 text-xs font-semibold text-muted">Movements {PERIOD_LABEL[period].toLowerCase()}</p>
      <div className="mb-3 grid grid-cols-4 gap-1.5 text-center text-xs">
        {(
          [
            ["ADDITIONAL_ISSUE", "Additional"],
            ["RETURN", "Returned"],
            ["REJECT", "Rejected"],
            ["SCRAP", "Scrapped"],
          ] as const
        ).map(([k, l]) => (
          <Link key={k} to={`/planning/material-movement?type=${k}`} className="rounded bg-surface-2 py-1 hover:bg-primary-soft">
            <span className="block font-semibold tabular-nums">{mv(k)}</span>
            <span className="text-muted">{l}</span>
          </Link>
        ))}
      </div>
      {m.waiting.length > 0 && (
        <ul className="-my-1 divide-y divide-line text-sm">
          {m.waiting.slice(0, 5).map((r) => (
            <li key={r.id}>
              <Link to={`/planning/material-requisition-sheet/${r.id}`} className="group flex items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium group-hover:text-primary">{r.mrsNo}</span> <span className="text-xs text-muted">for {r.woNo}</span>
                </span>
                <span className="text-xs text-muted">
                  {r.linesOpen}/{r.lines} lines open
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 flex gap-1.5 text-xs text-muted">
        <Info className="mt-0.5 size-3 shrink-0" /> {m.external}
      </p>
    </Card>
  );
}

function Quality({ q, period }: { q: NonNullable<Dash["quality"]>; period: Period }) {
  return (
    <Card title={`Quality ${PERIOD_LABEL[period].toLowerCase()}`}>
      <div className="space-y-4">
        {q.lots.map((l) => {
          const done = l.passed + l.failed;
          const rate = done ? (l.passed / done) * 100 : null;
          const path = `/qc/${l.type.toLowerCase()}-check-in-out`;
          return (
            <div key={l.type}>
              <div className="mb-1.5 flex items-baseline justify-between text-sm">
                <Link to={path} className="font-semibold hover:text-primary">
                  {l.type}
                </Link>
                <span className="text-xs text-muted">{rate === null ? "No lots checked out" : `${rate.toFixed(0)}% passed first time (${l.passed} / ${done})`}</span>
              </div>
              {rate !== null && (
                <div className="mb-2 flex h-4 overflow-hidden rounded-md edge" role="img" aria-label={`${l.type}: ${l.passed} passed, ${l.failed} failed`}>
                  {l.passed > 0 && <div className="bg-success-fill" style={{ width: `${rate}%` }} />}
                  {l.failed > 0 && <div className="flex-1 bg-danger-fill" />}
                </div>
              )}
              <div className="grid grid-cols-4 gap-1.5 text-center text-xs">
                <Link to={`${path}?view=open`} className="rounded bg-surface-2 py-1 hover:bg-primary-soft">
                  <span className="block font-semibold tabular-nums">{l.inInspection}</span>
                  <span className="text-muted">Inspecting</span>
                </Link>
                <Link to={`${path}?view=open`} className={cn("rounded py-1", l.onHold ? "bg-warning-soft text-warning" : "bg-surface-2")}>
                  <span className="block font-semibold tabular-nums">{l.onHold}</span>
                  <span>On hold</span>
                </Link>
                <div className="rounded bg-surface-2 py-1">
                  <span className="block font-semibold tabular-nums">{l.failed}</span>
                  <span className="text-muted">Failed</span>
                </div>
                <div className="rounded bg-surface-2 py-1">
                  <span className="block font-semibold tabular-nums">{l.rejected}</span>
                  <span className="text-muted">Rejected</span>
                </div>
              </div>
              {(l.inRework > 0 || l.concession > 0) && (
                <p className="mt-1 text-xs text-muted">
                  {l.inRework > 0 && `${l.inRework} in rework`}
                  {l.inRework > 0 && l.concession > 0 && ", "}
                  {l.concession > 0 && `${l.concession} accepted on concession`}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Recent activity
// ---------------------------------------------------------------------------

const KIND: Record<string, { icon: LucideIcon; cls: string }> = {
  order: { icon: Package, cls: "text-info" },
  start: { icon: PlayCircle, cls: "text-primary" },
  end: { icon: ActivityIcon, cls: "text-primary" },
  done: { icon: CheckCircle2, cls: "text-success" },
  material: { icon: Truck, cls: "text-warning" },
  qc: { icon: ClipboardCheck, cls: "text-success" },
  fail: { icon: AlertTriangle, cls: "text-danger" },
};
function RecentActivity({ rows }: { rows: Dash["activity"] }) {
  return (
    <Card title="Recent activity">
      <ol className="grid gap-x-6 md:grid-cols-2">
        {rows.map((a, i) => {
          const K = KIND[a.kind] ?? KIND.order!;
          return (
            <li key={i} className="border-b border-line last:border-0 md:[&:nth-last-child(2)]:border-0">
              <Link to={a.path} className="group flex items-start gap-2.5 py-2">
                <K.icon className={cn("mt-0.5 size-4 shrink-0", K.cls)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    <span className="font-medium group-hover:text-primary">{a.record}</span> {a.text}
                  </span>
                  <span className="block text-xs text-muted">
                    {a.by ?? "System"}, {formatDateTime(a.at)}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Start (actions, not module navigation) and flow shortcuts
// ---------------------------------------------------------------------------

/** Create actions (guided journeys) in one menu – not a module directory. */
function StartMenu() {
  const { can } = useAuth();
  const flows = GUIDED_FLOWS.filter((f) => can(f.permission) && f.id !== "finish" && f.id !== "handheld");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  if (!flows.length) return null;
  return (
    <div ref={ref} className="relative">
      <Button variant="primary" onClick={() => setOpen((v) => !v)} aria-expanded={open} icon={<Plus className="size-4" />}>
        Create
      </Button>
      {open && (
        <ul className="absolute top-full left-0 z-30 mt-2 w-72 rounded-md edge lift bg-surface p-1 sm:right-0 sm:left-auto">
          {flows.map((f) => (
            <li key={f.id}>
              <Link to={f.path} onClick={() => setOpen(false)} className="flex items-start gap-2.5 rounded-md px-3 py-2 hover:bg-primary-soft">
                <f.icon className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{f.label}</span>
                  <span className="block text-xs text-muted">{f.steps.join(" → ")}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** User journeys as shortcuts at the bottom: each opens the flow with its steps and what to key in. */
function FlowShortcuts() {
  const [group, setGroup] = useState<(typeof FLOW_GROUPS)[number]>("Planning");
  return (
    <Card
      title="User journeys"
      actions={
        <Link to="/flows" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          All flows <ChevronRight className="size-4" />
        </Link>
      }
    >
      <div className="mb-3 flex flex-wrap gap-1" role="group" aria-label="Flow group">
        {FLOW_GROUPS.map((g) => (
          <button key={g} onClick={() => setGroup(g)} aria-pressed={group === g} className={cn("rounded-md border-(length:--edge-w) px-3 py-1.5 text-sm font-medium", group === g ? "border-edge bg-action text-on-fill" : "border-transparent hover:bg-neutral-soft")}>
            {g}
          </button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {SYSTEM_FLOWS.filter((f) => f.group === group).map((f) => (
          <FlowCard key={f.id} f={f} />
        ))}
      </div>
    </Card>
  );
}
