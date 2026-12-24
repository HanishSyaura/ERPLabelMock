import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { DataTable, EmptyState, ErrorState, LoadingState, PageHeader, type Column } from "@/components/common";
import { useUrlFilters } from "@/components/forms";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { RollBadge, type RollStatus } from "@/modules/shopfloor/roll-page";
import { KIND_LABEL, ResultBadge } from "@/modules/qc/process-inspection-pages";

/** Reports: columns and rows come from the server, so the screen and the CSV always agree. */

type CellType = "text" | "qty" | "pct" | "minutes" | "hours" | "day" | "datetime" | "count";
type Cell = string | number | null;
interface Report {
  key: string;
  title: string;
  from: string;
  to: string;
  note: string;
  columns: { key: string; label: string; type: CellType }[];
  rows: Record<string, Cell>[];
}
const show = (v: Cell | undefined, type: CellType) => (v === null || v === undefined || v === "" ? "—" : type === "day" ? formatDate(String(v)) : type === "datetime" ? formatDateTime(String(v)) : type === "pct" ? `${formatQty(v)}%` : type === "text" ? String(v) : formatQty(v));

/** Labels in use (voided ones only counted): a void label never shipped, so it is not part of the range. */
function labelRange(labels: { labelNo: string; status: string }[]) {
  const live = labels.filter((l) => l.status !== "VOID");
  const voided = labels.length - live.length;
  const range = live.length ? `, labels ${live[0]!.labelNo}${live.length > 1 ? ` to ${live.at(-1)!.labelNo}` : ""}` : "";
  return `${range}${voided ? ` (${voided} void)` : ""}`;
}

