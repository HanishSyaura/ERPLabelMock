import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { ColourField, FormDialog, useUrlFilters, type Picked } from "@/components/forms";
import { Badge, Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useInspectionTemplates, type CheckResult, type TemplateItem } from "./api";
import { NcrDialog } from "./ncr-pages";

/** QC › In-Process Inspection: first article and checks while a job runs, with colour readings (ΔE by the server). */

export interface Reading {
  id: string;
  colour: { id: string; code: string; name: string };
  revisionNo: number;
  labL: string;
  labA: string;
  labB: string;
  deltaE: string;
  tolerance: string | null;
  pass: boolean | null;
  readAt: string;
}
interface Inspection {
  id: string;
  inspNo: string;
  kind: "FIRST_ARTICLE" | "IN_PROCESS";
  result: "PASS" | "FAIL";
  workOrder: { id: string; woNo: string };
  process: string;
  machine: { code: string; name: string };
  template: { code: string; name: string } | null;
  checks: CheckResult[];
  readings: Reading[];
  remarks: string | null;
  inspectedAt: string;
  inspectedBy: string | null;
}
export interface RunningJob {
  sessionId: string;
  sessionNo: string;
  machine: { id: string; code: string; name: string };
  workOrder: { id: string; woNo: string };
  process: string;
  checkInAt: string;
  firstArticle: { required: boolean; passed: boolean; inspNo: string | null };
  /** Colour standards of the job's Master Card. */
  colours: { id: string; code: string; name: string }[];
}

export const KIND_LABEL = { FIRST_ARTICLE: "First article", IN_PROCESS: "In-process" } as const;
export const ResultBadge = ({ result }: { result: "PASS" | "FAIL" | boolean | null }) =>
  result === null ? <Badge>No verdict</Badge> : result === true || result === "PASS" ? <Badge tone="success">Pass</Badge> : <Badge tone="danger">Fail</Badge>;

export const useRunning = () => useQuery({ queryKey: ["qc", "process-inspections", "running"], queryFn: () => api.get<RunningJob[]>("/qc/process-inspections/running"), refetchInterval: 30_000 });

