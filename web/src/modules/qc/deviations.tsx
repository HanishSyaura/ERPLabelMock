import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { DataTable, SearchInput, type Column } from "@/components/common";
import { useUrlFilters } from "@/components/forms";
import { Badge, Button, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useFormError } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";

/** Deviations / customer concessions (server: qc/deviation.routes.ts). */
export interface Deviation {
  id: string;
  devNo: string;
  status: "REQUESTED" | "APPROVED" | "REJECTED";
  workOrder: { id: string; woNo: string } | null;
  inspection: { id: string; inspNo: string; type: string } | null;
  ncr: { id: string; ncrNo: string } | null;
  description: string;
  customerRef: string | null;
  qtyLimit: string | null;
  uom: string | null;
  validUntil: string | null;
  expired: boolean;
  requestedAt: string;
  requestedBy: string | null;
  mine: boolean;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

const TONE = { REQUESTED: "warning", APPROVED: "success", REJECTED: "neutral" } as const;
const LABEL = { REQUESTED: "Waiting", APPROVED: "Approved", REJECTED: "Rejected" } as const;
export const DeviationBadge = ({ d }: { d: Pick<Deviation, "status" | "expired"> }) => (d.status === "APPROVED" && d.expired ? <Badge tone="neutral">Expired</Badge> : <Badge tone={TONE[d.status]}>{LABEL[d.status]}</Badge>);

export function DeviationsTab() {
  const { can } = useAuth();
  const { get, set, page } = useUrlFilters();
  const [adding, setAdding] = useState(false);
  const p = { page, q: get("q"), status: get("status") };
  const list = useQuery({ queryKey: ["qc", "deviations", p], queryFn: () => api.list<Deviation>(`/qc/deviations${qs(p)}`), placeholderData: (prev) => prev });
  const openId = get("open");
  const open = list.data?.data.find((d) => d.id === openId) ?? null;
  const columns: Column<Deviation>[] = [
    { key: "no", header: "Deviation", cell: (d) => <span className="font-medium whitespace-nowrap">{d.devNo}</span> },
    {
      key: "what",
      header: "What differs",
      cell: (d) => (
        <div className="min-w-0">
          <p className="line-clamp-2">{d.description}</p>
          <p className="text-xs text-muted">{[d.workOrder?.woNo, d.inspection?.inspNo, d.ncr?.ncrNo, d.customerRef && `customer ref. ${d.customerRef}`].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    { key: "limit", header: "Limit", hideOnMobile: true, cell: (d) => [d.qtyLimit && `${formatQty(d.qtyLimit)} ${d.uom ?? ""}`, d.validUntil && `until ${formatDate(d.validUntil)}`].filter(Boolean).join(", ") || "—" },
    { key: "asked", header: "Asked", hideOnMobile: true, cell: (d) => `${formatDate(d.requestedAt)}${d.requestedBy ? `, ${d.requestedBy}` : ""}` },
    { key: "status", header: "Status", cell: (d) => <DeviationBadge d={d} /> },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(d) => d.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(x) => set({ page: String(x) })}
        onRowClick={(d) => set({ open: d.id })}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Deviation, description, customer ref." />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              <option value="REQUESTED">Waiting</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
            </Select>
            {can("qc.deviation.request") && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                Ask for a deviation
              </Button>
            )}
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No deviations found.</p>}
      />
      {adding && <DeviationDialog onClose={() => setAdding(false)} />}
      {open && <DeviationView d={open} onClose={() => set({ open: "" })} />}
    </>
  );
}

/** Ask for a deviation; `from` fills the record it is about. */
export function DeviationDialog({ from, onClose, onDone }: { from?: { workOrderId?: string; inspectionId?: string; ncrId?: string; label: string }; onClose: () => void; onDone?: (id: string, devNo: string) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { field, handle } = useFormError();
  const [form, setForm] = useState({ description: "", customerRef: "", qtyLimit: "", uom: "", validUntil: "" });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<{ id: string; devNo: string }>("/qc/deviations", { ...from, label: undefined, description: form.description, customerRef: form.customerRef || null, qtyLimit: form.qtyLimit || null, uom: form.uom || null, validUntil: form.validUntil || null });
      await qc.invalidateQueries({ queryKey: ["qc"] });
      toast.success(`${r.devNo} sent to QC for a decision.`);
      if (onDone) onDone(r.id, r.devNo);
      else onClose();
    } catch (err) {
      handle(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Ask for a deviation"
      description={`${from ? `For ${from.label}. ` : ""}Permission to make or ship something that differs from the Master Card. QC decides; it never changes a lot by itself.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="deviation-form" loading={busy}>
            Send to QC
          </Button>
        </>
      }
    >
      <form id="deviation-form" onSubmit={(e) => void submit(e)} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="What differs, and why it is acceptable" required className="sm:col-span-2" error={field("description")}>
          {(p) => <Textarea {...p} rows={3} value={form.description} onChange={set("description")} />}
        </Field>
        <Field label="Customer concession ref." hint="Keyed in from Sales, if the customer agreed" className="sm:col-span-2" error={field("customerRef")}>
          {(p) => <Input {...p} value={form.customerRef} onChange={set("customerRef")} />}
        </Field>
        <Field label="Up to quantity" error={field("qtyLimit")}>{(p) => <Input {...p} inputMode="decimal" value={form.qtyLimit} onChange={set("qtyLimit")} />}</Field>
        <Field label="Unit" error={field("uom")}>{(p) => <Input {...p} value={form.uom} onChange={set("uom")} placeholder="PCS" />}</Field>
        <Field label="Last day" hint="Empty = no end date" className="sm:col-span-2" error={field("validUntil")}>
          {(p) => <Input {...p} type="date" value={form.validUntil} onChange={set("validUntil")} />}
        </Field>
      </form>
    </Dialog>
  );
}

function DeviationView({ d, onClose }: { d: Deviation; onClose: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const { field, handle } = useFormError();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "APPROVED" | "REJECTED") => {
    setBusy(true);
    try {
      await api.post(`/qc/deviations/${d.id}/decision`, { decision, note });
      await qc.invalidateQueries({ queryKey: ["qc"] });
      toast.success(`${d.devNo} ${decision.toLowerCase()}.`);
      onClose();
    } catch (err) {
      handle(err);
    } finally {
      setBusy(false);
    }
  };
  const decider = d.status === "REQUESTED" && can("qc.deviation.approve") && !d.mine;
  return (
    <Dialog
      open
      onClose={onClose}
      title={d.devNo}
      footer={
        decider ? (
          <>
            <Button onClick={() => void decide("REJECTED")} loading={busy}>
              Reject
            </Button>
            <Button variant="primary" onClick={() => void decide("APPROVED")} loading={busy}>
              Approve
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      <div className="space-y-3 text-sm">
        <DeviationBadge d={d} />
        <p className="whitespace-pre-line">{d.description}</p>
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
          {d.workOrder && (
            <>
              <dt className="text-muted">Job Order</dt>
              <dd>
                <Link className="link" to={`/planning/job-order/${d.workOrder.id}`}>
                  {d.workOrder.woNo}
                </Link>
              </dd>
            </>
          )}
          {d.inspection && (
            <>
              <dt className="text-muted">Inspection</dt>
              <dd>
                <Link className="link" to={`/qc/${d.inspection.type.toLowerCase()}-check-in-out/${d.inspection.id}`}>
                  {d.inspection.inspNo}
                </Link>
              </dd>
            </>
          )}
          {d.ncr && (
            <>
              <dt className="text-muted">NCR</dt>
              <dd>
                <Link className="link" to={`/qc/ncr/${d.ncr.id}`}>
                  {d.ncr.ncrNo}
                </Link>
              </dd>
            </>
          )}
          <dt className="text-muted">Customer ref.</dt>
          <dd>{d.customerRef ?? "—"}</dd>
          <dt className="text-muted">Up to</dt>
          <dd>{d.qtyLimit ? `${formatQty(d.qtyLimit)} ${d.uom ?? ""}` : "No limit"}</dd>
          <dt className="text-muted">Last day</dt>
          <dd>{d.validUntil ? formatDate(d.validUntil) : "No end date"}</dd>
          <dt className="text-muted">Asked</dt>
          <dd>{[formatDateTime(d.requestedAt), d.requestedBy].filter(Boolean).join(", ")}</dd>
          {d.decidedAt && (
            <>
              <dt className="text-muted">Decided</dt>
              <dd>
                {[formatDateTime(d.decidedAt), d.decidedBy].filter(Boolean).join(", ")}
                {d.decisionNote && <span className="block">{d.decisionNote}</span>}
              </dd>
            </>
          )}
        </dl>
        {decider && <Field label="Reason" required error={field("note")}>{(p) => <Textarea {...p} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>}
        {d.status === "REQUESTED" && d.mine && <p className="text-muted">Somebody else in QC decides a deviation you asked for.</p>}
      </div>
    </Dialog>
  );
}

/** Approved, still valid deviations a use-as-is decision on this Job Order may rely on. */
export function useUsableDeviations(workOrderId: string | null | undefined, enabled: boolean) {
  return useQuery({ queryKey: ["qc", "deviations", "usable", workOrderId], queryFn: () => api.get<Deviation[]>(`/qc/deviations${qs({ usable: "1", workOrderId: workOrderId ?? undefined, page: 1, pageSize: 50 })}`), enabled });
}
