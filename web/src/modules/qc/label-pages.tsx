import { withParams } from "@/components/forms";
import { Printer } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { DataTable, LoadingState, PageHeader, SearchInput, Tabs, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatQty } from "@/lib/utils";
import { useFormError } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { DEFAULT_OPTIONS, type LabelContent } from "@/modules/labels/config";
import { LabelPaper, printLabels } from "@/modules/labels/label-paper";
import { useLabels, useLabelSummary, useLabelTemplates, useQcMutation, useReadyLots, type LabelData, type LabelDestination, type MadeLabels, type ReadyLot, type ShippingLabelRow } from "./api";
import { DestinationChoice } from "./label-destination";

type Tab = "ready" | "labels";

/**
 * Shipping Label: label released OQC lots carton by carton, for stock or direct
 * delivery (user request 2026-12-24), print through the
 * browser (PDF / any printer), reprint with a reason and void. Opens on the
 * tab with something to do: Labels when no lot waits for labels.
 * Templates are under System › Templates. Printer language (ZPL / TSPL) is still an open question.
 */
export function ShippingLabelPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const lot = params.get("lot");
  const summary = useLabelSummary();
  const s = summary.data;
  // Chosen once, so the tab doesn't change under an open dialog when the last lot gets its labels.
  const [landing, setLanding] = useState<Tab | null>(null);
  if (!landing && !summary.isPending) setLanding(s?.ready === 0 ? "labels" : "ready");
  const tabs: { id: Tab; label: string }[] = [
    ...(can("qc.label.generate") ? [{ id: "ready" as const, label: s?.ready ? `Ready to label · ${formatQty(s.ready)}` : "Ready to label" }] : []),
    { id: "labels", label: s?.toPrint ? `Labels · ${formatQty(s.toPrint)} to print` : "Labels" },
  ];
  if (params.get("tab") === "templates") return <Navigate to="/system/label-templates" replace />;
  const raw = params.get("tab") as Tab | null;
  const known = (t: Tab | null) => (t && tabs.some((x) => x.id === t) ? t : null);
  const tab = tabs.length === 1 ? "labels" : (known(raw) ?? (lot ? "ready" : landing));
  return (
    <>
      <PageHeader
        title="Shipping Label"
        description="Carton labels for lots that passed OQC, to keep in stock or deliver directly. Reprinting needs a reason."
        crumbs={[{ label: "QC" }, { label: "Shipping Label" }]}
      />
      {tab ? (
        <>
          <Tabs tabs={tabs} value={tab} onChange={(id) => setParams(withParams({ tab: id, lot: null }))} />
          {tab === "ready" ? <ReadyTab preselect={lot} onPreselectDone={() => setParams(withParams({ tab: "ready", lot: null }), { replace: true })} /> : <LabelsTab />}
        </>
      ) : (
        <LoadingState />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Ready to label
// ---------------------------------------------------------------------------

/** Nothing to label: say why, with the lots QC still holds. */
function NoReadyLots() {
  const { can } = useAuth();
  const s = useLabelSummary().data;
  if (!s?.held) return <p className="px-4 py-12 text-center text-sm text-muted">No released OQC lots waiting for labels. Lots appear here once they pass OQC or a supervisor accepts them.</p>;
  return (
    <div className="mx-auto max-w-xl px-4 py-8 text-sm">
      <p className="font-medium">Every released lot has its labels.</p>
      <p className="mt-1 text-muted">
        {formatQty(s.held)} OQC lot{s.held === 1 ? " is" : "s are"} still held by QC and can be labelled once released:
      </p>
      <ul className="mt-3 divide-y divide-line">
        {s.heldLots.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
            <span className="min-w-0">
              {can("qc.oqc.view") ? (
                <Link to={`/qc/oqc-check-in-out/${l.id}`} className="font-medium text-primary hover:underline">
                  {l.inspNo}
                </Link>
              ) : (
                <span className="font-medium">{l.inspNo}</span>
              )}
              <span className="text-muted">
                {l.woNo ? ` · ${l.woNo}` : ""} · {formatQty(l.qty)} {l.uom}
              </span>
            </span>
            <StatusBadge kind="qc" value={l.status} />
          </li>
        ))}
      </ul>
      {s.held > s.heldLots.length && <p className="mt-2 text-muted">The {s.heldLots.length} oldest are listed.</p>}
    </div>
  );
}

function ReadyTab({ preselect, onPreselectDone }: { preselect: string | null; onPreselectDone: () => void }) {
  const ready = useReadyLots();
  const [generating, setGenerating] = useState<ReadyLot | null>(null);
  const [printing, setPrinting] = useState<string[] | null>(null);
  // Kept once found: a fully labelled lot leaves the list while its labels still have to be printed.
  const [linked, setLinked] = useState<ReadyLot | null>(null);
  const found = preselect ? ready.data?.find((l) => l.id === preselect) : undefined;
  if (found && linked?.id !== found.id) setLinked(found);
  const pre = preselect && linked?.id === preselect ? linked : undefined;
  const columns: Column<ReadyLot>[] = [
    {
      key: "lot",
      header: "OQC lot",
      cell: (l) => (
        <div>
          <p className="font-medium">{l.inspNo}</p>
          <p className="text-xs text-muted">
            {l.woNo} · {l.fatherCode}
          </p>
        </div>
      ),
    },
    { key: "status", header: "QC", cell: (l) => <StatusBadge kind="qc" value={l.status} /> },
    { key: "rel", header: "Released", className: "text-right", cell: (l) => <span className="tabular-nums whitespace-nowrap">{formatQty(l.releasedQty)} {l.uom}</span> },
    { key: "done", header: "Labelled", className: "text-right", hideOnMobile: true, cell: (l) => <span className="tabular-nums">{formatQty(l.labelledQty)}</span> },
    { key: "left", header: "To label", className: "text-right", cell: (l) => <span className="font-medium tabular-nums whitespace-nowrap">{formatQty(l.remainingQty)} {l.uom}</span> },
    {
      key: "actions",
      header: "",
      className: "text-right",
      cell: (l) => (
        <Button
          size="sm"
          variant="primary"
          onClick={(e) => {
            e.stopPropagation();
            setGenerating(l);
          }}
        >
          Make labels
        </Button>
      ),
    },
  ];
  const target = generating ?? pre ?? null;
  return (
    <>
      <DataTable
        columns={columns}
        rows={ready.data}
        rowKey={(l) => l.id}
        loading={ready.isPending}
        error={ready.error}
        onRetry={() => void ready.refetch()}
        onRowClick={setGenerating}
        empty={<NoReadyLots />}
      />
      {target && !printing && (
        <GenerateDialog
          lot={target}
          onClose={() => {
            setGenerating(null);
            if (preselect) onPreselectDone();
          }}
          onDone={(ids) => setPrinting(ids)}
        />
      )}
      {printing && (
        <PrintDialog
          ids={printing}
          onClose={() => {
            setPrinting(null);
            setGenerating(null);
            if (preselect) onPreselectDone();
          }}
        />
      )}
    </>
  );
}

export function GenerateDialog({ lot, onClose, onDone }: { lot: ReadyLot; onClose: () => void; onDone: (ids: string[]) => void }) {
  const toast = useToast();
  const templates = useLabelTemplates({ status: "ACTIVE", type: "SHIPPING" });
  const { field, handle } = useFormError();
  const [form, setForm] = useState({ templateId: "", totalQty: lot.remainingQty, qtyPerCarton: lot.suggestedPerCarton ?? "" });
  const [destination, setDestination] = useState<LabelDestination | null>(null);
  const cartons = Number(form.qtyPerCarton) > 0 && Number(form.totalQty) > 0 ? Math.ceil(Number(form.totalQty) / Number(form.qtyPerCarton)) : null;
  const save = useQcMutation(() => api.post<MadeLabels>("/qc/labels", { inspectionId: lot.id, ...form, destination, templateId: form.templateId || templates.data?.[0]?.id }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: (r) => (toast.success(`${r.cartons} label${r.cartons === 1 ? "" : "s"} made for ${lot.inspNo}. ${r.deliveryOrder ? `On draft delivery order ${r.deliveryOrder.doNo}` : "Sent to stock"}.`), onDone(r.ids)), onError: handle });
  };
  const last = cartons && Number(form.totalQty) - Number(form.qtyPerCarton) * (cartons - 1);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Labels for ${lot.inspNo}`}
      description={`${lot.remainingQty} ${lot.uom} released and not yet labelled (${lot.woNo}).`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="gen-labels" loading={save.isPending}>
            Make labels
          </Button>
        </>
      }
    >
      <form id="gen-labels" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="Label template" required error={field("templateId")} className="sm:col-span-2" hint={templates.data && !templates.data.length ? "Add a shipping label template first (System › Templates › Labels)." : undefined}>
          {(p) => (
            <Select {...p} value={form.templateId || templates.data?.[0]?.id || ""} onChange={(e) => setForm((f) => ({ ...f, templateId: e.target.value }))}>
              {templates.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.widthMm} × {t.heightMm} mm)
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={`Total to label (${lot.uom})`} required error={field("totalQty")}>{(p) => <Input {...p} inputMode="decimal" value={form.totalQty} onChange={(e) => setForm((f) => ({ ...f, totalQty: e.target.value }))} />}</Field>
        <Field label={`Qty per carton (${lot.uom})`} required error={field("qtyPerCarton")} hint={lot.suggestedPerCarton ? "From the Master Card (labels per roll × rolls per carton)" : undefined}>{(p) => <Input {...p} inputMode="decimal" value={form.qtyPerCarton} onChange={(e) => setForm((f) => ({ ...f, qtyPerCarton: e.target.value }))} autoFocus />}</Field>
        <DestinationChoice name="destination" value={destination} onChange={setDestination} order={lot.salesOrderRef ?? lot.pjoNo} error={field("destination")} />
        {cartons && (
          <p className="text-sm text-muted sm:col-span-2">
            {cartons} carton label{cartons === 1 ? "" : "s"}
            {last && last !== Number(form.qtyPerCarton) ? `; the last carton holds ${last} ${lot.uom}` : ""}.
          </p>
        )}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Labels: list, print, reprint, void
// ---------------------------------------------------------------------------

type Show = "to-print" | "printed" | "void";
const SHOW: Record<Show, { label: string; filter: { status?: string; printed?: "yes" | "no" } }> = {
  "to-print": { label: "To print", filter: { printed: "no" } },
  printed: { label: "Printed", filter: { printed: "yes" } },
  void: { label: "Void", filter: { status: "VOID" } },
};

function LabelsTab() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page") ?? 1);
  const q = params.get("q") ?? "";
  const raw = params.get("show");
  const show = raw && raw in SHOW ? (raw as Show) : null;
  const list = useLabels({ page, q, ...(show ? SHOW[show].filter : {}) });
  const [selected, setSelected] = useState<string[]>([]);
  const [printing, setPrinting] = useState<string[] | null>(null);
  const [voiding, setVoiding] = useState<ShippingLabelRow | null>(null);
  const set = (patch: Record<string, string>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
      if (!("page" in patch)) next.delete("page");
      return next;
    });
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const columns: Column<ShippingLabelRow>[] = [
    {
      key: "sel",
      header: "",
      mobile: "aside",
      cell: (l) =>
        l.status === "ACTIVE" ? (
          <input type="checkbox" className="size-5" checked={selected.includes(l.id)} onChange={() => toggle(l.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${l.labelNo}`} />
        ) : null,
    },
    { key: "no", header: "Label", mobile: "title", cell: (l) => <span className="font-medium whitespace-nowrap">{l.labelNo}</span> },
    {
      key: "lot",
      header: "Lot / carton",
      cell: (l) => (
        <span className="text-sm whitespace-nowrap">
          <Link to={`/qc/oqc-check-in-out/${l.inspection?.id}`} className="text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
            {l.inspection?.inspNo}
          </Link>{" "}
          · {l.cartonNo} / {l.cartonCount}
        </span>
      ),
    },
    { key: "qty", header: "Qty", className: "text-right", cell: (l) => <span className="tabular-nums whitespace-nowrap">{formatQty(l.qty)} {l.uom}</span> },
    {
      key: "to",
      header: "Goes to",
      cell: (l) => {
        if (l.status === "VOID" || !l.destination) return <span className="text-muted">—</span>;
        if (!l.deliveryOrder) return "Stock";
        return can("sales.delivery.view") ? (
          <Link to={`/sales/delivery-order/${l.deliveryOrder.id}`} className="whitespace-nowrap text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
            {l.deliveryOrder.doNo}
          </Link>
        ) : (
          <span className="whitespace-nowrap">{l.deliveryOrder.doNo}</span>
        );
      },
    },
    {
      key: "printed",
      header: "Printed",
      hideOnMobile: true,
      cell: (l) => (l.printCount ? <span className="text-xs">×{l.printCount} · {formatDateTime(l.lastPrintedAt)}</span> : <span className="text-xs text-muted">Not yet</span>),
    },
    { key: "status", header: "Status", cell: (l) => (l.status === "VOID" ? <Badge tone="neutral" >Void</Badge> : <Badge tone={l.printCount ? "success" : "warning"}>{l.printCount ? "Printed" : "To print"}</Badge>) },
    ...(can("qc.label.generate")
      ? [
          {
            key: "actions",
            header: "",
            className: "text-right",
            cell: (l: ShippingLabelRow) =>
              l.status === "ACTIVE" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    setVoiding(l);
                  }}
                >
                  Void
                </Button>
              ) : null,
          },
        ]
      : []),
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(l) => l.id}
        selectable={false}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(p) => set({ page: String(p) })}
        onRowClick={(l) => l.status === "ACTIVE" && toggle(l.id)}
        toolbar={
          <>
            <SearchInput value={q} onChange={(v) => set({ q: v })} placeholder="Label no., OQC no., Job Order" />
            <Select
              aria-label="Show labels"
              className="w-auto"
              value={show ?? ""}
              onChange={(e) => {
                setSelected([]);
                set({ show: e.target.value });
              }}
            >
              <option value="">All labels</option>
              {(Object.keys(SHOW) as Show[]).map((k) => (
                <option key={k} value={k}>
                  {SHOW[k].label}
                </option>
              ))}
            </Select>
            <div className="flex-1" />
            <Button variant="primary" icon={<Printer className="size-4" />} disabled={!selected.length} onClick={() => setPrinting(selected)}>
              Print {selected.length ? `(${selected.length})` : ""}
            </Button>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{q || show ? "No labels match." : "No labels yet."}</p>}
      />
      {printing && (
        <PrintDialog
          ids={printing}
          onClose={() => {
            setPrinting(null);
            setSelected([]);
          }}
        />
      )}
      {voiding && <VoidDialog label={voiding} onClose={() => setVoiding(null)} />}
    </>
  );
}

