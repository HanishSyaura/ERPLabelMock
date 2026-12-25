import { FormDialog, useUrlFilters, withParams } from "@/components/forms";
import { PrintDocumentButton } from "@/modules/documents/print-dialog";
import { Barcode as BarcodeIcon, Pencil, Plus } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { RecordLabelDialog } from "@/modules/labels/record-label";
import { DataTable, ErrorState, LoadingState, PageHeader, Paged, SearchInput, Tabs, type Column } from "@/components/common";
import { checkoutLabel, StatusBadge, statusLabel } from "@/components/status";
import { Filter, FilterText } from "@/components/table-tools";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import type { ReasonOption } from "./reason-select";
import { formatDate, formatDateTime, formatQty, humanize } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { ArtworkPreview, ArtworkThumb } from "@/modules/bom/artwork";
import { NoteConfirmDialog } from "@/modules/bom/bom-dialogs";
import { ConversionPanel } from "@/modules/bom/conversion-panel";
import { ReconciliationPanel } from "./reconciliation-panel";
import { jobCustomerLines, PJO_FILTERS, PRIORITIES, useJobCustomer, useProcesses, type PjoFilter, useRoutines, type FloorState, type PjoDetail, type PjoStage, useJourney, usePjo, usePjos, useWorkOrder, type Journey, type OutputEntry, type PjoRow, type WoProcess, type WoView } from "./api";
import { WorkOrderSetupsCard } from "@/modules/shopfloor/setups";
import { WorkOrderToolsCard } from "@/modules/master-data/print-tool-page";
import { PjoCompletionCard } from "./completion-pages";
import { SampleNotice } from "@/modules/sample/sample-link";
import { ApproveRejectDialog } from "./approve-reject-dialog";
import { CorrectOutputDialog } from "./correct-output-dialog";
import { AuthorizeDialog, ChangeMachineDialog, EarlyStartDialog, JobOrderDialog } from "./order-dialogs";
import { localDay } from "./ops-api";
import { PriorityDialog } from "./schedule-page";

const Info = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="contents">
    <dt className="text-muted">{label}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </div>
);

// ---------------------------------------------------------------------------
// Production Job Order
// ---------------------------------------------------------------------------

const PJO_STAGES: { id: PjoStage; label: string; empty: string; statuses: [string, string][] }[] = [
  { id: "planned", label: "Planned", empty: "No Production Job Orders waiting for production.", statuses: [["DRAFT", "Draft"], ["RELEASED", "Released"]] },
  { id: "in_progress", label: "In Progress", empty: "No Production Job Orders in production.", statuses: [] },
  { id: "to_finish", label: "To finish", empty: "No orders are waiting for Finish order.", statuses: [] },
  { id: "completed", label: "Completed", empty: "No completed Production Job Orders yet.", statuses: [["CLOSED", "Closed"], ["CANCELLED", "Cancelled"]] },
];

const NO_JOB_FILTER = { jobStatus: "", due: "", completedFrom: "", completedOn: "" };

/** The column filters in the address. */
const pjoFilters = (get: (k: string) => string) => Object.fromEntries(PJO_FILTERS.map((k) => [k, get(k)])) as Record<PjoFilter, string>;
/** Not shown for finished orders (no such column), so not kept when changing tab. */
const OPEN_ONLY = { startFrom: "", startTo: "", endFrom: "", endTo: "", processId: "" };

/** Old Daily jobs links (a tab until 2026-12-24): the same orders in the list. */
function dailyTarget(section: string, date: string) {
  if (section === "completed") return `completedOn=${date || localDay()}`;
  return `stage=${section === "planned" ? "planned" : "in_progress"}`;
}

/** Planning › Production Job Order: the orders by stage. */
export function PjoListPage() {
  const { get, set } = useUrlFilters();
  // The dashboard's figures open the orders whose job they counted, whatever their stage.
  const byJob = !!(get("jobStatus") || get("due") || get("completedFrom") || get("completedOn"));
  const stage = PJO_STAGES.find((s) => s.id === get("stage"))?.id ?? (byJob ? undefined : "planned");
  const list = usePjos({ page: 1, pageSize: 1, q: get("q"), ...pjoFilters(get), ...OPEN_ONLY });
  const counts = list.data?.meta.stages;
  if (get("tab") === "daily") return <Navigate to={`/planning/production-job-order?${dailyTarget(get("section"), get("date"))}`} replace />;
  return (
    <>
      <PageHeader title="Production Job Order" description="One order, one job. It comes from the sales order as a draft and starts on the shopfloor after the planner releases it." crumbs={[{ label: "Planning" }, { label: "Production Job Order" }]} />
      <Tabs
        tabs={PJO_STAGES.map((s) => ({ id: s.id as string, label: <>{s.label} <span className="ml-1 rounded-full bg-surface px-1.5 text-xs text-text tabular-nums">{counts?.[s.id] ?? "…"}</span></> }))}
        value={stage ?? ""}
        onChange={(id) => set({ ...NO_JOB_FILTER, ...OPEN_ONLY, status: "", floor: "", stage: id })}
      />
      <PjoTable key={stage ?? "all"} stage={stage} />
    </>
  );
}

const FLOOR: Record<FloorState, { label: string; tone: "primary" | "warning" | "danger" }> = {
  RUNNING: { label: "Running", tone: "primary" },
  PAUSED: { label: "Paused", tone: "warning" },
  ON_HOLD: { label: "On hold", tone: "danger" },
};

const requiredColumn: Column<PjoRow> = { key: "req", header: "Required", hideOnMobile: true, cell: (p) => formatDate(p.requiredDate) };

/** In Progress: what runs now, how far it is and what was made today. */
const PROGRESS_COLUMNS: Column<PjoRow>[] = [
  {
    key: "step",
    header: "Current step / machine",
    cell: (p) =>
      p.progress?.current.length
        ? p.progress.current.map((c, i) => (
            <div key={i}>
              <p className="whitespace-nowrap">{c.process}</p>
              <p className="text-xs text-muted sm:whitespace-nowrap">{c.machines.length ? c.machines.map((m) => `${m.code} – ${m.name}`).join(", ") : "No machine yet"}</p>
            </div>
          ))
        : "—",
  },
  {
    key: "progress",
    header: "Progress",
    cell: ({ progress: s }) => {
      if (!s) return "—";
      const pct = s.stepsTotal ? Math.round((s.stepsDone / s.stepsTotal) * 100) : 0;
      return (
        <div className="min-w-28">
          <p className="text-xs whitespace-nowrap text-muted">
            {s.stepsDone} / {s.stepsTotal} steps
          </p>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label="Steps done" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-action" style={{ width: `${pct}%` }} />
          </div>
        </div>
      );
    },
  },
  {
    key: "today",
    header: "Output today",
    cell: (p) =>
      p.progress?.outputToday.length
        ? p.progress.outputToday.map((o, i) => (
            <p key={i} className="text-xs whitespace-nowrap tabular-nums">
              {o.process}: {formatQty(o.good)}
              {o.reject !== "0" && <span className="text-danger"> / {formatQty(o.reject)} reject</span>}
            </p>
          ))
        : "—",
  },
];

