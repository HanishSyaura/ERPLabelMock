import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Field, Input, Select } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { CustomerSelect } from "@/modules/master-data/reference-pickers";
import type { BomRow } from "./api";
import { ArtworkThumb } from "./artwork";

const NO_FILTER = { customer: "", partCode: "", label: "", product: "" };

/** Filter and pick one existing Part Code. `free`: only those without a Master Card. */
export function PartCodeChooser({ value, onChange, error, free }: { value?: string; onChange: (b: BomRow) => void; error?: string; free?: boolean }) {
  const [filter, setFilter] = useState(NO_FILTER);
  const [sent, setSent] = useState(NO_FILTER);
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setSent(filter);
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [filter]);
  const set = (patch: Partial<typeof NO_FILTER>) => setFilter((f) => ({ ...f, ...patch }));
  const filtered = Object.values(filter).some(Boolean);
  const list = useQuery({
    queryKey: ["boms", "choose", !!free, sent, page],
    queryFn: () => api.list<BomRow>(`/boms${qs({ ...sent, status: "ACTIVE", product: free ? "without" : sent.product, page, pageSize: 10 })}`),
    placeholderData: keepPreviousData,
  });
  const meta = list.data?.meta;
  return (
    <div>
      <div className={`grid gap-3 ${free ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        <Field label="Customer">{(p) => <CustomerSelect {...p} value={filter.customer} onChange={(customer) => set({ customer })} placeholder="All customers" />}</Field>
        <Field label="Part Code">{(p) => <Input {...p} type="search" value={filter.partCode} onChange={(e) => set({ partCode: e.target.value })} />}</Field>
        <Field label="Label description">{(p) => <Input {...p} type="search" value={filter.label} onChange={(e) => set({ label: e.target.value })} />}</Field>
        {!free && (
          <Field label="Master Card">
            {(p) => (
              <Select {...p} value={filter.product} onChange={(e) => set({ product: e.target.value })}>
                <option value="">All</option>
                <option value="with">Has a Master Card</option>
                <option value="without">No Master Card yet</option>
              </Select>
            )}
          </Field>
        )}
      </div>
      <div className="mt-3 flex min-h-8 items-center justify-between gap-2 text-sm text-muted">
        <span>{meta ? `${meta.total} Part Code${meta.total === 1 ? "" : "s"}` : ""}</span>
        {filtered && (
          <Button size="sm" variant="ghost" onClick={() => setFilter(NO_FILTER)}>
            Clear filters
          </Button>
        )}
      </div>
      {error && <p className="mb-2 text-sm text-danger">{error}</p>}
      {list.error && <p className="mb-2 text-sm text-danger">{list.error.message}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {list.data?.data.map((b) => (
          <button key={b.id} type="button" aria-pressed={value === b.id} onClick={() => onChange(b)} className={`flex min-w-0 items-center gap-3 rounded-lg border p-3 text-left text-sm transition ${value === b.id ? "border-primary bg-primary-soft" : "border-line hover:border-primary/50"}`}>
            <ArtworkThumb file={b.artworkFile} className="size-14" />
            <span className="min-w-0">
              <span className="block font-medium">{b.fatherCode}</span>
              <span className="line-clamp-2 text-xs text-muted">{b.labelDescription}</span>
              <span className="text-xs text-muted">{b.product ? "Has a Master Card" : "No Master Card yet"}</span>
            </span>
          </button>
        ))}
      </div>
      {list.data && !list.data.data.length && <p className="text-sm text-muted">{filtered ? "No Part Code matches." : free ? "Every Part Code has a Master Card already. Create a new Part Code first." : "No Part Codes yet."}</p>}
      {meta && meta.pageCount > 1 && (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span className="tabular-nums text-muted">
            {page} / {meta.pageCount}
          </span>
          <Button size="sm" disabled={page >= meta.pageCount} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
