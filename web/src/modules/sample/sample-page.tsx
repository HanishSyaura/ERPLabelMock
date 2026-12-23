import { useQuery } from "@tanstack/react-query";
import { Check, Plus, Star, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { FormDialog, LookupField, useUrlFilters, type Picked } from "@/components/forms";
import { Badge, Button, Card, Field, Input, Select, Textarea, type Tone } from "@/components/ui";
import { SHOW_CUSTOMER_APPROVAL } from "@/config/features";
import { api, qs } from "@/lib/api";
import { cn, formatDate, formatDateTime, formatQty, humanize } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { rev, useUoms } from "@/modules/bom/api";
import { CUSTOMER_NAMES_LIST, CustomerNameOptions, useMasterHint } from "@/modules/master-data/reference-pickers";
import { type FileInfo } from "@/modules/bom/api";
import { AddFileDialog, FileList, SetupLabelDialog, UploadPick, VariantDialog, VariantList, useSamplePeople, type SampleFile, type Variant } from "./sample-extras";

/**
 * Sample › Sample Request: what somebody asked a sample for, and its rounds.
 * A round = one Master Card revision (a draft is frozen for it) made as a
 * sample Job Order on the normal shop floor, approved inside, sent to the
 * customer and answered. The approved round is the golden sample.
 * Rules live on the server (sample.service.ts).
 */

type Source = "CUSTOMER" | "INTERNAL";
type Status = "REQUESTED" | "ACCEPTED" | "DECLINED" | "APPROVED" | "CANCELLED";
type Stage = "WAITING_APPROVAL" | "DEVELOPMENT" | "PRODUCTION" | "INTERNAL_CHECK" | "READY_TO_SEND" | "WITH_CUSTOMER" | "NEW_ROUND" | "APPROVED" | "DECLINED" | "CANCELLED";
type RoundStatus = "IN_PRODUCTION" | "INTERNAL_PASSED" | "INTERNAL_FAILED" | "SENT" | "APPROVED" | "REJECTED" | "CANCELLED";
type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";

interface RequestRow {
  id: string;
  requestNo: string;
  source: Source;
  reason: string;
  sampleType: string;
  product: { id: string; productCode: string; name: string } | null;
  description: string;
  customerName: string | null;
  customerRef: string | null;
  quantity: string;
  uom: string;
  requiredDate: string | null;
  priority: Priority;
  status: Status;
  stage: Stage;
  roundCount: number;
  latestRound: { roundNo: number; status: RoundStatus; woNo: string } | null;
  createdAt: string;
}
interface Aspect {
  aspect: string;
  ok: boolean;
  comment: string | null;
}
interface Round {
  id: string;
  roundNo: number;
  status: RoundStatus;
  golden: boolean;
  card: { id: string; revisionNo: number; status: string; colours: { index: number; name: string }[] };
  plannedVariants: number | null;
  variants: Variant[];
  files: SampleFile[];
  pjo: { id: string; pjoNo: string; status: string };
  workOrder: { id: string; woNo: string; status: string; steps: { seq: number; process: string; status: string; goodQty: string; rejectQty: string }[] };
  quantity: string;
  made: string;
  uom: string;
  note: string | null;
  startedAt: string;
  startedBy: string | null;
  inspections: { id: string; inspNo: string; type: string; status: string; result: string | null }[];
  processInspections: { id: string; inspNo: string; kind: string; result: string }[];
  internal: { at: string; by: string | null; note: string | null; passed: boolean } | null;
  sent: { at: string; by: string | null; quantity: string; via: string | null; trackingNo: string | null; note: string | null; receivedOn: string | null; receivedBy: string | null } | null;
  answer: { decision: RoundStatus; approverType: "CUSTOMER" | "SALES_ON_BEHALF"; salesUser: string | null; authorityRef: string | null; chosenVariant: string | null; decidedBy: string | null; decidedOn: string | null; reference: string | null; feedback: string | null; evaluation: Aspect[] | null; recordedBy: string | null; recordedAt: string } | null;
  cancelled: { at: string; reason: string | null } | null;
}
interface RequestDetail extends RequestRow {
  requirements: string | null;
  createdBy: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  closedAt: string | null;
  closedBy: string | null;
  closeReason: string | null;
  cards: { id: string; revisionNo: number; status: "DRAFT" | "SAMPLE" | "RELEASED" }[];
  rounds: Round[];
  files: SampleFile[];
  customer: { id: string; code: string; name: string; salesMayApproveSample: boolean } | null;
}

const SOURCE: Record<Source, string> = { CUSTOMER: "Customer", INTERNAL: "Internal" };
const REASON: Record<string, string> = { NEW_PRODUCT: "New product", ARTWORK_REVISION: "Artwork revision", COLOUR_MATCHING: "Colour matching", MATERIAL_CHANGE: "Material change", RFID: "RFID", OTHER: "Other" };
const TYPE: Record<string, string> = {
  ARTWORK: "Artwork sample",
  COLOUR_PROOF: "Colour proof",
  MATERIAL: "Material sample",
  PRINTING: "Printing sample",
  FINISHING: "Finishing sample",
  DIE_CUT: "Die-cut sample",
  ADHESIVE: "Adhesive sample",
  PRE_PRODUCTION: "Pre-production sample",
  RFID_FUNCTION: "RFID functional sample",
  RFID_ENCODING: "RFID encoding sample",
};
const STATUS: Record<Status, string> = { REQUESTED: "Waiting for approval", ACCEPTED: "Open", DECLINED: "Declined", APPROVED: "Approved", CANCELLED: "Cancelled" };
const STAGE: Record<Stage, [string, Tone]> = {
  WAITING_APPROVAL: ["Waiting for approval", "warning"],
  DEVELOPMENT: ["To make", "info"],
  PRODUCTION: ["In production", "info"],
  INTERNAL_CHECK: ["To approve inside", "warning"],
  READY_TO_SEND: ["To send", "warning"],
  WITH_CUSTOMER: ["With the customer", "primary"],
  NEW_ROUND: ["Needs a new round", "danger"],
  APPROVED: ["Approved", "success"],
  DECLINED: ["Declined", "neutral"],
  CANCELLED: ["Cancelled", "neutral"],
};
const ROUND: Record<RoundStatus, [string, Tone]> = {
  IN_PRODUCTION: ["In production", "info"],
  INTERNAL_PASSED: ["Approved inside", "primary"],
  INTERNAL_FAILED: ["Failed inside", "danger"],
  SENT: ["With the customer", "primary"],
  APPROVED: ["Approved", "success"],
  REJECTED: ["Rejected by the customer", "danger"],
  CANCELLED: ["Cancelled", "neutral"],
};
const ASPECTS: Record<string, string> = { ARTWORK: "Artwork", COLOUR: "Colour", MATERIAL: "Material", PRINTING: "Printing", DIE_CUT: "Die cut", FINISHING: "Finishing", ADHESIVE: "Adhesive", RFID: "RFID" };
const OPEN_ROUND: RoundStatus[] = ["IN_PRODUCTION", "INTERNAL_PASSED", "SENT"];
const REFRESH = ["samples", "products", "work-orders", "pjos", "approvals"];
const qtyText = (v: string, uom: string) => `${formatQty(v)} ${uom}`;
const ResultBadge = ({ result }: { result: string }) => <Badge tone={result === "PASS" ? "success" : result === "FAIL" ? "danger" : "neutral"}>{humanize(result)}</Badge>;
const options = (m: Record<string, string>) =>
  Object.entries(m).map(([k, l]) => (
    <option key={k} value={k}>
      {l}
    </option>
  ));

export function SampleRequestPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const p = { page, q: get("q"), status: get("status") || "OPEN", sampleType: get("type"), source: get("source") };
  const list = useQuery({ queryKey: ["samples", p], queryFn: () => api.list<RequestRow>(`/samples${qs({ ...p, status: p.status === "ALL" ? "" : p.status })}`), placeholderData: (prev) => prev });
  const [adding, setAdding] = useState(false);
  const columns: Column<RequestRow>[] = [
    {
      key: "no",
      header: "Request",
      cell: (r) => (
        <div>
          <p className="font-medium whitespace-nowrap">{r.requestNo}</p>
          <p className="text-xs text-muted">{TYPE[r.sampleType]}</p>
        </div>
      ),
    },
    {
      key: "what",
      header: "Sample",
      cell: (r) => (
        <div className="min-w-0">
          <p className="line-clamp-2 max-w-sm">{r.description}</p>
          <p className="text-xs text-muted">{r.product ? `${r.product.productCode}, ${r.product.name}` : "No label chosen yet"}</p>
        </div>
      ),
    },
    { key: "for", header: "For", hideOnMobile: true, cell: (r) => (r.source === "CUSTOMER" ? r.customerName : "Internal") },
    { key: "qty", header: "Quantity", hideOnMobile: true, cell: (r) => <span className="whitespace-nowrap">{qtyText(r.quantity, r.uom)}</span> },
    { key: "due", header: "Required", hideOnMobile: true, cell: (r) => (r.requiredDate ? formatDate(r.requiredDate) : "—") },
    {
      key: "stage",
      header: "Where it stands",
      cell: (r) => (
        <div>
          <Badge tone={STAGE[r.stage][1]}>{STAGE[r.stage][0]}</Badge>
          {r.latestRound && <p className="mt-1 text-xs text-muted">Round {r.latestRound.roundNo}, {r.latestRound.woNo}</p>}
        </div>
      ),
    },
  ];
  return (
    <>
      <PageHeader
        title="Sample Request"
        description="Samples asked for by customers or inside, from the request to the approved (golden) sample."
        crumbs={[{ label: "Sample" }, { label: "Sample Request" }]}
        actions={
          can("sample.manage") && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              New request
            </Button>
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
        onRowClick={(r) => navigate(`/sample/sample-request/${r.id}`)}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Request, label, customer" />
            <Select value={p.status} onChange={(e) => set({ status: e.target.value })} className="sm:w-48" aria-label="Status">
              <option value="OPEN">Open</option>
              <option value="ALL">All</option>
              {options(STATUS)}
            </Select>
            <Select value={get("type")} onChange={(e) => set({ type: e.target.value })} className="sm:w-52" aria-label="Sample type">
              <option value="">All sample types</option>
              {options(TYPE)}
            </Select>
            <Select value={get("source")} onChange={(e) => set({ source: e.target.value })} className="sm:w-40" aria-label="Asked by">
              <option value="">Anybody</option>
              {options(SOURCE)}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No sample requests found.</p>}
      />
      {adding && <RequestDialog onClose={() => setAdding(false)} onDone={(id) => navigate(`/sample/sample-request/${id}`)} />}
    </>
  );
}

