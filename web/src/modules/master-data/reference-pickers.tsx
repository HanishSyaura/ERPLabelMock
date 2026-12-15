import { Field, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { useCustomers, useEndUsers, useSuppliers, useWarehouses } from "./reference-api";

/**
 * Pickers fed by the supporting references. Customer / supplier fields keep
 * free text (old records, one-off names) and suggest from the master through a
 * <datalist>; warehouse and location are chosen from the Warehouse master,
 * which the server enforces for Location Qty.
 */

export const CUSTOMER_CODES_LIST = "customer-codes";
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