/** A shipping label as frozen when it was made. */
const shipLabel = (d: LabelData): LabelContent => ({ type: "SHIPPING", widthMm: d.widthMm, heightMm: d.heightMm, fields: d.fields, values: d as unknown as Record<string, string>, barcode: d.barcode, barcodeValue: d.barcodeValue, options: d.options ?? DEFAULT_OPTIONS, companyName: d.companyName });

export function PrintDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const labels = useLabels({ page: 1, ids: ids.join(","), pageSize: 500 });
  const [reason, setReason] = useState("");
  const { field, handle } = useFormError();
  const rows = (labels.data?.data ?? []).filter((l) => ids.includes(l.id));
  const reprint = rows.some((l) => l.printCount > 0);
  const area = useRef<HTMLDivElement>(null);
  const mark = useQcMutation(() => api.post<{ printed: number; reprinted: number }>("/qc/labels/print", { ids, reason: reason || null }));
  const print = () =>
    mark.mutate(undefined, {
      onSuccess: () => {
        if (area.current) printLabels(area.current);
        toast.success(`${ids.length} label${ids.length === 1 ? "" : "s"} sent to print.`);
      },
      onError: handle,
    });
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Print ${ids.length} label${ids.length === 1 ? "" : "s"}`}
      description="Prints through the browser: choose the label printer, or save as PDF."
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" icon={<Printer className="size-4" />} onClick={print} loading={mark.isPending} disabled={reprint && (!can("qc.label.reprint") || !reason.trim())}>
            {reprint ? "Reprint" : "Print"}
          </Button>
        </>
      }
    >
      {reprint && (
        <div className="mb-4 space-y-2">
          <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">Some of these labels were printed before. A reprint is recorded with its reason.</p>
          {can("qc.label.reprint") ? (
            <Field label="Reason for reprint" required error={field("reason")}>{(p) => <Textarea {...p} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          ) : (
            <p className="text-sm text-danger">Reprinting needs the reprint permission (QC Supervisor).</p>
          )}
        </div>
      )}
      {rows.length < ids.length && <p className="mb-2 text-sm text-muted">Loading labels…</p>}
      <div ref={area} className="flex flex-wrap justify-center gap-3 rounded-lg bg-surface-2 p-3">
        {rows.map((l) => l.data && <LabelPaper key={l.id} label={shipLabel(l.data)} />)}
      </div>
    </Dialog>
  );
}

function VoidDialog({ label, onClose }: { label: ShippingLabelRow; onClose: () => void }) {
  const toast = useToast();
  const { field, handle } = useFormError();
  const [reason, setReason] = useState("");
  const save = useQcMutation(() => api.post(`/qc/labels/${label.id}/void`, { reason }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success(`${label.labelNo} voided; its quantity can be labelled again.`), onClose()), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Void ${label.labelNo}?`}
      description={`A void label can't be printed. Its quantity goes back to 'Ready to label'${label.destination ? ` and the carton leaves ${label.deliveryOrder ? label.deliveryOrder.doNo : "the stock"}` : ""}.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" type="submit" form="void-label" loading={save.isPending}>
            Void label
          </Button>
        </>
      }
    >
      <form id="void-label" onSubmit={submit} noValidate>
        <Field label="Reason" required error={field("reason")}>{(p) => <Textarea {...p} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </form>
    </Dialog>
  );
}

