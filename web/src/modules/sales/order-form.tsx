import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { ErrorState, LoadingState, PageHeader } from "@/components/common";
import { SearchSelect } from "@/components/search-select";
import { Button, Card, Field, Input } from "@/components/ui";
import { api } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { formatQty } from "@/lib/utils";
import { useToast } from "@/stores/toast";
import { useCustomers, type Customer } from "@/modules/master-data/reference-api";
import { CustomerSelect } from "@/modules/master-data/reference-pickers";
import { formatPrice, todayInput, useDeliveryDates, useSalesLabels, useSalesOrder, type SalesLabel, type SalesOrder } from "./api";
import { DeliveryDateFacts, DeliveryDateField, type DeliveryValue } from "./delivery-date";
import { DemoNote, Info, RemoveButton } from "./parts";

interface Line extends DeliveryValue {
  key: number;
  bomId: string;
  quantity: string;
  /** Typed by Sales; empty = the quoted price, chosen by the server when saved. */
  unitPrice: string;
}
let nextKey = 1;
const newLine = (): Line => ({ key: nextKey++, bomId: "", quantity: "", deliveryDate: "", urgent: false, urgentReason: "", unitPrice: "" });

export function SalesOrderFormPage() {
  const { id = "" } = useParams();
  const order = useSalesOrder(id);
  const customers = useCustomers({ status: "ACTIVE" });
  if ((id && order.isPending) || customers.isPending) return <LoadingState />;
  const error = (id && order.error) || customers.error;
  if (error) return <ErrorState error={error} onRetry={() => (void order.refetch(), void customers.refetch())} />;
  if (order.data && order.data.status !== "DRAFT") return <Navigate to={`/sales/order/${id}`} replace />;
  return <SalesOrderForm key={id} order={order.data} customers={customers.data ?? []} />;
}