export function ReportsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const { get, set } = useUrlFilters();
  const list = useQuery({ queryKey: ["reports"], queryFn: () => api.get<{ key: string; title: string }[]>("/reports"), staleTime: Infinity });
  const key = get("report") || "production";
  const range = qs({ from: get("from"), to: get("to") });
  const report = useQuery({ queryKey: ["reports", key, range], queryFn: () => api.get<Report>(`/reports/${key}${range}`) });
  const [busy, setBusy] = useState(false);
  const r = report.data;
  type Row = { no: number; row: Report["rows"][number] };
  const columns: Column<Row>[] = (r?.columns ?? []).map((c) => ({
    key: c.key,
    header: c.label,
    className: c.type === "text" || c.type === "day" || c.type === "datetime" ? undefined : "text-right tabular-nums",
    cell: ({ row }) => show(row[c.key], c.type),
  }));
  const download = async () => {
    setBusy(true);
    try {
      const file = await api.get<{ fileName: string; csv: string }>(`/reports/${key}/csv${range}`);
      // BOM: Excel then reads ΔE, – and ÷ as UTF-8.
      const url = URL.createObjectURL(new Blob(["﻿", file.csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file.fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="Reports"
        description="Counted from what was recorded, at the moment you open it."
        crumbs={[{ label: "Reports" }, { label: r?.title ?? "Reports" }]}
        actions={
          can("reports.export") && (
            <Button icon={<Download className="size-4" />} loading={busy} disabled={!r?.rows.length} onClick={() => void download()}>
              Download CSV
            </Button>
          )
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-[18rem_11rem_11rem]">
        <Field label="Report">
          {(p) => (
            <Select {...p} value={key} onChange={(e) => set({ report: e.target.value })}>
              {list.data?.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="From">{(p) => <Input {...p} type="date" value={get("from") || r?.from || ""} onChange={(e) => set({ from: e.target.value, to: get("to") || r?.to || "" })} />}</Field>
        <Field label="To">{(p) => <Input {...p} type="date" value={get("to") || r?.to || ""} onChange={(e) => set({ to: e.target.value, from: get("from") || r?.from || "" })} />}</Field>
      </div>
      {report.isPending ? (
        <LoadingState />
      ) : report.error ? (
        <ErrorState error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        <>
          <DataTable key={`${key}${range}`} columns={columns} rows={r!.rows.map((row, no) => ({ no, row }))} rowKey={(x) => String(x.no)} empty={<EmptyState title="Nothing recorded in this period" />} />
          <p className="mt-3 max-w-prose text-sm text-muted">{r!.note}</p>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Traceability
// ---------------------------------------------------------------------------

interface JobTrace {
  id: string;
  woNo: string;
  status: string;
  quantity: string;
  uom: string;
  pjo: { id: string; pjoNo: string };
  customer: string | null;
  customerRef: string | null;
  fatherCode: string;
  labelDescription: string;
  artworkRevision: number;
  masterCardRevision: number | null;
  materials: { code: string; description: string; lotRef: string | null; epcs: string[]; uom: string; issued: string; back: string; iqc: { inspNo: string; status: string } | null }[];
  inks: { batchNo: string; name: string; uom: string; used: string; components: { materialCode: string; lotRef: string | null }[] }[];
  sessions: { id: string; sessionNo: string; process: string; machine: string; operator: string | null; checkInAt: string; checkOutAt: string | null; good: string; reject: string }[];
  rolls: { id: string; rollNo: string; process: string; qty: string; uom: string; location: string | null; status: RollStatus; from: string[] }[];
  processInspections: { id: string; inspNo: string; kind: "FIRST_ARTICLE" | "IN_PROCESS"; result: "PASS" | "FAIL"; inspectedAt: string }[];
  oqc: { id: string; inspNo: string; status: string; qty: string; uom: string; checkedInAt: string; labels: { labelNo: string; status: string }[] }[];
  ncrs: { id: string; ncrNo: string; title: string; status: string }[];
}
interface Trace {
  code: string;
  found: string[];
  lots: { id: string; inspNo: string; status: string; supplierName: string | null; qty: string; uom: string; checkedInAt: string; material: { code: string; description: string } | null }[];
  jobs: JobTrace[];
  totalJobs: number;
}

export function TraceabilityPage() {
  const { get, set } = useUrlFilters();
  const code = get("code");
  const [text, setText] = useState(code);
  const trace = useQuery({ queryKey: ["reports", "trace", code], queryFn: () => api.get<Trace>(`/reports/trace${qs({ code })}`), enabled: !!code });
  const t = trace.data;
  return (
    <>
      <PageHeader title="Traceability" description="From a material lot, EPC, ink batch, roll or shipping label to its Job Orders, and back to everything that went into them." crumbs={[{ label: "Reports" }, { label: "Traceability" }]} />
      <form
        className="mb-4 flex max-w-xl items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          set({ code: text.trim() });
        }}
      >
        <Field label="Number or lot" hint="Job Order, order, inspection, ink batch, roll, shipping label, EPC or material lot" className="flex-1">
          {(p) => <Input {...p} value={text} onChange={(e) => setText(e.target.value)} autoFocus />}
        </Field>
        <Button type="submit" variant="primary" className="mb-[1.375rem]" loading={trace.isFetching}>
          Trace
        </Button>
      </form>
      {trace.error && <ErrorState error={trace.error} />}
      {t && !t.found.length && <EmptyState title={`Nothing is recorded under ${t.code}`} description="Check the number. Lots must be typed as they were at issue or receiving." />}
      {t && t.found.length > 0 && (
        <div className="space-y-4">
          <p className="text-sm">
            <span className="font-semibold">{t.code}</span>: {t.found.join(", ").toLowerCase()}. {t.totalJobs === 0 ? "No Job Order used it yet." : `${t.totalJobs} Job Order${t.totalJobs === 1 ? "" : "s"}${t.totalJobs > t.jobs.length ? `, the first ${t.jobs.length} shown` : ""}.`}
          </p>
          {t.lots.length > 0 && (
            <Card title="Received">
              <List rows={t.lots} empty="" row={(l) => (
                <>
                  <span>
                    <Link to={`/qc/iqc-check-in-out/${l.id}`} className="text-primary hover:underline">{l.inspNo}</Link> {l.material?.code} {l.material?.description}
                    <Small>{[formatDateTime(l.checkedInAt), l.supplierName, `${formatQty(l.qty)} ${l.uom}`].filter(Boolean).join(", ")}</Small>
                  </span>
                  <StatusBadge kind="qc" value={l.status} />
                </>
              )} />
            </Card>
          )}
          {t.jobs.map((j) => (
            <JobCard key={j.id} job={j} />
          ))}
        </div>
      )}
    </>
  );
}

const Small = ({ children }: { children: ReactNode }) => <span className="block text-xs text-muted">{children}</span>;

function List<T>({ rows, row, empty }: { rows: T[]; row: (r: T) => ReactNode; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-line text-sm">
      {rows.map((r, i) => (
        <li key={i} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
          {row(r)}
        </li>
      ))}
    </ul>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="min-w-0">
    <h3 className="mb-2 text-sm font-semibold">{title}</h3>
    {children}
  </section>
);

function JobCard({ job: j }: { job: JobTrace }) {
  return (
    <Card
      title={
        <Link to={`/planning/job-order/${j.id}`} className="text-primary hover:underline">
          {j.woNo}
        </Link>
      }
      actions={<StatusBadge kind="wo" value={j.status} />}
    >
      <p className="mb-4 text-sm">
        {formatQty(j.quantity)} {j.uom} of {j.fatherCode}, {j.labelDescription}
        <Small>{[j.pjo.pjoNo, j.customer, j.customerRef && `ref. ${j.customerRef}`, `artwork Rev ${j.artworkRevision}`, j.masterCardRevision && `Master Card Rev ${j.masterCardRevision}`].filter(Boolean).join(", ")}</Small>
      </p>
      <div className="grid gap-6 lg:grid-cols-2">
        <Part title="Material">
          <List rows={j.materials} empty="No material issued." row={(m) => (
            <>
              <span>
                {m.code} {m.description}
                <Small>
                  {m.lotRef ? `Lot ${m.lotRef}` : "No lot recorded"}
                  {m.iqc && `, ${m.iqc.inspNo}`}
                </Small>
                {m.epcs.length > 0 && <Small>EPC {m.epcs.join(", ")}</Small>}
              </span>
              <span className="text-right whitespace-nowrap tabular-nums">
                {formatQty(m.issued)} {m.uom}
                {Number(m.back) > 0 && <Small>{formatQty(m.back)} returned or scrapped</Small>}
              </span>
            </>
          )} />
        </Part>
        <Part title="Ink">
          <List rows={j.inks} empty="No ink batch issued." row={(i) => (
            <>
              <span>
                {i.batchNo} {i.name}
                <Small>{i.components.map((c) => `${c.materialCode}${c.lotRef ? ` lot ${c.lotRef}` : ""}`).join(", ")}</Small>
              </span>
              <span className="whitespace-nowrap tabular-nums">
                {formatQty(i.used)} {i.uom}
              </span>
            </>
          )} />
        </Part>
        <Part title="Production">
          <List rows={j.sessions} empty="Not produced yet." row={(s) => (
            <>
              <span>
                {s.process} on {s.machine}
                <Small>
                  {s.operator}, {formatDateTime(s.checkInAt)}
                  {s.checkOutAt ? ` to ${formatDateTime(s.checkOutAt)}` : ", running"}
                </Small>
              </span>
              <span className="text-right whitespace-nowrap tabular-nums">
                {formatQty(s.good)} good
                <Small>{formatQty(s.reject)} reject</Small>
              </span>
            </>
          )} />
        </Part>
        {j.rolls.length > 0 && (
          <Part title="Rolls">
            <List rows={j.rolls} empty="" row={(r) => (
              <>
                <span>
                  <Link to={`/shopfloor/roll-tracking?roll=${r.id}`} className="text-primary hover:underline">{r.rollNo}</Link>
                  <Small>{[r.process, r.from.length > 0 && `from ${r.from.join(" and ")}`, r.location].filter(Boolean).join(", ")}</Small>
                </span>
                <span className="text-right whitespace-nowrap tabular-nums">
                  {formatQty(r.qty)} {r.uom} <RollBadge status={r.status} />
                </span>
              </>
            )} />
          </Part>
        )}
        <Part title="Quality">
          <List
            rows={[
              ...j.processInspections.map((x) => ({ to: `/qc/in-process-inspection/${x.id}`, no: x.inspNo, text: `${KIND_LABEL[x.kind]}, ${formatDateTime(x.inspectedAt)}`, badge: <ResultBadge result={x.result} /> })),
              ...j.oqc.map((x) => ({ to: `/qc/oqc-check-in-out/${x.id}`, no: x.inspNo, text: `OQC of ${formatQty(x.qty)} ${x.uom}${labelRange(x.labels)}`, badge: <StatusBadge kind="qc" value={x.status} /> })),
              ...j.ncrs.map((x) => ({ to: `/qc/ncr/${x.id}`, no: x.ncrNo, text: x.title, badge: <StatusBadge kind="ncr" value={x.status} /> })),
            ]}
            empty="No inspection or NCR."
            row={(x) => (
              <>
                <span>
                  <Link to={x.to} className="text-primary hover:underline">
                    {x.no}
                  </Link>
                  <Small>{x.text}</Small>
                </span>
                {x.badge}
              </>
            )}
          />
        </Part>
      </div>
      {j.status === "CANCELLED" && <Badge tone="danger">This Job Order was cancelled</Badge>}
    </Card>
  );
}
