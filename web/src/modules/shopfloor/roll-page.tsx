import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { DataTable, PageHeader, SearchInput, type Column } from "@/components/common";
import { FormDialog, JobOrderField, useUrlFilters, type Picked } from "@/components/forms";
import { Badge, Button, Dialog, Field, Input, Select, Spinner, type Tone } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { cn, formatDateTime, formatQty } from "@/lib/utils";
import { RecordLabelDialog } from "@/modules/labels/record-label";
import { LocationSelect } from "@/modules/master-data/reference-pickers";
import { useAuth } from "@/stores/auth";

/** Shopfloor › Roll Tracking: rolls a process made, where they are, and what they were split from or joined into. */

export type RollStatus = "OPEN" | "HOLD" | "SPLIT" | "MERGED" | "USED";
interface Roll {
  id: string;
  rollNo: string;
  workOrder: { id: string; woNo: string };
  fatherCode: string;
  labelDescription: string;
  process: string;
  qty: string;
  uom: string;
  location: string | null;
  status: RollStatus;
  /** Held by a failed OQC lot: only the QC decision releases it. */
  qcHold?: boolean;
  remarks: string | null;
  createdAt: string;
}
type RollRef = Pick<Roll, "id" | "rollNo" | "qty" | "uom" | "status">;
interface RollDetail extends Roll {
  parents: RollRef[];
  children: RollRef[];
  events: { id: string; type: string; location: string | null; note: string | null; createdAt: string; createdBy: string | null }[];
}
const EVENT: Record<string, string> = { CREATED: "Registered", MOVED: "Moved", HELD: "Put on hold", RELEASED: "Released", SPLIT: "Split", MERGED: "Joined", USED: "Used" };
const STATUS: Record<RollStatus, [string, Tone]> = { OPEN: ["Available", "success"], HOLD: ["On hold", "danger"], SPLIT: ["Split", "neutral"], MERGED: ["Joined", "neutral"], USED: ["Used", "info"] };
export const RollBadge = ({ status }: { status: RollStatus }) => <Badge tone={STATUS[status][1]}>{STATUS[status][0]}</Badge>;
const REFRESH = ["rolls"];
type Made = { rolls: { id: string; rollNo: string }[] };
const madeText = (r: Made) => `${r.rolls.map((x) => x.rollNo).slice(0, 3).join(", ")}${r.rolls.length > 3 ? ` and ${r.rolls.length - 3} more` : ""} saved.`;

export function RollPage() {
  const { can } = useAuth();
  const manage = can("shopfloor.roll.manage");
  const { get, set, page } = useUrlFilters();
  const p = { page, q: get("q"), status: get("status") };
  const list = useQuery({ queryKey: ["rolls", p], queryFn: () => api.list<Roll>(`/rolls${qs(p)}`), placeholderData: (prev) => prev });
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<Roll[]>([]);
  const [joining, setJoining] = useState(false);
  const toggle = (r: Roll) => setPicked((l) => (l.some((x) => x.id === r.id) ? l.filter((x) => x.id !== r.id) : [...l, r]));
  const show = (roll: string) => set({ roll, page: get("page") });
  const pick: Column<Roll> = {
    key: "pick",
    header: "",
    className: "w-10",
    cell: (r) =>
      r.status === "OPEN" && (
        <label className="-m-2 block p-2" onClick={(e) => e.stopPropagation()}>
          <input type="checkbox" className="size-4 accent-primary" aria-label={`Choose ${r.rollNo} to join`} checked={picked.some((x) => x.id === r.id)} onChange={() => toggle(r)} />
        </label>
      ),
  };
  const columns: Column<Roll>[] = [
    ...(manage ? [pick] : []),
    { key: "no", header: "Roll", cell: (r) => <span className="font-medium whitespace-nowrap">{r.rollNo}</span> },
    {
      key: "job",
      header: "Job Order",
      cell: (r) => (
        <div>
          <p className="whitespace-nowrap">{r.workOrder.woNo}</p>
          <p className="line-clamp-1 max-w-xs text-xs text-muted">{r.labelDescription}</p>
        </div>
      ),
    },
    { key: "process", header: "Made by", cell: (r) => r.process },
    { key: "qty", header: "Quantity", className: "text-right whitespace-nowrap tabular-nums", cell: (r) => `${formatQty(r.qty)} ${r.uom}` },
    { key: "loc", header: "Location", cell: (r) => r.location ?? "—" },
    { key: "status", header: "Status", cell: (r) => (<span className="inline-flex items-center gap-1"><RollBadge status={r.status} />{r.qcHold && <Badge tone="danger">QC hold</Badge>}</span>) },
  ];
  return (
    <>
      <PageHeader
        title="Roll Tracking"
        description="Name the rolls a process made, then follow them through splitting, joining and storage."
        crumbs={[{ label: "Shopfloor" }, { label: "Roll Tracking" }]}
        actions={
          manage && (
            <>
              {picked.length > 0 && <Button onClick={() => setPicked([])}>Clear choice</Button>}
              {picked.length > 1 && <Button onClick={() => setJoining(true)}>Join {picked.length} rolls</Button>}
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                Register rolls
              </Button>
            </>
          )
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(r) => r.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(n) => set({ page: String(n) })}
        onRowClick={(r) => show(r.id)}
        selectable={false}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Roll, Job Order, location" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              {Object.entries(STATUS).map(([k, [l]]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No rolls found.</p>}
      />
      {adding && <RegisterDialog onClose={() => setAdding(false)} />}
      {joining && <JoinDialog rolls={picked} onClose={() => setJoining(false)} onDone={() => setPicked([])} />}
      {get("roll") && <RollDialog key={get("roll")} id={get("roll")} manage={manage} onOpen={show} onClose={() => show("")} />}
    </>
  );
}

