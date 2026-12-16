import type { ComponentProps } from "react";
import { Field, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { useUoms } from "@/modules/bom/api";
import { useCustomers, useEndUsers, useSuppliers, useWarehouses } from "./reference-api";

/**
 * Pickers fed by the supporting references. Customer / supplier fields keep
 * free text (old records, one-off names) and suggest from the master through a
 * <datalist>; warehouse and location are chosen from the Warehouse master,
 * which the server enforces for Location Qty.
 */

export const CUSTOMER_CODES_LIST = "customer-codes";
export const CUSTOMER_NAMES_LIST = "customer-names";
export const SUPPLIER_NAMES_LIST = "supplier-names";

/** <datalist> of active customer codes (label = name). Render once per page; inputs use list={CUSTOMER_CODES_LIST}. */
export function CustomerCodeOptions() {
  const customers = useCustomers({ status: "ACTIVE" });
  return (
    <datalist id={CUSTOMER_CODES_LIST}>
      {customers.data?.map((c) => (
        <option key={c.id} value={c.code}>{c.name}</option>
      ))}
    </datalist>
  );
}

/** <datalist> of active customer names (label = code). Inputs use list={CUSTOMER_NAMES_LIST}. */
export function CustomerNameOptions() {
  const customers = useCustomers({ status: "ACTIVE" });
  return (
    <datalist id={CUSTOMER_NAMES_LIST}>
      {customers.data?.map((c) => (
        <option key={c.id} value={c.name}>{c.code}</option>
      ))}
    </datalist>
  );
}

const same = (a: string, b: string | null | undefined) => !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Hint for a free-text field that suggests from a master: tells the user when
 * the typed text is not in that master (it is still accepted – old records and
 * one-off names). Returns the normal hint otherwise.
 */
export function useMasterHint(kind: "customerCode" | "customerName" | "supplierName" | "endUserName", value: string | null | undefined, hint?: string) {
  const customers = useCustomers({ status: "ACTIVE" });
  const suppliers = useSuppliers({ status: "ACTIVE" });
  const endUsers = useEndUsers({ status: "ACTIVE" });
  const v = (value ?? "").trim();
  if (!v) return hint;
  const [list, found, master] =
    kind === "supplierName"
      ? [suppliers, suppliers.data?.some((s) => same(v, s.name) || same(v, s.code)), "Supplier Master"]
      : kind === "endUserName"
        ? [endUsers, endUsers.data?.some((e) => same(v, e.name) || same(v, e.code)), "End User Master"]
        : [customers, customers.data?.some((c) => (kind === "customerCode" ? same(v, c.code) : same(v, c.name) || same(v, c.code))), "Customer Master"];
  if (!list.isSuccess || found) return hint;
  return `Not in the ${master} – check the spelling, or add it in Master Data › ${master}.`;
}

/** <datalist> of active end user names (label = customer). Inputs use list="end-users". */
export function EndUserOptions() {
  const endUsers = useEndUsers({ status: "ACTIVE" });
  return (
    <datalist id="end-users">
      {endUsers.data?.map((e) => (
        <option key={e.id} value={e.name}>{e.customer ? `${e.code} · ${e.customer.code}` : e.code}</option>
      ))}
    </datalist>
  );
}

/** <datalist> of active supplier names (label = code). Inputs use list={SUPPLIER_NAMES_LIST}. */
export function SupplierNameOptions() {
  const suppliers = useSuppliers({ status: "ACTIVE" });
  return (
    <datalist id={SUPPLIER_NAMES_LIST}>
      {suppliers.data?.map((s) => (
        <option key={s.id} value={s.name}>{s.code}</option>
      ))}
    </datalist>
  );
}

interface StorageValue {
  warehouseCode: string;
  locationCode: string;
}

/**
 * Warehouse + location selects (active entries; the current value stays
 * selectable when it has since been deactivated). `large` = handheld size.
 */
export function StorageFields({
  value,
  onChange,
  errors = {},
  large,
}: {
  value: StorageValue;
  onChange: (v: StorageValue) => void;
  errors?: { warehouseCode?: string; locationCode?: string };
  large?: boolean;
}) {
  const warehouses = useWarehouses();
  const list = (warehouses.data ?? []).filter((w) => w.status === "ACTIVE" || w.code === value.warehouseCode);
  const wh = list.find((w) => w.code === value.warehouseCode);
  const locations = (wh?.locations ?? []).filter((l) => l.status === "ACTIVE" || l.code === value.locationCode);
  const cls = large ? "h-14 rounded-xl text-lg" : undefined;
  const none = warehouses.isSuccess && !list.length;
  return (
    <>
      <Field label="Warehouse" required error={errors.warehouseCode ?? (none ? "No warehouses yet – add them in Master Data › Warehouse Master" : undefined)}>
        {(p) => (
          <Select {...p} className={cls} value={value.warehouseCode} onChange={(e) => onChange({ warehouseCode: e.target.value, locationCode: "" })}>
            <option value="">{warehouses.isPending ? "Loading…" : "Choose a warehouse"}</option>
            {list.map((w) => (
              <option key={w.id} value={w.code}>
                {w.code} · {w.name}
                {w.status !== "ACTIVE" ? " (inactive)" : ""}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Location" required error={errors.locationCode ?? (wh && !locations.length ? `${wh.code} has no locations yet` : undefined)}>
        {(p) => (
          <Select {...p} className={cn(cls)} value={value.locationCode} disabled={!wh} onChange={(e) => onChange({ ...value, locationCode: e.target.value })}>
            <option value="">{wh ? "Choose a location" : "Choose the warehouse first"}</option>
            {locations.map((l) => (
              <option key={l.id} value={l.code}>
                {l.code}
                {l.description ? ` · ${l.description}` : ""}
                {l.status !== "ACTIVE" ? " (inactive)" : ""}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </>
  );
}

/**
 * One select for the place a die, print tool, ink batch or roll is kept:
 * "WAREHOUSE/LOCATION" from the Warehouse Master (the server checks it). A value
 * typed before the master stays selectable until it is changed.
 */
export function LocationSelect({ value, onChange, emptyLabel = "No location", ...props }: Omit<ComponentProps<typeof Select>, "value" | "onChange"> & { value: string; onChange: (v: string) => void; emptyLabel?: string }) {
  const warehouses = useWarehouses();
  const list = (warehouses.data ?? []).filter((w) => w.status === "ACTIVE" && w.locations.some((l) => l.status === "ACTIVE"));
  const known = list.some((w) => w.locations.some((l) => `${w.code}/${l.code}` === value));
  return (
    <Select {...props} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{warehouses.isPending ? "Loading…" : list.length ? emptyLabel : "No locations yet – add them in Warehouse Master"}</option>
      {value && !known && <option value={value}>{value} (not in Warehouse Master)</option>}
      {list.map((w) => (
        <optgroup key={w.id} label={`${w.code} · ${w.name}`}>
          {w.locations
            .filter((l) => l.status === "ACTIVE")
            .map((l) => (
              <option key={l.id} value={`${w.code}/${l.code}`}>
                {w.code}/{l.code}
                {l.description ? ` · ${l.description}` : ""}
              </option>
            ))}
        </optgroup>
      ))}
    </Select>
  );
}

/** Unit select from the Unit of Measure master; a unit saved before (now inactive) stays selectable. */
export function UomSelect({ value, onChange, placeholder = "Choose…", ...props }: Omit<ComponentProps<typeof Select>, "value" | "onChange"> & { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const uoms = useUoms();
  const known = uoms.data?.some((u) => u.code === value);
  return (
    <Select {...props} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{uoms.isPending ? "Loading…" : placeholder}</option>
      {value && uoms.isSuccess && !known && <option value={value}>{value} (not active)</option>}
      {uoms.data?.map((u) => (
        <option key={u.code} value={u.code}>
          {u.code} · {u.label}
        </option>
      ))}
    </Select>
  );
}

/** Warning under a field that suggests from a master, when the typed text is not in it (render inside the Field). */
export function NotInMaster({ kind, value }: { kind: Parameters<typeof useMasterHint>[0]; value: string | null | undefined }) {
  const warning = useMasterHint(kind, value);
  return warning ? <p className="text-xs text-warning">{warning}</p> : null;
}
