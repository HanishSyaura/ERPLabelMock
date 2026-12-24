import { Send } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { statusLabel, StatusBadge } from "@/components/status";
import { Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useDeliveries, useDelivery, type DeliveryLine, type DeliveryOrder, type DeliveryRow } from "./api";
import { DemoNote, Info, TransferLogCard } from "./parts";

/** Demo delivery order (user request 2026-12-24): labels for direct delivery make the draft, Sales completes and issues it. */
const LIST = "/sales/delivery-order";
const REFRESH = ["sales", "wms", "qc", "dashboard"];

export function DeliveryListPage() {
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const list = useDeliveries({ page, q: get("q"), status: get("status") });
  const columns: Column<DeliveryRow>[] = [
    {
      key: "no",
      header: "Delivery order",
      cell: (x) => (
        <div>
          <p className="font-medium whitespace-nowrap">{x.doNo}</p>
          <p className="text-xs text-muted">{formatDate(x.createdAt)}</p>
        </div>
      ),
    },
    { key: "customer", header: "Customer", cell: (x) => x.customerName ?? "—" },
    { key: "so", header: "Sales order", cell: (x) => <span className="whitespace-nowrap">{x.soNo ?? "—"}</span> },
    { key: "codes", header: "Part Codes", hideOnMobile: true, cell: (x) => <span className="line-clamp-2 max-w-xs">{x.partCodes.join(", ") || "—"}</span> },
    { key: "cartons", header: "Cartons", className: "text-right", cell: (x) => <span className="tabular-nums">{formatQty(x.cartons)}</span> },
    { key: "delivery", header: "Delivery", cell: (x) => <span className="whitespace-nowrap">{formatDate(x.deliveryDate)}</span> },
    { key: "status", header: "Status", cell: (x) => <StatusBadge kind="deliveryOrder" value={x.status} /> },
  ];
  return (
    <>
      <PageHeader title="Delivery order" description="Cartons labelled for direct delivery. The labels make the draft; Sales checks and issues it." crumbs={[{ label: "Sales" }, { label: "Delivery order" }]} />
      <DemoNote>This window stands in for the Sales module. Drafts come from Shipping Label.</DemoNote>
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
        onPage={(p) => set({ page: String(p) })}
        onRowClick={(x) => navigate(`${LIST}/${x.id}`)}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(q) => set({ q })} placeholder="Delivery order, customer, sales order, Part Code" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              {(["DRAFT", "ISSUED", "CANCELLED"] as const).map((s) => <option key={s} value={s}>{statusLabel("deliveryOrder", s)}</option>)}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") || get("status") ? "No delivery orders match your filters." : "No delivery orders yet. Choose Direct delivery when making shipping labels."}</p>}
      />
    </>
  );
}

