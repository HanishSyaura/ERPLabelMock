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

/**
 * The entries in their places, the same in New Master Card and the draft form (user request
 * 2026-12-23). Material, Detail and Special Instruction are not entered any more.
 */
type Entry = (f: SpecField) => ReactNode;
const place = (entry: Entry, title: string, keys: SpecField["key"][], as: Partial<SpecField> = {}) => keys.map((key) => entry({ ...cardFields(title).find((f) => f.key === key)!, span: 1, ...as }));
const HALVES = "grid gap-3 sm:grid-cols-2";
export const HeaderEntries = ({ entry }: { entry: Entry }) => (
  <div className="space-y-3">
    <div className={HALVES}>{place(entry, "Header", ["labelHeightMm", "labelWidthMm"])}</div>
    <div className={THIRDS}>{place(entry, "Header", ["customerCode", "customerPartCode", "endUser"])}</div>
  </div>
);
export const SpecificationEntries = ({ entry }: { entry: Entry }) => (
  <div className="space-y-3">
    <div className={HALVES}>
      {place(entry, "Product Specification", ["packingInstruction"], { kind: "text" })}
      {place(entry, "Product Specification", ["afrfForm"])}
      {place(entry, "Product Specification", ["afrfColor"], { kind: "text" })}
      {place(entry, "Product Specification", ["supplierCode"])}
    </div>
    {place(entry, "Product Specification", ["afrfRemark", "winding"])}
  </div>
);
export const DieCutEntries = ({ entry }: { entry: Entry }) => (
  <div className="space-y-3">
    <div className={HALVES}>{place(entry, "Die Cut Spec", ["dieRef", "sampleCount"])}</div>
    <div className={THIRDS}>{place(entry, "Die Cut Spec", ["feedLengthMm", "feedUps", "actualUps"])}</div>
  </div>
);
/** Color as the number of colours of the Part Code: shown, changed there. */
export const ColourQuantity = ({ count, span }: { count: number; span?: SpecField["span"] }) => (
  <Field label="Color (quantity)" className={spanClass(span)}>
    {(p) => <Input {...p} value={count} disabled />}
  </Field>
);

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

export const Th = ({ children, right }: { children: ReactNode; right?: boolean }) => <th className={cn("px-2 py-2", right && "text-right")}>{children}</th>;
export const Num = ({ v }: { v: number | string | null | undefined }) => <td className="px-2 py-2 text-right tabular-nums">{v ?? "—"}</td>;

/** Nothing entered: quiet, so what is there stands out. */
export const NotEntered = () => <span className="font-normal text-muted">Not entered</span>;

/** Read-only rows, label left and value right: the look of every block of the Master Card page. */
export function FactRows({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="-my-2.5 divide-y divide-line text-sm">
      {items.map((x) => (
        <div key={x.label} className="grid gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
          <dt className="text-muted">{x.label}</dt>
          <dd className="min-w-0 font-medium break-words whitespace-pre-line">{x.value === undefined || x.value === null || x.value === "" ? <NotEntered /> : x.value}</dd>
        </div>
      ))}
    </dl>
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
