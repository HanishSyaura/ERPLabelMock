import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Send } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { formatPrice, quotationRef, useQuotation, useQuotations, type QuotationItem, type QuotationRow } from "./api";
import { DemoNote, Info, TransferLogCard } from "./parts";

const LIST = "/sales/quotation";

export function QuotationListPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const list = useQuotations({ page, q: get("q"), status: get("status") });
  const columns: Column<QuotationRow>[] = [
    { key: "no", header: "Quotation", cell: (x) => <span className="font-medium whitespace-nowrap">{quotationRef(x)}</span> },
    { key: "date", header: "Date", cell: (x) => <span className="whitespace-nowrap">{formatDate(x.quoteDate)}</span> },
    { key: "customer", header: "Customer", cell: (x) => x.customerName },
    { key: "codes", header: "Part Codes", cell: (x) => <span className="line-clamp-2 max-w-sm text-sm">{x.partCodes.join(", ")}</span> },
    { key: "sales", header: "Sales person", hideOnMobile: true, cell: (x) => x.salesPerson ?? "—" },
    { key: "status", header: "Status", cell: (x) => <StatusBadge kind="quotation" value={x.status} /> },
  ];
  return (
    <>
      <PageHeader title="Quotation" description="Prices by quantity (MOQ) for the customer's Part Codes." crumbs={[{ label: "Sales" }, { label: "Quotation" }]} />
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
            <SearchInput value={get("q")} onChange={(q) => set({ q })} placeholder="Quotation no., customer, Part Code" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              <option value="DRAFT">Draft</option>
              <option value="ISSUED">Issued</option>
              <option value="SUPERSEDED">Replaced</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>
            <div className="flex-1" />
            {can("sales.quotation.manage") && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate(`${LIST}/new`)}>
                New quotation
              </Button>
            )}
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") || get("status") ? "No quotations match your filters." : "No quotations yet."}</p>}
      />
    </>
  );
}

const CARD_STATE = { RELEASED: ["Master Card released", "success"], DRAFT: ["Master Card in draft", "warning"], NONE: ["No Master Card yet", "neutral"] } as const;

