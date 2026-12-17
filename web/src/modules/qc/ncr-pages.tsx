import { PhotoEvidence } from "./photos";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, Tabs, type Column } from "@/components/common";
import { DeviationsTab } from "./deviations";
import { FormDialog, JobOrderField, useUrlFilters, type Picked } from "@/components/forms";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import type { Severity } from "./api";
import { CUSTOMER_NAMES_LIST, CustomerNameOptions, UomSelect, useMasterHint } from "@/modules/master-data/reference-pickers";

/** QC › NCR / CAPA: non-conformances and customer complaints with their corrective and preventive actions. */

type Source = "INCOMING" | "IN_PROCESS" | "FINAL" | "CUSTOMER" | "OTHER";
const SOURCE_LABEL: Record<Source, string> = { INCOMING: "Incoming material", IN_PROCESS: "In production", FINAL: "Final inspection", CUSTOMER: "Customer complaint", OTHER: "Other" };

interface Action {
  id: string;
  kind: "CORRECTIVE" | "PREVENTIVE";
  description: string;
  ownerId: string;
  owner: string | null;
  dueDate: string;
  overdue: boolean;
  completedAt: string | null;
  completedBy: string | null;
  completionNote: string | null;
}
interface Ncr {
  id: string;
  ncrNo: string;
  source: Source;
  status: "OPEN" | "ACTION" | "CLOSED" | "CANCELLED";
  severity: Severity;
  title: string;
  description: string;
  qty: string | null;
  uom: string | null;
  customerName: string | null;
  customerRef: string | null;
  workOrder: { id: string; woNo: string } | null;
  qcInspection: { id: string; inspNo: string; type: "IQC" | "OQC" } | null;
  processInspection: { id: string; inspNo: string } | null;
  containment: string | null;
  rootCause: string | null;
  raisedAt: string;
  raisedBy: string | null;
  closedAt: string | null;
  closedBy: string | null;
  closureNote: string | null;
  actions: Action[];
}

