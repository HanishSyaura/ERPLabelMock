import { Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { DataTable, PageHeader, SearchInput, type Column, type SortState } from "@/components/common";
import { Filter } from "@/components/table-tools";
import { Badge, Button, Input, Select } from "@/components/ui";
import { CustomerSelect } from "@/modules/master-data/reference-pickers";
import { formatDate } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { LABEL_FILTERS, rev, useBoms, useUoms, type BomRow, type LabelFilter } from "./api";
import { ArtworkThumb } from "./artwork";
import { PartCodeDialog } from "./bom-dialogs";

/**
 * Master Card menu page (Bill of Material and Master Card merged, 2026-12-04):
 * one list of labels. Each row is a Part Code (artwork + Component Codes) with the
 * finished-good part and its Master Card. A row opens the Master Card, or the
 * Part Code while no part owns it yet. Materials live in Master Data.
 */
export function MasterCardHomePage() {
  const [params] = useSearchParams();
  const raw = params.get("tab");
  if (raw === "materials") return <Navigate to="/master-data/product-master" replace />;
  if (raw === "products") return <Navigate to="/bom?product=with" replace />;
  return <LabelList />;
}

const none = <span className="text-muted">—</span>;
/** Materials shown per label; the rest are in the tooltip and on the label itself. */
const SHOWN = 3;

/** One plain answer per label: can production run it? */
function LabelStatus({ b }: { b: BomRow }) {
  const p = b.product;
  if (b.status === "INACTIVE" || p?.status === "INACTIVE") return <Badge>Inactive</Badge>;
  if (!p) return <Badge tone="warning">No Master Card yet</Badge>;
  return (
    <div className="flex flex-wrap gap-1.5 max-sm:justify-end">
      {p.currentCardRevNo ? <Badge tone="success">Ready for production</Badge> : <Badge tone="warning">Not released yet</Badge>}
      {p.currentCardRevNo > 0 && p.draftRevNo && <Badge tone="primary">{rev(p.draftRevNo)} in draft</Badge>}
    </div>
  );
}

/** Typed filter: searches shortly after the last key. */
function FilterText({ label, value, onChange, whole }: { label: string; value: string; onChange: (v: string) => void; whole: boolean }) {
  const [text, setText] = useState(value);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    const t = setTimeout(() => text.trim() !== value && change.current(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text, value]);
  // Only digits for a number: the server refuses anything else.
  return <Input value={text} inputMode={whole ? "numeric" : undefined} onChange={(e) => setText(whole ? e.target.value.replace(/\D|^0+/g, "") : e.target.value)} aria-label={label} />;
}

function LabelList() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page") ?? 1);
  const q = params.get("q") ?? "";
  const filter = Object.fromEntries(LABEL_FILTERS.map((k) => [k, params.get(k) ?? ""])) as Record<LabelFilter, string>;
  const filtered = Object.values(filter).some(Boolean);
  const sortParam = params.get("sort") ?? "updatedAt:desc";
  const [sf, sd] = sortParam.split(":");
  const sort: SortState = { field: sf ?? "updatedAt", dir: sd === "asc" ? "asc" : "desc" };
  const [creating, setCreating] = useState(false);
  const uoms = useUoms();
  const boms = useBoms({ page, q, ...filter, sort: sortParam });

  const setParam = useCallback(
    (patch: Record<string, string>) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
        if (!("page" in patch)) next.delete("page");
        return next;
      }),
    [setParams],
  );

  const text = (k: LabelFilter, label: string, whole = false) => (
    <Filter key={k} label={label} active={!!filter[k]}>
      <FilterText label={label} whole={whole} value={filter[k]} onChange={(v) => setParam({ [k]: v })} />
    </Filter>
  );

  const columns: Column<BomRow>[] = [
    {
      key: "art",
      header: "Artwork",
      className: "w-28",
      cell: (b) => (
        <div className="space-y-1">
          <ArtworkThumb file={b.artworkFile} className="h-16 w-20" />
          <Link to={b.product ? `/bom/master-card/${b.product.id}?mc=artwork` : `/bom/${b.id}`} onClick={(e) => e.stopPropagation()} className="block w-20 text-center text-xs whitespace-nowrap text-primary underline-offset-2 hover:underline" title="Open the artwork">
            {rev(b.artworkRevision)}
          </Link>
        </div>
      ),
    },
    { key: "part", header: "Part Code", sortKey: "fatherCode", cell: (b) => <span className="font-medium whitespace-nowrap">{b.fatherCode}</span> },
    { key: "label", header: "Label Description", sortKey: "labelDescription", cell: (b) => <span className="line-clamp-3 min-w-40 font-semibold">{b.product?.name ?? b.labelDescription}</span> },
    { key: "customer", header: "Customer", cell: (b) => b.customerName ?? none },
    { key: "endUser", header: "End User", cell: (b) => b.product?.endUser ?? none },
    { key: "uom", header: "UOM", cell: (b) => b.product?.uom ?? none },
    {
      key: "materials",
      header: "Material Used",
      cell: (b) =>
        b.materials.length ? (
          <ul className="space-y-0.5 text-sm" title={b.materials.map((m) => `${m.sonCode}  ${m.code} ${m.description}`).join("\n")}>
            {b.materials.slice(0, SHOWN).map((m) => (
              <li key={m.sonCode} className="whitespace-nowrap">
                {m.code} <span className="text-xs text-muted">({m.sonCode})</span>
              </li>
            ))}
            {b.materials.length > SHOWN && <li className="text-xs text-muted">+{b.materials.length - SHOWN} more</li>}
          </ul>
        ) : (
          none
        ),
    },
    { key: "state", header: "Status", cell: (b) => <LabelStatus b={b} /> },
    { key: "updated", header: "Updated", sortKey: "updatedAt", hideOnMobile: true, cell: (b) => <span className="whitespace-nowrap text-muted">{formatDate(b.updatedAt)}</span> },
  ];

  return (
    <>
      <PageHeader
        title="Master Card"
        description="Find a label and open it to see its artwork, materials and how it is made."
        actions={
          <>
            {(can("bom.create") || can("bom.artwork.upload")) && <Button onClick={() => setCreating(true)}>{can("bom.create") ? "New Part Code" : "Update artwork"}</Button>}
            {can("bom.product.manage") && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate("/bom/new-product")}>
                New Master Card
              </Button>
            )}
          </>
        }
      />
      <DataTable
        columns={columns}
        rows={boms.data?.data}
        rowKey={(b) => b.id}
        loading={boms.isPending}
        error={boms.error}
        onRetry={() => void boms.refetch()}
        sort={sort}
        onSort={(s) => setParam({ sort: `${s.field}:${s.dir}` })}
        page={page}
        pageCount={boms.data?.meta.pageCount}
        total={boms.data?.meta.total}
        onPage={(p) => setParam({ page: String(p) })}
        onRowClick={(b) => navigate(b.product ? `/bom/master-card/${b.product.id}` : `/bom/${b.id}`)}
        toolbar={
          <>
            <SearchInput value={q} onChange={(v) => setParam({ q: v })} placeholder="Label, customer or code" />
            {text("artworkRev", "Artwork Rev", true)}
            {text("partCode", "Part Code")}
            {text("label", "Label Description")}
            <Filter label="Customer" active={!!filter.customer}>
              <CustomerSelect value={filter.customer} onChange={(customer) => setParam({ customer })} placeholder="All customers" aria-label="Customer" />
            </Filter>
            {text("endUser", "End User")}
            <Filter label="UOM" active={!!filter.uom}>
              <Select value={filter.uom} onChange={(e) => setParam({ uom: e.target.value })} aria-label="UOM">
                <option value="">All</option>
                {uoms.data?.map((u) => (
                  <option key={u.code} value={u.code}>
                    {u.code} – {u.label}
                  </option>
                ))}
              </Select>
            </Filter>
            {text("material", "Material / Component Code")}
            <Filter label="Master Card" active={!!filter.product}>
              <Select value={filter.product} onChange={(e) => setParam({ product: e.target.value })} aria-label="Master Card">
                <option value="">All</option>
                <option value="ready">Ready for production</option>
                <option value="unreleased">Not released yet</option>
                <option value="draft">Has a draft</option>
                <option value="with">Has a Master Card</option>
                <option value="without">No Master Card yet</option>
              </Select>
            </Filter>
            <Filter label="Status" active={!!filter.status}>
              <Select value={filter.status} onChange={(e) => setParam({ status: e.target.value })} aria-label="Status">
                <option value="">All</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </Select>
            </Filter>
            {(["updatedFrom", "updatedTo"] as const).map((k) => (
              <Filter key={k} label={k === "updatedFrom" ? "Updated from" : "Updated to"} active={!!filter[k]}>
                <Input type="date" value={filter[k]} onChange={(e) => setParam({ [k]: e.target.value })} aria-label={k === "updatedFrom" ? "Updated from" : "Updated to"} />
              </Filter>
            ))}
            {filtered && (
              <Filter label={"\u00a0"} active={false}>
                <Button variant="ghost" onClick={() => setParam(Object.fromEntries(LABEL_FILTERS.map((k) => [k, ""])))}>
                  Clear filters
                </Button>
              </Filter>
            )}
          </>
        }
        empty={
          <div className="px-4 py-12 text-center">
            <p className="font-medium">{q || filtered ? "No label matches." : "No labels yet."}</p>
            <p className="mt-1 text-sm text-muted">{q || filtered ? "Try a different search or filter." : "Create the Part Code first, then its Master Card."}</p>
          </div>
        }
      />
      {creating && <PartCodeDialog onClose={() => setCreating(false)} />}
    </>
  );
}
