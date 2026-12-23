import type { ComponentProps, ReactNode } from "react";
import { SearchSelect } from "@/components/search-select";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { CustomerCodeOptions, CustomerSelect, NotInMaster } from "@/modules/master-data/reference-pickers";
import { useEndUsers, useSuppliers } from "@/modules/master-data/reference-api";
import { SPEC_GROUPS, type SpecField } from "./product-api";
import { WindingPicker } from "./winding";

/**
 * The entries of the Master Card, laid out as on the customer's card: two
 * halves side by side, each two columns wide. Shared by the draft form, the
 * page and New Master Card.
 */
export const CARD_GRID = "grid gap-3 sm:grid-cols-2 lg:grid-cols-4";
/** Three entries on one line. */
export const THIRDS = "grid gap-3 sm:grid-cols-3";
export const spanClass = (span: SpecField["span"]) => (span === 4 ? "sm:col-span-2 lg:col-span-4" : span === 1 ? undefined : "sm:col-span-2");
export const cardFields = (title: string) => SPEC_GROUPS.find((g) => g.title === title)!.fields;

type PickProps = Omit<ComponentProps<typeof SearchSelect>, "options" | "loading">;
/** Search box of a master; a value typed before that is not in it stays until it is changed. */
function MasterSelect({ options = [], master, ...props }: PickProps & { options: { value: string; label: string }[] | undefined; loading: boolean; master: string }) {
  const { value, loading } = props;
  const all = value && !loading && !options.some((o) => o.value === value) ? [{ value, label: `${value} (not in ${master})` }, ...options] : options;
  return <SearchSelect {...props} options={all} emptyText={options.length ? "No match." : `None yet, add them in ${master}`} />;
}
function EndUserSelect(props: PickProps) {
  const list = useEndUsers({ status: "ACTIVE" });
  return <MasterSelect {...props} loading={list.isPending} master="End User Master" options={list.data?.map((e) => ({ value: e.name, label: `${e.code} · ${e.name}` }))} />;
}
function SupplierCodeSelect(props: PickProps) {
  const list = useSuppliers({ status: "ACTIVE" });
  return <MasterSelect {...props} loading={list.isPending} master="Supplier Master" options={list.data?.map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` }))} />;
}

/** One entry of the card. `newLabel`: the customer is chosen from the master, because the Art No starts with its code. */
export function CardField({ f, value, onChange, error, disabled, newLabel, placeholder }: { f: SpecField; value: string; onChange: (v: string) => void; error?: string; disabled?: boolean; newLabel?: boolean; placeholder?: string }) {
  return (
    <Field label={f.unit && f.unit !== "UPS" ? `${f.label} (${f.unit})` : f.label} required={f.required} error={error} className={spanClass(f.span)}>
      {(p) => {
        const props = { ...p, value, disabled };
        if (f.kind === "winding") return <WindingPicker value={value} onChange={onChange} disabled={disabled} />;
        if (f.kind === "choice")
          return (
            <Select {...props} onChange={(e) => onChange(e.target.value)}>
              <option value="">Not set</option>
              {/* A value typed before the list existed stays until it is changed. */}
              {[...(value && !f.options!.includes(value) ? [value] : []), ...f.options!].map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
          );
        if (f.kind === "end-user") return <EndUserSelect {...props} onChange={onChange} />;
        if (f.kind === "supplier") return <SupplierCodeSelect {...props} onChange={onChange} />;
        if (f.kind === "customer" && newLabel) return <CustomerSelect {...props} onChange={onChange} />;
        if (f.kind === "long") return <Textarea {...props} rows={f.rows ?? 2} onChange={(e) => onChange(e.target.value)} />;
        if (f.kind === "int" || f.kind === "number") {
          const whole = f.kind === "int";
          return <Input {...props} type="number" min={0} step={whole ? 1 : "any"} inputMode={whole ? "numeric" : "decimal"} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
        }
        return (
          <>
            <Input {...props} placeholder={placeholder} list={f.kind === "customer" ? "customer-codes" : undefined} onChange={(e) => onChange(e.target.value)} />
            {f.kind === "customer" && <CustomerCodeOptions />}
            {f.kind === "customer" && <NotInMaster kind="customerCode" value={value} />}
          </>
        );
      }}
    </Field>
  );
}

/** Read-only pairs in the same places as the form; `null` leaves a place empty. */
export function CardFacts({ items }: { items: ({ label: string; value: ReactNode; span?: SpecField["span"] } | null)[] }) {
  return (
    <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((x, i) =>
        x ? (
          <div key={x.label} className={cn("min-w-0", spanClass(x.span))}>
            <dt className="text-xs text-muted">{x.label}</dt>
            <dd className="font-semibold break-words whitespace-pre-line">{x.value}</dd>
          </div>
        ) : (
          <div key={i} aria-hidden className="hidden lg:col-span-2 lg:block" />
        ),
      )}
    </dl>
  );
}
