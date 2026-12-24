import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Printer } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Barcode } from "@/components/barcode";
import { DataTable, PageHeader, type Column } from "@/components/common";
import { FormDialog, LookupField, useUrlFilters, type Picked } from "@/components/forms";
import { Filter, FilterText } from "@/components/table-tools";
import { Badge, Button, Dialog, Field, Input, Select, Spinner, Textarea, type Tone } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { NoteConfirmDialog } from "@/modules/bom/bom-dialogs";
import { RecordLabelDialog } from "@/modules/labels/record-label";
import { NotInMaster, SupplierNameOptions, SUPPLIER_NAMES_LIST } from "@/modules/master-data/reference-pickers";
import { useAuth } from "@/stores/auth";
import type { Epc, EpcStatus } from "./epc-scan";
import { lotNote, MOVEMENT_LABEL, type IqcLot, type MovementType } from "./ops-api";

/**
 * Core › EPC: one label ID per received unit (roll, tin, box) of a product, with
 * a running number per product. Its barcode is scanned when material is issued.
 * Single units only: how much there is and where it is stays in the WMS.
 */
interface EpcDetail extends Epc {
  createdBy: string | null;
  voidedAt: string | null;
  voidedBy: string | null;
  movements: { id: string; txnNo: string; type: MovementType; qty: string; uom: string; mrsId: string; mrsNo: string; workOrder: { id: string; woNo: string }; by: string | null; at: string }[];
}
interface NewInfo {
  nextEpcNo: string;
  uom: string;
  requireIqc: boolean;
  lots: IqcLot[];
}
const STATUS: Record<EpcStatus, [string, Tone]> = { AVAILABLE: ["Not issued", "success"], ISSUED: ["Issued", "info"], VOID: ["Void", "neutral"] };
/** A unit issued in part still has something to issue. */
const EpcBadge = ({ e }: { e: Epc }) => <Badge tone={STATUS[e.status][1]}>{e.status === "AVAILABLE" && Number(e.remaining) < Number(e.qty) ? "Partly issued" : STATUS[e.status][0]}</Badge>;
const REFRESH = ["epc", "master-data"];
const FILTERS = ["epcNo", "material", "lot", "supplier", "receipt", "status"] as const;

const labelValues = (e: Epc) => ({
  epcNo: e.epcNo,
  materialCode: e.materialCode,
  description: e.description,
  serialNo: String(e.serialNo),
  qty: `${formatQty(e.qty)} ${e.uom}`,
  lotNo: e.lotRef,
  supplier: e.supplierName,
  wmsReceiptRef: e.wmsReceiptRef,
  receivedAt: formatDate(e.createdAt),
  remarks: e.remarks,
});