export function DeliveryDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const order = useDelivery(id);
  const [dialog, setDialog] = useState<"edit" | "issue" | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  if (order.isPending) return <LoadingState />;
  if (order.error) return <ErrorState error={order.error} onRetry={() => void order.refetch()} />;
  const x = order.data;
  const cartons = x.lines.reduce((n, l) => n + l.cartons.length, 0);
  const draft = x.status === "DRAFT" && can("sales.delivery.manage");
  const close = () => setDialog(null);
  const columns: Column<DeliveryLine>[] = [
    {
      key: "code",
      header: "Part Code",
      cell: (l) => (
        <div>
          <p className="font-medium whitespace-nowrap">{l.partCode}</p>
          <p className="line-clamp-2 max-w-xs text-xs text-muted">{l.labelDescription}</p>
        </div>
      ),
    },
    { key: "pjo", header: "Production Job Order", cell: (l) => (can("planning.pjo.view") ? <Link to={`/planning/production-job-order/${l.pjo.id}`} className="whitespace-nowrap text-primary hover:underline">{l.pjo.pjoNo}</Link> : l.pjo.pjoNo) },
    { key: "lot", header: "OQC lot", hideOnMobile: true, cell: (l) => (can("qc.oqc.view") ? <Link to={`/qc/oqc-check-in-out/${l.lot.id}`} className="whitespace-nowrap text-primary hover:underline">{l.lot.inspNo}</Link> : l.lot.inspNo) },
    {
      key: "cartons",
      header: "Cartons",
      cell: (l) => (
        <div>
          <p className="tabular-nums">{formatQty(l.cartons.length)}</p>
          <p className="text-xs whitespace-nowrap text-muted">{l.cartons.length > 1 ? `${l.cartons[0]!.labelNo} to ${l.cartons.at(-1)!.labelNo}` : l.cartons[0]!.labelNo}</p>
        </div>
      ),
    },
    { key: "ordered", header: "Ordered", hideOnMobile: true, className: "text-right", cell: (l) => <span className="tabular-nums whitespace-nowrap">{formatQty(l.ordered)} <span className="text-xs text-muted">{l.orderedUom}</span></span> },
    { key: "qty", header: "To deliver", className: "text-right", cell: (l) => <span className="font-medium tabular-nums whitespace-nowrap">{formatQty(l.qty)} <span className="text-xs text-muted">{l.uom}</span></span> },
  ];
  return (
    <>
      <PageHeader
        title={x.doNo}
        description={x.customerName ?? undefined}
        crumbs={[{ label: "Sales" }, { label: "Delivery order", to: LIST }, { label: x.doNo }]}
        actions={
          draft && (
            <>
              <Button onClick={() => setDialog("cancel")}>Cancel delivery</Button>
              <Button onClick={() => setDialog("edit")}>Edit</Button>
              <Button variant="primary" icon={<Send className="size-4" />} disabled={!cartons} onClick={() => setDialog("issue")}>Issue</Button>
            </>
          )
        }
      />
      <DemoNote>{x.status === "DRAFT" ? "Made by the shipping labels. More cartons of the same order are added until it is issued." : "This window stands in for the Sales module."}</DemoNote>
      <Card title="Delivery" className="mb-4">
        <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[9rem_1fr]">
          <Info label="Status"><StatusBadge kind="deliveryOrder" value={x.status} />{x.cancelReason && <span className="ml-2">{x.cancelReason}</span>}</Info>
          <Info label="Sales order">{!x.salesOrder ? "None: ordered directly in production" : can("sales.order.view") ? <Link to={`/sales/order/${x.salesOrder.id}`} className="font-medium text-primary hover:underline">{x.salesOrder.soNo}</Link> : x.salesOrder.soNo}</Info>
          <Info label="Customer PO">{x.customerPoNo ?? "—"}</Info>
          <Info label="Delivery date">{formatDate(x.deliveryDate)}</Info>
          <Info label="Deliver to"><span className="whitespace-pre-line">{x.address ?? "—"}</span></Info>
          <Info label="Attention">{[x.attn, x.tel].filter(Boolean).join(", ") || "—"}</Info>
          {x.remarks && <Info label="Remarks">{x.remarks}</Info>}
          {x.issuedAt && <Info label="Issued">{formatDateTime(x.issuedAt)}{x.issuedBy ? `, ${x.issuedBy}` : ""}</Info>}
        </dl>
      </Card>
      <DataTable
        columns={columns}
        rows={x.lines}
        rowKey={(l) => l.lot.id}
        selectable={false}
        empty={<p className="px-4 py-8 text-center text-sm text-muted">{x.status === "CANCELLED" ? "Cancelled: its cartons were kept in stock." : "No cartons on it: their labels were made void."}</p>}
      />
      <TransferLogCard log={x.log} selfId={id} />
      {dialog === "edit" && <EditDialog order={x} onClose={close} />}
      {dialog === "issue" && (
        <FormDialog title={`Issue ${x.doNo}?`} confirmLabel="Issue" onSave={() => api.post(`/sales/delivery-orders/${id}/issue`)} done={`${x.doNo} issued.`} refresh={REFRESH} onClose={close}>
          {() => <p className="text-sm sm:col-span-2">{cartons} carton{cartons === 1 ? "" : "s"} for {x.customerName ?? "the customer"}, delivery {formatDate(x.deliveryDate)}. It can't be changed afterwards, and its labels can't be made void.</p>}
        </FormDialog>
      )}
      {dialog === "cancel" && (
        <FormDialog title={`Cancel ${x.doNo}?`} description={cartons ? `Its ${cartons} carton${cartons === 1 ? " is" : "s are"} kept in stock.` : undefined} confirmLabel="Cancel delivery" tone="danger" onSave={() => api.post(`/sales/delivery-orders/${id}/cancel`, { reason })} done="Delivery order cancelled." refresh={REFRESH} onClose={close}>
          {(field) => <Field label="Reason" required className="sm:col-span-2" error={field("reason")}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>}
        </FormDialog>
      )}
    </>
  );
}

function EditDialog({ order: x, onClose }: { order: DeliveryOrder; onClose: () => void }) {
  const [f, setF] = useState({ deliveryDate: x.deliveryDate?.slice(0, 10) ?? "", address: x.address ?? "", attn: x.attn ?? "", tel: x.tel ?? "", remarks: x.remarks ?? "" });
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  return (
    <FormDialog title={`Edit ${x.doNo}`} description="The cartons come from the shipping labels and are not entered here." confirmLabel="Save" onSave={() => api.put(`/sales/delivery-orders/${x.id}`, f)} done="Delivery order saved." refresh={["sales"]} onClose={onClose}>
      {(field) => (
        <>
          <Field label="Delivery date" error={field("deliveryDate")}>{(p) => <Input {...p} type="date" value={f.deliveryDate} onChange={on("deliveryDate")} />}</Field>
          <Field label="Attention" error={field("attn")}>{(p) => <Input {...p} value={f.attn} onChange={on("attn")} />}</Field>
          <Field label="Deliver to" className="sm:col-span-2" error={field("address")}>{(p) => <Textarea {...p} rows={3} value={f.address} onChange={on("address")} />}</Field>
          <Field label="Phone" error={field("tel")}>{(p) => <Input {...p} value={f.tel} onChange={on("tel")} />}</Field>
          <Field label="Remarks" error={field("remarks")}>{(p) => <Input {...p} value={f.remarks} onChange={on("remarks")} />}</Field>
        </>
      )}
    </FormDialog>
  );
}