export function NcrListPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const [adding, setAdding] = useState(false);
  const tab = get("tab") === "deviations" ? "deviations" : "ncr";
  const p = { page, q: get("q"), status: get("status"), source: get("source") };
  const list = useQuery({ queryKey: ["qc", "ncrs", p], queryFn: () => api.list<Ncr>(`/qc/ncrs${qs(p)}`), placeholderData: (prev) => prev, enabled: tab === "ncr" });
  const columns: Column<Ncr>[] = [
    { key: "no", header: "NCR", cell: (n) => <span className="font-medium whitespace-nowrap">{n.ncrNo}</span> },
    {
      key: "title",
      header: "What is wrong",
      cell: (n) => (
        <div className="min-w-0">
          <p>{n.title}</p>
          <p className="text-xs text-muted">{[SOURCE_LABEL[n.source], n.customerName, n.workOrder?.woNo].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    { key: "sev", header: "Severity", cell: (n) => <StatusBadge kind="severity" value={n.severity} /> },
    {
      key: "actions",
      header: "Actions done",
      cell: (n) => (
        <span className="whitespace-nowrap tabular-nums">
          {n.actions.filter((a) => a.completedAt).length} of {n.actions.length} {n.actions.some((a) => a.overdue) && <Badge tone="danger">Overdue</Badge>}
        </span>
      ),
    },
    { key: "raised", header: "Raised", hideOnMobile: true, cell: (n) => formatDate(n.raisedAt) },
    { key: "status", header: "Status", cell: (n) => <StatusBadge kind="ncr" value={n.status} /> },
  ];
  return (
    <>
      <PageHeader
        title="NCR / CAPA"
        description="What went wrong, why, and what is done about it; deviations and customer concessions QC approved. Neither releases or rejects a lot; that stays on its inspection."
        crumbs={[{ label: "QC" }, { label: "NCR / CAPA" }]}
        actions={
          tab === "ncr" &&
          can("qc.ncr.manage") && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              New NCR
            </Button>
          )
        }
      />
      <Tabs value={tab} onChange={(t) => set({ tab: t === "ncr" ? "" : t, page: "", q: "", status: "", open: "" })} tabs={[{ id: "ncr", label: "NCR / CAPA" }, { id: "deviations", label: "Deviations" }]} />
      {tab === "deviations" ? <DeviationsTab /> : <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(n) => n.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(x) => set({ page: String(x) })}
        onRowClick={(n) => navigate(`/qc/ncr/${n.id}`)}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="NCR, title, customer, Job Order" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              <option value="OPEN">Open</option>
              <option value="ACTION">Actions running</option>
              <option value="CLOSED">Closed</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>
            <Select value={get("source")} onChange={(e) => set({ source: e.target.value })} className="sm:w-48" aria-label="Found in">
              <option value="">Found anywhere</option>
              {Object.entries(SOURCE_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No non-conformance reports found.</p>}
      />}
      {adding && <NcrDialog onClose={() => setAdding(false)} onDone={(id) => navigate(`/qc/ncr/${id}`)} />}
    </>
  );
}

export interface NcrFrom {
  source: Source;
  qcInspectionId?: string;
  processInspectionId?: string;
  /** Number of the inspection it is raised on. */
  label: string;
  workOrder?: Picked | null;
}

export function NcrDialog({ ncr, from, onClose, onDone }: { ncr?: Ncr; from?: NcrFrom; onClose: () => void; onDone?: (id: string) => void }) {
  const [form, setForm] = useState({
    source: (ncr?.source ?? from?.source ?? "") as Source | "",
    severity: ncr?.severity ?? ("MAJOR" as Severity),
    title: ncr?.title ?? "",
    description: ncr?.description ?? "",
    qty: ncr?.qty ?? "",
    uom: ncr?.uom ?? "",
    customerName: ncr?.customerName ?? "",
    customerRef: ncr?.customerRef ?? "",
    containment: ncr?.containment ?? "",
    rootCause: ncr?.rootCause ?? "",
  });
  const [wo, setWo] = useState<Picked | null>(from?.workOrder ?? null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const customer = form.source === "CUSTOMER";
  const customerHint = useMasterHint("customerName", form.customerName);
  return (
    <FormDialog<Ncr>
      title={ncr ? `Edit ${ncr.ncrNo}` : "New NCR"}
      description={from ? `Raised on ${from.label}` : undefined}
      size="lg"
      refresh={["qc"]}
      onClose={onClose}
      onDone={(r) => onDone?.(r.id)}
      done={(r) => `${r.ncrNo} saved.`}
      onSave={() => {
        const { source, rootCause, ...rest } = form;
        return ncr ? api.patch(`/qc/ncrs/${ncr.id}`, { ...rest, rootCause }) : api.post("/qc/ncrs", { ...rest, source, workOrderId: wo?.id ?? null, qcInspectionId: from?.qcInspectionId, processInspectionId: from?.processInspectionId });
      }}
    >
      {(field) => (
        <>
          <Field label="Found in" required error={field("source")}>
            {(p) => (
              <Select {...p} value={form.source} disabled={!!ncr || !!from} onChange={set("source")}>
                <option value="">Choose…</option>
                {Object.entries(SOURCE_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Severity" required error={field("severity")}>
            {(p) => (
              <Select {...p} value={form.severity} onChange={set("severity")}>
                <option value="MINOR">Minor</option>
                <option value="MAJOR">Major</option>
                <option value="CRITICAL">Critical</option>
              </Select>
            )}
          </Field>
          <Field label="Title" required error={field("title")} className="sm:col-span-2">
            {(p) => <Input {...p} value={form.title} onChange={set("title")} placeholder="e.g. Cyan too dark on roll 3" />}
          </Field>
          <Field label="What is wrong" required error={field("description")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={3} value={form.description} onChange={set("description")} />}
          </Field>
          {customer && (
            <>
              <Field label="Customer" required error={field("customerName")} hint={customerHint}>
                {(p) => (
                  <>
                    <Input {...p} list={CUSTOMER_NAMES_LIST} value={form.customerName} onChange={set("customerName")} />
                    <CustomerNameOptions />
                  </>
                )}
              </Field>
              <Field label="Customer's reference" error={field("customerRef")}>
                {(p) => <Input {...p} value={form.customerRef} onChange={set("customerRef")} />}
              </Field>
            </>
          )}
          {!ncr && <JobOrderField value={wo} onChange={setWo} error={field("workOrderId")} hint="When it is about one job" />}
          <div className="grid grid-cols-[1fr_9rem] gap-2">
            <Field label="Quantity affected" error={field("qty")}>
              {(p) => <Input {...p} inputMode="decimal" value={form.qty} onChange={set("qty")} />}
            </Field>
            <Field label="Unit" error={field("uom")}>
              {(p) => <UomSelect {...p} value={form.uom} placeholder="—" onChange={(uom) => setForm((f) => ({ ...f, uom }))} />}
            </Field>
          </div>
          <Field label="Done at once" hint="What was stopped, held or sorted straight away" error={field("containment")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={form.containment} onChange={set("containment")} />}
          </Field>
          {ncr && (
            <Field label="Root cause" hint="Needed before the NCR can be closed" error={field("rootCause")} className="sm:col-span-2">
              {(p) => <Textarea {...p} rows={3} value={form.rootCause} onChange={set("rootCause")} />}
            </Field>
          )}
        </>
      )}
    </FormDialog>
  );
}

type Dialogs = { kind: "edit" } | { kind: "action" } | { kind: "done"; action: Action } | { kind: "close" } | { kind: "cancel" } | null;

const Block = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt className="text-xs font-medium text-muted">{label}</dt>
    <dd className="mt-0.5 whitespace-pre-line">{children}</dd>
  </div>
);

/** `id` when shown inside a user journey, else from the route. */
export function NcrDetailPage({ id: given }: { id?: string } = {}) {
  const params = useParams();
  const id = given ?? params.id ?? "";
  const { can, session } = useAuth();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const found = useQuery({ queryKey: ["qc", "ncrs", "detail", id], queryFn: () => api.get<Ncr>(`/qc/ncrs/${id}`) });
  if (found.isPending) return <LoadingState />;
  if (found.error) return <ErrorState error={found.error} onRetry={() => void found.refetch()} />;
  const n = found.data;
  const open = n.status === "OPEN" || n.status === "ACTION";
  const manage = open && can("qc.ncr.manage");
  const close = () => setDialog(null);
  const inspection = n.qcInspection ? { no: n.qcInspection.inspNo, to: `/qc/${n.qcInspection.type.toLowerCase()}-check-in-out/${n.qcInspection.id}` } : n.processInspection ? { no: n.processInspection.inspNo, to: `/qc/in-process-inspection/${n.processInspection.id}` } : null;
  return (
    <>
      <PageHeader
        title={n.ncrNo}
        description={n.title}
        crumbs={[{ label: "QC" }, { label: "NCR / CAPA", to: "/qc/ncr" }, { label: n.ncrNo }]}
        actions={
          <>
            {manage && <Button onClick={() => setDialog({ kind: "edit" })}>Edit</Button>}
            {open && can("qc.ncr.close") && <Button onClick={() => setDialog({ kind: "cancel" })}>Cancel NCR</Button>}
            {open && can("qc.ncr.close") && (
              <Button variant="primary" onClick={() => setDialog({ kind: "close" })}>
                Close NCR
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="Problem" actions={<StatusBadge kind="ncr" value={n.status} />}>
          <dl className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge kind="severity" value={n.severity} /> {SOURCE_LABEL[n.source]}
            </div>
            <Block label="What is wrong">{n.description}</Block>
            {n.customerName && <Block label="Customer">{[n.customerName, n.customerRef].filter(Boolean).join(", ")}</Block>}
            {n.workOrder && (
              <Block label="Job Order">
                <Link to={`/planning/job-order/${n.workOrder.id}`} className="text-primary hover:underline">
                  {n.workOrder.woNo}
                </Link>
              </Block>
            )}
            {inspection && (
              <Block label="Inspection">
                <Link to={inspection.to} className="text-primary hover:underline">
                  {inspection.no}
                </Link>
              </Block>
            )}
            {n.qty && (
              <Block label="Quantity affected">
                {formatQty(n.qty)} {n.uom}
              </Block>
            )}
            {n.containment && <Block label="Done at once">{n.containment}</Block>}
            <Block label="Root cause">{n.rootCause ?? <span className="text-muted">Not recorded yet</span>}</Block>
            <Block label="Raised">
              {formatDateTime(n.raisedAt)}
              {n.raisedBy && `, ${n.raisedBy}`}
            </Block>
            {n.closedAt && (
              <Block label={n.status === "CANCELLED" ? "Cancelled" : "Closed"}>
                {formatDateTime(n.closedAt)}
                {n.closedBy && `, ${n.closedBy}`}: {n.closureNote}
              </Block>
            )}
          </dl>
        </Card>
        <Card
          title="Actions"
          actions={
            manage && (
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ kind: "action" })}>
                Add action
              </Button>
            )
          }
        >
          {n.actions.length ? (
            <ul className="divide-y divide-line text-sm">
              {n.actions.map((a) => (
                <li key={a.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <p>{a.description}</p>
                    {a.completedAt ? <Badge tone="success">Done</Badge> : a.overdue ? <Badge tone="danger">Overdue</Badge> : <Badge tone="warning">To do</Badge>}
                  </div>
                  <p className="text-xs text-muted">
                    {a.kind === "CORRECTIVE" ? "Corrective" : "Preventive"}, {a.owner}, due {formatDate(a.dueDate)}
                  </p>
                  {a.completedAt && (
                    <p className="text-xs">
                      {formatDateTime(a.completedAt)}, {a.completedBy}: {a.completionNote}
                    </p>
                  )}
                  {open && !a.completedAt && (can("qc.ncr.manage") || a.ownerId === session?.user.id) && (
                    <Button size="sm" onClick={() => setDialog({ kind: "done", action: a })}>
                      Mark as done
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No action yet. At least one is needed to close the NCR.</p>
          )}
        </Card>
      </div>
      <div className="mt-4">
        <PhotoEvidence target={{ ncrId: n.id }} />
      </div>
      {dialog?.kind === "edit" && <NcrDialog ncr={n} onClose={close} />}
      {dialog?.kind === "action" && <ActionDialog ncr={n} onClose={close} />}
      {dialog?.kind === "done" && <NoteDialog title="Mark as done" label="What was done" path={`/qc/ncrs/${n.id}/actions/${dialog.action.id}/complete`} confirm="Done" done="Action done." onClose={close} />}
      {dialog?.kind === "close" && <NoteDialog title={`Close ${n.ncrNo}`} label="How was it checked that it worked?" path={`/qc/ncrs/${n.id}/close`} confirm="Close NCR" done={`${n.ncrNo} closed.`} onClose={close} />}
      {dialog?.kind === "cancel" && <NoteDialog title={`Cancel ${n.ncrNo}?`} label="Reason" path={`/qc/ncrs/${n.id}/cancel`} confirm="Cancel NCR" tone="danger" done={`${n.ncrNo} cancelled.`} onClose={close} />}
    </>
  );
}

function NoteDialog({ title, label, path, confirm, done, tone, onClose }: { title: string; label: string; path: string; confirm: string; done: string; tone?: "danger"; onClose: () => void }) {
  const [note, setNote] = useState("");
  return (
    <FormDialog title={title} confirmLabel={confirm} tone={tone} done={done} refresh={["qc"]} onClose={onClose} onSave={() => api.post(path, { note })}>
      {(field) => (
        <Field label={label} required error={field("note")} className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      )}
    </FormDialog>
  );
}

function ActionDialog({ ncr, onClose }: { ncr: Ncr; onClose: () => void }) {
  const owners = useQuery({ queryKey: ["qc", "ncr-owners"], queryFn: () => api.get<{ id: string; fullName: string }[]>("/qc/ncrs/owners") });
  const [form, setForm] = useState({ kind: "CORRECTIVE", description: "", ownerId: "", dueDate: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <FormDialog title="Add action" done="Action added." refresh={["qc"]} onClose={onClose} onSave={() => api.post(`/qc/ncrs/${ncr.id}/actions`, form)}>
      {(field) => (
        <>
          <Field label="Type" required error={field("kind")} className="sm:col-span-2">
            {(p) => (
              <Select {...p} value={form.kind} onChange={set("kind")}>
                <option value="CORRECTIVE">Corrective: fixes this problem</option>
                <option value="PREVENTIVE">Preventive: stops it happening again</option>
              </Select>
            )}
          </Field>
          <Field label="Action" required error={field("description")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={3} value={form.description} onChange={set("description")} />}
          </Field>
          <Field label="Who does it" required error={field("ownerId")}>
            {(p) => (
              <Select {...p} value={form.ownerId} onChange={set("ownerId")}>
                <option value="">Choose…</option>
                {owners.data?.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.fullName}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Due" required error={field("dueDate")}>
            {(p) => <Input {...p} type="date" value={form.dueDate} onChange={set("dueDate")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}
