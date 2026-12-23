import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { DataTable, PageHeader, SearchInput, type Column } from "@/components/common";
import { ColourField, FormDialog, LookupField, useUrlFilters, type Picked } from "@/components/forms";
import { Badge, Button, Card, Checkbox, Dialog, Field, Input, Select, Textarea, type Tone } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { SHOW_CUSTOMER_APPROVAL, SHOW_SAMPLE } from "@/config/features";
import { formatDate, formatDateTime } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { rev } from "./api";
import type { ApprovalView, CardView, ProductDetail } from "./product-api";
import { CUSTOMER_NAMES_LIST, CustomerNameOptions, useMasterHint } from "@/modules/master-data/reference-pickers";

/** Master Card › Customer Approval: proofs and colours sent to the customer, and their answer. */

type Kind = "DIGITAL_PROOF" | "PHYSICAL_PROOF" | "COLOUR";
type Status = "WAITING" | "APPROVED" | "REJECTED" | "CANCELLED";
interface Approval {
  id: string;
  approvalNo: string;
  kind: Kind;
  status: Status;
  product: { id: string; productCode: string; name: string };
  artwork: { fatherCode: string; revisionNo: number } | null;
  colour: { id: string; code: string; name: string; revisionNo: number } | null;
  customerName: string;
  sentAt: string;
  sentBy: string | null;
  sentNote: string | null;
  decidedBy: string | null;
  decidedOn: string | null;
  reference: string | null;
  decisionNote: string | null;
  recordedBy: string | null;
}
const KIND: Record<Kind, string> = { DIGITAL_PROOF: "Digital proof", PHYSICAL_PROOF: "Physical proof", COLOUR: "Colour" };
const STATUS: Record<Status, [string, Tone]> = { WAITING: ["Waiting", "warning"], APPROVED: ["Approved", "success"], REJECTED: ["Rejected", "danger"], CANCELLED: ["Cancelled", "neutral"] };
export const APPROVAL_TONE: Record<ApprovalView["state"], Tone> = { APPROVED: "success", REJECTED: "danger", WAITING: "warning", NONE: "neutral" };
export const approvalText = (a: ApprovalView) => ({ APPROVED: "Approved by the customer", REJECTED: "Rejected by the customer", WAITING: "Waiting for the customer", NONE: "Not sent to the customer" })[a.state];
const REFRESH = ["approvals", "products"];
const subject = (a: Approval) => (a.artwork ? `Artwork ${a.artwork.fatherCode} ${rev(a.artwork.revisionNo)}` : `${a.colour?.code} – ${a.colour?.name}, ${rev(a.colour?.revisionNo ?? 0)}`);