function RegisterDialog({ onClose }: { onClose: () => void }) {
  const [wo, setWo] = useState<Picked | null>(null);
  const [form, setForm] = useState({ woProcessId: "", qty: "", count: "1", location: "", remarks: "" });
  const [txn] = useState(newTxnId);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const job = useQuery({ queryKey: ["rolls", "job", wo?.id], queryFn: () => api.get<{ uom: string; steps: { id: string; seq: number; process: string; good: string; unassigned: string }[] }>(`/rolls/job/${wo!.id}`), enabled: !!wo });
  const step = job.data?.steps.find((s) => s.id === form.woProcessId);
  return (
    <FormDialog<Made>
      title="Register rolls"
      description="Output is still recorded on the machine; this only names the rolls it is on."
      confirmLabel="Register"
      done={madeText}
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => api.post("/rolls", { ...form, count: Number(form.count) || 0, clientTxnId: txn })}
    >
      {(field) => (
        <>
          <JobOrderField
            required
            value={wo}
            onChange={(v) => {
              setWo(v);
              setForm((f) => ({ ...f, woProcessId: "" }));
            }}
            error={wo ? undefined : field("woProcessId")}
            className="sm:col-span-2"
          />
          <Field label="Process that made them" required error={wo ? field("woProcessId") : undefined} className="sm:col-span-2">
            {(p) => (
              <Select {...p} value={form.woProcessId} disabled={!job.data} onChange={set("woProcessId")}>
                <option value="">Choose…</option>
                {job.data?.steps.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.seq}. {s.process}: {formatQty(s.unassigned)} {job.data.uom} not on a roll yet
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={`Quantity per roll${job.data ? ` (${job.data.uom})` : ""}`} required error={field("qty")} hint={step ? `${formatQty(step.unassigned)} at most, all rolls together` : undefined}>
            {(p) => <Input {...p} inputMode="decimal" value={form.qty} onChange={set("qty")} />}
          </Field>
          <Field label="Number of rolls" required error={field("count")}>
            {(p) => <Input {...p} inputMode="numeric" value={form.count} onChange={set("count")} />}
          </Field>
          <Field label="Location" error={field("location")} hint="From the Warehouse Master">
            {(p) => <LocationSelect {...p} value={form.location} onChange={(location) => setForm((f) => ({ ...f, location }))} />}
          </Field>
          <Field label="Remarks" error={field("remarks")}>
            {(p) => <Input {...p} value={form.remarks} onChange={set("remarks")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function JoinDialog({ rolls, onClose, onDone }: { rolls: Roll[]; onClose: () => void; onDone: () => void }) {
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [txn] = useState(newTxnId);
  return (
    <FormDialog<Made>
      title={`Join ${rolls.length} rolls into one`}
      description={rolls.map((r) => `${r.rollNo} (${formatQty(r.qty)} ${r.uom})`).join(", ")}
      confirmLabel="Join"
      done={madeText}
      refresh={REFRESH}
      onClose={onClose}
      onDone={onDone}
      onSave={() => api.post("/rolls/merge", { rollIds: rolls.map((r) => r.id), location, note, clientTxnId: txn })}
    >
      {(field) => (
        <>
          {field("rollIds") && <p className="text-sm text-danger sm:col-span-2">{field("rollIds")}</p>}
          <Field label="Location of the new roll" error={field("location")}>
            {(p) => <LocationSelect {...p} value={location} emptyLabel="Same as the first roll" onChange={setLocation} />}
          </Field>
          <Field label="Note" error={field("note")}>
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

type Action = "MOVE" | "HOLD" | "RELEASE" | "USE";

function RollDialog({ id, manage, onOpen, onClose }: { id: string; manage: boolean; onOpen: (id: string) => void; onClose: () => void }) {
  const found = useQuery({ queryKey: ["rolls", "detail", id], queryFn: () => api.get<RollDetail>(`/rolls/${id}`) });
  const [step, setStep] = useState<Action | "SPLIT" | "LABEL" | null>(null);
  const r = found.data;
  const back = () => setStep(null);
  if (!r)
    return (
      <Dialog open onClose={onClose} title="Roll">
        {found.error ? <p className="text-sm text-danger">{(found.error as Error).message}</p> : <Spinner />}
      </Dialog>
    );
  if (step === "SPLIT") return <SplitDialog roll={r} onClose={back} />;
  if (step === "LABEL")
    return (
      <RecordLabelDialog
        type="ROLL"
        title={`Roll label – ${r.rollNo}`}
        values={{ rollNo: r.rollNo, woNo: r.workOrder.woNo, process: r.process, qty: `${formatQty(r.qty)} ${r.uom}`, labelDescription: r.labelDescription, fatherCode: r.fatherCode, location: r.location, createdAt: formatDateTime(r.createdAt), remarks: r.remarks }}
        onClose={back}
      />
    );
  if (step) return <ActionDialog roll={r} action={step} onClose={back} />;
  const open = r.status === "OPEN";
  const held = r.status === "HOLD";
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={r.rollNo}
      footer={
        <>
          <Button onClick={() => setStep("LABEL")}>Print label</Button>
          {manage && (open || held) && <Button onClick={() => setStep("MOVE")}>Move</Button>}
          {manage && open && (
            <>
              <Button onClick={() => setStep("HOLD")}>Hold</Button>
              <Button onClick={() => setStep("SPLIT")}>Split</Button>
              <Button variant="primary" onClick={() => setStep("USE")}>
                Use
              </Button>
            </>
          )}
          {manage && held && (
            <Button variant="primary" onClick={() => setStep("RELEASE")}>
              Release
            </Button>
          )}
        </>
      }
    >
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
        <dt className="text-muted">Status</dt>
        <dd>
          <RollBadge status={r.status} />
          {r.qcHold && <Badge tone="danger">QC hold: released by the OQC decision</Badge>}
        </dd>
        <dt className="text-muted">Quantity</dt>
        <dd className="font-semibold tabular-nums">
          {formatQty(r.qty)} {r.uom}
        </dd>
        <dt className="text-muted">Job Order</dt>
        <dd>
          <Link to={`/planning/job-order/${r.workOrder.id}`} className="text-primary hover:underline">
            {r.workOrder.woNo}
          </Link>
          , {r.process}
          <span className="block text-xs text-muted">{r.labelDescription}</span>
        </dd>
        <dt className="text-muted">Location</dt>
        <dd>{r.location ?? "—"}</dd>
        {r.remarks && (
          <>
            <dt className="text-muted">Remarks</dt>
            <dd>{r.remarks}</dd>
          </>
        )}
      </dl>
      <Family title="Made from" rolls={r.parents} onOpen={onOpen} />
      <Family title={r.status === "SPLIT" ? "Split into" : "Joined into"} rolls={r.children} onOpen={onOpen} />
      <section className="mt-4">
        <h3 className="mb-1 text-sm font-semibold">History</h3>
        <ul className="divide-y divide-line text-sm">
          {r.events.map((e) => (
            <li key={e.id} className="py-1.5">
              {EVENT[e.type] ?? e.type}
              {e.type === "MOVED" && ` to ${e.location}`}
              {e.note && `: ${e.note}`}
              <span className="block text-xs text-muted">{[formatDateTime(e.createdAt), e.createdBy].filter(Boolean).join(", ")}</span>
            </li>
          ))}
        </ul>
      </section>
    </Dialog>
  );
}

function Family({ title, rolls, onOpen }: { title: string; rolls: RollRef[]; onOpen: (id: string) => void }) {
  if (!rolls.length) return null;
  return (
    <section className="mt-4">
      <h3 className="mb-1 text-sm font-semibold">{title}</h3>
      <ul className="divide-y divide-line text-sm">
        {rolls.map((x) => (
          <li key={x.id} className="flex items-center justify-between gap-3 py-1.5">
            <button type="button" className="text-primary hover:underline" onClick={() => onOpen(x.id)}>
              {x.rollNo}
            </button>
            <span className="flex items-center gap-2 tabular-nums">
              {formatQty(x.qty)} {x.uom} <RollBadge status={x.status} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const ACTION: Record<Action, { title: string; confirm: string; hint?: string; done: string }> = {
  MOVE: { title: "Move", confirm: "Move", done: "moved." },
  HOLD: { title: "Hold", confirm: "Put on hold", hint: "It can't be used, split or joined until it is released.", done: "is on hold." },
  RELEASE: { title: "Release", confirm: "Release", done: "released." },
  USE: { title: "Use", confirm: "Mark as used", hint: "The next process took the whole roll. Output and material don't change.", done: "used." },
};
function ActionDialog({ roll, action, onClose }: { roll: Roll; action: Action; onClose: () => void }) {
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const a = ACTION[action];
  return (
    <FormDialog title={`${a.title} ${roll.rollNo}`} description={a.hint} confirmLabel={a.confirm} tone={action === "HOLD" ? "danger" : "primary"} done={`${roll.rollNo} ${a.done}`} refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/rolls/${roll.id}/action`, { action, location, note })}>
      {(field) => (
        <>
          {action === "MOVE" && (
            <Field label="New location" required error={field("location")} hint={roll.location ? `Now at ${roll.location}` : undefined} className="sm:col-span-2">
              {(p) => <LocationSelect {...p} value={location} emptyLabel="Choose a location" onChange={setLocation} />}
            </Field>
          )}
          <Field label={action === "HOLD" ? "Reason" : "Note"} required={action === "HOLD"} error={field("note")} className="sm:col-span-2">
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

const newPart = () => ({ key: newTxnId(), qty: "", location: "" });

function SplitDialog({ roll, onClose }: { roll: Roll; onClose: () => void }) {
  const [parts, setParts] = useState(() => [newPart(), newPart()]);
  const [note, setNote] = useState("");
  const [txn] = useState(newTxnId);
  const left = Number((Number(roll.qty) - parts.reduce((t, x) => t + (Number(x.qty) || 0), 0)).toFixed(4));
  return (
    <FormDialog<Made>
      title={`Split ${roll.rollNo}`}
      description={`${formatQty(roll.qty)} ${roll.uom} on this roll`}
      confirmLabel="Split"
      done={madeText}
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => api.post(`/rolls/${roll.id}/split`, { parts: parts.map(({ qty, location }) => ({ qty, location })), note, clientTxnId: txn })}
    >
      {(field) => (
        <>
          <div className="space-y-3 sm:col-span-2">
            {parts.map((x, i) => {
              const update = (patch: Partial<typeof x>) => setParts((l) => l.map((y) => (y.key === x.key ? { ...y, ...patch } : y)));
              return (
                <div key={x.key} className="grid grid-cols-[1fr_1fr_auto] items-start gap-3">
                  <Field label={`Roll ${i + 1} (${roll.uom})`} required error={field(`parts.${i}.qty`)}>
                    {(p) => <Input {...p} inputMode="decimal" value={x.qty} onChange={(e) => update({ qty: e.target.value })} />}
                  </Field>
                  <Field label="Location" error={field(`parts.${i}.location`)}>
                    {(p) => <LocationSelect {...p} value={x.location} emptyLabel={roll.location ? `Same (${roll.location})` : "No location"} onChange={(location) => update({ location })} />}
                  </Field>
                  <Button variant="ghost" className="mt-6" disabled={parts.length < 3} aria-label={`Remove roll ${i + 1}`} icon={<Trash2 className="size-4" />} onClick={() => setParts((l) => l.filter((y) => y.key !== x.key))} />
                </div>
              );
            })}
            <div className="flex items-center justify-between gap-3">
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setParts((l) => [...l, newPart()])}>
                Add roll
              </Button>
              <p className={cn("text-sm tabular-nums", left < 0 && "text-danger")}>{left < 0 ? `${formatQty(-left)} ${roll.uom} too much` : `${formatQty(left)} ${roll.uom} left over`}</p>
            </div>
            {field("parts") && <p className="text-sm text-danger">{field("parts")}</p>}
          </div>
          <Field label={left > 0 ? "Why some is left over" : "Note"} required={left > 0} error={field("note")} className="sm:col-span-2">
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} placeholder={left > 0 ? "e.g. damaged at the core" : undefined} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}