/** To finish and Completed: what was made and when the job was done. */
const DONE_COLUMNS: Column<PjoRow>[] = [
  { key: "fin", header: "Finished / ordered", className: "text-right", cell: (p) => <span className="whitespace-nowrap tabular-nums">{p.progress ? formatQty(p.progress.finishedQty) : "—"} / {formatQty(p.orderQty)} {p.uom}</span> },
  { key: "done", header: "Job completed", cell: (p) => (p.progress?.completedAt ? <span className="whitespace-nowrap">{formatDateTime(p.progress.completedAt)}</span> : "—") },
];

function PjoTable({ stage }: { stage?: PjoStage }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const [q, status, floor, jobStatus, due, completedFrom, completedOn] = [get("q"), get("status"), get("floor"), get("jobStatus"), get("due"), get("completedFrom"), get("completedOn")];
  const filter = pjoFilters(get);
  const processes = useProcesses("ACTIVE");
  const list = usePjos({ page, q, status, stage, floor, jobStatus, due, completedFrom, completedOn, ...filter });
  const current = PJO_STAGES.find((s) => s.id === stage);
  const finished = stage === "to_finish" || stage === "completed";
  const jobFilter = [
    jobStatus && jobStatus.split(",").map((s) => statusLabel("wo", s)).join(" or "),
    due && ({ overdue: "Overdue", today: "Due today", week: "Due this week" }[due] ?? due),
    completedFrom && `Completed since ${formatDate(`${completedFrom}T00:00:00`)}`,
    completedOn && !finished && `Job completed on ${formatDate(`${completedOn}T00:00:00`)}`,
  ].filter(Boolean).join(", ");
  const filtered = !!(status || floor || completedOn || Object.values(filter).some(Boolean));
  const text = (k: PjoFilter, label: string, whole = false) => (
    <Filter key={k} label={label} active={!!filter[k]}>
      <FilterText label={label} whole={whole} value={filter[k]} onChange={(v) => set({ [k]: v })} />
    </Filter>
  );
  const date = (k: PjoFilter, label: string) => (
    <Filter key={k} label={label} active={!!filter[k]}>
      <Input type="date" value={filter[k]} onChange={(e) => set({ [k]: e.target.value })} aria-label={label} />
    </Filter>
  );
  const choice = (k: PjoFilter | "status", label: string, options: readonly (readonly [string, string])[]) => (
    <Filter key={k} label={label} active={!!get(k)}>
      <Select value={get(k)} onChange={(e) => set({ [k]: e.target.value })} aria-label={label}>
        <option value="">All</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
    </Filter>
  );
  const statusColumn: Column<PjoRow> = {
    key: "status",
    header: "Status",
    cell: (p) => (
      <div className="space-y-0.5">
        {stage === "in_progress" && p.progress && p.progress.state !== "DONE" ? <Badge tone={FLOOR[p.progress.state].tone}>{FLOOR[p.progress.state].label}</Badge> : p.job && p.status === "RELEASED" ? <StatusBadge kind="wo" value={p.job.status} /> : <StatusBadge kind="pjo" value={p.status} />}
        {stage === "in_progress" && p.progress?.state === "ON_HOLD" && p.progress.holdReason && <p className="line-clamp-2 max-w-48 text-xs text-muted">{p.progress.holdReason}</p>}
        {stage !== "in_progress" && p.job?.currentProcess && p.status === "RELEASED" && <p className="text-xs whitespace-nowrap text-muted">{p.job.currentProcess}, {p.job.completedProcesses} of {p.job.processCount} done</p>}
        {p.splitJobs && <p className="text-xs whitespace-nowrap text-muted">{p.jobOrderCount} Job Order{p.jobOrderCount === 1 ? "" : "s"}</p>}
      </div>
    ),
  };
  const columns: Column<PjoRow>[] = [
    { key: "art", header: "Artwork", cell: (p) => <ArtworkThumb file={p.artworkFile} className="size-12" /> },
    {
      key: "no",
      header: "Production Job Order",
      cell: (p) => (
        <div>
          <p className="font-medium whitespace-nowrap">
            {p.pjoNo} {p.kind === "SAMPLE" && <Badge tone="warning">Sample</Badge>}
          </p>
          <p className="text-xs text-muted">{p.customerRef ?? "—"}</p>
        </div>
      ),
    },
    {
      key: "fc",
      header: "Part Code / Label",
      cell: (p) => (
        <div className="min-w-0">
          <p className="font-medium">{p.fatherCode}</p>
          <p className="line-clamp-1 max-w-xs text-xs text-muted">{p.labelDescription}</p>
        </div>
      ),
    },
    ...(finished || completedOn ? DONE_COLUMNS : [
    { key: "qty", header: "Order Qty", className: "text-right", cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatQty(p.orderQty)} {p.uom}</span> },
    ...(stage === "in_progress" ? [statusColumn, ...PROGRESS_COLUMNS] : []),
    {
      key: "dates",
      header: "Estimated start / end",
      hideOnMobile: true,
      cell: (p) =>
        p.estimatedStart && p.estimatedEnd ? (
          <div className="text-xs whitespace-nowrap">
            <p>{formatDateTime(p.estimatedStart)}</p>
            <p className={isLate(p.estimatedEnd, p.requiredDate) ? "text-danger" : "text-muted"}>{formatDateTime(p.estimatedEnd)}</p>
          </div>
        ) : (
          <span className="line-clamp-2 max-w-48 text-xs text-muted">{p.estimateNote ?? "—"}</span>
        ),
    },
    ] satisfies Column<PjoRow>[]),
    requiredColumn,
    { key: "prio", header: "Priority", hideOnMobile: true, cell: (p) => <StatusBadge kind="priority" value={p.priority} /> },
    ...(stage === "in_progress" ? [] : [statusColumn]),
    { key: "material", header: "Material", hideOnMobile: true, cell: (p) => (p.material ? <StatusBadge kind="wms" value={p.material} /> : "—") },
    { key: "rev", header: "Revision", hideOnMobile: true, cell: (p) => <span className="text-xs whitespace-nowrap text-muted">Artwork {String(p.artworkRevision).padStart(2, "0")}, BOM {p.componentRevision ? String(p.componentRevision).padStart(2, "0") : "—"}</span> },
  ];
  return (
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(p) => p.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(p) => set({ page: String(p) })}
        onRowClick={(p) => navigate(`/planning/production-job-order/${p.id}`)}
        toolbar={
          <>
            <SearchInput value={q} onChange={(v) => set({ q: v })} placeholder="PJO no., customer ref, Part Code" />
            {text("pjoNo", "Production Job Order")}
            {text("customer", "Customer")}
            {text("salesOrder", "Sales order no.")}
            {text("customerPo", "Customer PO no.")}
            {text("partCode", "Part Code")}
            {text("label", "Label Description")}
            {text("qtyFrom", "Order Qty from", true)}
            {text("qtyTo", "Order Qty to", true)}
            {!finished && (
              <>
                {date("startFrom", "Estimated start from")}
                {date("startTo", "Estimated start to")}
                {date("endFrom", "Estimated end from")}
                {date("endTo", "Estimated end to")}
              </>
            )}
            {date("requiredFrom", "Required from")}
            {date("requiredTo", "Required to")}
            {choice("priority", "Priority", PRIORITIES.map((v) => [v, statusLabel("priority", v)] as const))}
            {!!current?.statuses.length && choice("status", "Status", current.statuses)}
            {!finished && choice("processId", "Current process", (processes.data ?? []).map((p) => [p.id, p.name] as const))}
            {stage === "in_progress" && (
              <Filter label="Production now" active={!!floor}>
                <Select value={floor} onChange={(e) => set({ floor: e.target.value })} aria-label="Production now">
                  <option value="">All</option>
                  {Object.entries(FLOOR).map(([v, f]) => (
                    <option key={v} value={v}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </Filter>
            )}
            {finished && (
              <Filter label="Job completed on" active={!!completedOn}>
                <Input type="date" value={completedOn} onChange={(e) => set({ completedOn: e.target.value })} aria-label="Job completed on" />
              </Filter>
            )}
            {choice("material", "Material", [...["REQUESTED", "SHORT", "WAITING", "READY"].map((v) => [v, statusLabel("wms", v)] as const), ["NONE", "No material status"]])}
            {text("artworkRev", "Artwork Rev", true)}
            {text("bomRev", "BOM Rev", true)}
            {filtered && (
              <Filter label={"\u00a0"} active={false}>
                <Button variant="ghost" onClick={() => set({ ...Object.fromEntries(PJO_FILTERS.map((k) => [k, ""])), status: "", floor: "", completedOn: "" })}>
                  Clear filters
                </Button>
              </Filter>
            )}
            {jobFilter && (
              <button type="button" onClick={() => set(NO_JOB_FILTER)} className="inline-flex items-center gap-1 rounded-md edge bg-info-soft px-2.5 py-1 text-xs font-medium" aria-label="Clear the filter">
                {jobFilter} ×
              </button>
            )}
            <div className="flex-1" />
            {can("planning.pjo.create") && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate("/planning/production-job-order/new")}>
                New Production Job Order
              </Button>
            )}
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{q || filtered || jobFilter || !current ? "No Production Job Orders match your filters." : current.empty}</p>}
      />
  );
}