export function RequestDialog({ request, onClose, onDone }: { request?: RequestDetail; onClose: () => void; onDone?: (id: string) => void }) {
  const uoms = useUoms();
  const [label, setLabel] = useState<Picked | null>(request?.product ? { id: request.product.id, label: request.product.productCode, hint: request.product.name } : null);
  const [form, setForm] = useState({
    source: request?.source ?? "CUSTOMER",
    reason: request?.reason ?? "NEW_PRODUCT",
    sampleType: request?.sampleType ?? "PRE_PRODUCTION",
    description: request?.description ?? "",
    customerName: request?.customerName ?? "",
    customerRef: request?.customerRef ?? "",
    quantity: request?.quantity ?? "",
    uom: request?.uom ?? "PCS",
    requiredDate: request?.requiredDate ?? "",
    priority: request?.priority ?? "NORMAL",
    requirements: request?.requirements ?? "",
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const locked = !!request && request.roundCount > 0;
  const payload = { ...form, productId: label?.id ?? null };
  const customerHint = useMasterHint("customerName", form.customerName, label ? undefined : "Filled from the label when you choose one.");
  /** Choosing the label fills an empty customer with the product's customer. */
  const pickLabel = async (next: Picked | null) => {
    setLabel(next);
    if (!next || form.customerName.trim()) return;
    const info = await api.get<{ customerName: string | null }>(`/products/${next.id}/artwork-revisions`).catch(() => null);
    if (info?.customerName) setForm((f) => (f.customerName.trim() ? f : { ...f, customerName: info.customerName! }));
  };
  return (
    <FormDialog<{ id: string; requestNo?: string }>
      title={request ? `Edit ${request.requestNo}` : "New sample request"}
      description={request ? undefined : "Somebody who may approve accepts or declines it; then rounds can be made."}
      size="lg"
      confirmLabel={request ? "Save" : "Register request"}
      refresh={REFRESH}
      onClose={onClose}
      done={(r) => (r.requestNo ? `${r.requestNo} registered.` : "Request saved.")}
      onDone={(r) => onDone?.(r.id)}
      onSave={() => (request ? api.patch(`/samples/${request.id}`, payload) : api.post("/samples", payload))}
    >
      {(field) => (
        <>
          <Field label="Asked by" required error={field("source")}>
            {(p) => (
              <Select {...p} value={form.source} onChange={set("source")}>
                {options(SOURCE)}
              </Select>
            )}
          </Field>
          <Field label="Sample type" required error={field("sampleType")}>
            {(p) => (
              <Select {...p} value={form.sampleType} onChange={set("sampleType")}>
                {options(TYPE)}
              </Select>
            )}
          </Field>
          <Field label="Why" required error={field("reason")}>
            {(p) => (
              <Select {...p} value={form.reason} onChange={set("reason")}>
                {options(REASON)}
              </Select>
            )}
          </Field>
          <Field label="Priority" error={field("priority")}>
            {(p) => (
              <Select {...p} value={form.priority} onChange={set("priority")}>
                {options({ LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" })}
              </Select>
            )}
          </Field>
          {locked ? (
            <Field label="Label" hint="Can't change once a round was made." className="sm:col-span-2">
              {(p) => <Input {...p} value={label ? `${label.label}, ${label.hint ?? ""}` : ""} disabled />}
            </Field>
          ) : (
            <LookupField
              label="Label"
              placeholder="Part Code or name"
              hint="The finished-good part whose Master Card the sample is made from. For a new product, create the part first or choose it later."
              className="sm:col-span-2"
              value={label}
              onChange={pickLabel}
              error={field("productId")}
              queryKey="product"
              search={async (q) => (await api.list<{ id: string; productCode: string; name: string }>(`/products${qs({ page: 1, pageSize: 10, q, status: "ACTIVE" })}`)).data.map((x) => ({ id: x.id, label: x.productCode, hint: x.name }))}
            />
          )}
          <Field label="What is wanted" required error={field("description")} className="sm:col-span-2">
            {(p) => <Input {...p} value={form.description} onChange={set("description")} placeholder="e.g. Juice label on new PP film, 2 colours" />}
          </Field>
          <Field label="Customer" required={form.source === "CUSTOMER"} error={field("customerName")} hint={customerHint}>
            {(p) => (
              <>
                <Input {...p} list={CUSTOMER_NAMES_LIST} value={form.customerName} onChange={set("customerName")} />
                <CustomerNameOptions />
              </>
            )}
          </Field>
          <Field label="Customer reference" error={field("customerRef")} hint="Their request, e-mail or PO">
            {(p) => <Input {...p} value={form.customerRef} onChange={set("customerRef")} />}
          </Field>
          <div className="grid grid-cols-[1fr_7rem] gap-2">
            <Field label="Quantity" required error={field("quantity")}>
              {(p) => <Input {...p} inputMode="decimal" value={form.quantity} onChange={set("quantity")} />}
            </Field>
            <Field label="Unit" required error={field("uom")}>
              {(p) => (
                <Select {...p} value={form.uom} onChange={set("uom")}>
                  {(uoms.data ?? [{ code: form.uom, label: form.uom }]).map((u) => (
                    <option key={u.code} value={u.code}>
                      {u.code}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Required by" error={field("requiredDate")}>
            {(p) => <Input {...p} type="date" value={form.requiredDate} onChange={set("requiredDate")} />}
          </Field>
          <Field label="Requirements" error={field("requirements")} className="sm:col-span-2" hint="What the sample must show or pass: colour target, material, adhesion, RFID read range …">
            {(p) => <Textarea {...p} rows={3} value={form.requirements} onChange={set("requirements")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

type DialogState =
  | { kind: "edit" | "decide" | "cancel" | "round" | "file" | "setup" }
  | { kind: "internal" | "dispatch" | "received" | "answer" | "cancelRound" | "variant" | "roundFile"; round: Round }
  | null;

/** `id` when shown inside a user journey, else from the route. */
export function SampleDetailPage({ id: given }: { id?: string } = {}) {
  const params = useParams();
  const id = given ?? params.id ?? "";
  const { can } = useAuth();
  const q = useQuery({ queryKey: ["samples", "detail", id], queryFn: () => api.get<RequestDetail>(`/samples/${id}`) });
  const history = useQuery({ queryKey: ["samples", "history", id], queryFn: () => api.get<{ id: string; occurredAt: string; userName: string | null; action: string; remarks: string | null }[]>(`/samples/${id}/history`) });
  const [dialog, setDialog] = useState<DialogState>(null);
  if (q.isPending) return <LoadingState />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const open = r.status === "REQUESTED" || r.status === "ACCEPTED";
  const openRound = r.rounds.find((x) => OPEN_ROUND.includes(x.status));
  const manage = can("sample.manage");
  const close = () => setDialog(null);
  const facts: [string, ReactNode][] = [
    ["Asked by", r.source === "CUSTOMER" ? `${r.customerName}${r.customerRef ? ` (${r.customerRef})` : ""}` : "Internal"],
    ["Sample type", TYPE[r.sampleType]],
    ["Why", REASON[r.reason]],
    ["Label", r.product ? <Link key="l" to={`/bom/master-card/${r.product.id}`} className="text-primary underline underline-offset-2">{r.product.productCode}, {r.product.name}</Link> : "Not chosen yet"],
    ["Quantity", qtyText(r.quantity, r.uom)],
    ["Required by", r.requiredDate ? formatDate(r.requiredDate) : "—"],
    ["Priority", <StatusBadge key="p" kind="priority" value={r.priority} />],
    ["Registered", `${formatDateTime(r.createdAt)}${r.createdBy ? `, ${r.createdBy}` : ""}`],
    ...(r.decidedAt ? ([[r.status === "DECLINED" ? "Declined" : "Accepted", `${formatDateTime(r.decidedAt)}, ${r.decidedBy ?? ""}${r.decisionNote ? `: ${r.decisionNote}` : ""}`]] as [string, string][]) : []),
    ...(r.status === "CANCELLED" ? ([["Cancelled", `${formatDateTime(r.closedAt!)}, ${r.closedBy ?? ""}: ${r.closeReason ?? ""}`]] as [string, string][]) : []),
  ];
  return (
    <>
      <PageHeader
        title={r.requestNo}
        description={r.description}
        crumbs={[{ label: "Sample" }, { label: "Sample Request", to: "/sample/sample-request" }, { label: r.requestNo }]}
        actions={
          <>
            {open && manage && <Button onClick={() => setDialog({ kind: "edit" })}>Edit</Button>}
            {open && manage && !openRound && <Button onClick={() => setDialog({ kind: "cancel" })}>Cancel request</Button>}
            {r.status === "REQUESTED" && can("sample.accept") && (
              <Button variant="primary" onClick={() => setDialog({ kind: "decide" })}>
                Accept or decline
              </Button>
            )}
            {r.status === "ACCEPTED" && manage && !openRound && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setDialog({ kind: "round" })}>
                {r.rounds.length ? "New round" : "Make the sample"}
              </Button>
            )}
          </>
        }
      />
      <Flow r={r} />
      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 space-y-5">
          <Card title="Request" actions={<Badge tone={STAGE[r.stage][1]}>{STAGE[r.stage][0]}</Badge>}>
            <Facts rows={facts} />
            {r.requirements && (
              <div className="mt-3 border-t border-line pt-3 text-sm">
                <p className="text-muted">Requirements</p>
                <p className="whitespace-pre-wrap">{r.requirements}</p>
              </div>
            )}
          </Card>
          <Card
            title="From the customer"
            actions={
              manage && (
                <span className="flex flex-wrap gap-2">
                  {open && !r.product && can("bom.create") && can("bom.material.manage") && (
                    <Button size="sm" variant="primary" onClick={() => setDialog({ kind: "setup" })}>
                      Set up label
                    </Button>
                  )}
                  <Button size="sm" onClick={() => setDialog({ kind: "file" })}>
                    Add file
                  </Button>
                </span>
              )
            }
          >
            <div className="text-sm">
              <FileList files={r.files} empty="No draft artwork or sample from the customer kept yet." />
            </div>
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          {r.rounds.length === 0 && (
            <Card>
              <p className="py-6 text-center text-sm text-muted">
                {r.status === "REQUESTED" ? "Rounds can be made once the request is accepted." : r.status === "ACCEPTED" ? (r.product ? "No round yet. Make the sample from a Master Card revision of the label." : "Set up the label (new product) or choose it (Edit) before the sample can be made.") : "No sample was made."}
              </p>
            </Card>
          )}
          {r.rounds.length > 1 && <CompareRounds rounds={r.rounds} productId={r.product?.id ?? null} />}
          {r.rounds.map((x) => (
            <RoundCard key={x.id} r={r} round={x} onAction={(kind) => setDialog({ kind, round: x })} />
          ))}
        </div>
      </div>
      <Card title="History" className="mt-5">
        <ul className="divide-y divide-line text-sm">
          {(history.data ?? []).map((h) => (
            <li key={h.id} className="py-2">
              <p>
                <span className="font-medium">{humanize(h.action.replace(/^SAMPLE_/, ""))}</span> <span className="text-muted">{h.userName}</span>
              </p>
              <p className="text-xs text-muted">{formatDateTime(h.occurredAt)}</p>
              {h.remarks && <p className="text-xs">{h.remarks}</p>}
            </li>
          ))}
        </ul>
      </Card>
      {dialog?.kind === "edit" && <RequestDialog request={r} onClose={close} />}
      {dialog?.kind === "decide" && <DecideDialog r={r} onClose={close} />}
      {dialog?.kind === "cancel" && <ReasonDialog title={`Cancel ${r.requestNo}?`} hint="The request is closed without an approved sample." confirm="Cancel request" url={`/samples/${r.id}/cancel`} done={`${r.requestNo} cancelled.`} onClose={close} />}
      {dialog?.kind === "round" && <RoundDialog r={r} onClose={close} />}
      {dialog?.kind === "file" && <AddFileDialog requestId={r.id} onClose={close} />}
      {dialog?.kind === "setup" && <SetupLabelDialog requestId={r.id} description={r.description} customerName={r.customerName} onClose={close} />}
      {dialog?.kind === "roundFile" && <AddFileDialog requestId={r.id} roundId={dialog.round.id} onClose={close} />}
      {dialog?.kind === "variant" && <VariantDialog roundId={dialog.round.id} roundNo={dialog.round.roundNo} colours={dialog.round.card.colours} taken={dialog.round.variants.map((v) => v.code)} onClose={close} />}
      {dialog?.kind === "internal" && <InternalDialog r={r} round={dialog.round} onClose={close} />}
      {dialog?.kind === "dispatch" && <DispatchDialog r={r} round={dialog.round} onClose={close} />}
      {dialog?.kind === "received" && <ReceivedDialog round={dialog.round} onClose={close} />}
      {dialog?.kind === "answer" && <AnswerDialog r={r} round={dialog.round} onClose={close} />}
      {dialog?.kind === "cancelRound" && (
        <ReasonDialog title={`Cancel round ${dialog.round.roundNo}?`} hint={`${dialog.round.workOrder.woNo} stays as it is: cancel or finish it on the Job Order page.`} confirm="Cancel round" url={`/samples/rounds/${dialog.round.id}/cancel`} done="Round cancelled." onClose={close} />
      )}
    </>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The recommended sample workflow, with where this request is. */
function Flow({ r }: { r: RequestDetail }) {
  const latest = r.rounds[0];
  const internal = r.source === "INTERNAL";
  const steps = [
    { label: "Request", done: r.status !== "REQUESTED" },
    { label: "Card and material", done: !!latest },
    { label: "Production", done: !!latest && Number(latest.made) > 0 },
    { label: "Approved inside", done: !!latest?.internal?.passed },
    ...(internal ? [] : [{ label: "Sent to customer", done: !!latest?.sent }, { label: "Customer answer", done: latest?.status === "APPROVED" }]),
    { label: "Golden sample", done: r.status === "APPROVED" },
  ];
  const current = r.status === "DECLINED" || r.status === "CANCELLED" ? -1 : steps.findIndex((s) => !s.done);
  return (
    <ol className="edge lift mb-5 flex flex-wrap gap-x-1 gap-y-2 rounded-lg bg-surface p-3 text-sm" aria-label="Sample workflow">
      {steps.map((s, i) => (
        <li key={s.label} className={cn("flex items-center gap-1.5 rounded-md px-2 py-1", i === current && "bg-warning-soft font-semibold text-warning", s.done && "text-success")}>
          {s.done ? <Check className="size-4" aria-hidden /> : <span className="grid size-4 place-items-center text-xs">{i + 1}</span>}
          {s.label}
        </li>
      ))}
    </ol>
  );
}

function RoundCard({ r, round: o, onAction }: { r: RequestDetail; round: Round; onAction: (kind: "internal" | "dispatch" | "received" | "answer" | "cancelRound" | "variant" | "roundFile") => void }) {
  const { can } = useAuth();
  const manage = can("sample.manage");
  const open = OPEN_ROUND.includes(o.status);
  const actions = (
    <span className="flex flex-wrap gap-2">
      {o.status === "IN_PRODUCTION" && can("sample.approve") && (
        <Button size="sm" variant={Number(o.made) > 0 ? "primary" : "secondary"} onClick={() => onAction("internal")}>
          Pass or fail
        </Button>
      )}
      {o.status === "INTERNAL_PASSED" && manage && (
        <Button size="sm" variant="primary" onClick={() => onAction("dispatch")}>
          Send to customer
        </Button>
      )}
      {o.sent && !o.sent.receivedOn && manage && (
        <Button size="sm" onClick={() => onAction("received")}>
          Record receipt
        </Button>
      )}
      {o.status === "SENT" && manage && (
        <Button size="sm" variant="primary" onClick={() => onAction("answer")}>
          Record the answer
        </Button>
      )}
      {open && manage && (
        <Button size="sm" variant="ghost" onClick={() => onAction("cancelRound")}>
          Cancel round
        </Button>
      )}
    </span>
  );
  const rows: [string, ReactNode][] = [
    ["Master Card", r.product ? <Link key="c" to={`/bom/master-card/${r.product.id}`} className="text-primary underline underline-offset-2">{rev(o.card.revisionNo)}</Link> : rev(o.card.revisionNo)],
    ["Job Order", <Link key="w" to={`/planning/job-order/${o.workOrder.id}`} className="text-primary underline underline-offset-2">{o.workOrder.woNo}</Link>],
    ["Made", `${qtyText(o.made, o.uom)} of ${qtyText(o.quantity, o.uom)}`],
    ["Started", `${formatDateTime(o.startedAt)}${o.startedBy ? `, ${o.startedBy}` : ""}`],
    ...(o.note ? ([["Note", o.note]] as [string, string][]) : []),
  ];
  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          Round {o.roundNo}
          <Badge tone={ROUND[o.status][1]}>{ROUND[o.status][0]}</Badge>
          {o.golden && (
            <Badge tone="success">
              <Star className="mr-1 inline size-3" aria-hidden />
              Golden sample
            </Badge>
          )}
        </span>
      }
      actions={actions}
    >
      <Facts rows={rows} />
      <Section title="Production">
        <ol className="flex flex-wrap gap-2">
          {o.workOrder.steps.map((s) => (
            <li key={s.seq} className="edge rounded-md bg-surface-2 px-2 py-1 text-xs">
              {s.seq}. {s.process}: {qtyText(s.goodQty, o.uom)} good{Number(s.rejectQty) > 0 ? `, ${qtyText(s.rejectQty, o.uom)} reject` : ""}
            </li>
          ))}
        </ol>
      </Section>
      <Section title="Inspection">
        {o.inspections.length + o.processInspections.length === 0 ? (
          <p className="text-muted">None recorded on {o.workOrder.woNo} yet (In-Process Inspection or OQC).</p>
        ) : (
          <ul className="space-y-1">
            {o.processInspections.map((i) => (
              <li key={i.id}>
                <Link to={`/qc/in-process-inspection/${i.id}`} className="text-primary underline underline-offset-2">
                  {i.inspNo}
                </Link>{" "}
                {humanize(i.kind)} <ResultBadge result={i.result} />
              </li>
            ))}
            {o.inspections.map((i) => (
              <li key={i.id}>
                <Link to={`/qc/${i.type === "OQC" ? "oqc" : "iqc"}-check-in-out/${i.id}`} className="text-primary underline underline-offset-2">
                  {i.inspNo}
                </Link>{" "}
                {i.type} {i.result ? <ResultBadge result={i.result} /> : <span className="text-muted">in inspection</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {(o.variants.length > 0 || !!o.plannedVariants || (open && manage && o.card.colours.length > 0)) && (
        <Section title="Colour variants">
          {o.plannedVariants ? <p className="mb-1 text-muted">{o.variants.length} of {o.plannedVariants} measured</p> : null}
          <VariantList variants={o.variants} />
          {open && manage && o.card.colours.length > 0 && (
            <Button size="sm" className="mt-2" onClick={() => onAction("variant")}>
              Add variant
            </Button>
          )}
        </Section>
      )}
      {o.internal && (
        <Section title="Inside">
          <p>
            {o.internal.passed ? "Passed" : "Failed"}, {formatDateTime(o.internal.at)}, {o.internal.by}
          </p>
          {o.internal.note && <p className="text-muted">{o.internal.note}</p>}
        </Section>
      )}
      {o.sent && (
        <Section title="Sent">
          <p>
            {qtyText(o.sent.quantity, o.uom)} on {formatDateTime(o.sent.at)} by {o.sent.via}
            {o.sent.trackingNo ? `, ${o.sent.trackingNo}` : ""}
          </p>
          {o.sent.note && <p className="text-muted">{o.sent.note}</p>}
          <p className="text-muted">{o.sent.receivedOn ? `Received ${formatDate(o.sent.receivedOn)} by ${o.sent.receivedBy}` : "Receipt not confirmed yet"}</p>
        </Section>
      )}
      {o.answer && (
        <Section title="Customer answer">
          <p>
            {o.answer.decision === "APPROVED" ? "Approved" : "Rejected"} by {o.answer.decidedBy}
            {o.answer.approverType === "SALES_ON_BEHALF" ? " (sales, for the customer)" : " (customer)"} on {o.answer.decidedOn ? formatDate(o.answer.decidedOn) : "—"}
            {o.answer.reference ? ` (${o.answer.reference})` : ""}
          </p>
          {o.answer.approverType === "SALES_ON_BEHALF" && o.answer.authorityRef && <p className="text-muted">{o.answer.authorityRef}</p>}
          {o.answer.chosenVariant && <p>Chosen colour variant: {o.answer.chosenVariant}</p>}
          {o.answer.feedback && <p className="whitespace-pre-wrap">{o.answer.feedback}</p>}
          {!!o.answer.evaluation?.length && (
            <ul className="mt-1 flex flex-wrap gap-2">
              {o.answer.evaluation.map((e) => (
                <li key={e.aspect} className="flex items-center gap-1">
                  <Badge tone={e.ok ? "success" : "danger"}>
                    {e.ok ? <Check className="mr-1 inline size-3" aria-hidden /> : <X className="mr-1 inline size-3" aria-hidden />}
                    {ASPECTS[e.aspect]}
                  </Badge>
                  {e.comment && <span className="text-xs text-muted">{e.comment}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      {(o.files.length > 0 || manage) && (
        <Section title="Files">
          <FileList files={o.files} empty="No photo, signed sample card or e-mail kept yet." />
          {manage && (
            <Button size="sm" className="mt-2" onClick={() => onAction("roundFile")}>
              Add file
            </Button>
          )}
        </Section>
      )}
      {o.cancelled && (
        <Section title="Cancelled">
          <p>
            {formatDateTime(o.cancelled.at)}: {o.cancelled.reason}
          </p>
        </Section>
      )}
    </Card>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="mt-3 border-t border-line pt-3 text-sm">
    <p className="mb-1 text-xs font-semibold text-muted uppercase">{title}</p>
    {children}
  </div>
);

function DecideDialog({ r, onClose }: { r: RequestDetail; onClose: () => void }) {
  const [form, setForm] = useState({ decision: "", note: "" });
  return (
    <FormDialog title={`Accept ${r.requestNo}?`} description="Accepted: rounds can be made. Declined: the request is closed." confirmLabel="Save decision" done="Decision saved." refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/samples/${r.id}/decision`, form)}>
      {(field) => (
        <>
          <Field label="Decision" required error={field("decision")}>
            {(p) => (
              <Select {...p} value={form.decision} onChange={(e) => setForm((f) => ({ ...f, decision: e.target.value }))}>
                <option value="">Choose…</option>
                <option value="ACCEPTED">Accept</option>
                <option value="DECLINED">Decline</option>
              </Select>
            )}
          </Field>
          <Field label={form.decision === "DECLINED" ? "Why it is declined" : "Note"} required={form.decision === "DECLINED"} error={field("note")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function ReasonDialog({ title, hint, confirm, url, done, onClose }: { title: string; hint: string; confirm: string; url: string; done: string; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <FormDialog title={title} description={hint} confirmLabel={confirm} tone="danger" done={done} refresh={REFRESH} onClose={onClose} onSave={() => api.post(url, { reason })}>
      {(field) => (
        <Field label="Reason" required error={field("reason")} className="sm:col-span-2">
          {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
    </FormDialog>
  );
}

const CARD_TEXT = { DRAFT: "draft, frozen for this sample", SAMPLE: "frozen for a sample", RELEASED: "released" } as const;
function RoundDialog({ r, onClose }: { r: RequestDetail; onClose: () => void }) {
  const [cardId, setCardId] = useState(r.cards[0]?.id ?? "");
  const [form, setForm] = useState({ quantity: r.quantity, plannedDate: "", note: "", plannedVariants: r.sampleType === "COLOUR_PROOF" || r.reason === "COLOUR_MATCHING" ? "3" : "" });
  const card = r.cards.find((c) => c.id === cardId);
  return (
    <FormDialog<{ woNo: string; roundNo: number }>
      title={`Round ${r.rounds.length + 1} of ${r.requestNo}`}
      description="Makes a sample order and a released Job Order with the card's route. Production, waste and QC are recorded on it as usual."
      confirmLabel="Make the sample"
      refresh={REFRESH}
      onClose={onClose}
      done={(x) => `Round ${x.roundNo}: ${x.woNo} released to the shopfloor.`}
      onSave={() => api.post(`/samples/${r.id}/rounds`, { cardId, quantity: form.quantity, plannedDate: form.plannedDate || null, note: form.note, plannedVariants: form.plannedVariants || null })}
    >
      {(field) => (
        <>
          <Field label="Master Card revision" required error={field("cardId")} className="sm:col-span-2" hint={card?.status === "DRAFT" ? "The draft can't be changed afterwards. Changes go in a new revision, based on it." : undefined}>
            {(p) => (
              <Select {...p} value={cardId} onChange={(e) => setCardId(e.target.value)}>
                {r.cards.length === 0 && <option value="">No Master Card yet: start one on the label</option>}
                {r.cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {rev(c.revisionNo)} ({CARD_TEXT[c.status]})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={`Quantity (${r.uom})`} required error={field("quantity")}>
            {(p) => <Input {...p} inputMode="decimal" value={form.quantity} onChange={(e) => setForm((f) => ({ ...f, quantity: e.target.value }))} />}
          </Field>
          <Field label="Planned date" error={field("plannedDate")}>
            {(p) => <Input {...p} type="date" value={form.plannedDate} onChange={(e) => setForm((f) => ({ ...f, plannedDate: e.target.value }))} />}
          </Field>
          <Field label="Colour variants on the sample card" error={field("plannedVariants")} hint="Printed in this one Job Order, usually 3. Leave empty when there are none.">
            {(p) => <Input {...p} inputMode="numeric" value={form.plannedVariants} onChange={(e) => setForm((f) => ({ ...f, plannedVariants: e.target.value }))} />}
          </Field>
          <Field label="Note" error={field("note")} className="sm:col-span-2" hint="What this round tries, e.g. new red, other adhesive">
            {(p) => <Textarea {...p} rows={2} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function InternalDialog({ r, round: o, onClose }: { r: RequestDetail; round: Round; onClose: () => void }) {
  const [form, setForm] = useState({ decision: "", note: "" });
  // Fewer made than planned: passing needs a reason (the server checks the same).
  const short = Number(o.made) < Number(o.quantity);
  return (
    <FormDialog
      title={`Sample round ${o.roundNo}: pass or fail`}
      description={`${qtyText(o.made, o.uom)} made on ${o.workOrder.woNo}. ${r.source === "INTERNAL" ? "Passed = the approved sample of this internal request." : "Passed = it may be sent to the customer."}`}
      confirmLabel="Save"
      done="Saved."
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => api.post(`/samples/rounds/${o.id}/internal`, form)}
    >
      {(field) => (
        <>
          <Field label="Result" required error={field("decision")}>
            {(p) => (
              <Select {...p} value={form.decision} onChange={(e) => setForm((f) => ({ ...f, decision: e.target.value }))}>
                <option value="">Choose…</option>
                <option value="PASS">Pass</option>
                <option value="FAIL">Fail</option>
              </Select>
            )}
          </Field>
          <Field label={form.decision === "FAIL" ? "What is wrong" : short ? "Why it can pass short" : "Note"} required={form.decision === "FAIL" || (form.decision === "PASS" && short)} error={field("note")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function DispatchDialog({ r, round: o, onClose }: { r: RequestDetail; round: Round; onClose: () => void }) {
  const [form, setForm] = useState({ sentQty: o.made, sentVia: "", trackingNo: "", note: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <FormDialog title={`Send round ${o.roundNo} to ${r.customerName}`} description="Records the dispatch. The system doesn't book the courier." confirmLabel="Record as sent" done="Sample sent." refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/samples/rounds/${o.id}/dispatch`, form)}>
      {(field) => (
        <>
          <Field label={`Quantity sent (${o.uom})`} required error={field("sentQty")} hint={`${qtyText(o.made, o.uom)} made`}>
            {(p) => <Input {...p} inputMode="decimal" value={form.sentQty} onChange={set("sentQty")} />}
          </Field>
          <Field label="Sent by" required error={field("sentVia")} hint="Courier name, by hand, with the sales visit …">
            {(p) => <Input {...p} value={form.sentVia} onChange={set("sentVia")} />}
          </Field>
          <Field label="Tracking no." error={field("trackingNo")}>
            {(p) => <Input {...p} value={form.trackingNo} onChange={set("trackingNo")} />}
          </Field>
          <Field label="Note" error={field("note")} className="sm:col-span-2" hint="e.g. packed in 2 envelopes with the colour target">
            {(p) => <Textarea {...p} rows={2} value={form.note} onChange={set("note")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function ReceivedDialog({ round: o, onClose }: { round: Round; onClose: () => void }) {
  const [form, setForm] = useState({ receivedOn: "", receivedBy: "" });
  return (
    <FormDialog title={`Receipt of round ${o.roundNo}`} description="The customer confirmed they have the sample." confirmLabel="Save" done="Receipt saved." refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/samples/rounds/${o.id}/received`, form)}>
      {(field) => (
        <>
          <Field label="Received on" required error={field("receivedOn")}>
            {(p) => <Input {...p} type="date" value={form.receivedOn} onChange={(e) => setForm((f) => ({ ...f, receivedOn: e.target.value }))} />}
          </Field>
          <Field label="Received by" required error={field("receivedBy")}>
            {(p) => <Input {...p} value={form.receivedBy} onChange={(e) => setForm((f) => ({ ...f, receivedBy: e.target.value }))} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function AnswerDialog({ r, round: o, onClose }: { r: RequestDetail; round: Round; onClose: () => void }) {
  const { session } = useAuth();
  const [form, setForm] = useState({ decision: "", approverType: "CUSTOMER", decidedOn: "", decidedBy: "", salesUserId: session?.user.id ?? "", authorityRef: "", reference: "", feedback: "", chosenVariant: "" });
  const [evidence, setEvidence] = useState<FileInfo[]>([]);
  const salesAllowed = !!r.customer?.salesMayApproveSample;
  const sales = salesAllowed && form.approverType === "SALES_ON_BEHALF";
  const people = useSamplePeople(sales);
  const [judged, setJudged] = useState<Record<string, { ok: "" | "yes" | "no"; comment: string }>>({});
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const evaluation = Object.entries(judged)
    .filter(([, v]) => v.ok)
    .map(([aspect, v]) => ({ aspect, ok: v.ok === "yes", comment: v.comment }));
  return (
    <FormDialog
      title={`Customer answer to round ${o.roundNo}`}
      description={`Approved: this is the golden sample of ${rev(o.card.revisionNo)}, ${r.requestNo} is closed${SHOW_CUSTOMER_APPROVAL ? ", and its artwork and colours count as approved by the customer" : ""}. It can't be changed afterwards.`}
      size="lg"
      confirmLabel="Save answer"
      done="Answer saved."
      refresh={REFRESH}
      onClose={onClose}
      onSave={() =>
        api.post(`/samples/rounds/${o.id}/decision`, {
          ...form,
          approverType: sales ? "SALES_ON_BEHALF" : "CUSTOMER",
          decidedBy: sales ? null : form.decidedBy,
          salesUserId: sales ? form.salesUserId : null,
          authorityRef: sales ? form.authorityRef : null,
          chosenVariant: form.chosenVariant || null,
          evidenceFileIds: evidence.map((f) => f.id),
          evaluation,
        })
      }
    >
      {(field) => (
        <>
          <Field label="Answer" required error={field("decision")}>
            {(p) => (
              <Select {...p} value={form.decision} onChange={set("decision")}>
                <option value="">Choose…</option>
                <option value="APPROVED">Approved</option>
                <option value="REJECTED">Rejected</option>
              </Select>
            )}
          </Field>
          <Field label="Date of the answer" required error={field("decidedOn")}>
            {(p) => <Input {...p} type="date" value={form.decidedOn} onChange={set("decidedOn")} />}
          </Field>
          <Field
            label="Confirmed by"
            required
            error={field("approverType")}
            hint={salesAllowed ? (sales ? "Sales decided: the customer lets sales confirm samples" : "The customer decided (photo, sample card, sign-off)") : "Only the customer: sales may confirm only for customers marked so in the Customer Master"}
          >
            {(p) => (
              <Select {...p} value={sales ? "SALES_ON_BEHALF" : "CUSTOMER"} onChange={set("approverType")}>
                <option value="CUSTOMER">Customer</option>
                {salesAllowed && <option value="SALES_ON_BEHALF">Sales, for the customer</option>}
              </Select>
            )}
          </Field>
          {sales ? (
            <>
              <Field label="Sales person" required error={field("salesUserId")}>
                {(p) => (
                  <Select {...p} value={form.salesUserId} onChange={set("salesUserId")}>
                    <option value="">Choose…</option>
                    {people.data?.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Note on the decision" error={field("authorityRef")} hint="Optional, e.g. discussed with the buyer by phone">
                {(p) => <Input {...p} value={form.authorityRef} onChange={set("authorityRef")} />}
              </Field>
            </>
          ) : (
            <Field label="Answered by (customer)" required error={field("decidedBy")}>
              {(p) => <Input {...p} value={form.decidedBy} onChange={set("decidedBy")} />}
            </Field>
          )}
          <Field label="Reference" error={field("reference")} hint="E-mail, signed sample card no. …">
            {(p) => <Input {...p} value={form.reference} onChange={set("reference")} />}
          </Field>
          {o.variants.length > 0 && (
            <Field label="Colour variant chosen" required={form.decision === "APPROVED"} error={field("chosenVariant")} hint="Approved: its measured colours become the new colour standard targets">
              {(p) => (
                <Select {...p} value={form.chosenVariant} onChange={set("chosenVariant")}>
                  <option value="">{form.decision === "APPROVED" ? "Choose…" : "None"}</option>
                  {o.variants.map((v) => (
                    <option key={v.code} value={v.code}>
                      Variant {v.code}
                      {v.description ? ` – ${v.description}` : ""}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <div className="sm:col-span-2">
            <UploadPick label="Evidence" value={null} onChange={(f) => f && setEvidence((x) => [...x, f])} error={field("evidenceFileIds")} hint="Photo of the signed sample card, the e-mail as PDF … (more than one allowed)" />
            {evidence.length > 0 && (
              <ul className="mt-1 text-sm">
                {evidence.map((f) => (
                  <li key={f.id} className="flex items-center gap-2">
                    {f.originalName}
                    <Button size="sm" variant="ghost" onClick={() => setEvidence((x) => x.filter((y) => y.id !== f.id))}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <fieldset className="sm:col-span-2">
            <legend className="mb-1 text-sm font-medium">What the customer judged</legend>
            <div className="divide-y divide-line rounded-md border border-line">
              {Object.entries(ASPECTS).map(([k, label], i) => (
                <div key={k} className="grid grid-cols-[6rem_9.5rem_1fr] items-center gap-2 px-2 py-1.5 text-sm">
                  <span>{label}</span>
                  <Select aria-label={`${label} result`} value={judged[k]?.ok ?? ""} onChange={(e) => setJudged((j) => ({ ...j, [k]: { ok: e.target.value as "" | "yes" | "no", comment: j[k]?.comment ?? "" } }))}>
                    <option value="">Not judged</option>
                    <option value="yes">OK</option>
                    <option value="no">Not OK</option>
                  </Select>
                  <Input aria-label={`${label} comment`} placeholder="Comment" value={judged[k]?.comment ?? ""} disabled={!judged[k]?.ok} onChange={(e) => setJudged((j) => ({ ...j, [k]: { ok: j[k]?.ok ?? "", comment: e.target.value } }))} />
                  {field(`evaluation.${i}.aspect`) && <span className="col-span-3 text-xs text-danger">{field(`evaluation.${i}.aspect`)}</span>}
                </div>
              ))}
            </div>
          </fieldset>
          <Field label={form.decision === "REJECTED" ? "What the customer wants changed" : "Feedback"} required={form.decision === "REJECTED"} error={field("feedback")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={3} value={form.feedback} onChange={set("feedback")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

/** Every round side by side: what was made, how it was judged inside and what the customer said. Figures as recorded; nothing added here. */
function CompareRounds({ rounds, productId }: { rounds: Round[]; productId: string | null }) {
  const cols = [...rounds].sort((a, b) => a.roundNo - b.roundNo);
  const cards = new Set(cols.map((x) => x.card.id));
  const yes = (v: boolean | null | undefined) => (v === undefined || v === null ? "—" : v ? "Passed" : "Failed");
  const rows: [string, (x: Round) => ReactNode][] = [
    ["Master Card", (x) => `Rev ${String(x.card.revisionNo).padStart(2, "0")} (${humanize(x.card.status).toLowerCase()})`],
    ["Status", (x) => humanize(x.status)],
    ["Made / asked", (x) => `${formatQty(x.made)} / ${formatQty(x.quantity)} ${x.uom}`],
    ["Colour variants", (x) => (x.variants.length ? x.variants.map((v) => (v.chosen ? `${v.code} (chosen)` : v.code)).join(", ") : "—")],
    ["First article / in-process", (x) => (x.processInspections.length ? x.processInspections.map((i) => `${i.inspNo} ${humanize(i.result).toLowerCase()}`).join(", ") : "—")],
    ["Inside check", (x) => (x.internal ? `${yes(x.internal.passed)}${x.internal.note ? `: ${x.internal.note}` : ""}` : "—")],
    ["Sent", (x) => (x.sent ? `${formatDate(x.sent.at)}, ${formatQty(x.sent.quantity)} ${x.uom}` : "—")],
    ["Customer answer", (x) => (x.answer ? humanize(x.answer.decision) : "—")],
    ["Chosen variant", (x) => x.answer?.chosenVariant ?? "—"],
    ["Customer feedback", (x) => x.answer?.feedback ?? "—"],
    ["Not OK", (x) => x.answer?.evaluation?.filter((e) => !e.ok).map((e) => `${e.aspect}${e.comment ? `: ${e.comment}` : ""}`).join("; ") || "—"],
    ["Golden sample", (x) => (x.golden ? "Yes" : "—")],
  ];
  return (
    <Card title="Compare rounds">
      <div className="overflow-x-auto">
        <table className="table table-sm">
          <thead>
            <tr>
              <th />
              {cols.map((x) => (
                <th key={x.id}>Round {x.roundNo}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, cell]) => (
              <tr key={label}>
                <td className="font-medium whitespace-nowrap">{label}</td>
                {cols.map((x) => (
                  <td key={x.id} className="min-w-40 align-top">{cell(x)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cards.size > 1 && productId && (
        <p className="mt-2 text-sm text-muted">
          The rounds used different Master Card revisions. <Link className="link" to={`/bom/master-card/${productId}?mc=history`}>Compare the revisions</Link>
        </p>
      )}
    </Card>
  );
}
