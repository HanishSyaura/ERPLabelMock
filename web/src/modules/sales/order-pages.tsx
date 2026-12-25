import { Plus, Send } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { formatPrice, useSalesOrder, useSalesOrders, type SalesOrderLine, type SalesOrderRow } from "./api";
import { DemoNote, Info, TransferLogCard } from "./parts";

const LIST = "/sales/order";

export function SalesOrderListPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const list = useSalesOrders({ page, q: get("q"), status: get("status") });
  const columns: Column<SalesOrderRow>[] = [
    {
      key: "no",
      header: "Sales order",
      cell: (x) => (
        <div>
          <p className="font-medium whitespace-nowrap">{x.soNo}</p>
          <p className="text-xs text-muted">{formatDate(x.orderDate)}</p>
        </div>
      ),
    },
    { key: "customer", header: "Customer", cell: (x) => x.customerName },
    { key: "po", header: "Customer PO", hideOnMobile: true, cell: (x) => x.customerPoNo ?? "—" },
    { key: "codes", header: "Part Codes", cell: (x) => <span className="line-clamp-2 max-w-xs">{x.partCodes.join(", ")}</span> },
    { key: "delivery", header: "First delivery", cell: (x) => <span className="whitespace-nowrap">{formatDate(x.nextDelivery)}</span> },
    { key: "pjo", header: "Production Job Orders", hideOnMobile: true, cell: (x) => <span className="line-clamp-2 max-w-xs">{x.pjoNos.join(", ") || "—"}</span> },
    { key: "status", header: "Status", cell: (x) => <StatusBadge kind="salesOrder" value={x.status} /> },
  ];
  return (
    <>
      <PageHeader title="Sales order" description="What the customer ordered. Sending it to production makes one Production Job Order per line." crumbs={[{ label: "Sales" }, { label: "Sales order" }]} />
      <DemoNote>This window stands in for the Sales module. The records and their status are real.</DemoNote>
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
            <SearchInput value={get("q")} onChange={(q) => set({ q })} placeholder="Order no., customer, PO, Part Code" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              <option value="DRAFT">Draft</option>
              <option value="CONFIRMED">Sent to production</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>
            <div className="flex-1" />
            {can("sales.order.manage") && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate(`${LIST}/new`)}>
                New sales order
              </Button>
            )}
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") || get("status") ? "No sales orders match your filters." : "No sales orders yet."}</p>}
      />
    </>
  );
}

