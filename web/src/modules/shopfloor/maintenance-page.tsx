import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { DataTable, PageHeader, SearchInput, Tabs, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Checkbox, Dialog, Field, Input, Select, Spinner, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useMachines, type MachineStatus } from "@/modules/planning/api";

/** Shopfloor › Machine Maintenance: plans per machine and their work orders. Breakdowns stay under Machine Output Control. */

interface MachineRef {
  id: string;
  code: string;
  name: string;
  status: MachineStatus;
}
interface Plan {
  id: string;
  machine: MachineRef;
  title: string;
  intervalDays: number;
  /** Also due after this many running hours; runHours = since the last service. */
  intervalHours: number | null;
  runHours: number | null;
  checklist: string[];
  status: "ACTIVE" | "INACTIVE";
  nextDueDate: string;
  due: boolean;
  openOrder: { id: string; orderNo: string } | null;
}
interface Order {
  id: string;
  orderNo: string;
  kind: "PREVENTIVE" | "CORRECTIVE";
  status: "OPEN" | "IN_PROGRESS" | "DONE" | "CANCELLED";
  machine: MachineRef;
  plan: { id: string; intervalDays: number } | null;
  title: string;
  description: string | null;
  dueDate: string;
  overdue: boolean;
  assignee: string | null;
  checklist: { label: string; done: boolean; note: string | null }[];
  stopsMachine: boolean;
  startedAt: string | null;
  startedBy: string | null;
  finishedAt: string | null;
  finishedBy: string | null;
  workDone: string | null;
  partsUsed: string | null;
}
const REFRESH = ["maintenance", "shopfloor", "planning"];

export function MaintenancePage() {
  const { can } = useAuth();
  const manage = can("shopfloor.maintenance.manage");
  const { get, set, page } = useUrlFilters();
  const tab = get("tab") === "plans" ? "plans" : "orders";
  const [dialog, setDialog] = useState<"order" | "plan" | null>(null);
  return (
    <>
      <PageHeader
        title="Machine Maintenance"
        description="Planned service and repairs. Starting one can take the machine out of production."
        crumbs={[{ label: "Shopfloor" }, { label: "Machine Maintenance" }]}
        actions={
          manage && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setDialog(tab === "plans" ? "plan" : "order")}>
              {tab === "plans" ? "New plan" : "New work order"}
            </Button>
          )
        }
      />
      <Tabs value={tab} onChange={(t) => set({ tab: t === "plans" ? t : "", q: "", status: "" })} tabs={[{ id: "orders", label: "Work orders" }, { id: "plans", label: "Plans" }]} />
      {tab === "plans" ? <Plans manage={manage} onOrder={(id) => set({ tab: "", order: id })} /> : <Orders get={get} set={set} page={page} />}
      {dialog === "order" && <OrderDialog onClose={() => setDialog(null)} />}
      {dialog === "plan" && <PlanDialog onClose={() => setDialog(null)} />}
      {get("order") && <OrderDetail id={get("order")} onClose={() => set({ order: "", page: get("page") })} />}
    </>
  );
}

