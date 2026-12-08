import { CalendarOff, CalendarPlus, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { DataTable, ErrorState, LoadingState, PageHeader, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Checkbox, Dialog, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { useUoms } from "@/modules/bom/api";
import { usePlanningMutation, type Machine } from "./api";
import { localDay, shiftDay } from "./ops-api";
import { hours, useCapacity, useCalendarDays, useMachineRates, useShifts, WEEKDAYS, type CapacityDay, type RatePer, type Shift, type ShiftBreak } from "./schedule-api";

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit", hour12: false });
/**
 * A day's windows grouped per shift: the shift's first start and last end,
 * and the gaps between its windows (the breaks the machines stop for).
 */
function shiftsOfDay(windows: CapacityDay["windows"]) {
  const out: { code: string; start: string; end: string; gaps: string[] }[] = [];
  for (const w of windows) {
    const last = out[out.length - 1];
    if (last && last.code === w.shiftCode) {
      last.gaps.push(`${timeOf(last.end)}–${timeOf(w.start)}`);
      last.end = w.end;
    } else out.push({ code: w.shiftCode, start: w.start, end: w.end, gaps: [] });
  }
  return out;
}
const weekdayLabel = (days: number[]) => (days.length === 7 ? "Every day" : days.map((d) => WEEKDAYS.find((w) => w.n === d)?.short).join(", "));

// ---------------------------------------------------------------------------
// Machine speeds (opened from Master Data › Machine)
// ---------------------------------------------------------------------------

interface RateRow {
  processId: string;
  name: string;
  on: boolean;
  rate: string;
  rateUom: string;
  ratePer: RatePer;
  setupMinutes: string;
  efficiencyPct: string;
}

export function MachineRatesDialog({ machine, onClose }: { machine: Machine; onClose: () => void }) {
  const { can } = useAuth();
  const manage = can("planning.master.manage");
  const toast = useToast();
  const data = useMachineRates(machine.id);
  const uoms = useUoms();
  const [rows, setRows] = useState<RateRow[] | null>(null);
  const { field, handle } = useFormError();
  const list: RateRow[] =
    rows ??
    data.data?.processes.map((p) => ({
      processId: p.process.id,
      name: `${p.process.name} (${p.process.code})`,
      on: !!p.rate,
      rate: p.rate?.rate ?? "",
      rateUom: p.rate?.rateUom ?? "PCS",
      ratePer: p.rate?.ratePer ?? "MINUTE",
      setupMinutes: String(p.rate?.setupMinutes ?? 0),
      efficiencyPct: String(p.rate?.efficiencyPct ?? 100),
    })) ??
    [];
  const set = (i: number, patch: Partial<RateRow>) => setRows(list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = usePlanningMutation(() =>
    api.put(`/planning/machines/${machine.id}/rates`, {
      rates: list
        .filter((r) => r.on)
        .map((r) => ({ processId: r.processId, rate: r.rate, rateUom: r.rateUom, ratePer: r.ratePer, setupMinutes: Number(r.setupMinutes) || 0, efficiencyPct: Number(r.efficiencyPct) || 0 })),
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success("Machine speeds saved."), onClose()), onError: handle });
  };
  return (
    <Dialog
      open
      size="xl"
      onClose={onClose}
      title={`Speeds & setup – ${machine.code}`}
      description="Used by auto scheduling: run time = setup + quantity ÷ (speed × efficiency), in working time only. A Job Order in pieces needs a speed in pieces, or in metres when its Master Card has the die feed length and UPS."
      footer={
        manage ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" form="rates-form" loading={save.isPending}>
              Save
            </Button>
          </>
        ) : undefined
      }
    >
      {data.isPending ? (
        <LoadingState />
      ) : data.error ? (
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      ) : !list.length ? (
        <p className="text-sm text-muted">The {machine.category.name} category has no processes. Add them on the Machine Category page.</p>
      ) : (
        <form id="rates-form" onSubmit={submit} className="space-y-3" noValidate>
          {list.map((r, i) => (
            <fieldset key={r.processId} className="min-w-0 rounded-md border border-line p-3">
              <Checkbox label={r.name} disabled={!manage} checked={r.on} onChange={(e) => set(i, { on: e.target.checked })} />
              {r.on && (
                <div className="mt-3 grid gap-3 sm:grid-cols-5">
                  <Field label="Speed" required error={field(`rates.${list.filter((x) => x.on).indexOf(r)}.rate`)}>
                    {(p) => <Input {...p} inputMode="decimal" disabled={!manage} value={r.rate} onChange={(e) => set(i, { rate: e.target.value })} />}
                  </Field>
                  <Field label="Unit">
                    {(p) => (
                      <Select {...p} disabled={!manage} value={r.rateUom} onChange={(e) => set(i, { rateUom: e.target.value })}>
                        {(uoms.data ?? [{ code: r.rateUom, label: r.rateUom }]).map((u) => (
                          <option key={u.code} value={u.code} title={u.label}>
                            {u.code}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Field label="Per">
                    {(p) => (
                      <Select {...p} disabled={!manage} value={r.ratePer} onChange={(e) => set(i, { ratePer: e.target.value as RatePer })}>
                        <option value="MINUTE">Minute</option>
                        <option value="HOUR">Hour</option>
                      </Select>
                    )}
                  </Field>
                  <Field label="Setup (min)" hint="Before each job" error={field(`rates.${list.filter((x) => x.on).indexOf(r)}.setupMinutes`)}>
                    {(p) => <Input {...p} inputMode="numeric" disabled={!manage} value={r.setupMinutes} onChange={(e) => set(i, { setupMinutes: e.target.value })} />}
                  </Field>
                  <Field label="Efficiency %" hint="100 = rated speed" error={field(`rates.${list.filter((x) => x.on).indexOf(r)}.efficiencyPct`)}>
                    {(p) => <Input {...p} inputMode="numeric" disabled={!manage} value={r.efficiencyPct} onChange={(e) => set(i, { efficiencyPct: e.target.value })} />}
                  </Field>
                </div>
              )}
            </fieldset>
          ))}
        </form>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Shift Calendar (Master Data)
// ---------------------------------------------------------------------------

export function ShiftCalendarPage() {
  const { can } = useAuth();
  const manage = can("planning.master.manage");
  const shifts = useShifts();
  const toast = useToast();
  const [editing, setEditing] = useState<Shift | "new" | null>(null);
  const toggle = usePlanningMutation((s: Shift) => api.put(`/planning/shifts/${s.id}/status`, { status: s.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" }));
  const columns: Column<Shift>[] = [
    { key: "code", header: "Shift", cell: (s) => <span className="font-medium">{s.code}</span> },
    { key: "name", header: "Name", cell: (s) => s.name },
    { key: "time", header: "Time", cell: (s) => <span className="whitespace-nowrap tabular-nums">{`${s.startTime} – ${s.endTime}${s.endTime <= s.startTime ? " (+1 day)" : ""}`}</span> },
    {
      key: "break",
      header: "Breaks",
      hideOnMobile: true,
      cell: (s) =>
        s.breaks.length ? (
          <ul className="text-xs">
            {s.breaks.map((b) => (
              <li key={`${b.start}${b.name}`} className="whitespace-nowrap">
                <span className="tabular-nums">{b.start}–{b.end}</span> {b.name}
                {b.machineRuns && <span className="text-muted"> · machine runs</span>}
              </li>
            ))}
          </ul>
        ) : (
          <Badge tone="warning">No breaks set</Badge>
        ),
    },
    { key: "net", header: "Working time", cell: (s) => hours(s.netMinutes) },
    { key: "days", header: "Days", hideOnMobile: true, cell: (s) => weekdayLabel(s.weekdays) },
    { key: "status", header: "Status", cell: (s) => <StatusBadge kind="record" value={s.status} /> },
    ...(manage
      ? [
          {
            key: "act",
            header: "",
            className: "text-right",
            cell: (s: Shift) => (
              <Button size="sm" variant="ghost" onClick={(e) => (e.stopPropagation(), toggle.mutate(s, { onSuccess: () => toast.success(`${s.code} ${s.status === "ACTIVE" ? "deactivated" : "activated"}.`), onError: toast.error }))}>
                {s.status === "ACTIVE" ? "Deactivate" : "Activate"}
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title="Shift Calendar"
        description="Plant shifts and the days that differ from them (holidays, shutdowns, overtime). Auto scheduling only plans work inside this working time; every machine follows the plant shifts."
        crumbs={[{ label: "Master Data" }, { label: "Shift Calendar" }]}
        actions={manage && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>New shift</Button>}
      />
      <div className="space-y-4">
        <DataTable
          columns={columns}
          rows={shifts.data}
          rowKey={(s) => s.id}
          loading={shifts.isPending}
          error={shifts.error}
          onRetry={() => void shifts.refetch()}
          onRowClick={manage ? setEditing : undefined}
          empty={<p className="px-4 py-12 text-center text-sm text-muted">No shifts yet. Add the plant's shifts so the schedule knows the working time.</p>}
        />
        <WorkingTime shifts={shifts.data ?? []} manage={manage} />
      </div>
      {editing && <ShiftDialog shift={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ShiftDialog({ shift, onClose }: { shift: Shift | null; onClose: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ code: shift?.code ?? "", name: shift?.name ?? "", startTime: shift?.startTime ?? "08:00", endTime: shift?.endTime ?? "17:00" });
  const [days, setDays] = useState<number[]>(shift?.weekdays ?? [1, 2, 3, 4, 5]);
  const [breaks, setBreaks] = useState<ShiftBreak[]>(shift?.breaks ?? []);
  const { field, handle } = useFormError();
  const setBreak = (i: number, patch: Partial<ShiftBreak>) => setBreaks((l) => l.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const save = usePlanningMutation(() => {
    const data = { name: form.name, startTime: form.startTime, endTime: form.endTime, breaks, weekdays: days };
    return shift ? api.patch(`/planning/shifts/${shift.id}`, data) : api.post("/planning/shifts", { ...data, code: form.code });
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success("Shift saved."), onClose()), onError: handle });
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={shift ? `Edit ${shift.code}` : "New shift"}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="shift-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="shift-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="Shift code" required error={field("code")} hint={shift ? "Codes can't be changed." : "e.g. DAY"}>
          {(p) => <Input {...p} value={form.code} disabled={!!shift} onChange={set("code")} />}
        </Field>
        <Field label="Name" required error={field("name")}>{(p) => <Input {...p} value={form.name} onChange={set("name")} />}</Field>
        <Field label="Start" required error={field("startTime")}>{(p) => <Input {...p} type="time" value={form.startTime} onChange={set("startTime")} />}</Field>
        <Field label="End" required error={field("endTime")} hint="Before the start = ends the next day">
          {(p) => <Input {...p} type="time" value={form.endTime} onChange={set("endTime")} />}
        </Field>
        <fieldset className="min-w-0 sm:col-span-2">
          <legend className="mb-1 text-sm font-medium">Breaks</legend>
          <p className="mb-2 text-xs text-muted">Clock times inside the shift. Scheduling stops work during a break; machine monitoring will not count it as downtime. Tick “Machine runs” when operators relieve each other and the machine keeps going.</p>
          {field("breaks") && <p className="mb-2 text-xs text-danger">{field("breaks")}</p>}
          <div className="space-y-2">
            {breaks.map((b, i) => (
              <div key={i} className="grid min-w-0 grid-cols-2 items-start gap-2 rounded-md border border-line p-2 sm:grid-cols-[minmax(0,1fr)_8.5rem_8.5rem_auto_auto]">
                <Field label="Name" error={field(`breaks.${i}.name`)}>{(p) => <Input {...p} value={b.name} placeholder="Lunch" onChange={(e) => setBreak(i, { name: e.target.value })} />}</Field>
                <Field label="From" error={field(`breaks.${i}.start`)}>{(p) => <Input {...p} type="time" value={b.start} onChange={(e) => setBreak(i, { start: e.target.value })} />}</Field>
                <Field label="To" error={field(`breaks.${i}.end`)}>{(p) => <Input {...p} type="time" value={b.end} onChange={(e) => setBreak(i, { end: e.target.value })} />}</Field>
                <div className="pt-7">
                  <Checkbox label="Machine runs" checked={b.machineRuns} onChange={(e) => setBreak(i, { machineRuns: e.target.checked })} />
                </div>
                <div className="pt-6">
                  <Button variant="ghost" icon={<Trash2 className="size-4" />} aria-label={`Remove break ${b.name || i + 1}`} onClick={() => setBreaks((l) => l.filter((_, j) => j !== i))} />
                </div>
              </div>
            ))}
          </div>
          {breaks.length < 10 && (
            <Button size="sm" className="mt-2" icon={<Plus className="size-4" />} onClick={() => setBreaks((l) => [...l, { name: "", start: "", end: "", machineRuns: false }])}>
              Add break
            </Button>
          )}
        </fieldset>
        <fieldset className="sm:col-span-2">
          <legend className="mb-2 text-sm font-medium">Days</legend>
          {field("weekdays") && <p className="mb-2 text-xs text-danger">{field("weekdays")}</p>}
          <div className="flex flex-wrap gap-3">
            {WEEKDAYS.map((d) => (
              <Checkbox key={d.n} label={d.short} checked={days.includes(d.n)} onChange={(e) => setDays((v) => (e.target.checked ? [...v, d.n] : v.filter((x) => x !== d.n)))} />
            ))}
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}

function WorkingTime({ shifts, manage }: { shifts: Shift[]; manage: boolean }) {
  const [from, setFrom] = useState(localDay());
  const to = shiftDay(from, 13);
  const cap = useCapacity(from, to);
  const days = useCalendarDays(from, to);
  const toast = useToast();
  const [editing, setEditing] = useState<CapacityDay | null>(null);
  const reset = usePlanningMutation((day: string) => api.delete(`/planning/calendar/days/${day}`));
  const note = (day: string) => days.data?.find((d) => d.day === day)?.note;
  const total = cap.data?.days.reduce((s, d) => s + d.netMinutes, 0) ?? 0;
  return (
    <Card
      title={`Working time – next 14 days (${hours(total)})`}
      actions={
        <div className="flex items-center gap-1">
          <Button size="sm" onClick={() => setFrom(shiftDay(from, -14))} aria-label="Previous 14 days">
            ‹
          </Button>
          <Input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-8 w-40" aria-label="From" />
          <Button size="sm" onClick={() => setFrom(shiftDay(from, 14))} aria-label="Next 14 days">
            ›
          </Button>
        </div>
      }
    >
      {cap.isPending ? (
        <LoadingState />
      ) : cap.error ? (
        <ErrorState error={cap.error} onRetry={() => void cap.refetch()} />
      ) : (
        <ul className="divide-y divide-line">
          {cap.data!.days.map((d) => {
            const date = new Date(`${d.day}T00:00:00`);
            return (
              <li key={d.day} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
                <span className="w-32 font-medium tabular-nums">{date.toLocaleDateString("en-MY", { weekday: "short", day: "2-digit", month: "short" })}</span>
                <span className="w-16 tabular-nums">{hours(d.netMinutes)}</span>
                <span className="min-w-0 flex-1 text-muted">
                  {d.windows.length
                    ? shiftsOfDay(d.windows)
                        .map((s) => `${s.code} ${timeOf(s.start)}–${timeOf(s.end)}${s.gaps.length ? ` (break ${s.gaps.join(", ")})` : ""}`)
                        .join(" · ")
                    : "No shifts"}
                  {note(d.day) ? ` — ${note(d.day)}` : ""}
                </span>
                {d.exception === "CLOSED" && <Badge tone="danger">Closed</Badge>}
                {d.exception === "WORKING" && <Badge tone="info">Special working day</Badge>}
                {manage && (
                  <span className="flex gap-1">
                    <Button size="sm" variant="ghost" icon={d.exception ? <CalendarPlus className="size-4" /> : <CalendarOff className="size-4" />} onClick={() => setEditing(d)}>
                      Change
                    </Button>
                    {d.exception && (
                      <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => reset.mutate(d.day, { onSuccess: () => toast.success("Back to the normal shifts."), onError: toast.error })}>
                        Normal
                      </Button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing && <DayDialog day={editing} shifts={shifts.filter((s) => s.status === "ACTIVE")} current={days.data?.find((x) => x.day === editing.day) ?? null} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function DayDialog({ day, shifts, current, onClose }: { day: CapacityDay; shifts: Shift[]; current: { kind: "CLOSED" | "WORKING"; shiftIds: string[]; note: string | null } | null; onClose: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<"CLOSED" | "WORKING">(current?.kind ?? "CLOSED");
  const [ids, setIds] = useState<string[]>(current?.shiftIds ?? []);
  const [note, setNote] = useState(current?.note ?? "");
  const { field, handle } = useFormError();
  const save = usePlanningMutation(() => api.put(`/planning/calendar/days/${day.day}`, { kind, shiftIds: kind === "WORKING" ? ids : [], note }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success("Calendar updated."), onClose()), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Working time on ${new Date(`${day.day}T00:00:00`).toLocaleDateString("en-MY", { weekday: "long", day: "2-digit", month: "short", year: "numeric" })}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="day-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="day-form" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="This day">
          {(p) => (
            <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="CLOSED">Closed (holiday / shutdown)</option>
              <option value="WORKING">Working with these shifts only</option>
            </Select>
          )}
        </Field>
        {kind === "WORKING" && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Shifts working</legend>
            {field("shiftIds") && <p className="mb-2 text-xs text-danger">{field("shiftIds")}</p>}
            <div className="space-y-2">
              {shifts.map((s) => (
                <Checkbox key={s.id} label={`${s.code} – ${s.name} (${s.startTime}–${s.endTime})`} checked={ids.includes(s.id)} onChange={(e) => setIds((v) => (e.target.checked ? [...v, s.id] : v.filter((x) => x !== s.id)))} />
              ))}
              {!shifts.length && <p className="text-sm text-muted">Add a shift first.</p>}
            </div>
          </fieldset>
        )}
        <Field label="Note" error={field("note")}>{(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Public holiday" />}</Field>
      </form>
    </Dialog>
  );
}
