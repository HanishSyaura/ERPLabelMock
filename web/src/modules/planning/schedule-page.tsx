import { withParams } from "@/components/forms";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, ChevronRight, Lock, Siren, Wand2 } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { DataTable, ErrorState, LoadingState, Paged, PageHeader, SearchInput, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { cn, formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { usePlanningMutation, type Priority, type WoRow } from "./api";
import { DeliveryCheck, useDelivery } from "./delivery-check";
import { localDay, shiftDay } from "./ops-api";
import { MachineJobsDialog } from "./machine-jobs-dialog";
import { hours, REASON_LABEL, useCutOptions, useScheduleBoard, useScheduleRun, type CutOption, type ScheduleOp, type ScheduleRun } from "./schedule-api";
import { moved, ms, Timeline, when } from "./schedule-timeline";
import { WipDialog } from "./wip-dialog";

/**
 * Planning › Machine Schedule: the applied
 * production plan as a timeline per machine, auto scheduling and urgent insert.
 * Every calculation is a draft the planner reviews before applying.
 */

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit", hour12: false });
const lateText = (min: number | null) => (min ? `${hours(min)} late` : null);
const shiftText = (min: number | null) => (min === null ? "—" : min === 0 ? "No change" : `${min > 0 ? "+" : "−"}${hours(Math.abs(min))}`);

export function MachineSchedulePage() {
  return (
    <>
      <PageHeader
        title="Machine Schedule"
        description="What each machine made, runs now and runs next. Click a machine to see all its jobs, or a bar to see the progress of its Job Order."
        crumbs={[{ label: "Planning" }, { label: "Machine Schedule" }]}
      />
      <ScheduleBoard />
    </>
  );
}

function ScheduleBoard() {
  const { can } = useAuth();
  // Nothing picked = the working day of now (at 02:00 that is still yesterday's night shift).
  const [picked, setFrom] = useState<string | undefined>();
  const [days, setDays] = useState(1);
  const board = useScheduleBoard(picked, days);
  const from = picked ?? board.data?.range.from ?? localDay();
  const [review, setReview] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"auto" | "urgent" | null>(null);
  const [wip, setWip] = useState<string | null>(null);
  const [machineId, setMachineId] = useState<string | null>(null);
  const machine = board.data?.machines.find((m) => m.id === machineId);
  const run = board.data?.run ?? null;
  // Notifications open Auto schedule, a draft or a Job Order here.
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    // Only the values this page acts on once; a journey's own values stay.
    if (!["open", "review", "wo"].some((k) => params.has(k))) return;
    if (params.get("open") === "auto" && can("planning.schedule.manage")) setDialog("auto");
    if (params.get("review")) setReview(params.get("review"));
    if (params.get("wo")) setWip(params.get("wo"));
    setParams(withParams({ open: null, review: null, wo: null }), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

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
        {picked && (
          <Button size="sm" onClick={() => setFrom(undefined)}>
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

      {board.isPending ? (
        <LoadingState />
      ) : board.error ? (
        <ErrorState error={board.error} onRetry={() => void board.refetch()} />
      ) : (
        <>
          <RunStrip run={run} />
          <DeliveryCheck onOpen={setWip} />
          <Timeline board={board.data!} onOpen={setWip} onMachine={setMachineId} />
          {run && <OperationList run={run} onOpen={setWip} />}
        </>
      )}

      {dialog === "auto" && <AutoDialog onClose={() => setDialog(null)} onDone={(id) => (setDialog(null), setReview(id))} />}
      {dialog === "urgent" && <UrgentDialog onClose={() => setDialog(null)} onDone={(id) => (setDialog(null), setReview(id))} />}
      {machine && <MachineJobsDialog machine={machine} onOpen={setWip} onClose={() => setMachineId(null)} />}
      {wip && <WipDialog workOrderId={wip} runId={run?.id ?? null} interruptions={board.data?.interruptions ?? []} onOpen={setWip} onClose={() => setWip(null)} />}
      {review && <ReviewDialog id={review} onClose={() => setReview(null)} />}
    </div>
  );
}

export function RunStrip({ run }: { run: ScheduleRun | null }) {
  if (!run)
    return (
      <div className="rounded-md edge bg-surface p-4 text-sm text-muted">
        No schedule applied yet. Set machine speeds (Master Data › Machine) and shifts (Master Data › Shift Calendar), then run Auto schedule.
      </div>
    );
  const s = run.summary;
  const stat = (label: string, value: ReactNode, hint?: string) => (
    <div className="min-w-0 rounded-md edge bg-surface p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
      {hint && <p className="truncate text-xs text-muted">{hint}</p>}
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {stat("Applied plan", run.runNo, `${run.kind === "URGENT_INSERT" ? "Urgent insert" : "Auto"} · ${formatDateTime(run.decidedAt)}${run.decidedByName ? ` · ${run.decidedByName}` : ""}`)}
      {stat("Steps planned", s.operationCount, `${s.jobCount} Job Orders · ${s.machinesUsed.length} machines`)}
      {stat("Late when it was calculated", <span className={cn(s.late.length && "text-danger")}>{s.late.length}</span>, s.late.slice(0, 3).map((l) => l.woNo).join(", ") || "All on time")}
      {stat("Not planned", <span className={cn(s.unscheduled.length && "text-warning")}>{s.unscheduled.length}</span>, s.unscheduled.length ? "See the list below" : "Every open step is planned")}
    </div>
  );
}

function OperationList({ run, onOpen }: { run: ScheduleRun; onOpen: (workOrderId: string) => void }) {
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = [...run.operations].sort((a, b) => a.plannedStart.localeCompare(b.plannedStart));
    return s ? list.filter((o) => [o.woNo, o.pjoNo, o.fatherCode, o.process, o.customerRef].some((v) => v?.toLowerCase().includes(s))) : list;
  }, [run.operations, q]);
  return (
    <>
      <DataTable
        columns={opColumns(onOpen)}
        rows={rows}
        rowKey={(o) => o.id}
        toolbar={<SearchInput value={q} onChange={setQ} placeholder="Search Job Order, process, Part Code" />}
        empty={<p className="px-4 py-8 text-center text-sm text-muted">Nothing planned in these days.</p>}
      />
      {run.summary.unscheduled.length > 0 && <UnscheduledList run={run} />}
    </>
  );
}

function opColumns(onOpen?: (workOrderId: string) => void): Column<ScheduleOp>[] {
  return [
    { key: "start", header: "Start", cell: (o) => (
        <span className="whitespace-nowrap tabular-nums">
          {formatDateTime(o.plannedStart)}
          {moved(o) && <span className="block text-xs text-muted">now expected {when(ms(o.expected!.start))}</span>}
          {o.waiting && <span className="block text-xs text-danger">can't run now</span>}
        </span>
      ) },
    { key: "end", header: "End", hideOnMobile: true, cell: (o) => <span className="whitespace-nowrap tabular-nums">{time(o.plannedEnd)}{new Date(o.plannedEnd).toDateString() !== new Date(o.plannedStart).toDateString() ? ` (${formatDate(o.plannedEnd)})` : ""}</span> },
    { key: "seq", header: "#", className: "w-10 tabular-nums", cell: (o) => o.seq },
    { key: "job", header: "Job Order", cell: (o) => (onOpen ? <button type="button" onClick={() => onOpen(o.workOrderId)} className="font-medium whitespace-nowrap text-primary hover:underline">{o.woNo}</button> : <span className="font-medium whitespace-nowrap">{o.woNo}</span>) },
    { key: "step", header: "Step", cell: (o) => `${o.stepSeq}. ${o.process}` },
    { key: "machine", header: "Machine", cell: (o) => <span className="whitespace-nowrap">{o.machineCode}</span> },
    { key: "qty", header: "Qty", className: "text-right", hideOnMobile: true, cell: (o) => <span className="whitespace-nowrap tabular-nums">{formatQty(o.qty)} {o.uom}</span> },
    { key: "time", header: "Time", hideOnMobile: true, cell: (o) => <span className="whitespace-nowrap">{hours(o.setupMinutes + o.runMinutes)}</span> },
    { key: "prio", header: "Priority", cell: (o) => <StatusBadge kind="priority" value={o.priority} /> },
    {
      key: "queue",
      header: "Queue",
      hideOnMobile: true,
      cell: (o) =>
        o.queue === "CUT_QUEUE" ? (
          <span title={o.cutQueue?.reason ?? undefined}>
            <Badge tone="danger">Cut queue</Badge>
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
      <Paged rows={run.summary.unscheduled}>{(shown) => (
      <ul className="divide-y divide-line text-sm">
        {shown.map((u) => (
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
      )}</Paged>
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
  // Not changed here: the same as in the applied plan.
  const [finish, setFinish] = useState<string | null>(null);
  const applied = useDelivery().data?.finishHours;
  const { field, handle } = useFormError();
  const run = usePlanningMutation(() => api.post<ScheduleRun>("/planning/schedule/runs", { horizonDays: Number(form.horizonDays), frozenHours: Number(form.frozenHours), finishHours: finish?.trim() ? Number(finish) : undefined }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate(undefined, { onSuccess: (r) => onDone(r.id), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Auto schedule"
      description="Gives every open step of released Job Orders a machine from the category on its Master Card, the one that finishes earliest. Urgent and high priority first, then the earliest required date. You review the result before it is applied."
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
        <Field label="QC and packing (working hours)" error={field("finishHours")} hint="Time after the last process before a Job Order is ready. Used to decide what is late." className="sm:col-span-2">
          {(p) => <Input {...p} inputMode="decimal" value={finish ?? (applied === undefined ? "" : String(applied))} onChange={(e) => setFinish(e.target.value)} />}
        </Field>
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
        {o.stopped.woNo}: {formatQty(o.stopped.remaining)} {o.stopped.uom} left, continues {formatDateTime(o.stopped.resumeStart)}, {o.stopped.process} ends <b>{formatDateTime(o.stopped.stepEnd)}</b>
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
          <SearchInput value={search} onChange={setSearch} placeholder="Search Job Order, order, Part Code" />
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
          <DataTable columns={opColumns()} rows={[...r!.operations].sort((a, b) => a.plannedStart.localeCompare(b.plannedStart))} rowKey={(o) => o.id} empty={<p className="px-4 py-6 text-center text-sm text-muted">Nothing could be planned.</p>} />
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
