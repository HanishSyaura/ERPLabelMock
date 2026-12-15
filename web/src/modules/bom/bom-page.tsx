import { Plus } from "lucide-react";
import { useCallback, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { DataTable, PageHeader, SearchInput, type Column, type SortState } from "@/components/common";
import { Badge, Button, Select } from "@/components/ui";
import { formatDate } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { rev, useBoms, type BomRow } from "./api";
import { ArtworkThumb } from "./artwork";
import { NewFatherCodeDialog } from "./bom-dialogs";

/**
 * Master Card menu page (Bill of Material and Master Card merged, 2026-12-04):
 * one list of labels. Each row is a Parent Code (artwork + Component Codes) with the
 * finished-good part and its Master Card. A row opens the Master Card, or the
 * Parent Code while no part owns it yet. Materials live in Master Data.
 */
export function MasterCardHomePage() {
  const [params] = useSearchParams();
  const raw = params.get("tab");
  if (raw === "materials") return <Navigate to="/master-data/part-master" replace />;
  if (raw === "products") return <Navigate to="/bom?product=with" replace />;
  return <LabelList />;
}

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

function LabelList() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page") ?? 1);
  const q = params.get("q") ?? "";
  const status = params.get("status") ?? "";
  const product = params.get("product") ?? "";
  const sortParam = params.get("sort") ?? "updatedAt:desc";
  const [sf, sd] = sortParam.split(":");
  const sort: SortState = { field: sf ?? "updatedAt", dir: sd === "asc" ? "asc" : "desc" };
  const [creating, setCreating] = useState(false);
  const boms = useBoms({ page, q, status, product, sort: sortParam });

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

  const columns: Column<BomRow>[] = [
    { key: "art", header: "Artwork", className: "w-28", cell: (b) => <ArtworkThumb file={b.artworkFile} className="h-16 w-20" /> },
    {
      key: "label",
      header: "Label",
      sortKey: "labelDescription",
      cell: (b) => (
        <div className="min-w-0">
          <p className="text-base leading-snug font-semibold">{b.product?.name ?? b.labelDescription}</p>
          {b.product?.customerName && <p className="text-sm text-muted">{b.product.customerName}</p>}
        </div>
      ),
    },
    { key: "part", header: "Part code", cell: (b) => (b.product ? <span className="font-medium whitespace-nowrap">{b.product.productCode}</span> : <span className="text-muted">None yet</span>) },
    {
      key: "father",
      header: "Parent Code",
      sortKey: "fatherCode",
      cell: (b) => (
        <Link to={`/bom/${b.id}`} onClick={(e) => e.stopPropagation()} className="whitespace-nowrap text-primary underline-offset-2 hover:underline" title="Open the artwork and Component Codes">
          {b.fatherCode}
        </Link>
      ),
    },
    { key: "sons", header: "Component Codes", className: "text-center", cell: (b) => <span className="tabular-nums">{b.sonCount}</span> },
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
            {can("bom.create") && <Button onClick={() => setCreating(true)}>New Parent Code only</Button>}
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
            <Select value={product} onChange={(e) => setParam({ product: e.target.value })} className="sm:w-44" aria-label="Product filter">
              <option value="">All labels</option>
              <option value="with">With a Master Card</option>
              <option value="without">Parent Code only</option>
            </Select>
            <Select value={status} onChange={(e) => setParam({ status: e.target.value })} className="sm:w-40" aria-label="Status filter">
              <option value="">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </Select>
          </>
        }
        empty={
          <div className="px-4 py-12 text-center">
            <p className="font-medium">{q || status || product ? "No label matches." : "No labels yet."}</p>
            <p className="mt-1 text-sm text-muted">{q || status || product ? "Try a different search or filter." : "Choose New Master Card to set up the first one, starting from its artwork."}</p>
          </div>
        }
      />
      {creating && <NewFatherCodeDialog onClose={() => setCreating(false)} />}
    </>
  );
}