export function EpcPage() {
  const { can } = useAuth();
  const manage = can("planning.epc.manage");
  const { get, set, page } = useUrlFilters();
  const filter = Object.fromEntries(FILTERS.map((k) => [k, get(k)])) as Record<(typeof FILTERS)[number], string>;
  const filtered = Object.values(filter).some(Boolean);
  const list = useQuery({ queryKey: ["epc", "list", page, filter], queryFn: () => api.list<Epc>(`/epc${qs({ page, ...filter })}`), placeholderData: (prev) => prev });
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<Epc[]>([]);
  const [printing, setPrinting] = useState<Epc[] | null>(null);
  const isPicked = (e: Epc) => picked.some((x) => x.id === e.id);
  const printable = (list.data?.data ?? []).filter((e) => e.status !== "VOID");
  const allPicked = printable.length > 0 && printable.every(isPicked);

  const text = (k: "epcNo" | "material" | "lot" | "supplier" | "receipt", label: string) => (
    <Filter key={k} label={label} active={!!filter[k]}>
      <FilterText label={label} value={filter[k]} onChange={(v) => set({ [k]: v })} />
    </Filter>
  );
  const pick: Column<Epc> = {
    key: "pick",
    header: "",
    className: "w-10",
    cell: (e) =>
      e.status !== "VOID" && (
        <label className="-m-2 block p-2" onClick={(ev) => ev.stopPropagation()}>
          <input type="checkbox" className="checkbox checkbox-xs checkbox-primary" aria-label={`Choose ${e.epcNo} to print`} checked={isPicked(e)} onChange={() => setPicked((l) => (isPicked(e) ? l.filter((x) => x.id !== e.id) : [...l, e]))} />
        </label>
      ),
  };
  const columns: Column<Epc>[] = [
    pick,
    { key: "no", header: "EPC", cell: (e) => <span className="font-medium whitespace-nowrap">{e.epcNo}</span> },
    {
      key: "material",
      header: "Product",
      cell: (e) => (
        <div>
          <p className="whitespace-nowrap">{e.materialCode}</p>
          <p className="line-clamp-1 max-w-xs text-xs text-muted">{e.description}</p>
        </div>
      ),
    },
    { key: "qty", header: "Quantity", className: "text-right whitespace-nowrap tabular-nums", cell: (e) => `${formatQty(e.qty)} ${e.uom}` },
    { key: "left", header: "Not issued", className: "text-right whitespace-nowrap tabular-nums", cell: (e) => (e.status === "VOID" ? "—" : `${formatQty(e.remaining)} ${e.uom}`) },
    { key: "lot", header: "Lot", className: "whitespace-nowrap", cell: (e) => e.lotRef ?? "—" },
    { key: "supplier", header: "Supplier", hideOnMobile: true, cell: (e) => e.supplierName ?? "—" },
    { key: "receipt", header: "WMS receipt", cell: (e) => e.wmsReceiptRef ?? "—" },
    { key: "created", header: "Received", hideOnMobile: true, cell: (e) => <span className="whitespace-nowrap">{formatDateTime(e.createdAt)}</span> },
    { key: "status", header: "Status", cell: (e) => <EpcBadge e={e} /> },
  ];
  return (
    <>
      <PageHeader
        title="EPC"
        description="One label ID with its own serial number for every unit received. Scan it when the material is issued."
        actions={
          <>
            {printable.length > 0 && <Button onClick={() => setPicked((l) => (allPicked ? l.filter((x) => !printable.some((p) => p.id === x.id)) : [...l, ...printable.filter((p) => !isPicked(p))]))}>{allPicked ? "Clear this page" : "Choose this page"}</Button>}
            {picked.length > 0 && (
              <Button icon={<Printer className="size-4" />} onClick={() => setPrinting(picked)}>
                Print {picked.length} label{picked.length === 1 ? "" : "s"}
              </Button>
            )}
            {manage && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                New EPC
              </Button>
            )}
          </>
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(e) => e.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(n) => set({ page: String(n) })}
        onRowClick={(e) => set({ epc: e.id, page: get("page") })}
        selectable={false}
        toolbar={
          <>
            {text("epcNo", "EPC")}
            {text("material", "Product")}
            {text("lot", "Lot")}
            {text("supplier", "Supplier")}
            {text("receipt", "WMS receipt")}
            <Filter label="Status" active={!!filter.status}>
              <Select value={filter.status} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
                <option value="">All</option>
                <option value="AVAILABLE">Not issued, or partly</option>
                <option value="ISSUED">Issued</option>
                <option value="VOID">Void</option>
              </Select>
            </Filter>
            {filtered && (
              <Filter label={"\u00a0"} active={false}>
                <Button variant="ghost" onClick={() => set(Object.fromEntries(FILTERS.map((k) => [k, ""])))}>
                  Clear filters
                </Button>
              </Filter>
            )}
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{filtered ? "No EPC matches." : "No EPC yet. Make them when the WMS receives a product."}</p>}
      />
      {adding && <NewEpcDialog onClose={() => setAdding(false)} onCreated={setPrinting} />}
      {printing ? (
        <RecordLabelDialog type="EPC" title={printing.length === 1 ? `EPC label – ${printing[0]!.epcNo}` : `${printing.length} EPC labels`} values={printing.map(labelValues)} onClose={() => (setPrinting(null), setPicked([]))} />
      ) : (
        get("epc") && <EpcDialog key={get("epc")} id={get("epc")} manage={manage} onPrint={(e) => setPrinting([e])} onClose={() => set({ epc: "", page: get("page") })} />
      )}
    </>
  );
}