function LineCard({ line: l }: { line: SalesOrderLine }) {
  const { can } = useAuth();
  const p = l.pjo;
  const card = l.label.masterCard;
  return (
    <Card title={`${l.lineNo}. ${l.label.partCode}`} actions={p && (p.jobStatus && p.status === "RELEASED" ? <StatusBadge kind="wo" value={p.jobStatus} /> : <StatusBadge kind="pjo" value={p.status} />)}>
      <div className="grid gap-x-6 gap-y-4 lg:grid-cols-2 2xl:grid-cols-3">
        <dl className="grid content-start gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[7rem_1fr]">
          <Info label="Quantity"><span className="font-medium">{formatQty(l.quantity)} {l.uom}</span></Info>
          <Info label="Unit price">{formatPrice(l.unitPrice)}<span className="block text-xs text-muted">{l.priceSource ?? "Typed by Sales"}</span></Info>
          <Info label="Amount">{Number(l.amount).toLocaleString("en-MY", { minimumFractionDigits: 2 })}</Info>
          <Info label="Delivery date">
            <span className="font-medium">{formatDate(l.deliveryDate)}</span> {l.urgent && <Badge tone="warning">Urgent</Badge>}
            {(l.urgent || l.suggestedDate) && <span className="block text-xs text-muted">{l.urgent ? `Customer's date${l.suggestedDate ? `, production's was ${formatDate(l.suggestedDate)}` : ""}. ${l.urgentReason ?? ""}` : l.suggestedDate && l.deliveryDate > l.suggestedDate ? `Customer's later date, production is ready on ${formatDate(l.suggestedDate)}` : "Date from production"}</span>}
          </Info>
        </dl>
        <dl className="grid content-start gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[7rem_1fr]">
          <Info label="Description">{l.label.labelDescription}</Info>
          <Info label="Measurement">{l.label.measurement ?? "—"}</Info>
          <Info label="Material">{l.label.materials.join(", ") || "—"}</Info>
          <Info label="Form">{card?.form ?? "—"}</Info>
          <Info label="Packing">{card?.packing ?? "—"}</Info>
        </dl>
        <dl className="grid content-start gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[7rem_1fr]">
          <Info label="Production">{!p ? "Not sent yet" : can("planning.pjo.view") ? <Link to={`/planning/production-job-order/${p.id}`} className="font-medium text-primary hover:underline">{p.pjoNo}</Link> : p.pjoNo}</Info>
          {p && p.status !== "CANCELLED" && (
            <>
              <Info label="Estimated start">{formatDateTime(p.estimatedStart)}</Info>
              <Info label="Estimated end">{formatDateTime(p.estimatedEnd)}</Info>
              {p.estimateNote && <Info label="Note">{p.estimateNote}</Info>}
            </>
          )}
        </dl>
      </div>
    </Card>
  );
}

export function SalesOrderDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const order = useSalesOrder(id);
  const [dialog, setDialog] = useState<"send" | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  if (order.isPending) return <LoadingState />;
  if (order.error) return <ErrorState error={order.error} onRetry={() => void order.refetch()} />;
  const x = order.data;
  const manage = can("sales.order.manage");
  const waiting = x.status === "CANCELLED" ? 0 : x.lines.filter((l) => !l.pjo || l.pjo.status === "CANCELLED").length;
  const released = x.lines.some((l) => l.pjo && l.pjo.status !== "DRAFT" && l.pjo.status !== "CANCELLED");
  const close = () => setDialog(null);
  return (
    <>
      <PageHeader
        title={x.soNo}
        description={x.customerName}
        crumbs={[{ label: "Sales" }, { label: "Sales order", to: LIST }, { label: x.soNo }]}
        actions={
          manage && (
            <>
              {x.status !== "CANCELLED" && !released && <Button onClick={() => setDialog("cancel")}>Cancel order</Button>}
              {x.status === "DRAFT" && <Button onClick={() => navigate(`${LIST}/${x.id}/edit`)}>Edit</Button>}
              {waiting > 0 && <Button variant="primary" icon={<Send className="size-4" />} onClick={() => setDialog("send")}>Send to production</Button>}
            </>
          )
        }
      />
      <DemoNote>{x.status === "CONFIRMED" ? "The production status below comes live from the MES. The dates are an estimate, not the planner's schedule." : "This window stands in for the Sales module."}</DemoNote>
      <Card title="Order" className="mb-4">
        <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
          <Info label="Status"><StatusBadge kind="salesOrder" value={x.status} /></Info>
          <Info label="Customer">{x.customerCode} · {x.customerName}</Info>
          <Info label="Order date">{formatDate(x.orderDate)}</Info>
          <Info label="Customer PO">{x.customerPoNo ?? "—"}</Info>
          {x.remarks && <Info label="Remarks">{x.remarks}</Info>}
        </dl>
      </Card>
      <div className="space-y-4">{x.lines.map((l) => <LineCard key={l.id} line={l} />)}</div>
      {x.deliveryOrders.length > 0 && (
        <Card title="Delivery orders" className="mt-4">
          <ul className="divide-y divide-line text-sm">
            {x.deliveryOrders.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                {can("sales.delivery.view") ? <Link to={`/sales/delivery-order/${d.id}`} className="font-medium text-primary hover:underline">{d.doNo}</Link> : <span className="font-medium">{d.doNo}</span>}
                <span>{d.cartons} carton{d.cartons === 1 ? "" : "s"}</span>
                <span className="text-muted">Delivery {formatDate(d.deliveryDate)}</span>
                <span className="ml-auto"><StatusBadge kind="deliveryOrder" value={d.status} /></span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <TransferLogCard log={x.log} />
      {dialog === "send" && (
        <FormDialog
          title={`Send ${x.soNo} to production?`}
          confirmLabel="Send to production"
          onSave={() => api.post<{ productionJobOrders: { pjoNo: string }[] }>(`/sales/orders/${id}/send`)}
          done={(r) => `${r.productionJobOrders.map((p) => p.pjoNo).join(", ")} made. Waiting for the planner's release.`}
          refresh={["sales", "planning"]}
          onClose={close}
        >
          {() => <p className="text-sm sm:col-span-2">{waiting} Production Job Order{waiting === 1 ? "" : "s"} will be made as draft, with an estimated start and end. The planner releases {waiting === 1 ? "it" : "them"}. The sales order can't be edited afterwards.</p>}
        </FormDialog>
      )}
      {dialog === "cancel" && (
        <FormDialog title={`Cancel ${x.soNo}?`} description={x.status === "CONFIRMED" ? "Its draft Production Job Orders are cancelled too." : undefined} confirmLabel="Cancel sales order" tone="danger" onSave={() => api.post(`/sales/orders/${id}/cancel`, { reason })} done="Sales order cancelled." refresh={["sales", "planning"]} onClose={close}>
          {(field) => <Field label="Reason" className="sm:col-span-2" error={field("reason")}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>}
        </FormDialog>
      )}
    </>
  );
}