function Orders({ get, set, page }: ReturnType<typeof useUrlFilters>) {
  const p = { page, q: get("q"), status: get("status") };
  const list = useQuery({ queryKey: ["maintenance", "orders", p], queryFn: () => api.list<Order>(`/maintenance/orders${qs(p)}`), placeholderData: (prev) => prev });
  const columns: Column<Order>[] = [
    { key: "no", header: "Work order", cell: (o) => <span className="font-medium whitespace-nowrap">{o.orderNo}</span> },
    { key: "machine", header: "Machine", cell: (o) => o.machine.code },
    {
      key: "title",
      header: "Work",
      cell: (o) => (
        <div>
          <p>{o.title}</p>
          <p className="text-xs text-muted">{o.kind === "PREVENTIVE" ? "Planned service" : "Repair"}</p>
        </div>
      ),
    },
    { key: "due", header: "Due", cell: (o) => <span className="whitespace-nowrap">{formatDate(o.dueDate)} {o.overdue && <Badge tone="danger">Overdue</Badge>}</span> },
    { key: "who", header: "Given to", hideOnMobile: true, cell: (o) => o.assignee ?? "—" },
    { key: "status", header: "Status", cell: (o) => <StatusBadge kind="maintenance" value={o.status} /> },
  ];
  return (
    <DataTable
      columns={columns}
      rows={list.data?.data}
      rowKey={(o) => o.id}
      loading={list.isPending}
      error={list.error}
      onRetry={() => void list.refetch()}
      page={page}
      pageCount={list.data?.meta.pageCount}
      total={list.data?.meta.total}
      onPage={(n) => set({ page: String(n) })}
      onRowClick={(o) => set({ order: o.id, page: get("page") })}
      toolbar={
        <>
          <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Work order, machine, title" />
          <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
            <option value="">All statuses</option>
            <option value="OPEN">Open</option>
            <option value="IN_PROGRESS">In progress</option>
            <option value="DONE">Done</option>
            <option value="CANCELLED">Cancelled</option>
          </Select>
        </>
      }
      empty={<p className="px-4 py-12 text-center text-sm text-muted">No maintenance work orders found.</p>}
    />
  );
}

