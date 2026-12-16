import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, Tabs, type Column } from "@/components/common";
import { ColourField, FormDialog, JobOrderField, useUrlFilters, type Picked } from "@/components/forms";
import { Badge, Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { MaterialPicker, type PickedMaterial } from "@/modules/bom/material-picker";
import { useToast } from "@/stores/toast";
import { Formulas, useFormulas } from "./ink-formulas";
import { LocationSelect, UomSelect } from "@/modules/master-data/reference-pickers";
import { asNumber, LabInputs, ReadingsTable, ResultBadge, type Reading } from "@/modules/qc/process-inspection-pages";

/** Material › Ink Batch: what was mixed, how close the colour is, and which Job Orders got it. */

interface Batch {
  id: string;
  batchNo: string;
  name: string;
  colour: { id: string; code: string; name: string; revisionNo: number } | null;
  formula: { id: string; code: string; name: string } | null;
  uom: string;
  mixedQty: string;
  balanceQty: string;
  mixedAt: string;
  mixedBy: string | null;
  expiryDate: string | null;
  expired: boolean;
  location: string | null;
  remarks: string | null;
  lastReading: Reading | null;
}
type MoveType = "ISSUE" | "RETURN" | "SCRAP";
interface BatchDetail extends Batch {
  components: { lineNo: number; materialId: string; code: string; description: string; lotRef: string | null; qty: string; sharePct: string }[];
  readings: Reading[];
  transactions: { id: string; type: MoveType; qty: string; workOrder: { id: string; woNo: string } | null; remarks: string | null; createdAt: string; createdBy: string | null }[];
}
const MOVE_LABEL: Record<MoveType, string> = { ISSUE: "Issue", RETURN: "Return", SCRAP: "Scrap" };

const ColourState = ({ batch }: { batch: Batch }) =>
  !batch.colour ? <span className="text-muted">No standard</span> : !batch.lastReading ? <Badge tone="warning">Not read</Badge> : (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      ΔE {formatQty(batch.lastReading.deltaE)} <ResultBadge result={batch.lastReading.pass} />
    </span>
  );

export function InkBatchPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const [adding, setAdding] = useState(false);
  const tab = get("tab") === "formulas" ? "formulas" : "batches";
  const manage = can("planning.ink.manage");
  const p = { page, q: get("q"), left: get("left") };
  const list = useQuery({ queryKey: ["ink", p], queryFn: () => api.list<Batch>(`/ink/batches${qs(p)}`), placeholderData: (prev) => prev });
  const columns: Column<Batch>[] = [
    {
      key: "no",
      header: "Batch",
      cell: (b) => (
        <div>
          <p className="font-medium whitespace-nowrap">{b.batchNo}</p>
          <p className="text-xs text-muted">{b.name}</p>
        </div>
      ),
    },
    { key: "std", header: "Colour standard", cell: (b) => b.colour?.code ?? "—" },
    { key: "colour", header: "Last reading", cell: (b) => <ColourState batch={b} /> },
    {
      key: "left",
      header: "Left",
      cell: (b) => (
        <span className="whitespace-nowrap tabular-nums">
          {formatQty(b.balanceQty)} of {formatQty(b.mixedQty)} {b.uom}
        </span>
      ),
    },
    { key: "mixed", header: "Mixed", hideOnMobile: true, cell: (b) => formatDate(b.mixedAt) },
    { key: "loc", header: "Location", hideOnMobile: true, cell: (b) => b.location ?? "—" },
    { key: "status", header: "Expiry", cell: (b) => (b.expired ? <Badge tone="danger">Expired {formatDate(b.expiryDate)}</Badge> : formatDate(b.expiryDate)) },
  ];
  return (
    <>
      <PageHeader
        title="Ink Batch"
        description="Mixed ink with its components, colour readings and the Job Orders it went to. Ink from stock is still issued on the MRS."
        crumbs={[{ label: "Material" }, { label: "Ink Batch" }]}
        actions={
          manage && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              {tab === "formulas" ? "New formula" : "Mix a batch"}
            </Button>
          )
        }
      />
      <Tabs
        value={tab}
        onChange={(t) => (setAdding(false), set({ tab: t === "formulas" ? t : "" }))}
        tabs={[
          { id: "batches", label: "Batches" },
          { id: "formulas", label: "Formulas" },
        ]}
      />
      {tab === "formulas" ? <Formulas manage={manage} adding={adding} onClose={() => setAdding(false)} /> : (
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(b) => b.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(n) => set({ page: String(n) })}
        onRowClick={(b) => navigate(`/planning/ink-batch/${b.id}`)}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Batch, ink, colour, lot" />
            <Checkbox label="Only with ink left" checked={get("left") === "1"} onChange={(e) => set({ left: e.target.checked ? "1" : "" })} />
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No ink batches found.</p>}
      />
      )}
      {adding && tab === "batches" && <MixDialog onClose={() => setAdding(false)} onDone={(id) => navigate(`/planning/ink-batch/${id}`)} />}
    </>
  );
}

function MixDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const line = () => ({ key: newTxnId(), part: null as PickedMaterial | null, lotRef: "", qty: "" });
  const [form, setForm] = useState({ name: "", uom: "KG", expiryDate: "", location: "", remarks: "" });
  const [colour, setColour] = useState<Picked | null>(null);
  const [lines, setLines] = useState(() => [line()]);
  const [txn] = useState(newTxnId);
  const toast = useToast();
  const formulas = useFormulas("ACTIVE");
  const [formulaId, setFormulaId] = useState("");
  const [batchQty, setBatchQty] = useState("");
  const formula = formulas.data?.find((f) => f.id === formulaId);
  const pickFormula = (id: string) => {
    setFormulaId(id);
    const f = formulas.data?.find((x) => x.id === id);
    if (!f) return;
    setForm((x) => ({ ...x, name: f.name, uom: f.lines[0]?.material.uom ?? x.uom }));
    setColour(f.colour ? { id: f.colour.id, label: `${f.colour.code} – ${f.colour.name}` } : null);
    setLines(f.lines.map((l) => ({ ...line(), part: l.material })));
  };
  // Quantities come from the server so the rounding is the same everywhere.
  const fill = () =>
    void api
      .get<{ lines: { material: PickedMaterial; qty: string }[] }>(`/ink/formulas/${formulaId}/quantities${qs({ qty: batchQty })}`)
      .then((r) => setLines(r.lines.map((l) => ({ ...line(), part: l.material, qty: String(Number(l.qty)) }))))
      .catch(toast.error);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const total = lines.reduce((t, l) => t + (Number(l.qty) || 0), 0);
  return (
    <FormDialog<{ id: string; batchNo: string }>
      title="Mix an ink batch"
      size="lg"
      confirmLabel="Save batch"
      refresh={["ink"]}
      onClose={onClose}
      onDone={(r) => onDone(r.id)}
      done={(r) => `${r.batchNo} saved.`}
      onSave={() => api.post("/ink/batches", { ...form, formulaId: formulaId || null, colourStandardId: colour?.id ?? null, components: lines.map((l) => ({ materialId: l.part?.id ?? "", lotRef: l.lotRef, qty: l.qty })), clientTxnId: txn })}
    >
      {(field) => (
        <>
          {!!formulas.data?.length && (
            <div className="grid items-start gap-3 border-b border-line pb-4 sm:col-span-2 sm:grid-cols-[1fr_9rem_auto]">
              <Field label="Formula" error={field("formulaId")} hint={formula ? "Correct the quantities to what was weighed." : undefined}>
                {(p) => (
                  <Select {...p} value={formulaId} onChange={(e) => pickFormula(e.target.value)}>
                    <option value="">Without a formula</option>
                    {formulas.data.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.code} – {f.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {formula && (
                <>
                  <Field label={`Batch size (${form.uom || "unit"})`}>{(p) => <Input {...p} inputMode="decimal" value={batchQty} onChange={(e) => setBatchQty(e.target.value)} />}</Field>
                  <Button className="sm:mt-6" disabled={!batchQty.trim()} onClick={fill}>
                    Work out
                  </Button>
                </>
              )}
            </div>
          )}
          <Field label="Ink name" required error={field("name")}>
            {(p) => <Input {...p} value={form.name} onChange={set("name")} placeholder="e.g. Brand red for PP white" />}
          </Field>
          <ColourField value={colour} onChange={setColour} error={field("colourStandardId")} hint="Needed to check the colour (ΔE)" />
          <fieldset className="space-y-3 sm:col-span-2">
            <legend className="mb-2 text-sm font-semibold">Components</legend>
            {lines.map((l, i) => {
              const update = (patch: Partial<typeof l>) => setLines((all) => all.map((x) => (x.key === l.key ? { ...x, ...patch } : x)));
              return (
                <div key={l.key} className="grid grid-cols-2 gap-3 border-t border-line pt-3 first-of-type:border-0 first-of-type:pt-0 sm:grid-cols-[1fr_9rem_7rem_auto] sm:items-start">
                  <Field label="Part" required error={field(`components.${i}.materialId`)} className="col-span-2 sm:col-span-1">
                    {() => <MaterialPicker value={l.part} onChange={(part) => update({ part })} invalid={!!field(`components.${i}.materialId`)} />}
                  </Field>
                  <Field label="Lot" error={field(`components.${i}.lotRef`)}>
                    {(p) => <Input {...p} value={l.lotRef} onChange={(e) => update({ lotRef: e.target.value })} />}
                  </Field>
                  <Field label={`Quantity (${form.uom || "unit"})`} required error={field(`components.${i}.qty`)}>
                    {(p) => <Input {...p} inputMode="decimal" value={l.qty} onChange={(e) => update({ qty: e.target.value })} />}
                  </Field>
                  {lines.length > 1 && <Button variant="ghost" className="sm:mt-6" aria-label="Remove component" icon={<Trash2 className="size-4" />} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} />}
                </div>
              );
            })}
            <div className="flex items-center justify-between gap-3">
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setLines((all) => [...all, line()])}>
                Add component
              </Button>
              <p className="text-sm">
                Batch:{" "}
                <span className="font-semibold tabular-nums">
                  {formatQty(total)} {form.uom}
                </span>
              </p>
            </div>
          </fieldset>
          <Field label="Unit" required error={field("uom")} hint="The same unit for every component">
            {(p) => <UomSelect {...p} value={form.uom} onChange={(uom) => setForm((f) => ({ ...f, uom }))} />}
          </Field>
          <Field label="Expires" error={field("expiryDate")}>
            {(p) => <Input {...p} type="date" value={form.expiryDate} onChange={set("expiryDate")} />}
          </Field>
          <Field label="Location" error={field("location")} hint="From the Warehouse Master">
            {(p) => <LocationSelect {...p} value={form.location} onChange={(location) => setForm((f) => ({ ...f, location }))} />}
          </Field>
          <Field label="Remarks" error={field("remarks")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={form.remarks} onChange={set("remarks")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

export function InkBatchDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const manage = can("planning.ink.manage");
  const [dialog, setDialog] = useState<MoveType | "READ" | null>(null);
  const found = useQuery({ queryKey: ["ink", "detail", id], queryFn: () => api.get<BatchDetail>(`/ink/batches/${id}`) });
  if (found.isPending) return <LoadingState />;
  if (found.error) return <ErrorState error={found.error} onRetry={() => void found.refetch()} />;
  const b = found.data;
  const left = Number(b.balanceQty) > 0;
  return (
    <>
      <PageHeader
        title={b.batchNo}
        description={b.name}
        crumbs={[{ label: "Material" }, { label: "Ink Batch", to: "/planning/ink-batch" }, { label: b.batchNo }]}
        actions={
          manage && (
            <>
              {b.colour && <Button onClick={() => setDialog("READ")}>Read colour</Button>}
              {left && <Button onClick={() => setDialog("SCRAP")}>Scrap</Button>}
              {b.transactions.some((t) => t.type === "ISSUE") && <Button onClick={() => setDialog("RETURN")}>Return</Button>}
              {left && (
                <Button variant="primary" onClick={() => setDialog("ISSUE")}>
                  Issue to a job
                </Button>
              )}
            </>
          )
        }
      />
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="Batch">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted">Left</dt>
            <dd className="font-semibold tabular-nums">
              {formatQty(b.balanceQty)} of {formatQty(b.mixedQty)} {b.uom}
            </dd>
            <dt className="text-muted">Colour standard</dt>
            <dd>
              {b.colour ? (
                <Link to={`/master-data/colour-standard-master/${b.colour.id}`} className="text-primary hover:underline">
                  {b.colour.code} – {b.colour.name}
                </Link>
              ) : (
                "None"
              )}
            </dd>
            <dt className="text-muted">Colour</dt>
            <dd>
              <ColourState batch={b} />
            </dd>
            {b.formula && (
              <>
                <dt className="text-muted">Formula</dt>
                <dd>
                  {b.formula.code} – {b.formula.name}
                </dd>
              </>
            )}
            <dt className="text-muted">Mixed</dt>
            <dd>
              {formatDateTime(b.mixedAt)}
              {b.mixedBy && `, ${b.mixedBy}`}
            </dd>
            <dt className="text-muted">Expires</dt>
            <dd>{b.expired ? <Badge tone="danger">Expired {formatDate(b.expiryDate)}</Badge> : formatDate(b.expiryDate)}</dd>
            <dt className="text-muted">Location</dt>
            <dd>{b.location ?? "—"}</dd>
            {b.remarks && (
              <>
                <dt className="text-muted">Remarks</dt>
                <dd>{b.remarks}</dd>
              </>
            )}
          </dl>
        </Card>
        <Card title="Components">
          <ul className="divide-y divide-line text-sm">
            {b.components.map((c) => (
              <li key={c.lineNo} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
                <span className="min-w-0">
                  <span className="font-medium">{c.code}</span> {c.description}
                  <span className="block text-xs text-muted">{c.lotRef ? `Lot ${c.lotRef}` : "No lot recorded"}</span>
                </span>
                <span className="text-right whitespace-nowrap tabular-nums">
                  {formatQty(c.qty)} {b.uom}
                  <span className="block text-xs text-muted">{formatQty(c.sharePct)}%</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
        {b.readings.length > 0 && (
          <Card title="Colour readings (newest first)" className="lg:col-span-2">
            <ReadingsTable readings={b.readings} />
          </Card>
        )}
        <Card title="Movements" className="lg:col-span-2">
          {b.transactions.length ? (
            <ul className="divide-y divide-line text-sm">
              {b.transactions.map((t) => (
                <li key={t.id} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
                  <span>
                    <span className="font-medium">{MOVE_LABEL[t.type]}</span>{" "}
                    {t.workOrder && (
                      <Link to={`/planning/job-order/${t.workOrder.id}`} className="text-primary hover:underline">
                        {t.workOrder.woNo}
                      </Link>
                    )}
                    <span className="block text-xs text-muted">{[formatDateTime(t.createdAt), t.createdBy, t.remarks].filter(Boolean).join(", ")}</span>
                  </span>
                  <span className="whitespace-nowrap tabular-nums">
                    {t.type === "RETURN" ? "+" : "−"}
                    {formatQty(t.qty)} {b.uom}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Nothing issued yet.</p>
          )}
        </Card>
      </div>
      {dialog === "READ" && <ReadDialog batch={b} onClose={() => setDialog(null)} />}
      {dialog && dialog !== "READ" && <MoveDialog batch={b} type={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

function ReadDialog({ batch, onClose }: { batch: BatchDetail; onClose: () => void }) {
  const [lab, setLab] = useState({ l: "", a: "", b: "" });
  return (
    <FormDialog<{ deltaE: number; pass: boolean | null }>
      title={`Read the colour of ${batch.batchNo}`}
      description={`Compared with ${batch.colour?.code}, its newest revision.`}
      refresh={["ink"]}
      onClose={onClose}
      done={(r) => `ΔE ${formatQty(r.deltaE)}${r.pass === null ? "" : r.pass ? ": within tolerance." : ": above the tolerance."}`}
      onSave={() => api.post(`/ink/batches/${batch.id}/readings`, { labL: asNumber(lab.l), labA: asNumber(lab.a), labB: asNumber(lab.b) })}
    >
      {(field) => (
        <div className="sm:col-span-2">
          <LabInputs value={lab} onChange={setLab} error={field} />
        </div>
      )}
    </FormDialog>
  );
}

function MoveDialog({ batch, type, onClose }: { batch: BatchDetail; type: MoveType; onClose: () => void }) {
  // Return: only the Job Orders that got this batch.
  const jobs = [...new Map(batch.transactions.flatMap((t) => (t.workOrder ? [[t.workOrder.id, { id: t.workOrder.id, label: t.workOrder.woNo }] as const] : []))).values()];
  const [wo, setWo] = useState<Picked | null>(type === "RETURN" && jobs.length === 1 ? jobs[0]! : null);
  const [qty, setQty] = useState("");
  const [remarks, setRemarks] = useState("");
  const [txn] = useState(newTxnId);
  return (
    <FormDialog
      title={`${MOVE_LABEL[type]} ${batch.batchNo}`}
      description={type === "RETURN" ? undefined : `${formatQty(batch.balanceQty)} ${batch.uom} left`}
      confirmLabel={MOVE_LABEL[type]}
      tone={type === "SCRAP" ? "danger" : "primary"}
      refresh={["ink"]}
      onClose={onClose}
      done="Saved."
      onSave={() => api.post(`/ink/batches/${batch.id}/transactions`, { type, qty, workOrderId: wo?.id ?? null, remarks, clientTxnId: txn })}
    >
      {(field) => (
        <>
          {type === "ISSUE" && batch.colour && !batch.lastReading && <p className="text-sm text-warning sm:col-span-2">The colour of this batch hasn't been read yet.</p>}
          {type !== "SCRAP" &&
            (type === "RETURN" ? (
              <Field label="Job Order" required error={field("workOrderId")}>
                {(p) => (
                  <select {...p} className="h-11 rounded-md edge bg-surface px-3 text-sm sm:h-9" value={wo?.id ?? ""} onChange={(e) => setWo(jobs.find((j) => j.id === e.target.value) ?? null)}>
                    <option value="">Choose…</option>
                    {jobs.map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            ) : (
              <JobOrderField required value={wo} onChange={setWo} error={field("workOrderId")} status="RELEASED,IN_PROGRESS,PARTIALLY_COMPLETED" />
            ))}
          <Field label={`Quantity (${batch.uom})`} required error={field("qty")}>
            {(p) => <Input {...p} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />}
          </Field>
          <Field label={type === "SCRAP" ? "Reason" : "Remarks"} required={type === "SCRAP"} error={field("remarks")} className="sm:col-span-2">
            {(p) => <Input {...p} value={remarks} onChange={(e) => setRemarks(e.target.value)} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}