interface ProductRow {
  id: string;
  code: string;
  materialCode: string | null;
  description: string;
  uom: string;
}

/** Key in what the WMS received: the system numbers every unit and prints its label. */
function NewEpcDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (units: Epc[]) => void }) {
  const [product, setProduct] = useState<Picked | null>(null);
  const [form, setForm] = useState({ qty: "", count: "1", lotRef: "", supplierName: "", wmsReceiptRef: "", remarks: "" });
  const [clientTxnId] = useState(newTxnId);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const info = useQuery({ queryKey: ["epc", "new", product?.id], queryFn: () => api.get<NewInfo>(`/epc/new/${product!.id}`), enabled: !!product, staleTime: 0 });
  const count = Number(form.count);
  const note = lotNote(form.lotRef, info.data && { ...info.data, booked: null });
  return (
    <FormDialog<{ range: string; units: Epc[] }>
      title="New EPC"
      description="Enter what the WMS received. Every unit gets its own number and label."
      size="lg"
      confirmLabel="Create and print"
      done={(r) => `${r.range} created.`}
      refresh={REFRESH}
      onClose={onClose}
      onDone={(r) => onCreated(r.units)}
      onSave={() => api.post("/epc", { ...form, materialId: product?.id ?? "", count: count || 0, clientTxnId })}
    >
      {(field) => (
        <>
          <LookupField
            label="Product"
            required
            value={product}
            onChange={setProduct}
            error={field("materialId")}
            placeholder="Material Code or description"
            queryKey="epc-product"
            search={async (q) => (await api.list<ProductRow>(`/materials${qs({ q, status: "ACTIVE", pageSize: 20 })}`)).data.map((m) => ({ id: m.id, label: m.materialCode ?? m.code, hint: m.description }))}
            className="sm:col-span-2"
          />
          <Field label={`Quantity on each unit${info.data ? ` (${info.data.uom})` : ""}`} required error={field("qty")} hint="On one roll, tin or box">
            {(p) => <Input {...p} inputMode="decimal" value={form.qty} onChange={set("qty")} />}
          </Field>
          <Field label="Number of units" required error={field("count")} hint={info.data ? `Starts at ${info.data.nextEpcNo}` : "One EPC for each"}>
            {(p) => <Input {...p} inputMode="numeric" value={form.count} onChange={set("count")} />}
          </Field>
          <Field label="Lot no." error={field("lotRef")} hint={note?.text ?? "As on the supplier's label"}>
            {(p) => (
              <>
                <Input
                  {...p}
                  value={form.lotRef}
                  list="epc-lots"
                  autoComplete="off"
                  onChange={(e) => {
                    const lotRef = e.target.value;
                    const supplier = info.data?.lots.find((l) => l.lotRef === lotRef)?.supplier;
                    setForm((f) => ({ ...f, lotRef, supplierName: f.supplierName || (supplier ?? "") }));
                  }}
                />
                <datalist id="epc-lots">
                  {info.data?.lots.map((l) => (
                    <option key={l.inspectionNo} value={l.lotRef}>{`${formatQty(l.qty)} ${l.uom}, ${l.inspectionNo}`}</option>
                  ))}
                </datalist>
              </>
            )}
          </Field>
          <Field label="WMS receipt no." error={field("wmsReceiptRef")} hint="Keyed in from the WMS">
            {(p) => <Input {...p} value={form.wmsReceiptRef} onChange={set("wmsReceiptRef")} />}
          </Field>
          <Field label="Supplier" error={field("supplierName")} className="sm:col-span-2">
            {(p) => (
              <>
                <Input {...p} value={form.supplierName} list={SUPPLIER_NAMES_LIST} autoComplete="off" onChange={set("supplierName")} />
                <SupplierNameOptions />
                <NotInMaster kind="supplierName" value={form.supplierName} />
              </>
            )}
          </Field>
          <Field label="Remarks" error={field("remarks")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={form.remarks} onChange={set("remarks")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function EpcDialog({ id, manage, onPrint, onClose }: { id: string; manage: boolean; onPrint: (e: Epc) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const found = useQuery({ queryKey: ["epc", "detail", id], queryFn: () => api.get<EpcDetail>(`/epc/${id}`) });
  const [voiding, setVoiding] = useState(false);
  const e = found.data;
  if (!e)
    return (
      <Dialog open onClose={onClose} title="EPC">
        {found.error ? <p className="text-sm text-danger">{(found.error as Error).message}</p> : <Spinner />}
      </Dialog>
    );
  if (voiding)
    return (
      <NoteConfirmDialog
        title={`Void ${e.epcNo}?`}
        message="Its label can't be scanned for an issue any more, and the number is not used again."
        confirmLabel="Void"
        tone="danger"
        noteRequired
        run={(reason) => api.post(`/epc/${e.id}/void`, { reason: reason ?? "" })}
        success={`${e.epcNo} is void.`}
        onClose={() => {
          setVoiding(false);
          for (const k of REFRESH) void qc.invalidateQueries({ queryKey: [k] });
        }}
      />
    );
  const facts: [string, React.ReactNode][] = [
    ["Status", <EpcBadge key="s" e={e} />],
    ["Product", <>{e.materialCode}<span className="block text-xs text-muted">{e.description}</span></>],
    ["Serial no.", String(e.serialNo)],
    ["Quantity", `${formatQty(e.qty)} ${e.uom}`],
    ...(e.status === "VOID" ? [] : [["Not issued", `${formatQty(e.remaining)} ${e.uom}`] as [string, React.ReactNode]]),
    ["Lot", e.lotRef ?? "—"],
    ["Supplier", e.supplierName ?? "—"],
    ["WMS receipt", e.wmsReceiptRef ?? "—"],
    ["Received", [formatDateTime(e.createdAt), e.createdBy].filter(Boolean).join(", ")],
    ...(e.remarks ? [["Remarks", e.remarks] as [string, React.ReactNode]] : []),
    ...(e.status === "VOID" ? [["Void", `${e.voidReason} (${[formatDateTime(e.voidedAt), e.voidedBy].filter(Boolean).join(", ")})`] as [string, React.ReactNode]] : []),
  ];
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={e.epcNo}
      footer={
        <>
          {manage && e.status === "AVAILABLE" && <Button onClick={() => setVoiding(true)}>Void</Button>}
          {e.status !== "VOID" && (
            <Button variant="primary" icon={<Printer className="size-4" />} onClick={() => onPrint(e)}>
              Print label
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-wrap-reverse items-start justify-between gap-4">
        <dl className="grid min-w-0 flex-1 grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <Barcode value={e.epcNo} kind="qrcode" scale={4} />
      </div>
      <section className="mt-4">
        <h3 className="mb-1 text-sm font-semibold">Movements</h3>
        {e.movements.length === 0 ? (
          <p className="text-sm text-muted">Not issued yet.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {e.movements.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-3 py-1.5">
                <span>
                  {MOVEMENT_LABEL[m.type]} {m.txnNo},{" "}
                  <Link to={`/planning/material-requisition-sheet/${m.mrsId}`} className="text-primary hover:underline">
                    {m.mrsNo}
                  </Link>{" "}
                  for {m.workOrder.woNo}
                  <span className="block text-xs text-muted">{[formatDateTime(m.at), m.by].filter(Boolean).join(", ")}</span>
                </span>
                <span className="whitespace-nowrap tabular-nums">
                  {formatQty(m.qty)} {m.uom}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Dialog>
  );
}