export function ProcessInspectionPage() {
  const { can } = useAuth();
  const inspect = can("qc.ipqc.inspect");
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const p = { page, q: get("q"), kind: get("kind"), result: get("result") };
  const list = useQuery({ queryKey: ["qc", "process-inspections", p], queryFn: () => api.list<Inspection>(`/qc/process-inspections${qs(p)}`), placeholderData: (prev) => prev });
  const running = useRunning();
  // ?session= comes from the handheld and the machine board.
  const asked = get("session");
  const [open, setOpen] = useState(false);
  const missing = (running.data ?? []).filter((r) => r.firstArticle.required && !r.firstArticle.passed);
  const columns: Column<Inspection>[] = [
    { key: "no", header: "Inspection", cell: (x) => <span className="font-medium whitespace-nowrap">{x.inspNo}</span> },
    { key: "kind", header: "Type", cell: (x) => KIND_LABEL[x.kind] },
    {
      key: "job",
      header: "Job Order",
      cell: (x) => (
        <div>
          <p>{x.workOrder.woNo}</p>
          <p className="text-xs text-muted">
            {x.process}, {x.machine.code}
          </p>
        </div>
      ),
    },
    { key: "de", header: "Highest ΔE", hideOnMobile: true, cell: (x) => (x.readings.length ? <span className="tabular-nums">{formatQty(Math.max(...x.readings.map((r) => Number(r.deltaE))))}</span> : "—") },
    { key: "when", header: "Inspected", cell: (x) => `${formatDateTime(x.inspectedAt)}${x.inspectedBy ? `, ${x.inspectedBy}` : ""}` },
    { key: "status", header: "Result", cell: (x) => <ResultBadge result={x.result} /> },
  ];
  return (
    <>
      <PageHeader
        title="In-Process Inspection"
        description="First article and checks on the running machine. Where a process needs a first article, good output counts only after it passed."
        crumbs={[{ label: "QC" }, { label: "In-Process Inspection" }]}
        actions={
          inspect && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setOpen(true)}>
              New inspection
            </Button>
          )
        }
      />
      {missing.length > 0 && (
        <Card title="Waiting for a first article" className="mb-4">
          <ul className="divide-y divide-line">
            {missing.map((r) => (
              <li key={r.sessionId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm first:pt-0 last:pb-0">
                <span>
                  <span className="font-medium">{r.machine.code}</span>: {r.workOrder.woNo}, {r.process}
                  {r.firstArticle.inspNo && <span className="text-danger"> – {r.firstArticle.inspNo} failed</span>}
                </span>
                {inspect && (
                  <Button size="sm" onClick={() => set({ session: r.sessionId })}>
                    Inspect
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(x) => x.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(n) => set({ page: String(n) })}
        onRowClick={(x) => navigate(`/qc/in-process-inspection/${x.id}`)}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Inspection, Job Order or machine" />
            <Select value={get("kind")} onChange={(e) => set({ kind: e.target.value })} className="sm:w-44" aria-label="Type">
              <option value="">All types</option>
              <option value="FIRST_ARTICLE">First article</option>
              <option value="IN_PROCESS">In-process</option>
            </Select>
            <Select value={get("result")} onChange={(e) => set({ result: e.target.value })} className="sm:w-36" aria-label="Result">
              <option value="">All results</option>
              <option value="PASS">Pass</option>
              <option value="FAIL">Fail</option>
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No in-process inspections found.</p>}
      />
      {inspect && (open || asked) && running.data && (
        <InspectDialog
          jobs={running.data}
          sessionId={asked}
          onClose={() => {
            setOpen(false);
            if (asked) set({ session: "" });
          }}
          onDone={(id) => navigate(`/qc/in-process-inspection/${id}`)}
        />
      )}
    </>
  );
}

interface ReadingDraft {
  key: string;
  colour: Picked | null;
  l: string;
  a: string;
  b: string;
}
/** L*, a*, b* of one reading. Used here and for ink batches. */
export function LabInputs({ value, onChange, error }: { value: { l: string; a: string; b: string }; onChange: (v: { l: string; a: string; b: string }) => void; error: (k: "labL" | "labA" | "labB") => string | undefined }) {
  const input = (k: "l" | "a" | "b", label: string, key: "labL" | "labA" | "labB") => (
    <Field label={label} required error={error(key)}>
      {(p) => <Input {...p} inputMode="text" value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />}
    </Field>
  );
  return (
    <div className="grid grid-cols-3 gap-2">
      {input("l", "L*", "labL")}
      {input("a", "a*", "labA")}
      {input("b", "b*", "labB")}
    </div>
  );
}

/** Text typed as a number; left as typed when it isn't one, so the server names the field. */
export const asNumber = (v: string) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v);

export function InspectDialog({ jobs, sessionId, onClose, onDone }: { jobs: RunningJob[]; sessionId: string; onClose: () => void; onDone: (id: string) => void }) {
  const first = jobs.find((j) => j.sessionId === sessionId);
  const [session, setSession] = useState(first?.sessionId ?? (jobs.length === 1 ? jobs[0]!.sessionId : ""));
  // Limits of Master Card targets come from the card of the job being checked.
  const templates = useInspectionTemplates({ type: "IPQC", status: "ACTIVE", workOrderId: jobs.find((j) => j.sessionId === session)?.workOrder.id });
  const [kind, setKind] = useState<"FIRST_ARTICLE" | "IN_PROCESS">(first ? (first.firstArticle.passed ? "IN_PROCESS" : "FIRST_ARTICLE") : "FIRST_ARTICLE");
  const [templateId, setTemplateId] = useState("");
  const [answers, setAnswers] = useState<Record<number, { pass?: boolean | null; value?: string; note?: string }>>({});
  const [readings, setReadings] = useState<ReadingDraft[]>([]);
  const [remarks, setRemarks] = useState("");
  const [txn] = useState(newTxnId);
  const items = templates.data?.find((t) => t.id === templateId)?.items ?? [];
  const addReading = (colour: Picked | null) => setReadings((l) => [...l, { key: newTxnId(), colour, l: "", a: "", b: "" }]);
  const cardColours = (jobs.find((j) => j.sessionId === session)?.colours ?? []).filter((c) => !readings.some((r) => r.colour?.id === c.id));
  const answer = (i: number, patch: object) => setAnswers((a) => ({ ...a, [i]: { ...a[i], ...patch } }));
  return (
    <FormDialog<{ id: string; inspNo: string; result: string }>
      title="In-process inspection"
      size="lg"
      confirmLabel="Save result"
      refresh={["qc", "hh"]}
      onClose={onClose}
      onDone={(r) => onDone(r.id)}
      done={(r) => `${r.inspNo}: ${r.result === "PASS" ? "passed" : "failed"}.`}
      onSave={() =>
        api.post("/qc/process-inspections", {
          kind,
          sessionId: session,
          templateId: templateId || null,
          results: items.map((_, index) => ({ index, pass: answers[index]?.pass ?? null, value: answers[index]?.value?.trim() ? asNumber(answers[index].value) : null, note: answers[index]?.note ?? "" })),
          readings: readings.map((r) => ({ standardId: r.colour?.id ?? "", labL: asNumber(r.l), labA: asNumber(r.a), labB: asNumber(r.b) })),
          remarks,
          clientTxnId: txn,
        })
      }
    >
      {(field) => (
        <>
          <Field label="Running job" required error={field("sessionId")} className="sm:col-span-2" hint={jobs.length ? undefined : "No machine is running now."}>
            {(p) => (
              <Select {...p} value={session} onChange={(e) => setSession(e.target.value)}>
                <option value="">Choose…</option>
                {jobs.map((j) => (
                  <option key={j.sessionId} value={j.sessionId}>
                    {j.machine.code} – {j.workOrder.woNo}, {j.process}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Type" required error={field("kind")}>
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="FIRST_ARTICLE">First article (before production)</option>
                <option value="IN_PROCESS">In-process (while running)</option>
              </Select>
            )}
          </Field>
          <Field label="Checks" error={field("templateId")} hint={templates.data && !templates.data.length ? "No in-process template yet (Master Data › Inspection Template)." : undefined}>
            {(p) => (
              <Select
                {...p}
                value={templateId}
                onChange={(e) => {
                  setTemplateId(e.target.value);
                  setAnswers({});
                }}
              >
                <option value="">Colour readings only</option>
                {templates.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {items.length > 0 && (
            <ol className="divide-y divide-line sm:col-span-2">
              {items.map((c, i) => (
                <CheckRow key={i} item={c} value={answers[i] ?? {}} onChange={(patch) => answer(i, patch)} error={field(`results.${i}`) ?? field(`results.${i}.value`)} />
              ))}
            </ol>
          )}
          <fieldset className="space-y-3 sm:col-span-2">
            <legend className="mb-2 text-sm font-semibold">Colour readings</legend>
            {readings.map((r, i) => {
              const update = (patch: Partial<ReadingDraft>) => setReadings((l) => l.map((x) => (x.key === r.key ? { ...x, ...patch } : x)));
              return (
                <div key={r.key} className="grid gap-3 border-t border-line pt-3 sm:grid-cols-[1fr_1fr_auto] sm:items-start">
                  <ColourField required value={r.colour} onChange={(colour) => update({ colour })} error={field(`readings.${i}.standardId`)} />
                  <LabInputs value={r} onChange={update} error={(k) => field(`readings.${i}.${k}`)} />
                  <Button variant="ghost" className="sm:mt-6" aria-label="Remove reading" icon={<Trash2 className="size-4" />} onClick={() => setReadings((l) => l.filter((x) => x.key !== r.key))} />
                </div>
              );
            })}
            <div className="flex flex-wrap gap-2">
              {cardColours.map((c) => (
                <Button key={c.id} size="sm" icon={<Plus className="size-4" />} onClick={() => addReading({ id: c.id, label: `${c.code} – ${c.name}` })}>
                  {c.code}
                </Button>
              ))}
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => addReading(null)}>
                {cardColours.length ? "Other colour" : "Add colour reading"}
              </Button>
            </div>
          </fieldset>
          <Field label="Remarks" error={field("remarks")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

const limits = (c: TemplateItem) => (c.kind === "MEASURE" ? [c.target && `target ${c.target}`, c.min != null && `min ${c.min}`, c.max != null && `max ${c.max}`, c.unit].filter(Boolean).join(", ") : c.target);

function CheckRow({ item, value, onChange, error }: { item: TemplateItem; value: { pass?: boolean | null; value?: string; note?: string }; onChange: (p: object) => void; error?: string }) {
  return (
    <li className="grid gap-2 py-3 text-sm sm:grid-cols-[1fr_auto_12rem] sm:items-center">
      <div>
        <p className="font-medium">
          {item.label}
          {item.required && <span className="ml-0.5 text-danger">*</span>}
        </p>
        {limits(item) && <p className="text-xs text-muted">{limits(item)}</p>}
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
      {item.kind === "MEASURE" ? (
        <Input className="sm:w-28" inputMode="decimal" aria-label={`${item.label} value`} value={value.value ?? ""} onChange={(e) => onChange({ value: e.target.value })} />
      ) : (
        <div className="flex gap-1">
          <Button size="sm" variant={value.pass === true ? "primary" : "secondary"} aria-pressed={value.pass === true} onClick={() => onChange({ pass: true })}>
            Pass
          </Button>
          <Button size="sm" variant={value.pass === false ? "danger" : "secondary"} aria-pressed={value.pass === false} onClick={() => onChange({ pass: false })}>
            Fail
          </Button>
        </div>
      )}
      <Input aria-label={`${item.label} note`} placeholder="Note" value={value.note ?? ""} onChange={(e) => onChange({ note: e.target.value })} />
    </li>
  );
}

export function ReadingsTable({ readings }: { readings: Reading[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-muted">
          <tr>
            {["Colour standard", "L* / a* / b*", "ΔE2000", "Tolerance", "Result"].map((h) => (
              <th key={h} className="py-1.5 pr-3 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {readings.map((r) => (
            <tr key={r.id}>
              <td className="py-2 pr-3">
                <Link to={`/master-data/colour-standard-master/${r.colour.id}`} className="text-primary hover:underline">
                  {r.colour.code}
                </Link>{" "}
                <span className="text-muted">
                  {r.colour.name}, Rev {String(r.revisionNo).padStart(2, "0")}
                </span>
              </td>
              <td className="py-2 pr-3 whitespace-nowrap tabular-nums">
                {formatQty(r.labL)} / {formatQty(r.labA)} / {formatQty(r.labB)}
              </td>
              <td className="py-2 pr-3 font-semibold tabular-nums">{formatQty(r.deltaE)}</td>
              <td className="py-2 pr-3 tabular-nums">{r.tolerance ? formatQty(r.tolerance) : "None set"}</td>
              <td className="py-2">
                <ResultBadge result={r.pass} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProcessInspectionDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const [ncr, setNcr] = useState(false);
  const found = useQuery({ queryKey: ["qc", "process-inspections", "detail", id], queryFn: () => api.get<Inspection>(`/qc/process-inspections/${id}`) });
  if (found.isPending) return <LoadingState />;
  if (found.error) return <ErrorState error={found.error} onRetry={() => void found.refetch()} />;
  const x = found.data;
  return (
    <>
      <PageHeader
        title={x.inspNo}
        description={`${KIND_LABEL[x.kind]} inspection`}
        crumbs={[{ label: "QC" }, { label: "In-Process Inspection", to: "/qc/in-process-inspection" }, { label: x.inspNo }]}
        actions={can("qc.ncr.manage") && <Button onClick={() => setNcr(true)}>Raise NCR</Button>}
      />
      <div className="grid gap-4 lg:grid-cols-[20rem_1fr] lg:items-start">
        <Card title="Inspection" actions={<ResultBadge result={x.result} />}>
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted">Job Order</dt>
            <dd>
              <Link to={`/planning/job-order/${x.workOrder.id}`} className="text-primary hover:underline">
                {x.workOrder.woNo}
              </Link>
            </dd>
            <dt className="text-muted">Process</dt>
            <dd>{x.process}</dd>
            <dt className="text-muted">Machine</dt>
            <dd>{x.machine.code}</dd>
            <dt className="text-muted">Inspected</dt>
            <dd>
              {formatDateTime(x.inspectedAt)}
              {x.inspectedBy && `, ${x.inspectedBy}`}
            </dd>
            {x.remarks && (
              <>
                <dt className="text-muted">Remarks</dt>
                <dd>{x.remarks}</dd>
              </>
            )}
          </dl>
        </Card>
        <div className="min-w-0 space-y-4">
          {x.checks.length > 0 && (
            <Card title={x.template?.name ?? "Checks"}>
              <ul className="divide-y divide-line text-sm">
                {x.checks.map((c, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                    <span className="min-w-0">
                      {c.label}
                      <span className="block text-xs text-muted">{[limits(c), c.note].filter(Boolean).join(" – ")}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      {c.value !== null && (
                        <span className="tabular-nums">
                          {formatQty(c.value)} {c.unit}
                        </span>
                      )}
                      {c.pass === null ? <Badge>Not checked</Badge> : <ResultBadge result={c.pass} />}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {x.readings.length > 0 && (
            <Card title="Colour readings">
              <ReadingsTable readings={x.readings} />
            </Card>
          )}
        </div>
      </div>
      {ncr && <NcrDialog from={{ source: "IN_PROCESS", processInspectionId: x.id, label: x.inspNo, workOrder: { id: x.workOrder.id, label: x.workOrder.woNo } }} onClose={() => setNcr(false)} onDone={(n) => navigate(`/qc/ncr/${n}`)} />}
    </>
  );
}
