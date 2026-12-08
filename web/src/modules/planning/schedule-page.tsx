import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, ChevronLeft, ChevronRight, Lock, Siren, Wand2 } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { ConfirmDialog, DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { cn, formatDate, formatDateTime } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { usePlanningMutation, type Priority, type WoRow } from "./api";
import { localDay, shiftDay } from "./ops-api";
import { hours, REASON_LABEL, useCutOptions, useScheduleBoard, useScheduleRun, type BoardInterruption, type CutOption, type ScheduleOp, type ScheduleRun } from "./schedule-api";

/**
 * Planning › Machine Schedule: the applied
 * production plan as a timeline per machine, auto scheduling and urgent insert.
 * Every calculation is a draft the planner reviews before applying.
 */

/** Bar colour = how the job got its place: normal schedule, cut queue, or pushed later by a cut queue. */
const QUEUE: Record<ScheduleOp["queue"], { bar: string; swatch: string; label: string }> = {
  NORMAL: { bar: "border-primary bg-primary-soft", swatch: "border-primary bg-primary-soft", label: "Normal schedule" },
  CUT_QUEUE: { bar: "border-danger bg-danger-soft cut-queue-stripes", swatch: "border-danger bg-danger-soft cut-queue-stripes", label: "Cut queue (urgent insert)" },
  RESUME: { bar: "border-info bg-info-soft", swatch: "border-info bg-info-soft", label: "Rest of a job stopped for a cut queue" },
  PUSHED: { bar: "border-warning bg-warning-soft", swatch: "border-warning bg-warning-soft", label: "Pushed later by the cut queue" },
};
/** Priority = the thick left edge of the bar. */
const PRIO_EDGE: Record<Priority, string> = {
  URGENT: "border-l-4 border-l-danger",
  HIGH: "border-l-4 border-l-warning",
  NORMAL: "",
  LOW: "border-l-4 border-l-muted",
};
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit", hour12: false });
const lateText = (min: number | null) => (min ? `${hours(min)} late` : null);
const shiftText = (min: number | null) => (min === null ? "—" : min === 0 ? "No change" : `${min > 0 ? "+" : "−"}${hours(Math.abs(min))}`);

export function MachineSchedulePage() {
  return (
    <>
      <PageHeader
        title="Machine Schedule"
        description="The applied production plan per machine. Auto schedule plans every open step; urgent insert puts one Job Order at the front of the queue."
        crumbs={[{ label: "Planning" }, { label: "Machine Schedule" }]}
      />
      <ScheduleBoard />
    </>
  );
}

function ScheduleBoard() {
  const { can } = useAuth();
  const [from, setFrom] = useState(localDay());
  const [days, setDays] = useState(3);
  const board = useScheduleBoard(from, days);
  const [review, setReview] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"auto" | "urgent" | null>(null);
  const run = board.data?.run ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={<ChevronLeft className="size-4" />} onClick={() => setFrom(shiftDay(from, -days))} aria-label="Earlier" />
        <Input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="w-40" aria-label="From" />
        <Button size="sm" icon={<ChevronRight className="size-4" />} onClick={() => setFrom(shiftDay(from, days))} aria-label="Later" />
        <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-28" aria-label="Days shown">
          <option value="1">1 day</option>
          <option value="3">3 days</option>
          <option value="7">7 days</option>
        </Select>
        {from !== localDay() && (
          <Button size="sm" onClick={() => setFrom(localDay())}>
            Today
          </Button>
        )}
        <div className="flex-1" />
        {can("planning.schedule.urgent") && (
          <Button icon={<Siren className="size-4" />} onClick={() => setDialog("urgent")}>
            Urgent insert
          </Button>
        )}
        {can("planning.schedule.manage") && (
          <Button variant="primary" icon={<Wand2 className="size-4" />} onClick={() => setDialog("auto")}>
            Auto schedule
          </Button>
        )}
      </div>

      {board.data?.drafts.map((d) => (
        <div key={d.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-warning bg-warning-soft px-3 py-2 text-sm">
          <CalendarClock className="size-4 text-warning" />
          <span className="min-w-0 flex-1">
            Draft {d.runNo} ({d.kind === "URGENT_INSERT" ? "urgent insert" : "auto schedule"}) calculated {formatDateTime(d.createdAt)} is waiting for a decision.
          </span>
          <Button size="sm" onClick={() => setReview(d.id)}>
            Review
          </Button>
        </div>
      ))}

      {board.data?.interruptions.filter((i) => i.open).map((i) => <CutQueueBanner key={i.id} cut={i} />)}

      {board.isPending ? (
        <LoadingState />
      ) : board.error ? (
        <ErrorState error={board.error} onRetry={() => void board.refetch()} />
      ) : (
        <>
          <RunStrip run={run} />
          <Timeline board={board.data!} />
          {run && <OperationList run={run} />}
        </>
      )}

      {dialog === "auto" && <AutoDialog onClose={() => setDialog(null)} onDone={(id) => (setDialog(null), setReview(id))} />}
      {dialog === "urgent" && <UrgentDialog onClose={() => setDialog(null)} onDone={(id) => (setDialog(null), setReview(id))} />}
      {review && <ReviewDialog id={review} onClose={() => setReview(null)} />}
    </div>
  );
}

/** A running job that makes way for an urgent one: where it stands, and cancel. */
function CutQueueBanner({ cut }: { cut: BoardInterruption }) {
  const { can } = useAuth();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const cancel = usePlanningMutation(() => api.post(`/planning/schedule/interruptions/${cut.id}/cancel`));
  const after = cut.resumeMachine.id === cut.machine.id ? `on ${cut.machine.code} after ${cut.urgentWoNo}` : `on ${cut.resumeMachine.code}`;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-info bg-info-soft px-3 py-2 text-sm">
      <Siren className="size-4 text-danger" />
      <span className="min-w-0 flex-1">
        {cut.status === "REQUESTED" ? (
          <>
            <b>{cut.urgentWoNo}</b> cuts the queue on {cut.machine.code}: waiting for the operator to check out <b>{cut.woNo}</b>. It then continues {after}.
          </>
        ) : (
          <>
            <b>{cut.woNo}</b> paused – cut queue by <b>{cut.urgentWoNo}</b>. {cut.sessionGood} {cut.uom} made before the stop; the remaining {cut.remaining} {cut.uom} {cut.held ? `continue ${after}` : `can continue on ${cut.resumeMachine.code} now`}.
          </>
        )}
      </span>
      {can("planning.schedule.urgent") && (
        <Button size="sm" onClick={() => setAsking(true)}>
          Cancel cut queue
        </Button>
      )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Cancel this cut queue?"
        message={cut.status === "REQUESTED" ? `${cut.woNo} keeps running; ${cut.urgentWoNo} waits for it.` : `${cut.woNo} no longer waits for ${cut.urgentWoNo} and can continue now.`}
        confirmLabel="Cancel cut queue"
        tone="danger"
        busy={cancel.isPending}
        onConfirm={() => cancel.mutate(undefined, { onSuccess: () => toast.success("Cut queue cancelled. Calculate the schedule again to update the plan."), onError: (e) => (setAsking(false), toast.error(e)) })}
      />
    </div>
  );
}

export function RunStrip({ run }: { run: ScheduleRun | null }) {
  if (!run)
    return (
      <div className="rounded-lg border border-line bg-surface p-4 text-sm text-muted">
        No schedule applied yet. Set machine speeds (Master Data › Machine) and shifts (Master Data › Shift Calendar), then run Auto schedule.
      </div>
    );
  const s = run.summary;
  const stat = (label: string, value: ReactNode, hint?: string) => (
    <div className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
      {hint && <p className="truncate text-xs text-muted">{hint}</p>}
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {stat("Applied plan", run.runNo, `${run.kind === "URGENT_INSERT" ? "Urgent insert" : "Auto"} · ${formatDateTime(run.decidedAt)}${run.decidedByName ? ` · ${run.decidedByName}` : ""}`)}
      {stat("Steps planned", s.operationCount, `${s.jobCount} Job Orders · ${s.machinesUsed.length} machines`)}
      {stat("Late against required date", <span className={cn(s.late.length && "text-danger")}>{s.late.length}</span>, s.late.slice(0, 3).map((l) => l.woNo).join(", ") || "All on time")}
      {stat("Not planned", <span className={cn(s.unscheduled.length && "text-warning")}>{s.unscheduled.length}</span>, s.unscheduled.length ? "See the list below" : "Every open step is planned")}
    </div>
  );
}

function Timeline({ board }: { board: NonNullable<ReturnType<typeof useScheduleBoard>["data"]> }) {
  const navigate = useNavigate();
  const start = new Date(board.range.start).getTime();
  const end = new Date(board.range.end).getTime();
  const span = end - start;
  const pos = (iso: string) => ((new Date(iso).getTime() - start) / span) * 100;
  const now = Date.now();
  const step = board.range.days === 1 ? 2 : board.range.days === 3 ? 6 : 12;
  const ticks = useMemo(() => {
    const t: { at: number; label: string; day: boolean }[] = [];
    for (let x = start; x < end; x += step * 3_600_000) {
      const d = new Date(x);
      t.push({ at: ((x - start) / span) * 100, label: d.getHours() === 0 ? d.toLocaleDateString("en-MY", { weekday: "short", day: "2-digit", month: "short" }) : `${String(d.getHours()).padStart(2, "0")}:00`, day: d.getHours() === 0 });
    }
    return t;
  }, [start, end, span, step]);
  const ops = board.run?.operations ?? [];
  return (
    <Card title="Machine timeline">
      <div className="overflow-x-auto">
        <div className="min-w-[720px]">
          <div className="relative ml-40 h-6 border-b border-line text-xs text-muted">
            {ticks.map((t) => (
              <span key={t.at} className={cn("absolute top-0 -translate-x-1/2 whitespace-nowrap", t.day && "font-medium text-text")} style={{ left: `${t.at}%` }}>
                {t.label}
              </span>
            ))}
          </div>
          {board.machines.map((m) => {
            const mine = ops.filter((o) => o.machineId === m.id);
            return (
              <div key={m.id} className="flex border-b border-line last:border-b-0">
                <div className="w-40 shrink-0 py-2 pr-2">
                  <p className="text-sm font-medium">{m.code}</p>
                  <p className="truncate text-xs text-muted">{m.name}</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <StatusBadge kind="machine" value={m.status} />
                    {!m.rateCount && <Badge tone="warning">No speeds</Badge>}
                  </div>
                </div>
                <div className="relative min-h-16 flex-1">
                  {ticks.map((t) => (
                    <span key={t.at} className={cn("absolute inset-y-0 border-l", t.day ? "border-line" : "border-line/40")} style={{ left: `${t.at}%` }} aria-hidden />
                  ))}
                  {now > start && now < end && <span className="absolute inset-y-0 z-10 border-l-2 border-danger" style={{ left: `${((now - start) / span) * 100}%` }} title="Now" aria-hidden />}
                  {board.interruptions
                    .filter((i) => i.machine.id === m.id)
                    .map((i) => {
                      const left = Math.max(0, pos(i.segmentStart));
                      const right = Math.min(100, pos(i.segmentEnd));
                      if (right <= 0 || left >= 100) return null;
                      return (
                        <button
                          key={i.id}
                          type="button"
                          onClick={() => navigate(`/planning/job-order/${i.workOrderId}`)}
                          className="absolute top-2 bottom-2 min-w-1 overflow-hidden rounded border border-success bg-success-soft px-1 text-left text-xs leading-tight focus-visible:outline-2"
                          style={{ left: `${left}%`, width: `${Math.max(0.4, right - left)}%` }}
                          title={`${i.woNo} · ${i.process}\n${i.status === "REQUESTED" ? "Running, to be stopped" : "Made before the stop"} for ${i.urgentWoNo}: ${i.sessionGood} ${i.uom}\n${formatDateTime(i.segmentStart)} → ${i.status === "REQUESTED" ? "now" : formatDateTime(i.segmentEnd)}`}
                        >
                          <span className="block truncate font-medium">{i.woNo}</span>
                          <span className="block truncate text-muted">
                            {i.sessionGood} {i.uom} done
                          </span>
                        </button>
                      );
                    })}
                  {mine.map((o) => {
                    const left = Math.max(0, pos(o.plannedStart));
                    const right = Math.min(100, pos(o.plannedEnd));
                    if (right <= 0 || left >= 100) return null;
                    const late = o.requiredDate && new Date(o.plannedEnd) > new Date(`${o.requiredDate}T23:59:59`);
                    return (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => navigate(`/planning/job-order/${o.workOrderId}`)}
                        className={cn("absolute top-2 bottom-2 min-w-1 overflow-hidden rounded border px-1 text-left text-xs leading-tight focus-visible:outline-2", QUEUE[o.queue].bar, PRIO_EDGE[o.priority], o.frozen && "border-dashed", late && "ring-2 ring-danger")}
                        style={{ left: `${left}%`, width: `${Math.max(0.4, right - left)}%` }}
                        title={`#${o.seq} ${o.woNo} · ${o.process}\n${QUEUE[o.queue].label}${o.cutQueue ? ` (${o.cutQueue.runNo}${o.cutQueue.reason ? `: ${o.cutQueue.reason}` : ""})` : ""} · ${o.priority.toLowerCase()} priority\n${formatDateTime(o.plannedStart)} → ${formatDateTime(o.plannedEnd)}\n${o.qty} ${o.uom} · setup ${o.setupMinutes} min + run ${hours(o.runMinutes)}${o.requiredDate ? `\nRequired ${formatDate(o.requiredDate)}` : ""}${o.frozen ? "\nKept (running / frozen)" : ""}`}
                      >
                        <span className="flex items-center gap-1 truncate font-medium">
                          {o.queue === "CUT_QUEUE" && <Siren className="size-3 shrink-0 text-danger" aria-label="Cut queue" />}
                          {o.woNo}
                        </span>
                        <span className="block truncate text-muted">{o.process}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {!board.machines.length && <p className="py-8 text-center text-sm text-muted">No active machines.</p>}
        </div>
      </div>
      <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        {(Object.keys(QUEUE) as ScheduleOp["queue"][]).map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <span className={cn("inline-block h-3 w-6 rounded-sm border", QUEUE[k].swatch)} aria-hidden />
            {QUEUE[k].label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-6 rounded-sm border border-success bg-success-soft" aria-hidden />
          Made before the stop
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-6 rounded-sm border border-line border-l-4 border-l-danger bg-surface" aria-hidden />
          Thick left edge = urgent / high priority
        </span>
        <span>Dashed = kept (running or frozen)</span>
        <span>Red ring = finishes after the required date</span>
        <span>Red line = now</span>
      </p>
    </Card>
  );
}

function OperationList({ run }: { run: ScheduleRun }) {
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = [...run.operations].sort((a, b) => a.plannedStart.localeCompare(b.plannedStart));
    return s ? list.filter((o) => [o.woNo, o.pjoNo, o.fatherCode, o.process, o.customerRef].some((v) => v?.toLowerCase().includes(s))) : list;
  }, [run.operations, q]);
  return (
    <>
      <DataTable
        columns={opColumns(true)}
        rows={rows}
        rowKey={(o) => o.id}
        toolbar={<SearchInput value={q} onChange={setQ} placeholder="Search Job Order, process, Father Code" />}
        empty={<p className="px-4 py-8 text-center text-sm text-muted">Nothing planned in these days.</p>}
      />
      {run.summary.unscheduled.length > 0 && <UnscheduledList run={run} />}
    </>
  );
}

function opColumns(link: boolean): Column<ScheduleOp>[] {
  return [
    { key: "start", header: "Start", cell: (o) => <span className="whitespace-nowrap tabular-nums">{formatDateTime(o.plannedStart)}</span> },
    { key: "end", header: "End", hideOnMobile: true, cell: (o) => <span className="whitespace-nowrap tabular-nums">{time(o.plannedEnd)}{new Date(o.plannedEnd).toDateString() !== new Date(o.plannedStart).toDateString() ? ` (${formatDate(o.plannedEnd)})` : ""}</span> },
    { key: "seq", header: "#", className: "w-10 tabular-nums", cell: (o) => o.seq },
    { key: "job", header: "Job Order", cell: (o) => (link ? <Link to={`/planning/job-order/${o.workOrderId}`} className="font-medium text-primary hover:underline">{o.woNo}</Link> : <span className="font-medium">{o.woNo}</span>) },
    { key: "step", header: "Step", cell: (o) => `${o.stepSeq}. ${o.process}` },
    { key: "qty", header: "Qty", className: "text-right", hideOnMobile: true, cell: (o) => <span className="whitespace-nowrap tabular-nums">{o.qty} {o.uom}</span> },
    { key: "time", header: "Time", hideOnMobile: true, cell: (o) => <span className="whitespace-nowrap">{hours(o.setupMinutes + o.runMinutes)}</span> },
    { key: "prio", header: "Priority", cell: (o) => <StatusBadge kind="priority" value={o.priority} /> },
    {
      key: "queue",
      header: "Queue",
      hideOnMobile: true,
      cell: (o) =>
        o.queue === "CUT_QUEUE" ? (
          <span title={o.cutQueue?.reason ?? undefined}>
            <Badge tone="danger">Cut queue{o.cutQueue ? ` · ${o.cutQueue.runNo}` : ""}</Badge>
          </span>
        ) : o.queue === "RESUME" ? (
          <Badge tone="info">Continues after the stop</Badge>
        ) : o.queue === "PUSHED" ? (
          <Badge tone="warning">Pushed later</Badge>
        ) : (
          <Badge tone="primary">Normal</Badge>
        ),
    },
    { key: "req", header: "Required", hideOnMobile: true, cell: (o) => formatDate(o.requiredDate) },
    { key: "kept", header: "", cell: (o) => (o.frozen ? <span title="Kept: running or inside the frozen window"><Lock className="size-4 text-muted" /></span> : null) },
  ];
}

export function UnscheduledList({ run }: { run: ScheduleRun }) {
  return (
    <Card title={`Not planned (${run.summary.unscheduled.length})`}>
      <ul className="divide-y divide-line text-sm">
        {run.summary.unscheduled.map((u) => (
          <li key={u.woProcessId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <Link to={`/planning/job-order/${u.workOrderId}`} className="font-medium text-primary hover:underline">
              {u.woNo}
            </Link>
            <span>{u.process}</span>
            <Badge tone="warning">{REASON_LABEL[u.reason]}</Badge>
            <span className="min-w-0 flex-1 text-muted">{u.detail}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ----- Dialogs -----------------------------------------------------------------

function HorizonFields({ form, set, field }: { form: { horizonDays: string; frozenHours: string }; set: (k: "horizonDays" | "frozenHours", v: string) => void; field: (p: string) => string | undefined }) {
  return (
    <>
      <Field label="Plan ahead (days)" error={field("horizonDays")} hint="1–60 days of working time">
        {(p) => <Input {...p} inputMode="numeric" value={form.horizonDays} onChange={(e) => set("horizonDays", e.target.value)} />}
      </Field>
      <Field label="Frozen window (hours)" error={field("frozenHours")} hint="Steps of the applied plan starting within this time keep their machine and order. Running steps are not moved, unless you choose so in a cut queue.">
        {(p) => <Input {...p} inputMode="decimal" value={form.frozenHours} onChange={(e) => set("frozenHours", e.target.value)} />}
      </Field>
    </>
  );
}

export function AutoDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [form, setForm] = useState({ horizonDays: "14", frozenHours: "0" });
  const { field, handle } = useFormError();
  const run = usePlanningMutation(() => api.post<ScheduleRun>("/planning/schedule/runs", { horizonDays: Number(form.horizonDays), frozenHours: Number(form.frozenHours) }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate(undefined, { onSuccess: (r) => onDone(r.id), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Auto schedule"
      description="Plans every open step of released Job Orders on the machines that can do it: urgent and high priority first, then the earliest required date. You review the result before it is applied."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="auto-form" loading={run.isPending} icon={<Wand2 className="size-4" />}>
            Calculate
          </Button>
        </>
      }
    >
      <form id="auto-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <HorizonFields form={form} set={(k, v) => setForm((f) => ({ ...f, [k]: v }))} field={field} />
      </form>
    </Dialog>
  );
}

const cutKey = (o: CutOption) => `${o.action}:${o.machine.id}:${o.stopped.resumeMachine.id}`;

function CutCard({ id, choice, setChoice, title, children }: { id: string; choice: string; setChoice: (id: string) => void; title: string; children: ReactNode }) {
  return (
    <label className={cn("flex cursor-pointer gap-3 rounded-lg border p-3", choice === id ? "border-primary bg-primary-soft" : "border-line")}>
      <input type="radio" name="cut" className="mt-1" checked={choice === id} onChange={() => setChoice(id)} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <ul className="mt-1 space-y-0.5 text-sm">{children}</ul>
      </span>
    </label>
  );
}

const UrgentTimes = ({ o }: { o: { machine: { code: string } | null; stepStart: string | null; stepEnd: string | null; jobEnd: string | null; late: boolean; occupiedBy: string | null } }) =>
  o.machine ? (
    <li>
      Urgent job starts <b>{formatDateTime(o.stepStart)}</b> on {o.machine.code}, {o.jobEnd ? "Job Order finishes" : "this step ends"} <b>{formatDateTime(o.jobEnd ?? o.stepEnd)}</b>
      {o.late && <span className="text-danger"> (late)</span>}
      {o.occupiedBy && (
        <span className="block text-warning">
          {o.machine.code} is running {o.occupiedBy}, whose end can't be calculated. The real start is after it.
        </span>
      )}
    </li>
  ) : (
    <li className="text-warning">The next step can't be planned; the preview shows why.</li>
  );
const BecomesLate = ({ list }: { list: string[] }) => <li className={cn(list.length > 0 && "text-danger")}>{list.length ? `Becomes late: ${list.join(", ")}` : "No other Job Order becomes late"}</li>;

export function UrgentDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const [form, setForm] = useState({ workOrderId: "", reason: "", horizonDays: "14", frozenHours: "0" });
  const wos = useQuery({
    queryKey: ["planning", "wos", "urgent-pick", search],
    queryFn: () => api.list<WoRow>(`/planning/work-orders${qs({ status: "RELEASED,IN_PROGRESS,PARTIALLY_COMPLETED", q: search, pageSize: 50 })}`),
  });
  const [choice, setChoice] = useState("WAIT");
  const { field, handle } = useFormError();
  const base = { workOrderId: form.workOrderId, horizonDays: Number(form.horizonDays), frozenHours: Number(form.frozenHours) };
  const cuts = useCutOptions(base);
  const picked = cuts.data?.options.find((o) => cutKey(o) === choice);
  const run = usePlanningMutation(() =>
    api.post<ScheduleRun>("/planning/schedule/urgent", {
      ...base,
      reason: form.reason,
      cut: picked ? { action: picked.action, machineId: picked.machine.id, resumeMachineId: picked.stopped.resumeMachine.id } : null,
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate(undefined, { onSuccess: (r) => onDone(r.id), onError: (err) => (handle(err), void cuts.refetch()) });
  };
  const cutCard = (o: CutOption) => (
    <CutCard
      key={cutKey(o)}
      id={cutKey(o)}
      choice={choice}
      setChoice={setChoice}
      title={o.action === "PAUSE" ? `Pause ${o.stopped.woNo} on ${o.machine.code}, continue it right after` : `Move the rest of ${o.stopped.woNo} from ${o.machine.code} to ${o.stopped.resumeMachine.code}`}
    >
      <UrgentTimes o={o} />
      <li>
        {o.stopped.woNo}: {o.stopped.remaining} {o.stopped.uom} left, continues {formatDateTime(o.stopped.resumeStart)}, {o.stopped.process} ends <b>{formatDateTime(o.stopped.stepEnd)}</b>
        {o.stopped.stepEndIfWaiting ? ` (${formatDateTime(o.stopped.stepEndIfWaiting)} if not stopped)` : ""}
      </li>
      <li>Extra setup: {o.stopped.extraSetupMinutes} min</li>
      <BecomesLate list={o.becomesLate} />
      {o.action === "MOVE" && (
        <li className="text-warning">
          Check that {o.stopped.resumeMachine.code} suits this job (colours, web width, plate and die). The system only checks the process.
          {o.needsApproval ? " A supervisor approves the machine change after Check Out." : ""}
        </li>
      )}
    </CutCard>
  );
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title="Urgent insert"
      description="Puts one Job Order at the front of the queue and replans everything after it. You see which Job Orders move and which become late before applying; applying also sets the Job Order to Urgent."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="urgent-form" loading={run.isPending} disabled={!!form.workOrderId && cuts.isFetching} icon={<Siren className="size-4" />}>
            Preview impact
          </Button>
        </>
      }
    >
      <form id="urgent-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <div className="sm:col-span-2">
          <SearchInput value={search} onChange={setSearch} placeholder="Search Job Order, order, Father Code" />
        </div>
        <Field label="Job Order" required className="sm:col-span-2" error={field("workOrderId")}>
          {(p) => (
            <Select {...p} value={form.workOrderId} onChange={(e) => (setChoice("WAIT"), setForm((f) => ({ ...f, workOrderId: e.target.value })))}>
              <option value="">Choose…</option>
              {wos.data?.data.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.woNo} · {w.pjoNo} · {w.fatherCode} ({w.status.toLowerCase().replace(/_/g, " ")})
                </option>
              ))}
            </Select>
          )}
        </Field>
        {form.workOrderId && (
          <fieldset className="min-w-0 sm:col-span-2">
            <legend className="mb-1 text-sm font-medium">What happens to the job running now?</legend>
            {cuts.isPending ? (
              <LoadingState />
            ) : cuts.error ? (
              <p className="text-sm text-danger">{cuts.error.message}</p>
            ) : (
              <div className="space-y-2">
                <CutCard id="WAIT" choice={choice} setChoice={setChoice} title={cuts.data.wait.occupiedBy || cuts.data.options.some((o) => o.startsEarlier) ? "Wait – let the running job finish first" : "No job needs to be stopped"}>
                  <UrgentTimes o={cuts.data.wait} />
                  <BecomesLate list={cuts.data.wait.becomesLate} />
                </CutCard>
                {cuts.data.options.filter((o) => o.startsEarlier).map(cutCard)}
                {cuts.data.options.some((o) => !o.startsEarlier) && (
                  <details>
                    <summary className="cursor-pointer text-sm text-primary">Must it run on a machine that is busy now?</summary>
                    <div className="mt-2 space-y-2">{cuts.data.options.filter((o) => !o.startsEarlier).map(cutCard)}</div>
                  </details>
                )}
                {cuts.data.options.length > 0 && <p className="text-xs text-muted">The system doesn't stop a machine. The operator gets the instruction on the handheld, keys in the real output and checks out.</p>}
              </div>
            )}
          </fieldset>
        )}
        <Field label="Reason" required className="sm:col-span-2" error={field("reason")}>
          {(p) => <Textarea {...p} value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} placeholder="e.g. Customer line stopped, needs labels by tomorrow 08:00" />}
        </Field>
        <HorizonFields form={form} set={(k, v) => setForm((f) => ({ ...f, [k]: v }))} field={field} />
      </form>
    </Dialog>
  );
}

export function ReviewDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const run = useScheduleRun(id);
  const apply = usePlanningMutation(() => api.post(`/planning/schedule/runs/${id}/apply`));
  const discard = usePlanningMutation(() => api.post(`/planning/schedule/runs/${id}/discard`));
  const r = run.data;
  const mayDecide = r && (r.kind === "URGENT_INSERT" ? can("planning.schedule.urgent") : can("planning.schedule.manage"));
  const s = r?.summary;
  return (
    <Dialog
      open
      size="xl"
      onClose={onClose}
      title={r ? `${r.kind === "URGENT_INSERT" ? "Urgent insert" : "Auto schedule"} ${r.runNo}` : "Schedule"}
      description={r ? `Calculated ${formatDateTime(r.createdAt)}${r.createdByName ? ` by ${r.createdByName}` : ""} · plans to ${formatDateTime(r.horizonEnd)} · frozen until ${time(r.frozenUntil)}${r.reason ? ` · Reason: ${r.reason}` : ""}` : undefined}
      footer={
        r?.status === "DRAFT" && mayDecide ? (
          <>
            <Button onClick={() => discard.mutate(undefined, { onSuccess: () => (toast.success(`${r.runNo} discarded.`), onClose()), onError: toast.error })} loading={discard.isPending}>
              Discard
            </Button>
            <Button variant="primary" onClick={() => apply.mutate(undefined, { onSuccess: () => (toast.success(`${r.runNo} applied. Handhelds follow the new order.`), onClose()), onError: toast.error })} loading={apply.isPending}>
              Apply schedule
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      {run.isPending ? (
        <LoadingState />
      ) : run.error ? (
        <ErrorState error={run.error} onRetry={() => void run.refetch()} />
      ) : (
        <div className="space-y-4">
          {r!.status !== "DRAFT" && <Badge tone="neutral">This run is {r!.status.toLowerCase()}</Badge>}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                ["Steps planned", s!.operationCount],
                ["Kept (running / frozen)", s!.frozenCount],
                ["Late", s!.late.length],
                ["Not planned", s!.unscheduled.length],
              ] as const
            ).map(([label, n]) => (
              <div key={label} className="rounded-lg border border-line p-3">
                <p className="text-xs text-muted">{label}</p>
                <p className="text-lg font-semibold tabular-nums">{n}</p>
              </div>
            ))}
          </div>
          {s!.impact && (
            <section>
              <h3 className="mb-2 text-sm font-semibold">Impact on other Job Orders</h3>
              <DataTable
                columns={[
                  { key: "wo", header: "Job Order", cell: (x) => <span className={cn("font-medium", x.workOrderId === r!.urgentWorkOrderId && "text-danger")}>{x.woNo}{x.workOrderId === r!.urgentWorkOrderId ? " (urgent)" : ""}</span> },
                  { key: "req", header: "Required", cell: (x) => formatDate(x.requiredDate) },
                  { key: "before", header: "Finish before", cell: (x) => formatDateTime(x.before) },
                  { key: "after", header: "Finish after", cell: (x) => formatDateTime(x.after) },
                  { key: "shift", header: "Change", cell: (x) => <span className={cn("tabular-nums", (x.shiftMinutes ?? 0) > 0 && "text-warning", (x.shiftMinutes ?? 0) < 0 && "text-success")}>{shiftText(x.shiftMinutes)}</span> },
                  { key: "late", header: "", cell: (x) => (x.becomesLate ? <Badge tone="danger">Becomes late</Badge> : lateText(x.lateAfter) ? <Badge tone="warning">{lateText(x.lateAfter)}</Badge> : null) },
                ]}
                rows={s!.impact}
                rowKey={(x) => x.workOrderId}
                empty={<p className="px-4 py-6 text-center text-sm text-muted">No other Job Order moves.</p>}
              />
            </section>
          )}
          {s!.late.length > 0 && (
            <p className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
              <span>Finish after the required date: {s!.late.map((l) => `${l.woNo} (${lateText(l.lateMinutes)})`).join(", ")}</span>
            </p>
          )}
          <DataTable columns={opColumns(false)} rows={[...r!.operations].sort((a, b) => a.plannedStart.localeCompare(b.plannedStart))} rowKey={(o) => o.id} empty={<p className="px-4 py-6 text-center text-sm text-muted">Nothing could be planned.</p>} />
          {s!.unscheduled.length > 0 && <UnscheduledList run={r!} />}
        </div>
      )}
    </Dialog>
  );
}

/** Change the priority of an open Job Order (decides its place in auto scheduling). */
export function PriorityDialog({ wo, onClose }: { wo: { id: string; woNo: string; priority: Priority }; onClose: () => void }) {
  const toast = useToast();
  const [priority, setPriority] = useState<Priority>(wo.priority);
  const [reason, setReason] = useState("");
  const { field, handle } = useFormError();
  const save = usePlanningMutation(() => api.put(`/planning/work-orders/${wo.id}/priority`, { priority, reason }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success(`${wo.woNo} priority saved. Run Auto schedule to replan.`), onClose()), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Priority – ${wo.woNo}`}
      description="Auto scheduling plans higher priorities first. To move one Job Order to the front right away, use Urgent insert on the machine schedule."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="prio-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="prio-form" onSubmit={submit} className="grid gap-4" noValidate>
        <Field label="Priority" error={field("priority")}>
          {(p) => (
            <Select {...p} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              <option value="LOW">Low</option>
              <option value="NORMAL">Normal</option>
              <option value="HIGH">High</option>
              <option value="URGENT">Urgent</option>
            </Select>
          )}
        </Field>
        <Field label="Reason" required error={field("reason")}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </form>
    </Dialog>
  );
}