export function CustomerApprovalPage() {
  const { can } = useAuth();
  const manage = can("bom.approval.manage");
  const { get, set, page } = useUrlFilters();
  const p = { page, q: get("q"), status: get("status"), kind: get("kind") };
  const list = useQuery({ queryKey: ["approvals", p], queryFn: () => api.list<Approval>(`/approvals${qs(p)}`), placeholderData: (prev) => prev });
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState<Approval | null>(null);
  const columns: Column<Approval>[] = [
    { key: "no", header: "Approval", cell: (a) => <span className="font-medium whitespace-nowrap">{a.approvalNo}</span> },
    {
      key: "what",
      header: "Sent",
      cell: (a) => (
        <div>
          <p>{subject(a)}</p>
          <p className="text-xs text-muted">{KIND[a.kind]}</p>
        </div>
      ),
    },
    {
      key: "product",
      header: "Label",
      cell: (a) => (
        <div>
          <p className="whitespace-nowrap">{a.product.productCode}</p>
          <p className="line-clamp-1 max-w-xs text-xs text-muted">{a.product.name}</p>
        </div>
      ),
    },
    { key: "customer", header: "Customer", hideOnMobile: true, cell: (a) => a.customerName },
    { key: "sent", header: "Sent on", hideOnMobile: true, cell: (a) => formatDate(a.sentAt) },
    { key: "answer", header: "Answer", cell: (a) => <Badge tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</Badge> },
  ];
  return (
    <>
      <PageHeader
        title="Customer Approval"
        description="Proofs and colours sent to the customer, with their answer per revision."
        crumbs={[{ label: "Master Card" }, { label: "Customer Approval" }]}
        actions={
          manage && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setSending(true)}>
              Send for approval
            </Button>
          )
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(a) => a.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(n) => set({ page: String(n) })}
        onRowClick={setOpen}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Approval, label, customer, colour" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-40" aria-label="Answer">
              <option value="">All answers</option>
              {Object.entries(STATUS).map(([k, [l]]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
            <Select value={get("kind")} onChange={(e) => set({ kind: e.target.value })} className="sm:w-44" aria-label="Type">
              <option value="">All types</option>
              {Object.entries(KIND).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No customer approvals found.</p>}
      />
      {sending && <SendDialog onClose={() => setSending(false)} />}
      {open && <ApprovalDialog approval={open} manage={manage} onClose={() => setOpen(null)} />}
    </>
  );
}

interface Subject {
  kind: Kind;
  artworkRevisionId?: string;
  colour?: Picked;
}
export function SendDialog({ product, start, onClose }: { product?: Picked; start?: Subject; onClose: () => void }) {
  const [label, setLabel] = useState<Picked | null>(product ?? null);
  const [kind, setKind] = useState<Kind>(start?.kind ?? "DIGITAL_PROOF");
  const [artworkId, setArtworkId] = useState(start?.artworkRevisionId ?? "");
  const [colour, setColour] = useState<Picked | null>(start?.colour ?? null);
  const [customer, setCustomer] = useState<string | null>(null);
  const [sentNote, setNote] = useState("");
  const info = useQuery({ queryKey: ["products", "artwork", label?.id], queryFn: () => api.get<{ customerName: string | null; revisions: { id: string; revisionNo: number; labelDescription: string }[] }>(`/products/${label!.id}/artwork-revisions`), enabled: !!label });
  const customerName = customer ?? info.data?.customerName ?? "";
  const customerHint = useMasterHint("customerName", customerName, "From the product; pick another from the Customer Master if needed.");
  const artworkRevisionId = artworkId || info.data?.revisions[0]?.id || "";
  return (
    <FormDialog<{ approvalNo: string }>
      title="Send for customer approval"
      description="Records what was sent. The system doesn't send the file or an e-mail."
      confirmLabel="Record as sent"
      refresh={REFRESH}
      onClose={onClose}
      done={(r) => `${r.approvalNo} is waiting for the customer.`}
      onSave={() => api.post("/approvals", { productId: label?.id ?? "", kind, customerName, sentNote, ...(kind === "COLOUR" ? { colourStandardId: colour?.id ?? null } : { artworkRevisionId }) })}
    >
      {(field) => (
        <>
          <LookupField
            label="Label"
            required
            placeholder="Part Code or name"
            className="sm:col-span-2"
            value={label}
            onChange={(v) => {
              setLabel(v);
              setArtworkId("");
              setCustomer(null);
            }}
            error={field("productId")}
            queryKey="product"
            search={async (q) => (await api.list<{ id: string; productCode: string; name: string }>(`/products${qs({ page: 1, pageSize: 10, q, status: "ACTIVE" })}`)).data.map((x) => ({ id: x.id, label: x.productCode, hint: x.name }))}
          />
          <Field label="What was sent" required error={field("kind")}>
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                {Object.entries(KIND).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {kind === "COLOUR" ? (
            <ColourField required value={colour} onChange={setColour} error={field("colourStandardId")} />
          ) : (
            <Field label="Artwork revision" required error={field("artworkRevisionId")}>
              {(p) => (
                <Select {...p} value={artworkRevisionId} disabled={!info.data} onChange={(e) => setArtworkId(e.target.value)}>
                  {!info.data && <option value="">—</option>}
                  {info.data?.revisions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {rev(r.revisionNo)} – {r.labelDescription}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Customer" required error={field("customerName")} hint={customerHint}>
            {(p) => (
              <>
                <Input {...p} list={CUSTOMER_NAMES_LIST} value={customerName} onChange={(e) => setCustomer(e.target.value)} />
                <CustomerNameOptions />
              </>
            )}
          </Field>
          <Field label="Note" error={field("sentNote")} className="sm:col-span-2" hint="e.g. 2 printed samples by courier">
            {(p) => <Textarea {...p} rows={2} value={sentNote} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function ApprovalDialog({ approval: a, manage, onClose }: { approval: Approval; manage: boolean; onClose: () => void }) {
  const [step, setStep] = useState<"decide" | "cancel" | null>(null);
  if (step === "decide") return <DecideDialog approval={a} onClose={onClose} />;
  if (step === "cancel") return <CancelDialog approval={a} onClose={onClose} />;
  const waiting = a.status === "WAITING" && manage;
  const rows: [string, React.ReactNode][] = [
    ["Answer", <Badge key="s" tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</Badge>],
    ["Sent", `${KIND[a.kind]}: ${subject(a)}`],
    ["Label", <Link key="p" to={`/bom/master-card/${a.product.id}`} className="text-primary hover:underline">{a.product.productCode}, {a.product.name}</Link>],
    ["Customer", a.customerName],
    ["Sent on", [formatDateTime(a.sentAt), a.sentBy, a.sentNote].filter(Boolean).join(", ")],
    ...(a.decidedOn ? ([["Answered", `${formatDate(a.decidedOn)}, ${a.decidedBy}`]] as [string, string][]) : []),
    ...(a.reference ? ([["Reference", a.reference]] as [string, string][]) : []),
    ...(a.decisionNote ? ([[a.status === "CANCELLED" ? "Cancelled" : "Note", a.decisionNote]] as [string, string][]) : []),
    ...(a.recordedBy ? ([["Recorded by", a.recordedBy]] as [string, string][]) : []),
  ];
  return (
    <Dialog
      open
      onClose={onClose}
      title={a.approvalNo}
      footer={
        waiting ? (
          <>
            <Button onClick={() => setStep("cancel")}>Cancel request</Button>
            <Button variant="primary" onClick={() => setStep("decide")}>
              Record the answer
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

function DecideDialog({ approval: a, onClose }: { approval: Approval; onClose: () => void }) {
  const [form, setForm] = useState({ decision: "", decidedBy: "", decidedOn: "", reference: "", note: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <FormDialog title={`Answer to ${a.approvalNo}`} description={`${subject(a)}, sent to ${a.customerName}. It can't be changed afterwards.`} confirmLabel="Save answer" done="Answer saved." refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/approvals/${a.id}/decision`, form)}>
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
          <Field label="Answered by (customer)" required error={field("decidedBy")}>
            {(p) => <Input {...p} value={form.decidedBy} onChange={set("decidedBy")} />}
          </Field>
          <Field label="Reference" error={field("reference")} hint="E-mail, PO or signed sample no.">
            {(p) => <Input {...p} value={form.reference} onChange={set("reference")} />}
          </Field>
          <Field label={form.decision === "REJECTED" ? "What must change" : "Note"} required={form.decision === "REJECTED"} error={field("note")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={3} value={form.note} onChange={set("note")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function CancelDialog({ approval: a, onClose }: { approval: Approval; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <FormDialog title={`Cancel ${a.approvalNo}?`} confirmLabel="Cancel request" tone="danger" done={`${a.approvalNo} cancelled.`} refresh={REFRESH} onClose={onClose} onSave={() => api.post(`/approvals/${a.id}/cancel`, { reason })}>
      {(field) => (
        <Field label="Reason" required error={field("reason")} className="sm:col-span-2">
          {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
    </FormDialog>
  );
}

/** Master Card page and draft form: what the customer has approved, and whether a release needs it. */
export function CardApproval({ p, card }: { p: ProductDetail; card: CardView }) {
  const { can } = useAuth();
  const manage = can("bom.approval.manage");
  const [send, setSend] = useState<Subject | null>(null);
  const [rule, setRule] = useState(false);
  // Hidden for now: only the golden sample rule is left, and it keeps its own block.
  const items = !SHOW_CUSTOMER_APPROVAL ? [] : [
    { key: "art", text: `Artwork ${rev(card.artwork.revisionNo)}`, approval: card.artwork.approval, subject: { kind: "DIGITAL_PROOF", artworkRevisionId: card.artwork.id } as Subject, sendable: true },
    ...card.colours.flatMap((c, i) => (c.standard && c.approval ? [{ key: `c${i}`, text: `${c.name}, ${c.standard.code} ${rev(c.standard.revisionNo)}`, approval: c.approval, subject: { kind: "COLOUR", colour: { id: c.standard.id, label: `${c.standard.code} – ${c.standard.name}` } } as Subject, sendable: c.standard.current }] : [])),
  ];
  if (!SHOW_CUSTOMER_APPROVAL && !SHOW_SAMPLE) return null;
  return (
    <Card
      title={SHOW_CUSTOMER_APPROVAL ? "Customer approval" : "Sample approval"}
      actions={
        can("bom.mastercard.release") && (
          <Button size="sm" variant="ghost" onClick={() => setRule(true)}>
            Change rule
          </Button>
        )
      }
    >
      <p className="mb-2 text-sm text-muted">
        {!SHOW_CUSTOMER_APPROVAL ? (p.requireSample ? "" : "For information: a revision can be released without an approved sample.") : p.requireApproval ? "A revision can only be released when all of these are approved." : "For information: a revision can be released without it."}
        {p.requireSample ? (SHOW_CUSTOMER_APPROVAL ? " It also needs an approved sample of exactly this revision." : "A revision can only be released with an approved sample of exactly this revision.") : ""}
      </p>
      <ul className="divide-y divide-line text-sm">
        {SHOW_SAMPLE && (p.requireSample || card.goldenSample) && (
          <li className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>Sample of {rev(card.revisionNo)}</span>
            <Badge tone={card.goldenSample ? "success" : "neutral"}>{card.goldenSample ? "Approved sample" : card.status === "SAMPLE" ? "Sample not approved yet" : "No sample yet"}</Badge>
          </li>
        )}
        {items.map((x) => (
          <li key={x.key} className="flex flex-wrap items-center justify-between gap-2 py-2 last:pb-0">
            <span>
              {x.text}
              {x.approval.approvalNo && <span className="text-muted"> ({x.approval.approvalNo})</span>}
            </span>
            <span className="flex items-center gap-2">
              <Badge tone={APPROVAL_TONE[x.approval.state]}>{approvalText(x.approval)}</Badge>
              {manage && x.sendable && (x.approval.state === "NONE" || x.approval.state === "REJECTED") && (
                <Button size="sm" onClick={() => setSend(x.subject)}>
                  Send
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {/* This card also sits inside the draft form; a form can't hold another one. */}
      {createPortal(
        <>
          {send && <SendDialog product={{ id: p.id, label: p.productCode, hint: p.name }} start={send} onClose={() => setSend(null)} />}
          {rule && <RuleDialog p={p} onClose={() => setRule(false)} />}
        </>,
        document.body,
      )}
    </Card>
  );
}

function RuleDialog({ p, onClose }: { p: ProductDetail; onClose: () => void }) {
  const [on, setOn] = useState(p.requireApproval);
  const [sample, setSample] = useState(p.requireSample);
  return (
    <FormDialog title={`${SHOW_CUSTOMER_APPROVAL ? "Approval" : "Sample"} rule of ${p.productCode}`} done="Rule saved." refresh={REFRESH} onClose={onClose} onSave={() => api.put(`/products/${p.id}/require-approval`, { ...(SHOW_CUSTOMER_APPROVAL && { requireApproval: on }), requireSample: sample })}>
      {() => (
        <div className="space-y-3 sm:col-span-2">
          {SHOW_CUSTOMER_APPROVAL && <Checkbox label="Customer must approve before release" description="The artwork revision and every colour with a standard need an approved answer. Released Master Cards are not affected." checked={on} onChange={(e) => setOn(e.target.checked)} />}
          {SHOW_SAMPLE && <Checkbox label="Approved sample needed before release" description="A sample of exactly the revision to release must be approved (Sample Request). Make the sample from the draft: it is frozen, then released as it is." checked={sample} onChange={(e) => setSample(e.target.checked)} />}
        </div>
      )}
    </FormDialog>
  );
}