function SalesOrderForm({ order: x, customers }: { order?: SalesOrder; customers: Customer[] }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const toast = useToast();
  const qc = useQueryClient();
  const { field, handle, setError } = useFormError();
  // Opened from a quotation (customerId) or a Master Card (customer code and its Part Code).
  const from = customers.find((c) => c.id === params.get("customerId") || c.code === params.get("customer"));
  const [customerCode, setCustomerCode] = useState(x?.customerCode ?? from?.code ?? "");
  const [head, setHead] = useState({ orderDate: x?.orderDate.slice(0, 10) ?? todayInput(), customerPoNo: x?.customerPoNo ?? "", remarks: x?.remarks ?? "" });
  const [lines, setLines] = useState<Line[]>(() => x?.lines.map((l) => ({ key: nextKey++, bomId: l.bomId, quantity: l.quantity, deliveryDate: l.urgent || (l.suggestedDate && l.deliveryDate > l.suggestedDate) ? l.deliveryDate.slice(0, 10) : "", urgent: l.urgent, urgentReason: l.urgentReason ?? "", unitPrice: l.priceSource ? "" : l.unitPrice })) ?? [{ ...newLine(), bomId: (from && params.get("bomId")) || "" }]);
  const customer = customers.find((c) => c.code === customerCode);
  const labels = useSalesLabels(customer?.id ?? "");
  // Production is asked about the lines that are complete, together: they wait for the same machines.
  const complete = lines.filter((l) => labels.data?.find((y) => y.bomId === l.bomId)?.masterCard && /^\d+(\.\d+)?$/.test(l.quantity.trim()) && Number(l.quantity) > 0);
  const question = JSON.stringify(complete.map((l) => ({ bomId: l.bomId, quantity: l.quantity.trim() })));
  const [asked, setAsked] = useState("[]");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(question), 500);
    return () => clearTimeout(timer);
  }, [question]);
  const dates = useDeliveryDates(JSON.parse(asked) as { bomId: string; quantity: string }[]);
  const working = asked !== question || dates.isFetching;
  const suggestionOf = (key: number) => (asked === question ? dates.data?.[complete.findIndex((l) => l.key === key)] : undefined);
  const setLine = (key: number, patch: Partial<Line>) => setLines((l) => l.map((y) => (y.key === key ? { ...y, ...patch } : y)));
  const save = useMutation({
    mutationFn: () => {
      const body = { ...head, customerId: customer?.id ?? "", lines: lines.map(({ key, ...l }) => (l.urgent ? l : { ...l, deliveryDate: l.deliveryDate || (suggestionOf(key)?.date ?? ""), urgentReason: "" })) };
      return x ? api.put<{ id: string }>(`/sales/orders/${x.id}`, body) : api.post<{ id: string }>("/sales/orders", body);
    },
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["sales"] });
      toast.success("Sales order saved as a draft.");
      navigate(`/sales/order/${r.id}`);
    },
    onError: (e) => {
      handle(e);
      // Production's date may have moved since it was shown.
      void qc.invalidateQueries({ queryKey: ["sales", "delivery-dates"] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    save.mutate();
  };
  return (
    <>
      <PageHeader title={x ? `Edit ${x.soNo}` : "New sales order"} description="Choose the customer and Part Code, then key in the quantity. Production gives the earliest delivery date." crumbs={[{ label: "Sales" }, { label: "Sales order", to: "/sales/order" }, { label: x?.soNo ?? "New" }]} />
      <DemoNote>The label details come from the released Master Card, the price from the issued quotation.</DemoNote>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Card title="Header">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Customer" required className="sm:col-span-2" error={field("customerId")}>
              {(p) => (
                <CustomerSelect
                  {...p}
                  value={customerCode}
                  onChange={(code) => {
                    if (code === customerCode) return;
                    setCustomerCode(code);
                    setLines((l) => l.map((y) => ({ ...y, bomId: "", unitPrice: "" })));
                  }}
                />
              )}
            </Field>
            <Field label="Order date" required error={field("orderDate")}>{(p) => <Input {...p} type="date" value={head.orderDate} onChange={(e) => setHead((h) => ({ ...h, orderDate: e.target.value }))} />}</Field>
            <Field label="Customer PO no." error={field("customerPoNo")}>{(p) => <Input {...p} value={head.customerPoNo} onChange={(e) => setHead((h) => ({ ...h, customerPoNo: e.target.value }))} />}</Field>
            <Field label="Remarks" className="sm:col-span-2 lg:col-span-4" error={field("remarks")}>{(p) => <Input {...p} value={head.remarks} onChange={(e) => setHead((h) => ({ ...h, remarks: e.target.value }))} />}</Field>
          </div>
        </Card>
        {labels.error && <ErrorState error={labels.error} onRetry={() => void labels.refetch()} />}
        {dates.error && <ErrorState error={dates.error} onRetry={() => void dates.refetch()} />}
        {field("lines") && <p className="text-sm text-danger">{field("lines")}</p>}
        {lines.map((l, n) => {
          const label = labels.data?.find((y) => y.bomId === l.bomId);
          const isComplete = complete.includes(l);
          const suggestion = suggestionOf(l.key);
          const delivery = { value: l, suggestion, field, path: `lines.${n}`, onChange: (patch: Partial<DeliveryValue>) => setLine(l.key, patch) };
          return (
            <Card key={l.key} title={`Line ${n + 1}`} actions={<RemoveButton label={`Remove line ${n + 1}`} disabled={lines.length === 1} onClick={() => setLines((s) => s.filter((y) => y.key !== l.key))} />}>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Part Code" required className="sm:col-span-2 lg:col-span-1" error={field(`lines.${n}.bomId`)}>
                  {(p) => (
                    <SearchSelect
                      {...p}
                      value={l.bomId}
                      onChange={(bomId) => setLine(l.key, { bomId, unitPrice: "" })}
                      loading={!!customer && labels.isPending}
                      disabled={!customer}
                      placeholder={customer ? "Search or choose…" : "Choose the customer first"}
                      emptyText="No Part Code for this customer."
                      options={labels.data?.map((y) => ({ value: y.bomId, label: y.partCode, hint: y.masterCard ? y.labelDescription : `${y.labelDescription} (Master Card not released)` })) ?? []}
                    />
                  )}
                </Field>
                <Field label={`Quantity${label?.uom ? ` (${label.uom})` : ""}`} required error={field(`lines.${n}.quantity`)}>{(p) => <Input {...p} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} />}</Field>
                <DeliveryDateField {...delivery} working={working && isComplete} ready={isComplete} />
                <Field label="Unit price" error={field(`lines.${n}.unitPrice`)} hint={label?.quotation ? "Leave empty to use the quoted price" : label ? "No issued quotation: key in the price" : undefined}>
                  {(p) => <Input {...p} inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} />}
                </Field>
              </div>
              {isComplete && <DeliveryDateFacts {...delivery} />}
              {label && <LabelFacts label={label} />}
            </Card>
          );
        })}
        <Button type="button" icon={<Plus className="size-4" />} disabled={!customer} onClick={() => setLines((l) => [...l, newLine()])}>
          Add line
        </Button>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => navigate(x ? `/sales/order/${x.id}` : "/sales/order")}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={working && complete.length > 0}>Save draft</Button>
        </div>
      </form>
    </>
  );
}

function LabelFacts({ label }: { label: SalesLabel }) {
  const c = label.masterCard;
  if (!c)
    return (
      <p className="mt-4 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
        This Part Code has no released Master Card, so it can't be ordered yet. <Link to={`/bom/${label.bomId}`} className="underline">Open the Part Code</Link>
      </p>
    );
  return (
    <dl className="mt-4 grid gap-x-4 gap-y-1.5 border-t border-line pt-3 text-sm sm:grid-cols-[7rem_1fr_7rem_1fr]">
      <Info label="Description">{label.labelDescription}</Info>
      <Info label="Master Card">Rev {String(c.revisionNo).padStart(2, "0")}, released</Info>
      <Info label="Measurement">{label.measurement ?? "—"}</Info>
      <Info label="Form">{c.form ?? "—"}</Info>
      <Info label="Material">{label.materials.join(", ") || "—"}</Info>
      <Info label="Colour">{label.colourCount === null ? "—" : `${label.colourCount}C`}</Info>
      <Info label="Packing">{c.packing ?? "—"}</Info>
      <Info label="Quoted price">{label.quotation ? <>{label.quotation.prices.map((p) => `${formatQty(p.moq)} @ ${formatPrice(p.unitPrice)}`).join(", ")} <span className="block text-xs text-muted">{label.quotation.ref}</span></> : "—"}</Info>
    </dl>
  );
}
