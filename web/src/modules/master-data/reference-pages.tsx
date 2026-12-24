import { SHOW_SAMPLE } from "@/config/features";
import { MapPin, Plus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { DataTable, PageHeader, SearchInput, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Button, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import type { RecordStatus } from "./api";
import {
  UOM_KIND_LABEL,
  WAREHOUSE_KIND_LABEL,
  useCustomers,
  useEndUsers,
  useReferenceMutation,
  useSuppliers,
  useUnitsOfMeasure,
  useWarehouses,
  type Customer,
  type EndUser,
  type ReferencePath,
  type StorageLocation,
  type Supplier,
  type UnitOfMeasure,
  type Warehouse,
} from "./reference-api";

/**
 * Master Data › Unit of Measure, Customer Master, Supplier Master, Warehouse
 * Master. One list + dialog pattern; codes are immutable, rows deactivated,
 * never deleted. Maintaining needs bom.material.manage (the server decides).
 */

interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
  kind?: "text" | "textarea" | "number" | "select";
  options?: Record<string, string>;
  wide?: boolean;
}

interface MasterConfig<T> {
  path: ReferencePath;
  title: string;
  noun: string;
  description: string;
  empty: string;
  columns: Column<T>[];
  fields: FieldDef[];
  /** Default values for a new record. */
  defaults?: Record<string, string>;
  rowActions?: (row: T) => ReactNode;
}

const dash = <span className="text-muted">—</span>;
const orDash = (v: ReactNode) => (v === null || v === undefined || v === "" ? dash : v);

function ReferenceMasterPage<T extends { id: string; code: string; status: RecordStatus }>({
  config,
  rows,
  q,
  setQ,
  status,
  setStatus,
}: {
  config: MasterConfig<T>;
  rows: { data?: T[]; isPending: boolean; error: unknown; refetch: () => unknown };
  q: string;
  setQ: (v: string) => void;
  status: RecordStatus | "";
  setStatus: (v: RecordStatus | "") => void;
}) {
  const { can } = useAuth();
  const manage = can("bom.material.manage");
  const toast = useToast();
  const [editing, setEditing] = useState<T | "new" | null>(null);
  const toggle = useReferenceMutation((r: T) => api.put(`/master-data/${config.path}/${r.id}/status`, { status: r.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" }));
  const columns: Column<T>[] = [
    ...config.columns,
    { key: "status", header: "Status", cell: (r) => <StatusBadge kind="record" value={r.status} /> },
    ...(manage || config.rowActions
      ? [
          {
            key: "act",
            header: "",
            className: "text-right whitespace-nowrap",
            cell: (r: T) => (
              <>
                {config.rowActions?.(r)}
                {manage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => (e.stopPropagation(), toggle.mutate(r, { onSuccess: () => toast.success(`${r.code} ${r.status === "ACTIVE" ? "deactivated" : "activated"}.`), onError: toast.error }))}
                  >
                    {r.status === "ACTIVE" ? "Deactivate" : "Activate"}
                  </Button>
                )}
              </>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title={config.title}
        description={config.description}
        crumbs={[{ label: "Master Data" }, { label: config.title }]}
        actions={manage && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>New {config.noun}</Button>}
      />
      <DataTable
        columns={columns}
        rows={rows.data}
        rowKey={(r) => r.id}
        loading={rows.isPending}
        error={rows.error}
        onRetry={() => void rows.refetch()}
        onRowClick={manage ? setEditing : undefined}
        toolbar={
          <>
            <SearchInput value={q} onChange={setQ} placeholder={`Search ${config.noun}s…`} />
            <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as RecordStatus | "")} className="w-36">
              <option value="">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{q || status ? "Nothing matches the filter." : config.empty}</p>}
      />
      {editing && <ReferenceDialog config={config} row={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ReferenceDialog<T extends { id: string; code: string }>({ config, row, onClose }: { config: MasterConfig<T>; row: T | null; onClose: () => void }) {
  const toast = useToast();
  const initial = Object.fromEntries(
    [{ key: "code" }, ...config.fields].map((f) => {
      const v = row ? (row as Record<string, unknown>)[f.key] : config.defaults?.[f.key];
      return [f.key, v === null || v === undefined ? "" : String(v)];
    }),
  );
  const [form, setForm] = useState<Record<string, string>>(initial);
  const { field, handle } = useFormError();
  const save = useReferenceMutation(() => {
    const values = Object.fromEntries(config.fields.map((f) => [f.key, f.kind === "number" || f.kind === "select" ? (form[f.key] === "" ? null : f.kind === "number" ? Number(form[f.key]) : form[f.key]) : form[f.key]]));
    return row ? api.patch(`/master-data/${config.path}/${row.id}`, values) : api.post(`/master-data/${config.path}`, { code: form.code, ...values });
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success(`${config.title} saved.`), onClose()), onError: handle });
  };
  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={row ? `Edit ${row.code}` : `New ${config.noun}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="reference-form" loading={save.isPending}>Save</Button>
        </>
      }
    >
      <form id="reference-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="Code" required error={field("code")} hint={row ? "Codes can't be changed." : "Letters, numbers and . _ - /"}>
          {(p) => <Input {...p} value={form.code} disabled={!!row} onChange={set("code")} autoFocus={!row} />}
        </Field>
        {config.fields.map((f) => (
          <Field key={f.key} label={f.label} required={f.required} hint={f.hint} error={field(f.key)} className={f.wide || f.kind === "textarea" ? "sm:col-span-2" : undefined}>
            {(p) =>
              f.kind === "select" ? (
                <Select {...p} value={form[f.key]} onChange={set(f.key)}>
                  {Object.entries(f.options ?? {}).map(([v, l]) => (
                    <option key={v} value={v}>{l}</option>
                  ))}
                </Select>
              ) : f.kind === "textarea" ? (
                <Textarea {...p} rows={2} value={form[f.key]} onChange={set(f.key)} />
              ) : (
                <Input {...p} inputMode={f.kind === "number" ? "numeric" : undefined} value={form[f.key]} onChange={set(f.key)} />
              )
            }
          </Field>
        ))}
      </form>
    </Dialog>
  );
}

/** Filter state shared by the four pages. */
function useFilter() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<RecordStatus | "">("");
  return { q, setQ, status, setStatus, params: { q: q.trim() || undefined, status: status || undefined } };
}

// ---------------------------------------------------------------------------

export function UnitOfMeasurePage() {
  const f = useFilter();
  const rows = useUnitsOfMeasure(f.params);
  const config: MasterConfig<UnitOfMeasure> = {
    path: "uoms",
    title: "Unit of Measure",
    noun: "unit",
    description: "Units used by products, materials, UOM conversions and orders. Only active units are offered in forms; records keep the unit they were saved with.",
    empty: "No units yet. Run the reference seed to add the standard units.",
    columns: [
      { key: "code", header: "Unit", cell: (u) => <span className="font-medium">{u.code}</span> },
      { key: "name", header: "Name", cell: (u) => u.name },
      { key: "kind", header: "Kind", cell: (u) => UOM_KIND_LABEL[u.kind] },
      { key: "dec", header: "Decimals", hideOnMobile: true, className: "tabular-nums", cell: (u) => u.decimals },
    ],
    fields: [
      { key: "name", label: "Name", required: true, hint: "e.g. Square metres" },
      { key: "kind", label: "Kind", kind: "select", options: UOM_KIND_LABEL },
      { key: "decimals", label: "Decimals", kind: "number", hint: "Decimal places for quantities in this unit (0–4)" },
    ],
    defaults: { kind: "COUNT", decimals: "0" },
  };
  return <ReferenceMasterPage config={config} rows={rows} {...f} />;
}

export function CustomerMasterPage() {
  const f = useFilter();
  const rows = useCustomers(f.params);
  const config: MasterConfig<Customer> = {
    path: "customers",
    title: "Customer Master",
    noun: "customer",
    description: "Customers who order labels. The Master Card header picks its customer code from here; a released card gives the part and its shipping labels the customer's name.",
    empty: "No customers yet.",
    columns: [
      { key: "code", header: "Customer Code", cell: (c) => <span className="font-medium">{c.code}</span> },
      { key: "name", header: "Customer Name", cell: (c) => <span className="min-w-0">{c.name}{c.shortName ? <span className="text-muted"> · {c.shortName}</span> : null}</span> },
      { key: "contact", header: "Contact", hideOnMobile: true, cell: (c) => orDash([c.contactName, c.phone, c.email].filter(Boolean).join(" · ")) },
      { key: "country", header: "Country", hideOnMobile: true, cell: (c) => orDash(c.country) },
    ],
    fields: [
      { key: "name", label: "Customer name", required: true, wide: true },
      { key: "shortName", label: "Short name", hint: "Shown where space is tight" },
      { key: "country", label: "Country" },
      { key: "area", label: "Area", hint: "Printed on the Production Order, e.g. Rawang" },
      { key: "address", label: "Address", kind: "textarea" },
      { key: "contactName", label: "Contact person" },
      { key: "phone", label: "Phone" },
      { key: "email", label: "E-mail" },
      { key: "paymentTerms", label: "Payment terms", hint: "As agreed, e.g. 30 days" },
      { key: "packingNote", label: "Packing / labelling requirements", kind: "textarea" },
      ...(SHOW_SAMPLE ? [{ key: "salesMayApproveSample", label: "Sales may confirm samples", kind: "select" as const, options: { false: "No, the customer confirms", true: "Yes, the customer lets sales decide" } }] : []),
      { key: "overDeliveryPct", label: "Over-delivery allowed (%)", kind: "number", hint: "Quality requirements below are shown on the Job Order, traveller and OQC" },
      { key: "underDeliveryPct", label: "Under-delivery allowed (%)", kind: "number" },
      { key: "aql", label: "AQL / sampling", hint: "As agreed, e.g. II / 0.65 major" },
      { key: "coaRequired", label: "Certificate of analysis", kind: "select", options: { false: "Not needed", true: "Send a CoA with every delivery" } },
      { key: "labelsPerRoll", label: "Labels per roll", kind: "number" },
      { key: "coreMm", label: "Core (mm)", kind: "number" },
      { key: "winding", label: "Winding", hint: "e.g. 1 (out, head first)" },
      { key: "maxSplicesPerRoll", label: "Splices per roll at most", kind: "number" },
      { key: "remarks", label: "Remarks", kind: "textarea" },
    ],
    defaults: { salesMayApproveSample: "false", coaRequired: "false" },
  };
  return <ReferenceMasterPage config={config} rows={rows} {...f} />;
}

export function EndUserMasterPage() {
  const f = useFilter();
  const rows = useEndUsers(f.params);
  const customers = useCustomers();
  const options: Record<string, string> = { "": "— No customer —" };
  for (const c of customers.data ?? []) options[c.id] = `${c.code} · ${c.name}${c.status !== "ACTIVE" ? " (inactive)" : ""}`;
  const config: MasterConfig<EndUser> = {
    path: "end-users",
    title: "End User Master",
    noun: "end user",
    description: "Who finally uses the labelled product (the Master Card header \"End user\"), optionally under one customer, with the requirements that follow them.",
    empty: "No end users yet.",
    columns: [
      { key: "code", header: "End User Code", cell: (e) => <span className="font-medium">{e.code}</span> },
      { key: "name", header: "End User Name", cell: (e) => e.name },
      { key: "customer", header: "Customer", cell: (e) => (e.customer ? `${e.customer.code} · ${e.customer.name}` : dash) },
      { key: "industry", header: "Industry", hideOnMobile: true, cell: (e) => orDash(e.industry) },
      { key: "req", header: "Requirements", hideOnMobile: true, cell: (e) => orDash(e.requirements) },
    ],
    fields: [
      { key: "name", label: "End user name", required: true, wide: true },
      { key: "customerId", label: "Customer", kind: "select", options, hint: "Leave empty for a general market" },
      { key: "industry", label: "Industry", hint: "e.g. Food & beverage, Pharmaceutical" },
      { key: "requirements", label: "Requirements", kind: "textarea", hint: "Regulations or label rules for this end user" },
      { key: "remarks", label: "Remarks", kind: "textarea" },
    ],
  };
  return <ReferenceMasterPage config={config} rows={rows} {...f} />;
}

export function SupplierMasterPage() {
  const f = useFilter();
  const rows = useSuppliers(f.params);
  const config: MasterConfig<Supplier> = {
    path: "suppliers",
    title: "Supplier Master",
    noun: "supplier",
    description: "Suppliers of label stock, inks, consumables and tooling. Product Master, dies and IQC receiving pick the supplier from here.",
    empty: "No suppliers yet.",
    columns: [
      { key: "code", header: "Supplier Code", cell: (s) => <span className="font-medium">{s.code}</span> },
      { key: "name", header: "Supplier Name", cell: (s) => s.name },
      { key: "supplies", header: "Supplies", hideOnMobile: true, cell: (s) => orDash(s.supplies) },
      { key: "lead", header: "Lead time", hideOnMobile: true, className: "tabular-nums", cell: (s) => (s.leadTimeDays === null ? dash : `${s.leadTimeDays} d`) },
      { key: "contact", header: "Contact", hideOnMobile: true, cell: (s) => orDash([s.contactName, s.phone, s.email].filter(Boolean).join(" · ")) },
    ],
    fields: [
      { key: "name", label: "Supplier name", required: true, wide: true },
      { key: "supplies", label: "Supplies", hint: "e.g. Label stock, film" },
      { key: "leadTimeDays", label: "Lead time (days)", kind: "number" },
      { key: "country", label: "Country" },
      { key: "contactName", label: "Contact person" },
      { key: "phone", label: "Phone" },
      { key: "email", label: "E-mail" },
      { key: "address", label: "Address", kind: "textarea" },
      { key: "remarks", label: "Remarks", kind: "textarea" },
    ],
  };
  return <ReferenceMasterPage config={config} rows={rows} {...f} />;
}

export function WarehouseMasterPage() {
  const f = useFilter();
  const rows = useWarehouses(f.params);
  const [locations, setLocations] = useState<string | null>(null);
  const config: MasterConfig<Warehouse> = {
    path: "warehouses",
    title: "Warehouse Master",
    noun: "warehouse",
    description: "Places where things are kept: dies, print tools, ink batches and rolls name one of these locations. Stock quantities are kept in the WMS, not here.",
    empty: "No warehouses yet.",
    columns: [
      { key: "code", header: "Warehouse", cell: (w) => <span className="font-medium">{w.code}</span> },
      { key: "name", header: "Name", cell: (w) => w.name },
      { key: "kind", header: "Kind", hideOnMobile: true, cell: (w) => WAREHOUSE_KIND_LABEL[w.kind] },
      { key: "locs", header: "Locations", className: "tabular-nums", cell: (w) => `${w.locations.filter((l) => l.status === "ACTIVE").length} active${w.locations.some((l) => l.status !== "ACTIVE") ? ` · ${w.locations.filter((l) => l.status !== "ACTIVE").length} inactive` : ""}` },
    ],
    fields: [
      { key: "name", label: "Name", required: true },
      { key: "kind", label: "Kind", kind: "select", options: WAREHOUSE_KIND_LABEL },
      { key: "description", label: "Description", wide: true },
    ],
    defaults: { kind: "RAW_MATERIAL" },
    rowActions: (w) => (
      <Button size="sm" variant="ghost" icon={<MapPin className="size-4" />} onClick={(e) => (e.stopPropagation(), setLocations(w.id))}>
        Locations
      </Button>
    ),
  };
  const open = rows.data?.find((w) => w.id === locations);
  return (
    <>
      <ReferenceMasterPage config={config} rows={rows} {...f} />
      {open && <LocationsDialog warehouse={open} onClose={() => setLocations(null)} />}
    </>
  );
}

function LocationsDialog({ warehouse, onClose }: { warehouse: Warehouse; onClose: () => void }) {
  const { can } = useAuth();
  const manage = can("bom.material.manage");
  const toast = useToast();
  const [form, setForm] = useState({ code: "", description: "" });
  const { field, handle, setError } = useFormError();
  const add = useReferenceMutation(() => api.post(`/master-data/warehouses/${warehouse.id}/locations`, form));
  const update = useReferenceMutation((v: { loc: StorageLocation; data: object }) => api.patch(`/master-data/locations/${v.loc.id}`, v.data));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate(undefined, { onSuccess: () => (toast.success(`Location ${form.code.toUpperCase()} added.`), setForm({ code: "", description: "" }), setError(null)), onError: handle });
  };
  const columns: Column<StorageLocation>[] = [
    { key: "code", header: "Location", cell: (l) => <span className="font-medium">{warehouse.code} / {l.code}</span> },
    { key: "desc", header: "Description", cell: (l) => orDash(l.description) },
    { key: "status", header: "Status", cell: (l) => <StatusBadge kind="record" value={l.status} /> },
    ...(manage
      ? [
          {
            key: "act",
            header: "",
            className: "text-right",
            cell: (l: StorageLocation) => (
              <Button size="sm" variant="ghost" onClick={() => update.mutate({ loc: l, data: { status: l.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } }, { onError: toast.error })}>
                {l.status === "ACTIVE" ? "Deactivate" : "Activate"}
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <Dialog open onClose={onClose} size="lg" title={`${warehouse.code} locations`} description={`${warehouse.name}. Only active locations can be picked.`} footer={<Button onClick={onClose}>Close</Button>}>
      {manage && (
        <form onSubmit={submit} className="mb-4 grid gap-3 sm:grid-cols-[10rem_1fr_auto] sm:items-end" noValidate>
          <Field label="Location code" required error={field("code")}>{(p) => <Input {...p} value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))} placeholder="A-01-01" />}</Field>
          <Field label="Description" error={field("description")}>{(p) => <Input {...p} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="Rack A, level 1" />}</Field>
          <Button type="submit" variant="primary" icon={<Plus className="size-4" />} loading={add.isPending}>Add</Button>
        </form>
      )}
      <DataTable columns={columns} rows={warehouse.locations} rowKey={(l) => l.id} empty={<p className="px-4 py-8 text-center text-sm text-muted">No locations yet.</p>} />
    </Dialog>
  );
}