/** Ends after the required day (its last minute still counts). */
const isLate = (end: string | null, required: string | null) => !!end && !!required && new Date(end) >= new Date(new Date(`${required.slice(0, 10)}T00:00:00`).getTime() + 86_400_000);

/** When the order is expected to run: the applied plan, else the scheduler's estimate. */
function PlanDates({ p }: { p: PjoDetail }) {
  const dates = p.plan ?? (p.estimate.start && p.estimate.end ? { start: p.estimate.start, end: p.estimate.end } : null);
  return (
    <>
      <Info label={p.plan ? "Planned start" : "Estimated start"}>{dates ? formatDateTime(dates.start) : "—"}</Info>
      <Info label={p.plan ? "Planned end" : "Estimated end"}>
        {dates ? formatDateTime(dates.end) : "—"} {dates && isLate(dates.end, p.requiredDate) && <Badge tone="danger">After the required date</Badge>}
        <span className="block text-xs text-muted">{p.plan ? `From the applied plan ${p.plan.runNo}` : (p.estimate.note ?? (p.material.waiting ? "Estimate as if the material were ready. It gets its place in the plan when the material is ready." : "Estimate from the machine queue. Material is not checked yet."))}</span>
      </Info>
    </>
  );
}

/** MRS of the order and where its material is. */
function MaterialInfo({ p }: { p: PjoDetail }) {
  const { can } = useAuth();
  const { mrs, notRequested } = p.material;
  if (!mrs.length && !notRequested.length) return null;
  return (
    <Info label="Material">
      <span className="flex flex-col gap-1">
        {mrs.map((m) => (
          <span key={m.id} className="flex flex-wrap items-center gap-2">
            {can("planning.mrs.view") ? <Link to={`/planning/material-requisition-sheet/${m.id}`} className="text-primary hover:underline">{m.mrsNo}</Link> : m.mrsNo}
            {m.wmsStatus && m.wmsStatus !== "RELEASED" ? <StatusBadge kind="wms" value={m.wmsStatus} /> : <StatusBadge kind="mrs" value={m.status} />}
          </span>
        ))}
        {notRequested.length > 0 && <span className="text-xs text-warning">No MRS asks for {notRequested.join(", ")} yet. Request it from the MRS page.</span>}
      </span>
    </Info>
  );
}