function ItemCard({ item: i }: { item: QuotationItem }) {
  const [text, tone] = CARD_STATE[i.masterCard?.state ?? "NONE"];
  return (
    <Card
      title={
        <>
          {i.lineNo}. <Link to={`/bom/${i.bomId}`} className="text-primary hover:underline">{i.partCode}</Link>
        </>
      }
      actions={
        <>
          {i.artworkChanged && <Badge tone="warning">Part Code changed since</Badge>}
          {i.masterCard ? (
            <Link to={`/bom/products/${i.masterCard.productId}`}>
              <Badge tone={tone}>{text}</Badge>
            </Link>
          ) : (
            <Badge tone={tone}>{text}</Badge>
          )}
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <dl className="grid content-start gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
          <Info label="Description">{i.labelDescription}</Info>
          <Info label="Material">{i.materials.join(", ") || "—"}</Info>
          <Info label="Colour">{i.colourCount === null ? "—" : `${i.colourCount}C`}</Info>
          <Info label="Measurement">{i.measurement ?? "—"}</Info>
          <Info label="Form">{i.form === "ROLL" ? "Roll" : "Sheet"}</Info>
          {i.remarks && <Info label="Remarks">{i.remarks}</Info>}
        </dl>
        <table className="table table-sm h-fit">
          <thead>
            <tr>
              <th className="text-right">MOQ ({i.uom})</th>
              <th className="text-right">Price / {i.uom}</th>
            </tr>
          </thead>
          <tbody>
            {i.prices.map((p) => (
              <tr key={p.moq}>
                <td className="text-right tabular-nums">{formatQty(p.moq)}</td>
                <td className="text-right font-medium tabular-nums">{formatPrice(p.unitPrice)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function QuotationDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const quotation = useQuotation(id);
  const [dialog, setDialog] = useState<"issue" | "transfer" | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  const revise = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/sales/quotations/${id}/revise`),
    onSuccess: (r) => navigate(`${LIST}/${r.id}/edit`),
    onError: (e) => toast.error(e),
    onSettled: () => qc.invalidateQueries({ queryKey: ["sales"] }),
  });
  if (quotation.isPending) return <LoadingState />;
  if (quotation.error) return <ErrorState error={quotation.error} onRetry={() => void quotation.refetch()} />;
  const x = quotation.data;
  const manage = can("sales.quotation.manage");
  const toMake = new Set(x.items.filter((i) => !i.masterCard || i.masterCard.state === "NONE").map((i) => i.partCode)).size;
  const close = () => setDialog(null);
  return (
    <>
      <PageHeader
        title={quotationRef(x)}
        description={x.customerName}
        crumbs={[{ label: "Sales" }, { label: "Quotation", to: LIST }, { label: quotationRef(x) }]}
        actions={
          manage && (
            <>
              {(x.status === "DRAFT" || x.status === "ISSUED") && <Button onClick={() => setDialog("cancel")}>Cancel quotation</Button>}
              {x.status === "ISSUED" && <Button loading={revise.isPending} onClick={() => revise.mutate()}>New revision</Button>}
              {x.status === "DRAFT" && <Button onClick={() => navigate(`${LIST}/${x.id}/edit`)}>Edit</Button>}
              {x.status === "DRAFT" && <Button variant="primary" onClick={() => setDialog("issue")}>Issue</Button>}
              {x.status === "ISSUED" && can("sales.order.manage") && <Button onClick={() => navigate(`/sales/order/new?customerId=${x.customerId}`)}>New sales order</Button>}
              {x.status === "ISSUED" && <Button variant="primary" icon={<Send className="size-4" />} onClick={() => setDialog("transfer")}>Transfer to Master Card</Button>}
            </>
          )
        }
      />
      <DemoNote>{x.status === "ISSUED" ? "Transfer to Master Card sends the Part Codes to the MES. Prices stay here." : "This window stands in for the Sales module."}</DemoNote>
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card title="Customer">
          <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
            <Info label="Customer">{x.customerCode} · {x.customerName}</Info>
            <Info label="Address"><span className="whitespace-pre-line">{x.address ?? "—"}</span></Info>
            <Info label="Attn">{x.attn ?? "—"}</Info>
            <Info label="Tel">{x.tel ?? "—"}</Info>
            <Info label="Mobile">{x.mobile ?? "—"}</Info>
            <Info label="Email">{x.email ?? "—"}</Info>
          </dl>
        </Card>
        <Card title="Quotation">
          <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
            <Info label="Status"><StatusBadge kind="quotation" value={x.status} /></Info>
            <Info label="Date">{formatDate(x.quoteDate)}</Info>
            <Info label="Prepared by">{x.preparedBy ?? "—"}</Info>
            <Info label="Sales person">{[x.salesPerson, x.salesMobile, x.salesEmail].filter(Boolean).join(", ") || "—"}</Info>
            {x.remarks && <Info label="Remarks">{x.remarks}</Info>}
            {x.revisions.length > 1 && (
              <Info label="Revisions">
                <span className="flex flex-wrap gap-x-3 gap-y-1">
                  {x.revisions.map((r) => (r.id === x.id ? <span key={r.id} className="font-medium">R{r.revisionNo}</span> : <Link key={r.id} to={`${LIST}/${r.id}`} className="text-primary hover:underline">R{r.revisionNo}</Link>))}
                </span>
              </Info>
            )}
          </dl>
        </Card>
      </div>
      <div className="space-y-4">{x.items.map((i) => <ItemCard key={i.id} item={i} />)}</div>
      <TransferLogCard log={x.log} />

      {dialog === "issue" && (
        <FormDialog title={`Issue ${quotationRef(x)}?`} confirmLabel="Issue" onSave={() => api.post(`/sales/quotations/${id}/issue`)} done="Quotation issued." refresh={["sales"]} onClose={close}>
          {() => <p className="text-sm sm:col-span-2">It can't be edited afterwards. To change a price, make a new revision.{x.revisionNo ? " The revision before it is replaced." : ""}</p>}
        </FormDialog>
      )}
      {dialog === "transfer" && (
        <FormDialog
          title="Transfer to Master Card?"
          confirmLabel="Transfer"
          onSave={() => api.post<{ created: boolean }[]>(`/sales/quotations/${id}/transfer`)}
          done={(r) => {
            const n = r.filter((c) => c.created).length;
            return n ? `${n} draft Master Card${n === 1 ? "" : "s"} made for Engineering.` : "Every Part Code already has its Master Card.";
          }}
          refresh={["sales", "boms", "products"]}
          onClose={close}
        >
          {() => (
            <p className="text-sm sm:col-span-2">
              {toMake ? `${toMake} draft Master Card${toMake === 1 ? " is" : "s are"} made with the material, colour, measurement and form. Engineering completes and releases ${toMake === 1 ? "it" : "them"}.` : "Every Part Code here already has its Master Card. Nothing changes on them."} No price is sent.
            </p>
          )}
        </FormDialog>
      )}
      {dialog === "cancel" && (
        <FormDialog title={`Cancel ${quotationRef(x)}?`} confirmLabel="Cancel quotation" tone="danger" onSave={() => api.post(`/sales/quotations/${id}/cancel`, { reason })} done="Quotation cancelled." refresh={["sales"]} onClose={close}>
          {(field) => <Field label="Reason" className="sm:col-span-2" error={field("reason")}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>}
        </FormDialog>
      )}
    </>
  );
}
