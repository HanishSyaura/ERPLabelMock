import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { ErrorState, LoadingState, PageHeader } from "@/components/common";
import { LookupField, type Picked } from "@/components/forms";
import { Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import type { BomRow } from "@/modules/bom/api";
import { NewFatherCodeDialog } from "@/modules/bom/bom-dialogs";
import { useCustomers, type Customer } from "@/modules/master-data/reference-api";
import { CustomerSelect, UomSelect } from "@/modules/master-data/reference-pickers";
import { quotationRef, todayInput, useQuotation, type LabelForm, type PriceTier, type Quotation } from "./api";
import { DemoNote, RemoveButton } from "./parts";

const HEAD = ["attn", "tel", "mobile", "email", "address", "preparedBy", "salesPerson", "salesMobile", "salesEmail", "remarks"] as const;
type Head = Record<(typeof HEAD)[number], string>;
interface Item {
  key: number;
  label: Picked | null;
  form: LabelForm;
  uom: string;
  remarks: string;
  prices: PriceTier[];
}
let nextKey = 1;
const newItem = (): Item => ({ key: nextKey++, label: null, form: "ROLL", uom: "PCS", remarks: "", prices: [{ moq: "", unitPrice: "" }] });

export function QuotationFormPage() {
  const { id = "" } = useParams();
  const quotation = useQuotation(id);
  const customers = useCustomers({ status: "ACTIVE" });
  if ((id && quotation.isPending) || customers.isPending) return <LoadingState />;
  const error = (id && quotation.error) || customers.error;
  if (error) return <ErrorState error={error} onRetry={() => (void quotation.refetch(), void customers.refetch())} />;
  if (quotation.data && quotation.data.status !== "DRAFT") return <Navigate to={`/sales/quotation/${id}`} replace />;
  return <QuotationForm key={id} quotation={quotation.data} customers={customers.data ?? []} />;
}

function QuotationForm({ quotation: x, customers }: { quotation?: Quotation; customers: Customer[] }) {
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const { session, can } = useAuth();
  const { field, handle, setError } = useFormError();
  const [customerCode, setCustomerCode] = useState(x?.customerCode ?? "");
  const [quoteDate, setQuoteDate] = useState(x?.quoteDate.slice(0, 10) ?? todayInput());
  const [head, setHead] = useState<Head>(() => {
    const h = Object.fromEntries(HEAD.map((k) => [k, x?.[k] ?? ""])) as Head;
    return x ? h : { ...h, preparedBy: session?.user.fullName ?? "" };
  });
  const [items, setItems] = useState<Item[]>(() => x?.items.map((i) => ({ key: nextKey++, label: { id: i.bomId, label: i.partCode, hint: i.labelDescription }, form: i.form, uom: i.uom, remarks: i.remarks ?? "", prices: i.prices })) ?? [newItem()]);
  const customer = customers.find((c) => c.code === customerCode);
  /** The item a new Part Code is being made for. */
  const [newCodeFor, setNewCodeFor] = useState<number | null>(null);
  const setItem = (key: number, patch: Partial<Item>) => setItems((l) => l.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const setTier = (i: Item, k: number, patch: Partial<PriceTier>) => setItem(i.key, { prices: i.prices.map((p, n) => (n === k ? { ...p, ...patch } : p)) });

  /** The customer's own details fill the header; what is typed for this quotation can still be changed. */
  const chooseCustomer = (code: string) => {
    setCustomerCode(code);
    const c = customers.find((y) => y.code === code);
    if (c) setHead((h) => ({ ...h, attn: c.contactName ?? "", tel: c.phone ?? "", email: c.email ?? "", address: c.address ?? "" }));
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { ...head, customerId: customer?.id ?? "", quoteDate, items: items.map((i) => ({ bomId: i.label?.id ?? "", form: i.form, uom: i.uom, remarks: i.remarks, prices: i.prices })) };
      return x ? api.put<{ id: string }>(`/sales/quotations/${x.id}`, body) : api.post<{ id: string }>("/sales/quotations", body);
    },
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["sales"] });
      toast.success("Quotation saved as a draft.");
      navigate(`/sales/quotation/${r.id}`);
    },
    onError: handle,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    save.mutate();
  };
  const input = (k: keyof Head, label: string) => <Field label={label} error={field(k)}>{(p) => <Input {...p} value={head[k]} onChange={(e) => setHead((h) => ({ ...h, [k]: e.target.value }))} />}</Field>;
  return (
    <>
      <PageHeader title={x ? `Edit ${quotationRef(x)}` : "New quotation"} description="Choose the customer and Part Codes, then key in the price for each MOQ." crumbs={[{ label: "Sales" }, { label: "Quotation", to: "/sales/quotation" }, { label: x ? quotationRef(x) : "New" }]} />
      <DemoNote>Description, material, colour and measurement come from the Part Code.</DemoNote>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Card title="Header">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Customer" required className="sm:col-span-2" error={field("customerId")}>{(p) => <CustomerSelect {...p} value={customerCode} onChange={chooseCustomer} />}</Field>
            <Field label="Date" required error={field("quoteDate")}>{(p) => <Input {...p} type="date" value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} />}</Field>
            {input("preparedBy", "Prepared by")}
            {input("attn", "Attn")}
            {input("tel", "Tel")}
            {input("mobile", "Mobile")}
            {input("email", "Email")}
            {input("salesPerson", "Sales person")}
            {input("salesMobile", "Sales mobile")}
            {input("salesEmail", "Sales email")}
            <Field label="Address" className="sm:col-span-2" error={field("address")}>{(p) => <Textarea {...p} rows={2} value={head.address} onChange={(e) => setHead((h) => ({ ...h, address: e.target.value }))} />}</Field>
            <Field label="Remarks" className="sm:col-span-2" error={field("remarks")}>{(p) => <Textarea {...p} rows={2} value={head.remarks} onChange={(e) => setHead((h) => ({ ...h, remarks: e.target.value }))} />}</Field>
          </div>
        </Card>
        {field("items") && <p className="text-sm text-danger">{field("items")}</p>}
        {items.map((i, n) => (
          <Card key={i.key} title={`Item ${n + 1}`} actions={<RemoveButton label={`Remove item ${n + 1}`} disabled={items.length === 1} onClick={() => setItems((l) => l.filter((y) => y.key !== i.key))} />}>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <div className="grid content-start gap-4 sm:grid-cols-2">
                <div className="min-w-0 sm:col-span-2">
                  <LookupField
                    label="Part Code"
                    required
                    error={field(`items.${n}.bomId`)}
                    placeholder={customer ? `Search ${customer.code} labels` : "Choose the customer first, or search"}
                    value={i.label}
                    onChange={(label) => setItem(i.key, { label })}
                    queryKey={`sales-part-codes-${customerCode}`}
                    search={async (q) => (await api.list<BomRow>(`/boms${qs({ q: q || (customer ? `${customer.code}-` : ""), status: "ACTIVE", pageSize: 20 })}`)).data.map((b) => ({ id: b.id, label: b.fatherCode, hint: b.labelDescription }))}
                  />
                  {!i.label && can("bom.create") && (
                    <Button size="sm" className="mt-2" icon={<Plus className="size-4" />} onClick={() => setNewCodeFor(i.key)}>
                      New Part Code
                    </Button>
                  )}
                </div>
                <Field label="Form">
                  {(p) => (
                    <Select {...p} value={i.form} onChange={(e) => setItem(i.key, { form: e.target.value as LabelForm })}>
                      <option value="ROLL">Roll</option>
                      <option value="SHEET">Sheet</option>
                    </Select>
                  )}
                </Field>
                <Field label="UOM" required error={field(`items.${n}.uom`)}>{(p) => <UomSelect {...p} value={i.uom} onChange={(uom) => setItem(i.key, { uom })} />}</Field>
                <Field label="Remarks" className="sm:col-span-2" error={field(`items.${n}.remarks`)}>{(p) => <Input {...p} value={i.remarks} onChange={(e) => setItem(i.key, { remarks: e.target.value })} />}</Field>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium">Price by MOQ</p>
                <ul className="space-y-2">
                  {i.prices.map((p, k) => (
                    <li key={k} className="grid grid-cols-[1fr_1fr_auto] items-start gap-2">
                      <Field label="MOQ" error={field(`items.${n}.prices.${k}.moq`)}>{(f) => <Input {...f} inputMode="decimal" value={p.moq} onChange={(e) => setTier(i, k, { moq: e.target.value })} />}</Field>
                      <Field label="Unit price" error={field(`items.${n}.prices.${k}.unitPrice`)}>{(f) => <Input {...f} inputMode="decimal" value={p.unitPrice} onChange={(e) => setTier(i, k, { unitPrice: e.target.value })} />}</Field>
                      <div className="pt-6"><RemoveButton label="Remove this MOQ" disabled={i.prices.length === 1} onClick={() => setItem(i.key, { prices: i.prices.filter((_, m) => m !== k) })} /></div>
                    </li>
                  ))}
                </ul>
                <Button type="button" size="sm" className="mt-2" icon={<Plus className="size-4" />} onClick={() => setItem(i.key, { prices: [...i.prices, { moq: "", unitPrice: "" }] })}>
                  Add MOQ
                </Button>
              </div>
            </div>
          </Card>
        ))}
        <Button type="button" icon={<Plus className="size-4" />} onClick={() => setItems((l) => [...l, newItem()])}>
          Add Part Code
        </Button>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => navigate(x ? `/sales/quotation/${x.id}` : "/sales/quotation")}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>Save draft</Button>
        </div>
      </form>
      {/* Outside the form: creating the Part Code must not save the quotation. */}
      {newCodeFor !== null && (
        <NewFatherCodeDialog
          customer={customerCode}
          intro="The new Part Code goes straight into this quotation."
          onClose={() => setNewCodeFor(null)}
          onCreated={(b) => {
            setItem(newCodeFor, { label: { id: b.id, label: b.fatherCode, hint: b.labelDescription } });
            if (!customerCode) chooseCustomer(b.customerCode);
            setNewCodeFor(null);
            void qc.invalidateQueries({ queryKey: ["lookup"] });
          }}
        />
      )}
    </>
  );
}