function EditPjoDialog({ p, onClose }: { p: PjoDetail; onClose: () => void }) {
  const [f, setF] = useState({ orderQty: p.orderQty, requiredDate: p.requiredDate?.slice(0, 10) ?? "", priority: p.priority as string, orderType: p.orderType ?? "", soItemRemark: p.soItemRemark ?? "", remarks: p.remarks ?? "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <FormDialog
      title={`Edit ${p.pjoNo}`}
      description={p.salesOrder ? `Made from sales order ${p.salesOrder.soNo}. A change here does not change the sales order.` : undefined}
      onSave={() => api.patch(`/planning/production-job-orders/${p.id}`, { ...f, requiredDate: f.requiredDate || null })}
      done="Saved. The estimated dates were worked out again."
      refresh={["planning"]}
      onClose={onClose}
    >
      {(field) => (
        <>
          <Field label={`Order quantity (${p.uom})`} required error={field("orderQty")}>{(x) => <Input {...x} inputMode="decimal" value={f.orderQty} onChange={set("orderQty")} />}</Field>
          <Field label="Required date" error={field("requiredDate")}>{(x) => <Input {...x} type="date" value={f.requiredDate} onChange={set("requiredDate")} />}</Field>
          <Field label="Priority">
            {(x) => (
              <Select {...x} value={f.priority} onChange={set("priority")}>
                {PRIORITIES.map((v) => <option key={v} value={v}>{humanize(v)}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Type" hint="Printed on the Production Order, e.g. NEW" error={field("orderType")}>{(x) => <Input {...x} maxLength={30} value={f.orderType} onChange={set("orderType")} />}</Field>
          <Field label="Sales order item remark" className="sm:col-span-2" error={field("soItemRemark")}>{(x) => <Input {...x} maxLength={500} value={f.soItemRemark} onChange={set("soItemRemark")} />}</Field>
          <Field label="Remarks" className="sm:col-span-2" error={field("remarks")}>{(x) => <Input {...x} value={f.remarks} onChange={set("remarks")} />}</Field>
        </>
      )}
    </FormDialog>
  );
}

/** The planner's release: freezes the Master Card and puts the job on the shopfloor. */
function ReleasePjoDialog({ p, onClose }: { p: PjoDetail; onClose: () => void }) {
  const routines = useRoutines();
  const [routineId, setRoutineId] = useState("");
  return (
    <FormDialog
      title={`Release ${p.pjoNo}?`}
      description={`${formatQty(p.orderQty)} ${p.uom} of ${p.bom.fatherCode}. The Master Card is frozen on this order the job becomes ready for the shopfloor and the machine schedule, and its material is requested from the WMS.`}
      confirmLabel="Release"
      disabled={!p.route && !routineId}
      onSave={() => api.post(`/planning/production-job-orders/${p.id}/release`, routineId ? { routineId } : {})}
      done={`${p.pjoNo} released. Its MRS went to the WMS.`}
      refresh={["planning", "shopfloor", "wms"]}
      onClose={onClose}
    >
      {(field) =>
        p.route ? (
          <p className="text-sm sm:col-span-2">
            <span className="text-muted">Processes: </span>
            {p.route.join(" → ")}
          </p>
        ) : (
          <Field label="Routine" required className="sm:col-span-2" error={field("routineId") ?? field("processIds")} hint="The Master Card has no routine in use, so choose the processes here.">
            {(x) => (
              <Select {...x} value={routineId} onChange={(e) => setRoutineId(e.target.value)}>
                <option value="">Choose…</option>
                {routines.data?.filter((r) => r.status === "ACTIVE").map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} – {r.steps.map((s) => s.process.name).join(" → ")}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )
      }
    </FormDialog>
  );
}

/** A job of the order, inside the order's page. `onChanged`: the order shows its status too. */
function PjoJob({ workOrderId, onChanged }: { workOrderId: string; onChanged: () => void }) {
  const wo = useWorkOrder(workOrderId);
  if (wo.isPending) return <LoadingState />;
  if (wo.error) return <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />;
  return <JobOrderDetail wo={wo.data} refetch={() => (void wo.refetch(), onChanged())} embedded />;
}

export function PjoDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const pjo = usePjo(id);
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<"wo" | "release" | "cancel" | "edit" | null>(null);
  if (pjo.isPending) return <LoadingState />;
  if (pjo.error) return <ErrorState error={pjo.error} onRetry={() => void pjo.refetch()} />;
  const p = pjo.data;
  const open = p.status === "DRAFT" || p.status === "RELEASED";
  // An older order can have several jobs: the one asked for, else the first that still has work.
  const job = p.workOrders.find((w) => w.id === params.get("job")) ?? p.workOrders.find((w) => w.status !== "COMPLETED" && w.status !== "CANCELLED") ?? p.workOrders[0];
  return (
    <>
      <PageHeader
        title={p.pjoNo}
        description={`${p.bom.labelDescription} (${p.bom.fatherCode})`}
        crumbs={[{ label: "Planning" }, { label: "Production Job Order", to: "/planning/production-job-order" }, { label: p.pjoNo }]}
        actions={
          <>
            {p.sample && <SampleNotice sample={p.sample} />}
            <PrintDocumentButton type="PJO" id={p.id} />
            {(p.status === "RELEASED" || p.status === "CLOSED") && (
              <Link to={`/planning/production-job-order/${p.id}/finish`}>
                <Button variant={p.status === "RELEASED" ? "primary" : "secondary"}>{p.status === "RELEASED" ? "Finish order" : "Finish summary"}</Button>
              </Link>
            )}
            {p.status === "DRAFT" && !p.splitJobs && can("planning.pjo.create") && (
              <Button icon={<Pencil className="size-4" />} onClick={() => setDialog("edit")}>
                Edit
              </Button>
            )}
            {open && can("planning.pjo.release") && <Button onClick={() => setDialog("cancel")}>Cancel order</Button>}
            {p.status === "DRAFT" && can("planning.pjo.release") && (
              <Button variant="primary" onClick={() => setDialog("release")}>
                Release
              </Button>
            )}
          </>
        }
      />
      <div className="mb-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card title="Order">
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
            <Info label="Status"><StatusBadge kind="pjo" value={p.status} /></Info>
            <Info label="Customer reference">{p.customerRef ?? "—"}</Info>
            {p.productRef && <Info label="Product reference">{p.productRef}</Info>}
            {p.salesOrderRef && (
              <Info label="Sales order no.">
                {p.salesOrder && can("sales.order.view") ? <Link to={`/sales/order/${p.salesOrder.id}`} className="text-primary hover:underline">{p.salesOrder.soNo}</Link> : p.salesOrderRef}
              </Info>
            )}
            {p.customerPoRef && <Info label="Customer PO no.">{p.customerPoRef}</Info>}
            {p.orderType && <Info label="Type">{p.orderType}</Info>}
            {p.soItemRemark && <Info label="Sales order item remark">{p.soItemRemark}</Info>}
            {p.wmsReceiptRef && <Info label="WMS receipt no.">{p.wmsReceiptRef}</Info>}
            <Info label="Order quantity">{formatQty(p.orderQty)} {p.uom}</Info>
            {p.splitJobs && <Info label="In jobs">{formatQty(p.allocatedQty)} {p.uom}</Info>}
            <Info label="Required date">{formatDate(p.requiredDate)}</Info>
            {!p.splitJobs && open && <PlanDates p={p} />}
            {!p.splitJobs && p.status === "DRAFT" && p.route && <Info label="Processes">{p.route.join(" → ")}</Info>}
            {p.status !== "DRAFT" && <MaterialInfo p={p} />}
            <Info label="Priority"><StatusBadge kind="priority" value={p.priority} /></Info>
            {p.releasedAt && <Info label="Released">{formatDateTime(p.releasedAt)}</Info>}
            {p.remarks && <Info label="Remarks">{p.remarks}</Info>}
          </dl>
        </Card>
        <Card title={"What to make"}>
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <ArtworkPreview file={p.bom.artworkFile} height="h-32" />
            <div className="min-w-0 space-y-2 text-sm">
              <p>{p.bom.labelDescription}</p>
              <div className="flex flex-wrap gap-1.5">
                <Badge tone="primary">Artwork Rev {String(p.bom.artworkRevision).padStart(2, "0")}</Badge>
                <Badge tone="info">{p.bom.componentRevision ? `BOM Rev ${String(p.bom.componentRevision).padStart(2, "0")}` : "No component list"}</Badge>
                {p.masterCard && <Badge tone="success">Master Card Rev {String(p.masterCard.revisionNo).padStart(2, "0")}</Badge>}
                {p.masterCard?.newerAvailable && <Badge tone="warning">Newer card released</Badge>}
              </div>
              {p.product && (
                <p className="text-xs">
                  Product{" "}
                  <Link to={`/bom/products/${p.product.id}`} className="text-primary hover:underline">
                    {p.product.productCode} · {p.product.name}
                  </Link>
                  {!p.masterCard && p.status === "DRAFT" && " · releasing uses its current Master Card"}
                </p>
              )}
              <p className="text-xs text-muted">
                {p.status === "DRAFT"
                  ? p.bom.newerRevisionAvailable
                    ? p.product
                      ? "A newer Master Card is released; releasing this order will use it."
                      : "The Part Code has newer revisions; releasing will use them."
                    : "These revisions are frozen when the order is released."
                  : "Frozen at release. Later BOM changes don't affect this order."}
              </p>
              <Link to={`/bom/${p.bom.id}`} className="text-xs text-primary hover:underline">
                Open Part Code
              </Link>
            </div>
          </div>
          {p.bom.components.length > 0 && (
            <ul className="mt-3 space-y-0.5 border-t border-line pt-3 text-xs">
              {p.bom.components.map((c) => (
                <li key={c.sonCode}>
                  <span className="font-medium">{c.materialCode}</span> – {c.materialDescription} {c.quantity ? `· ${c.quantity} ${c.uom ?? ""}` : ""}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {(p.status === "RELEASED" || p.status === "CLOSED") && <PjoCompletionCard pjoId={p.id} />}
      {!p.splitJobs && p.status === "DRAFT" && <p className="rounded-md bg-info-soft px-4 py-3 text-sm">Waiting for the planner. Nothing is on the shopfloor or in the machine schedule until this order is released.</p>}
      {p.splitJobs && <Card
        className="mb-4"
        title={`Jobs of this order (${p.workOrders.filter((w) => w.status !== "CANCELLED").length})`}
        actions={
          open &&
          can("planning.jo.create") && (
            <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setDialog("wo")}>
              New job
            </Button>
          )
        }
      >
        {p.workOrders.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">No jobs yet. This older order is split into jobs for the shopfloor.</p>
        ) : (
          <ul className="divide-y divide-line">
            {p.workOrders.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <button type="button" aria-pressed={w.id === job?.id} onClick={() => setParams(withParams({ job: w.id }), { replace: true })} className={w.id === job?.id ? "font-semibold" : "font-medium text-primary hover:underline"}>
                  {w.woNo}
                </button>
                {w.id === job?.id && p.workOrders.length > 1 && <Badge tone="primary">Shown below</Badge>}
                <span className="tabular-nums">
                  {formatQty(w.quantity)} {p.uom}
                </span>
                <span className="text-muted">{formatDate(w.plannedDate)}</span>
                <span className="flex-1" />
                <StatusBadge kind="wo" value={w.status} />
              </li>
            ))}
          </ul>
        )}
      </Card>}
      {job && <PjoJob key={job.id} workOrderId={job.id} onChanged={() => void pjo.refetch()} />}
      {dialog === "edit" && <EditPjoDialog p={p} onClose={() => setDialog(null)} />}
      {dialog === "release" && !p.splitJobs && <ReleasePjoDialog p={p} onClose={() => setDialog(null)} />}
      {dialog === "wo" && <JobOrderDialog pjo={p} onClose={() => setDialog(null)} />}
      {dialog === "release" && p.splitJobs && (
        <NoteConfirmDialog
          title={`Release ${p.pjoNo}?`}
          message={`The current revisions of ${p.bom.fatherCode} are frozen on this order. Its Job Orders can then be released to the shopfloor.`}
          confirmLabel="Release"
          noteLabel="Note"
          run={() => api.post(`/planning/production-job-orders/${p.id}/release`)}
          success={`${p.pjoNo} released.`}
          onClose={() => (setDialog(null), void pjo.refetch())}
        />
      )}
      {dialog === "cancel" && (
        <NoteConfirmDialog
          title={`Cancel ${p.pjoNo}?`}
          message="Only possible before production starts. Its job is cancelled too, with any MRS that never moved material. An MRS with material out stays open so the unused material can be returned."
          confirmLabel="Cancel order"
          tone="danger"
          run={(reason) => api.post(`/planning/production-job-orders/${p.id}/cancel`, { reason })}
          success={`${p.pjoNo} cancelled.`}
          onClose={() => (setDialog(null), void pjo.refetch())}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Job Order (Work Order)
// ---------------------------------------------------------------------------

type WoDialog = { kind: "edit" } | { kind: "release" } | { kind: "hold" } | { kind: "unhold" } | { kind: "cancel" } | { kind: "complete" } | { kind: "barcode" } | { kind: "priority" } | { kind: "early" } | { kind: "authorize"; step: WoProcess } | { kind: "change"; step: WoProcess } | { kind: "reject"; step: WoProcess };

/** Links to a job (schedule, dashboard, QC, …): its Production Job Order. */
export function JobOrderDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const { search } = useLocation();
  const wo = useWorkOrder(id);
  if (wo.isPending) return <LoadingState />;
  if (wo.error) return <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />;
  // The order's page shows its jobs (the step's tab is kept). Only somebody who may not see orders stays here.
  if (can("planning.pjo.view")) {
    const next = new URLSearchParams(search);
    if (wo.data.pjo.splitJobs) next.set("job", id);
    return <Navigate to={`/planning/production-job-order/${wo.data.pjo.id}${next.size ? `?${next.toString()}` : ""}`} replace />;
  }
  return <JobOrderDetail wo={wo.data} refetch={() => void wo.refetch()} />;
}

/** `embedded`: the work part only, inside the page of its order. */
function JobOrderDetail({ wo, refetch, embedded }: { wo: WoView; refetch: () => void; embedded?: boolean }) {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (["journey", "conversion", "reconciliation"] as const).find((t) => t === params.get("tab")) ?? "route";
  const [dialog, setDialog] = useState<WoDialog | null>(null);
  const holdReasons = useQuery({ queryKey: ["planning", "hold-reasons"], queryFn: () => api.get<ReasonOption[]>("/planning/hold-reasons"), enabled: dialog?.kind === "hold" });
  const close = () => (setDialog(null), refetch());
  const workable = ["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED"].includes(wo.status);
  const allDone = wo.processes.every((p) => p.status === "COMPLETED");
  const last = wo.processes[wo.processes.length - 1];
  const single = !wo.pjo.splitJobs;
  const actions = (
          <>
            {!embedded && wo.pjo.sample && <SampleNotice sample={wo.pjo.sample} />}
            <PrintDocumentButton type="JOB_ORDER" id={wo.id} label="Print traveller" />
            <Button icon={<BarcodeIcon className="size-4" />} onClick={() => setDialog({ kind: "barcode" })}>
              Barcode
            </Button>
            {wo.status === "PLANNED" && can("planning.jo.create") && (
              <Button icon={<Pencil className="size-4" />} onClick={() => setDialog({ kind: "edit" })}>
                Edit
              </Button>
            )}
            {workable && can("planning.jo.hold") && <Button onClick={() => setDialog({ kind: "hold" })}>Put on hold</Button>}
            {wo.status === "ON_HOLD" && can("planning.jo.hold") && <Button onClick={() => setDialog({ kind: "unhold" })}>Release hold</Button>}
            {wo.status !== "COMPLETED" && wo.status !== "CANCELLED" && can("planning.jo.release") && (
              <>
                {wo.status !== "PLANNED" && <Button onClick={() => setDialog({ kind: "priority" })}>Priority</Button>}
                {!single && (wo.status === "PLANNED" || wo.status === "RELEASED") && <Button onClick={() => setDialog({ kind: "cancel" })}>Cancel</Button>}
              </>
            )}
            {wo.status === "PLANNED" && can("planning.jo.release") && (
              <Button variant="primary" onClick={() => setDialog({ kind: "release" })}>
                Release to shopfloor
              </Button>
            )}
            {!single && workable && allDone && can("planning.jo.complete") && (
              <Button variant="primary" onClick={() => setDialog({ kind: "complete" })}>
                Confirm completion
              </Button>
            )}
          </>
  );
  return (
    <>
      {embedded ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 className="font-display text-lg font-semibold">{single ? "Production" : wo.woNo}</h2>
          <StatusBadge kind="wo" value={wo.status} />
          {last && <span className="text-sm text-muted">{formatQty(last.quantities.good)} of {formatQty(wo.quantity)} {wo.uom} finished</span>}
          <div className="flex-1" />
          {actions}
        </div>
      ) : (
        <PageHeader
          title={wo.woNo}
          description={`${wo.pjo.labelDescription} (${wo.pjo.fatherCode})`}
          crumbs={[{ label: "Planning" }, { label: wo.woNo }]}
          actions={actions}
        />
      )}
      {embedded && !single && (
        <p className="mb-4 text-sm text-muted">
          Planned {formatDate(wo.plannedDate)}, priority {statusLabel("priority", wo.priority).toLowerCase()}
          {wo.completedAt ? `, completed ${formatDateTime(wo.completedAt)}${wo.completionNote ? `: ${wo.completionNote}` : ""}` : ""}
          {wo.remarks ? `. ${wo.remarks}` : ""}
        </p>
      )}
      {wo.status === "ON_HOLD" && <div className="mb-4 rounded-lg edge bg-danger-soft px-4 py-3 text-sm text-danger">On hold: {wo.holdReason}</div>}
      {wo.startBlockers.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg edge bg-warning-soft px-4 py-3 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-medium">Can't start yet</p>
            {wo.startBlockers.map((b) => <p key={b.code}>{b.message}</p>)}
          </div>
          {can("shopfloor.start.early") && wo.startBlockers.some((b) => b.code === "NOT_PLANNED_YET") && <Button onClick={() => setDialog({ kind: "early" })}>Allow early start</Button>}
        </div>
      )}
      {wo.earlyStart && wo.status === "RELEASED" && <p className="mb-4 text-sm text-muted">Early start allowed{wo.earlyStart.by ? ` by ${wo.earlyStart.by}` : ""}, {formatDateTime(wo.earlyStart.at)}: {wo.earlyStart.note}</p>}
      {!embedded && <div className="mb-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Card title="Job Order">
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
            <Info label="Status"><StatusBadge kind="wo" value={wo.status} /></Info>
            <Info label="Production Job Order">
              <Link to={`/planning/production-job-order/${wo.pjo.id}`} className="text-primary hover:underline">
                {wo.pjo.pjoNo}
              </Link>{" "}
              {wo.pjo.customerRef ? `· ${wo.pjo.customerRef}` : ""}
            </Info>
            <Info label="Target quantity">{formatQty(wo.quantity)} {wo.uom}</Info>
            <Info label="Final good output">{last ? `${formatQty(last.quantities.good)} ${wo.uom}` : "—"}</Info>
            <Info label="Planned date">{formatDate(wo.plannedDate)}</Info>
            <Info label="Priority"><StatusBadge kind="priority" value={wo.priority} /></Info>
            {wo.completedAt && <Info label="Completed">{`${formatDateTime(wo.completedAt)}${wo.completionNote ? `: ${wo.completionNote}` : ""}`}</Info>}
            {wo.remarks && <Info label="Remarks">{wo.remarks}</Info>}
          </dl>
        </Card>
        <Card title={"Artwork"}>
          <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
            <ArtworkPreview file={wo.pjo.artworkFile} height="h-36" />
            <div className="space-y-2 text-sm">
              <p>{wo.pjo.labelDescription}</p>
              <div className="flex flex-wrap gap-1.5">
                <Badge tone="primary">Artwork Rev {String(wo.pjo.artworkRevision).padStart(2, "0")}</Badge>
                {wo.pjo.componentRevision && <Badge tone="info">BOM Rev {String(wo.pjo.componentRevision).padStart(2, "0")}</Badge>}
              </div>
            </div>
          </div>
        </Card>
      </div>}

      <JobSpecCard workOrderId={wo.id} />
      <WorkOrderToolsCard workOrderId={wo.id} artworkRevision={wo.pjo.artworkRevision} />
      <WorkOrderSetupsCard workOrderId={wo.id} />
      <Tabs
        value={tab}
        onChange={(t) => setParams(withParams({ tab: t === "route" ? null : t }), { replace: true })}
        tabs={[
          { id: "route", label: "Progress by process" },
          { id: "journey", label: "Who worked on it" },
          { id: "reconciliation", label: "Yield & reconciliation" },
          { id: "conversion", label: "Unit conversion" },
        ]}
      />
      {tab === "reconciliation" ? (
        <ReconciliationPanel workOrderId={wo.id} />
      ) : tab === "conversion" ? (
        <ConversionPanel path={`/planning/work-orders/${wo.id}/conversion`} initialQty={wo.quantity} uom={wo.uom} />
      ) : tab === "route" ? (
        <div className="space-y-2">
          {wo.processes.map((p) => (
            <RouteStep
              key={p.id}
              step={p}
              uom={wo.uom}
              current={p.seq === wo.currentSeq}
              open={workable || wo.status === "ON_HOLD"}
              onApproveReject={can("shopfloor.reject.approve") ? () => setDialog({ kind: "reject", step: p }) : undefined}
              onAuthorize={workable && p.status !== "COMPLETED" && can("shopfloor.process.authorize") ? () => setDialog({ kind: "authorize", step: p }) : undefined}
              onChange={
                (workable || wo.status === "ON_HOLD") && !!(p.assignedMachine ?? p.plannedMachine) && p.status !== "COMPLETED" && p.status !== "RUNNING" && !p.pendingMachineChange && (can("shopfloor.machine.change") || can("shopfloor.machine.change.approve"))
                  ? () => setDialog({ kind: "change", step: p })
                  : undefined
              }
            />
          ))}
        </div>
      ) : (
        <JourneyView wo={wo} />
      )}

      {dialog?.kind === "edit" && <JobOrderDialog wo={wo} onClose={close} />}
      {dialog?.kind === "early" && <EarlyStartDialog wo={wo} onClose={close} />}
      {dialog?.kind === "priority" && <PriorityDialog wo={wo} onClose={close} />}
      {dialog?.kind === "authorize" && <AuthorizeDialog wo={wo} step={dialog.step} onClose={close} />}
      {dialog?.kind === "reject" && <ApproveRejectDialog step={dialog.step} uom={wo.uom} onClose={close} />}
      {dialog?.kind === "change" && <ChangeMachineDialog step={dialog.step} canApprove={can("shopfloor.machine.change.approve")} onClose={close} />}
      {dialog?.kind === "barcode" && (
        <RecordLabelDialog
          type="JOB_ORDER"
          title={`Job Order label – ${wo.woNo}`}
          values={{
            woNo: wo.woNo,
            labelDescription: wo.pjo.labelDescription,
            qty: `${wo.quantity} ${wo.uom}`,
            plannedDate: wo.plannedDate ? formatDate(wo.plannedDate) : null,
            customerRef: wo.pjo.customerRef,
            fatherCode: wo.pjo.fatherCode,
            artworkRevision: String(wo.pjo.artworkRevision).padStart(2, "0"),
            pjoNo: wo.pjo.pjoNo,
            priority: wo.priority.charAt(0) + wo.priority.slice(1).toLowerCase(),
            route: wo.processes.map((p, i) => `${i + 1}\u00a0${p.process.name}`).join(", "),
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "release" && (
        <NoteConfirmDialog title={`Release ${wo.woNo}?`} message="Operators can then Check In on it with the handheld." confirmLabel="Release" noteLabel="Note" run={() => api.post(`/planning/work-orders/${wo.id}/release`)} success={`${wo.woNo} released to the shopfloor.`} onClose={close} />
      )}
      {dialog?.kind === "hold" && (
        <NoteConfirmDialog title={`Put ${wo.woNo} on hold?`} message="No new Check In is accepted while it is on hold. All machines must be checked out first." confirmLabel="Put on hold" tone="danger" reasons={holdReasons.data} run={(reason, reasonCodeId) => api.post(`/planning/work-orders/${wo.id}/hold`, { reason, reasonCodeId })} success={`${wo.woNo} is on hold.`} onClose={close} />
      )}
      {dialog?.kind === "unhold" && <NoteConfirmDialog title={`Release the hold on ${wo.woNo}?`} message="Operators can Check In again." confirmLabel="Release hold" run={(reason) => api.post(`/planning/work-orders/${wo.id}/unhold`, { reason })} success="Hold released." onClose={close} />}
      {dialog?.kind === "cancel" && <NoteConfirmDialog title={`Cancel ${wo.woNo}?`} message="Only possible before production starts. Its MRS that never moved material are cancelled too; an MRS with material out stays open so the unused material can be returned." confirmLabel="Cancel Job Order" tone="danger" run={(reason) => api.post(`/planning/work-orders/${wo.id}/cancel`, { reason })} success={`${wo.woNo} cancelled.`} onClose={close} />}
      {dialog?.kind === "complete" && (
        <NoteConfirmDialog
          title={`Confirm completion of ${wo.woNo}?`}
          message={`Every process is completed. Final good output ${formatQty(last?.quantities.good)} of ${formatQty(wo.quantity)} ${wo.uom}. A note is required if it is below target.`}
          confirmLabel="Confirm completion"
          noteLabel="Completion note"
          noteRequired={Number(last?.quantities.good ?? 0) < Number(wo.quantity)}
          run={(note) => api.post(`/planning/work-orders/${wo.id}/complete`, { note })}
          success={`${wo.woNo} completed.`}
          onClose={close}
        />
      )}
    </>
  );
}

function RouteStep({ step, uom, current, open, onAuthorize, onChange, onApproveReject }: { step: WoProcess; uom: string; current: boolean; open: boolean; onAuthorize?: () => void; onChange?: () => void; onApproveReject?: () => void }) {
  const qty = step.quantities;
  const reject = step.rejectLimit;
  const made = Number(qty.good) + Number(qty.reject) > 0;
  const pct = Number(qty.target) ? Math.min(100, Math.round((Number(qty.good) / Number(qty.target)) * 100)) : 0;
  return (
    <div className={`rounded-md edge p-3 sm:p-4 ${current ? "lift bg-primary-soft" : "bg-surface"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="grid size-7 place-items-center rounded-full edge bg-surface text-xs font-bold">{step.seq}</span>
        <span className="text-base font-semibold">{step.process.name}</span>
        <StatusBadge kind="process" value={step.status} />
        {current && <Badge tone="primary">Current</Badge>}
        {step.allowPartialTransfer && <Badge tone="info">Partial transfer</Badge>}
        {step.allowSplit && <Badge tone="info">Split allowed</Badge>}
        {Number(step.extraAllowedQty) > 0 && <Badge tone="warning">+{formatQty(step.extraAllowedQty)} authorised</Badge>}
        {step.pendingMachineChange && <Badge tone="warning">Machine change waiting approval</Badge>}
        {step.cutQueue && <Badge tone="danger">{step.cutQueue.status === "WAITING" ? "Paused – cut queue by" : "To be stopped for"} {step.cutQueue.urgentWoNo}</Badge>}
        <span className="flex-1" />
        <span className="text-xs text-muted">{step.assignedMachine ? `Machine: ${step.assignedMachine.code}` : step.plannedMachine ? `Planned on ${step.plannedMachine.code}` : "Machine: not chosen yet"}</span>
        {onChange && (
          <Button size="sm" onClick={onChange}>
            Change machine
          </Button>
        )}
        {onAuthorize && (
          <Button size="sm" onClick={onAuthorize}>
            Authorise
          </Button>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
        {(
          [
            ["Target", qty.target],
            ["Authorised", qty.authorized],
            ["Good output", qty.good],
            ["Reject", qty.reject],
            ["Still to make", qty.outstanding],
            ["Taken by next process", qty.acceptedByNext ?? "—"],
          ] as const
        ).map(([label, v]) => (
          <div key={label}>
            <p className="text-xs text-muted">{label}</p>
            <p className="font-semibold tabular-nums">
              {v === "—" ? v : formatQty(v)} {v !== "—" ? <span className="text-xs font-normal text-muted">{uom}</span> : null}
              {label === "Reject" && made && <span className={`text-xs font-normal ${open && reject.level === "HOLD" ? "text-danger" : reject.level === "WARN" ? "text-warning" : "text-muted"}`}> ({reject.pct}%)</span>}
            </p>
          </div>
        ))}
      </div>
      {open && reject.level === "HOLD" && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
          <p className="min-w-0 flex-1 basis-64">
            Reject {reject.pct}% is above the {Number(reject.approvedPct) > Number(reject.approvalPct) ? `approved ${reject.approvedPct}%` : `${reject.approvalPct}% limit`}. No new Check In on this process or the next one until a supervisor approves it.
          </p>
          {onApproveReject && (
            <Button size="sm" onClick={onApproveReject}>
              Approve reject
            </Button>
          )}
        </div>
      )}
      {open && reject.level === "WARN" && (
        <p className="mt-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          Reject {reject.pct}% is above the {reject.warnPct}% warning.{reject.approvalPct ? ` Above ${reject.approvalPct}% it needs a supervisor's approval.` : ""}
        </p>
      )}
      {reject.level === "APPROVED" && (
        <p className="mt-2 text-xs text-muted">
          Reject approved up to {reject.approvedPct}% (limit {reject.approvalPct}%). Reason in Who worked on it.
        </p>
      )}
      <div className="mt-3 h-3 overflow-hidden rounded-sm edge bg-surface" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${step.process.name} progress`}>
        <div className="h-full bg-action" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

const PLANNED_WASTE = ["MATRIX", "TRIM"];

/** What a session lost, by type and cause. */
function WasteList({ session, uom }: { session: Journey["sessions"][number]; uom: string }) {
  return (
    <ul className="space-y-1 rounded-md bg-surface-2 px-3 py-2 text-xs" aria-label={`Waste of ${session.sessionNo}`}>
      {session.waste.map((x) => {
        const planned = PLANNED_WASTE.includes(x.type);
        return (
          <li key={x.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="w-16 shrink-0 font-semibold">{humanize(x.type)}</span>
            <span className="tabular-nums">{planned ? `${x.qty} ${x.unit}` : `${x.rejectQty} ${uom}`}</span>
            {planned && <span className="text-muted">planned, not a reject</span>}
            {x.defect && (
              <span>
                {x.defect.code} – {x.defect.name}
              </span>
            )}
            {x.formula && <span className="text-muted">measured {x.qty} {x.unit}: {x.formula}</span>}
            {x.remark && <span className="text-muted">“{x.remark}”</span>}
          </li>
        );
      })}
      {Number(session.unexplainedReject) > 0 && (
        <li className="text-warning">
          {session.unexplainedReject} {uom} reject: cause not recorded
        </li>
      )}
    </ul>
  );
}

const ENTRY_KIND: Record<OutputEntry["kind"], string> = { INTERIM: "Record output", CHECKOUT: "Check Out", BREAKDOWN: "Breakdown", CORRECTION: "Correction" };

/** A session's recorded entries, with what was corrected and why. */
function EntryList({ session, uom, onCorrect }: { session: Journey["sessions"][number]; uom: string; onCorrect?: (e: OutputEntry) => void }) {
  const corrected = session.entries.filter((e) => e.correction).length;
  return (
    <details className="text-xs" open={corrected > 0 || undefined}>
      <summary className="w-fit cursor-pointer rounded py-1 text-muted hover:text-text">
        {session.entries.length} output {session.entries.length === 1 ? "entry" : "entries"}
        {corrected > 0 ? `, ${corrected} corrected` : ""}
      </summary>
      <ul className="mt-1 divide-y divide-line rounded-md border border-line" aria-label={`Output entries of ${session.sessionNo}`}>
        {session.entries.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <span className="whitespace-nowrap text-muted">{formatDateTime(e.recordedAt)}</span>
            <span className="w-24 shrink-0">{ENTRY_KIND[e.kind]}</span>
            <span className={`tabular-nums ${e.correction ? "text-muted line-through" : "font-semibold"}`}>
              {e.goodQty} good / {e.rejectQty} reject {uom}
            </span>
            {e.correction && (
              <span className="min-w-0 flex-1 basis-64">
                {Number(e.correction.goodQty) || Number(e.correction.rejectQty) ? `Corrected to ${e.correction.goodQty} good / ${e.correction.rejectQty} reject` : "Cancelled"} by {e.correction.by ?? "—"}, {formatDateTime(e.correction.at)} <span className="text-muted">“{e.correction.reason}”</span>
              </span>
            )}
            {!e.correction && onCorrect && (
              <Button size="sm" className="ml-auto" onClick={() => onCorrect(e)} aria-label={`Correct ${e.goodQty} good / ${e.rejectQty} reject`}>
                Correct
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function JourneyView({ wo }: { wo: WoView }) {
  const j = useJourney(wo.id);
  const { can } = useAuth();
  const [correcting, setCorrecting] = useState<{ entry: OutputEntry; sessionNo: string; process: string } | null>(null);
  const canCorrect = can("shopfloor.output.correct") && ["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED", "ON_HOLD"].includes(wo.status);
  if (j.isPending) return <LoadingState />;
  if (j.error) return <ErrorState error={j.error} onRetry={() => void j.refetch()} />;
  if (!j.data.sessions.length && !j.data.machineChanges.length) return <p className="py-8 text-center text-sm text-muted">No production yet.</p>;
  return (
    <div className="space-y-4">
      {wo.processes.map((p) => {
        const sessions = j.data.sessions.filter((s) => s.woProcessId === p.id);
        const changes = j.data.machineChanges.filter((c) => c.woProcessId === p.id);
        const breakdowns = j.data.breakdowns.filter((b) => b.woProcessId === p.id);
        const approvals = j.data.rejectApprovals.filter((x) => x.woProcessId === p.id);
        if (!sessions.length && !changes.length) return null;
        return (
          <Card key={p.id} title={`${p.seq}. ${p.process.name}`}>
            <Paged rows={sessions}>
            {(shown) => (
            <div className="relative -mx-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-2 text-xs text-muted">
                  <tr>
                    <th className="px-4 py-2">Session</th>
                    <th className="px-3 py-2">Machine</th>
                    <th className="px-3 py-2">Operator</th>
                    <th className="px-3 py-2">Check In</th>
                    <th className="px-3 py-2">Check Out</th>
                    <th className="px-3 py-2 text-right">Good</th>
                    <th className="px-3 py-2 text-right">Reject</th>
                    <th className="px-3 py-2">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shown.map((s) => (
                    <Fragment key={s.id}>
                      <tr>
                        <td className="px-4 py-2 font-medium whitespace-nowrap">{s.sessionNo}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{s.machine.code}</td>
                        <td className="px-3 py-2">{s.operator}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(s.checkInAt)}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(s.checkOutAt)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatQty(s.goodQty)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatQty(s.rejectQty)}</td>
                        <td className="px-3 py-2">
                          <StatusBadge kind="session" value={s.status} /> <span className="text-xs text-muted">{s.checkOutType ? checkoutLabel(s.checkOutType) : ""}</span>
                          {s.remarks && <span className="block text-xs text-muted">“{s.remarks}”</span>}
                        </td>
                      </tr>
                      {s.entries.length > 0 && (
                        <tr className="!border-t-0">
                          <td colSpan={8} className="space-y-1 px-4 pb-3">
                            {(s.waste.length > 0 || Number(s.unexplainedReject) > 0) && <WasteList session={s} uom={wo.uom} />}
                            <EntryList session={s} uom={wo.uom} onCorrect={canCorrect ? (entry) => setCorrecting({ entry, sessionNo: s.sessionNo, process: p.process.name }) : undefined} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            )}
            </Paged>
            {(changes.length > 0 || breakdowns.length > 0 || approvals.length > 0) && (
              <ul className="mt-3 space-y-1 border-t border-line pt-3 text-sm">
                {breakdowns.map((b) => (
                  <li key={b.id}>
                    <Badge tone="danger">Breakdown</Badge> {b.breakdownNo} on {b.machine.code} · {b.reason.replace(/_/g, " ").toLowerCase()} · {formatDateTime(b.reportedAt)} by {b.reportedBy} · <StatusBadge kind="breakdown" value={b.status} />
                  </li>
                ))}
                {approvals.map((x) => (
                  <li key={x.id}>
                    <Badge tone="warning">Reject approved</Badge> up to {x.maxPct}% (limit {x.limitPct}%) at {x.rejectQty} reject / {x.goodQty} good, {x.pct}% · “{x.reason}” · {x.by ?? "—"}, {formatDateTime(x.at)}
                  </li>
                ))}
                {changes.map((c) => (
                  <li key={c.id}>
                    <Badge tone="warning">Machine change</Badge> {c.from?.code ?? "—"} → {c.to?.code} · previous machine output {formatQty(c.prevMachineGood)} good / {formatQty(c.prevMachineReject)} reject · outstanding {formatQty(c.outstandingQty)} · “{c.reason}” · {c.requestedBy}
                    {c.decidedBy ? `, decided by ${c.decidedBy}` : ""} · <StatusBadge kind="change" value={c.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      })}
      {correcting && <CorrectOutputDialog wo={wo} {...correcting} onClose={() => setCorrecting(null)} />}
    </div>
  );
}

/** The label as made and what the customer asked for (Customer Master), from the card frozen on the order. */
function JobSpecCard({ workOrderId }: { workOrderId: string }) {
  const c = useJobCustomer(workOrderId);
  if (!c.data) return null;
  const { spec, customer } = jobCustomerLines(c.data);
  if (!spec.length && !customer.length) return null;
  const list = (rows: [string, string][]) => (
    <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[11rem_1fr]">
      {rows.map(([label, value]) => (
        <Info key={label} label={label}>
          <span className="whitespace-pre-line">{value}</span>
        </Info>
      ))}
    </dl>
  );
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-2">
      {spec.length > 0 && <Card title="Label specification">{list(spec)}</Card>}
      <Card title="Customer requirements">
        {list(customer)}
        {!c.data.requirements && <p className="mt-2 text-sm text-muted">{c.data.customer ? "No quality requirements recorded for this customer." : "The customer is not in the Customer Master, so there are no requirements to show."}</p>}
      </Card>
    </div>
  );
}