function Plans({ manage, onOrder }: { manage: boolean; onOrder: (id: string) => void }) {
  const list = useQuery({ queryKey: ["maintenance", "plans"], queryFn: () => api.get<Plan[]>("/maintenance/plans") });
  const [dialog, setDialog] = useState<{ kind: "edit" | "create" | "status"; plan: Plan } | null>(null);
  const columns: Column<Plan>[] = [
    { key: "machine", header: "Machine", cell: (p) => <span className="font-medium">{p.machine.code}</span> },
    {
      key: "title",
      header: "Service",
      cell: (p) => (
        <div>
          <p>{p.title}</p>
          <p className="text-xs text-muted">
            Every {p.intervalDays} days{p.intervalHours && ` or ${formatQty(p.intervalHours)} running hours`}, {p.checklist.length} check{p.checklist.length === 1 ? "" : "s"}
          </p>
        </div>
      ),
    },
    { key: "due", header: "Next", cell: (p) => (
        <div className="whitespace-nowrap">
          {formatDate(p.nextDueDate)} {p.due && <Badge tone="danger">Due</Badge>}
          {p.intervalHours && <p className="text-xs text-muted">{formatQty(p.runHours ?? 0)} of {formatQty(p.intervalHours)} h run</p>}
        </div>
      ) },
    {
      key: "order",
      header: "Open work order",
      cell: (p) =>
        p.openOrder ? (
          <button
            className="text-primary hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              onOrder(p.openOrder!.id);
            }}
          >
            {p.openOrder.orderNo}
          </button>
        ) : (
          "—"
        ),
    },
    { key: "status", header: "Status", cell: (p) => <StatusBadge kind="record" value={p.status} /> },
    ...(manage
      ? [
          {
            key: "actions",
            header: "",
            className: "text-right whitespace-nowrap",
            cell: (p: Plan) => (
              <span onClick={(e) => e.stopPropagation()}>
                {p.status === "ACTIVE" && !p.openOrder && (
                  <Button size="sm" onClick={() => setDialog({ kind: "create", plan: p })}>
                    Create work order
                  </Button>
                )}{" "}
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "status", plan: p })}>
                  {p.status === "ACTIVE" ? "Stop" : "Start again"}
                </Button>
              </span>
            ),
          },
        ]
      : []),
  ];
  const plan = dialog?.plan;
  const close = () => setDialog(null);
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(p) => p.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        onRowClick={manage ? (p) => setDialog({ kind: "edit", plan: p }) : undefined}
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No maintenance plans yet.</p>}
      />
      {dialog?.kind === "edit" && <PlanDialog plan={plan} onClose={close} />}
      {dialog?.kind === "create" && <OrderDialog plan={plan} onClose={close} />}
      {dialog?.kind === "status" && plan && (
        <FormDialog
          title={`${plan.status === "ACTIVE" ? "Stop" : "Start"} "${plan.title}"?`}
          description={plan.status === "ACTIVE" ? "It no longer becomes due. Past work orders stay." : `It is due again on ${formatDate(plan.nextDueDate)}.`}
          confirmLabel={plan.status === "ACTIVE" ? "Stop plan" : "Start plan"}
          tone={plan.status === "ACTIVE" ? "danger" : "primary"}
          done="Plan saved."
          refresh={REFRESH}
          onClose={close}
          onSave={() => api.put(`/maintenance/plans/${plan.id}/status`, { status: plan.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" })}
        >
          {() => null}
        </FormDialog>
      )}
    </>
  );
}

const lines = (text: string) => text.split("\n").map((s) => s.trim()).filter(Boolean);

function MachineField({ value, onChange, error, disabled }: { value: string; onChange: (id: string) => void; error?: string; disabled?: boolean }) {
  const machines = useMachines({ status: "ACTIVE" });
  return (
    <Field label="Machine" required error={error}>
      {(p) => (
        <Select {...p} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {machines.data?.map((m) => (
            <option key={m.id} value={m.id}>
              {m.code} – {m.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function PlanDialog({ plan, onClose }: { plan?: Plan; onClose: () => void }) {
  const [form, setForm] = useState({ machineId: plan?.machine.id ?? "", title: plan?.title ?? "", intervalDays: plan ? String(plan.intervalDays) : "", intervalHours: plan?.intervalHours ? String(plan.intervalHours) : "", nextDueDate: plan?.nextDueDate ?? "", checklist: plan?.checklist.join("\n") ?? "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <FormDialog
      title={plan ? "Edit maintenance plan" : "New maintenance plan"}
      done="Plan saved."
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => {
        const { machineId, ...rest } = form;
        const payload = { ...rest, intervalDays: Number(form.intervalDays) || 0, intervalHours: form.intervalHours.trim() ? Number(form.intervalHours) : null, checklist: lines(form.checklist) };
        return plan ? api.patch(`/maintenance/plans/${plan.id}`, payload) : api.post("/maintenance/plans", { ...payload, machineId });
      }}
    >
      {(field) => (
        <>
          <MachineField value={form.machineId} disabled={!!plan} onChange={(machineId) => setForm((f) => ({ ...f, machineId }))} error={field("machineId")} />
          <Field label="Service" required error={field("title")}>
            {(p) => <Input {...p} value={form.title} onChange={set("title")} placeholder="e.g. Monthly service" />}
          </Field>
          <Field label="Every (days)" required error={field("intervalDays")} hint="Counted from the day it was finished">
            {(p) => <Input {...p} inputMode="numeric" value={form.intervalDays} onChange={set("intervalDays")} />}
          </Field>
          <Field label="Or every (running hours)" error={field("intervalHours")} hint={plan?.intervalHours ? `${formatQty(plan.runHours ?? 0)} h since the last service` : "Whichever comes first. Hours of Check In to Check Out."}>
            {(p) => <Input {...p} inputMode="numeric" value={form.intervalHours} onChange={set("intervalHours")} />}
          </Field>
          <Field label="Next due" required error={field("nextDueDate")}>
            {(p) => <Input {...p} type="date" value={form.nextDueDate} onChange={set("nextDueDate")} />}
          </Field>
          <Field label="Checks, one per line" required error={field("checklist")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={5} value={form.checklist} onChange={set("checklist")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function OrderDialog({ plan, onClose }: { plan?: Plan; onClose: () => void }) {
  const people = useQuery({ queryKey: ["maintenance", "people"], queryFn: () => api.get<{ id: string; fullName: string }[]>("/maintenance/people") });
  const [form, setForm] = useState({ machineId: "", title: "", description: "", dueDate: "", checklist: "", assigneeId: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <FormDialog<Order>
      title={plan ? `Work order for ${plan.machine.code}` : "New maintenance work order"}
      description={plan ? `${plan.title}, due ${formatDate(plan.nextDueDate)}` : "For a repair or one-off job. Planned service comes from its plan."}
      confirmLabel="Create work order"
      done={(o) => `${o.orderNo} created.`}
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => api.post("/maintenance/orders", plan ? { planId: plan.id, assigneeId: form.assigneeId } : { ...form, checklist: lines(form.checklist) })}
    >
      {(field) => (
        <>
          {!plan && (
            <>
              <MachineField value={form.machineId} onChange={(machineId) => setForm((f) => ({ ...f, machineId }))} error={field("machineId")} />
              <Field label="Due" required error={field("dueDate")}>
                {(p) => <Input {...p} type="date" value={form.dueDate} onChange={set("dueDate")} />}
              </Field>
              <Field label="Work" required error={field("title")} className="sm:col-span-2">
                {(p) => <Input {...p} value={form.title} onChange={set("title")} placeholder="e.g. Replace rewinder belt" />}
              </Field>
              <Field label="Details" error={field("description")} className="sm:col-span-2">
                {(p) => <Textarea {...p} rows={2} value={form.description} onChange={set("description")} />}
              </Field>
              <Field label="Checks, one per line" error={field("checklist")} className="sm:col-span-2">
                {(p) => <Textarea {...p} rows={3} value={form.checklist} onChange={set("checklist")} />}
              </Field>
            </>
          )}
          <Field label="Given to" error={field("assigneeId")} className="sm:col-span-2">
            {(p) => (
              <Select {...p} value={form.assigneeId} onChange={set("assigneeId")}>
                <option value="">Nobody yet</option>
                {people.data?.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function OrderDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const found = useQuery({ queryKey: ["maintenance", "order", id], queryFn: () => api.get<Order>(`/maintenance/orders/${id}`) });
  const [step, setStep] = useState<"start" | "finish" | "cancel" | null>(null);
  const o = found.data;
  if (!o)
    return (
      <Dialog open onClose={onClose} title="Maintenance work order">
        {found.error ? <p className="text-sm text-danger">{(found.error as Error).message}</p> : <Spinner />}
      </Dialog>
    );
  if (step === "start") return <StartDialog order={o} onClose={() => setStep(null)} />;
  if (step === "finish") return <FinishDialog order={o} onClose={() => setStep(null)} />;
  if (step === "cancel") return <CancelDialog order={o} onClose={() => setStep(null)} />;
  const perform = can("shopfloor.maintenance.perform");
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${o.orderNo}: ${o.title}`}
      footer={
        <>
          {o.status === "OPEN" && can("shopfloor.maintenance.manage") && <Button onClick={() => setStep("cancel")}>Cancel work order</Button>}
          {o.status === "OPEN" && perform && (
            <Button variant="primary" onClick={() => setStep("start")}>
              Start
            </Button>
          )}
          {o.status === "IN_PROGRESS" && perform && (
            <Button variant="primary" onClick={() => setStep("finish")}>
              Finish
            </Button>
          )}
          {(o.status === "DONE" || o.status === "CANCELLED" || !perform) && <Button onClick={onClose}>Close</Button>}
        </>
      }
    >
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
        <dt className="text-muted">Status</dt>
        <dd>
          <StatusBadge kind="maintenance" value={o.status} />
        </dd>
        <dt className="text-muted">Machine</dt>
        <dd className="flex flex-wrap items-center gap-2">
          {o.machine.code} – {o.machine.name} <StatusBadge kind="machine" value={o.machine.status} />
        </dd>
        <dt className="text-muted">Due</dt>
        <dd>
          {formatDate(o.dueDate)} {o.overdue && <Badge tone="danger">Overdue</Badge>}
        </dd>
        <dt className="text-muted">Given to</dt>
        <dd>{o.assignee ?? "Nobody yet"}</dd>
        {o.description && (
          <>
            <dt className="text-muted">Details</dt>
            <dd>{o.description}</dd>
          </>
        )}
        {o.startedAt && (
          <>
            <dt className="text-muted">Started</dt>
            <dd>
              {formatDateTime(o.startedAt)}, {o.startedBy}
              {o.stopsMachine && " (machine out of production)"}
            </dd>
          </>
        )}
        {o.finishedAt && (
          <>
            <dt className="text-muted">{o.status === "CANCELLED" ? "Cancelled" : "Finished"}</dt>
            <dd>
              {formatDateTime(o.finishedAt)}, {o.finishedBy}: {o.workDone}
            </dd>
          </>
        )}
        {o.partsUsed && (
          <>
            <dt className="text-muted">Parts used</dt>
            <dd>{o.partsUsed}</dd>
          </>
        )}
      </dl>
      {o.checklist.length > 0 && (
        <ul className="mt-4 divide-y divide-line border-t border-line text-sm">
          {o.checklist.map((c, i) => (
            <li key={i} className="flex items-start justify-between gap-3 py-2">
              <span>
                {c.label}
                {c.note && <span className="block text-xs text-muted">{c.note}</span>}
              </span>
              {o.status === "DONE" && (c.done ? <Badge tone="success">Done</Badge> : <Badge tone="warning">Not done</Badge>)}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function StartDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const [stops, setStops] = useState(true);
  return (
    <FormDialog title={`Start ${order.orderNo}`} confirmLabel="Start" done={`${order.orderNo} started.`} refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/maintenance/orders/${order.id}/start`, { stopsMachine: stops })}>
      {() => (
        <div className="sm:col-span-2">
          <Checkbox label={`Take ${order.machine.code} out of production`} description="No job can start on it until this work order is finished." checked={stops} onChange={(e) => setStops(e.target.checked)} />
        </div>
      )}
    </FormDialog>
  );
}

function FinishDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const [items, setItems] = useState(order.checklist.map((c) => ({ done: c.done, note: c.note ?? "" })));
  const [workDone, setWorkDone] = useState("");
  const [partsUsed, setPartsUsed] = useState("");
  const [safe, setSafe] = useState(false);
  const releases = order.stopsMachine && order.machine.status === "MAINTENANCE";
  const update = (i: number, patch: object) => setItems((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <FormDialog title={`Finish ${order.orderNo}`} size="lg" confirmLabel="Finish" done={`${order.orderNo} finished.`} refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/maintenance/orders/${order.id}/finish`, { checklist: items, workDone, partsUsed, safetyConfirmed: safe })}>
      {(field) => (
        <>
          {order.checklist.length > 0 && (
            <ul className="divide-y divide-line sm:col-span-2">
              {order.checklist.map((c, i) => (
                <li key={i} className="grid gap-2 py-2 sm:grid-cols-[1fr_16rem] sm:items-center">
                  <div>
                    <Checkbox label={c.label} checked={items[i]!.done} onChange={(e) => update(i, { done: e.target.checked })} />
                    {field(`checklist.${i}`) && <p className="text-xs text-danger">{field(`checklist.${i}`)}</p>}
                  </div>
                  <Input aria-label={`${c.label}: note`} placeholder={items[i]!.done ? "Note" : "Why not?"} value={items[i]!.note} onChange={(e) => update(i, { note: e.target.value })} />
                </li>
              ))}
            </ul>
          )}
          <Field label="Work done" required error={field("workDone")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={3} value={workDone} onChange={(e) => setWorkDone(e.target.value)} />}
          </Field>
          <Field label="Parts used" error={field("partsUsed")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={partsUsed} onChange={(e) => setPartsUsed(e.target.value)} />}
          </Field>
          {releases && (
            <div className="sm:col-span-2">
              <Checkbox label={`${order.machine.code} is safe to run again`} description="Guards are back and the area is clear. The machine returns to production." checked={safe} onChange={(e) => setSafe(e.target.checked)} />
              {field("safetyConfirmed") && <p className="mt-1 text-xs text-danger">{field("safetyConfirmed")}</p>}
            </div>
          )}
        </>
      )}
    </FormDialog>
  );
}

function CancelDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <FormDialog title={`Cancel ${order.orderNo}?`} confirmLabel="Cancel work order" tone="danger" done={`${order.orderNo} cancelled.`} refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/maintenance/orders/${order.id}/cancel`, { reason })}>
      {(field) => (
        <Field label="Reason" required error={field("reason")} className="sm:col-span-2">
          {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
    </FormDialog>
  );
}
