import { Link } from "react-router";
import { DataTable, PageHeader, SearchInput, type Column } from "@/components/common";
import { useUrlFilters } from "@/components/forms";
import { formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { DemoNote } from "@/modules/sales/parts";
import { useFinishedGoods, type FinishedLot } from "./api";

export function FinishedGoodsPage() {
  const { can } = useAuth();
  const { get, set, page } = useUrlFilters();
  const list = useFinishedGoods({ page, q: get("q") });
  const columns: Column<FinishedLot>[] = [
    {
      key: "code",
      header: "Part Code",
      cell: (x) => (
        <div>
          <p className="font-medium whitespace-nowrap">{x.partCode}</p>
          <p className="line-clamp-1 max-w-xs text-xs text-muted">{x.labelDescription}</p>
        </div>
      ),
    },
    { key: "customer", header: "Customer", hideOnMobile: true, cell: (x) => x.customerName ?? "—" },
    { key: "pjo", header: "Production Job Order", hideOnMobile: true, cell: (x) => <span className="whitespace-nowrap">{x.pjoNo}</span> },
    { key: "lot", header: "OQC lot", cell: (x) => (can("qc.oqc.view") ? <Link to={`/qc/oqc-check-in-out/${x.id}`} className="whitespace-nowrap text-primary hover:underline">{x.inspNo}</Link> : x.inspNo) },
    {
      key: "cartons",
      header: "Cartons",
      cell: (x) => (
        <div>
          <p className="tabular-nums">{formatQty(x.cartons)}</p>
          <p className="text-xs whitespace-nowrap text-muted">{x.cartons > 1 ? `${x.firstLabel} to ${x.lastLabel}` : x.firstLabel}</p>
        </div>
      ),
    },
    { key: "qty", header: "In stock", className: "text-right", cell: (x) => <span className="font-medium tabular-nums whitespace-nowrap">{formatQty(x.qty)} <span className="text-xs text-muted">{x.uom}</span></span> },
  ];
  return (
    <>
      <PageHeader title="Finished goods" description="Labelled cartons kept in stock, per OQC lot." crumbs={[{ label: "WMS" }, { label: "Finished goods" }]} />
      <DemoNote>This window stands in for the WMS module. Cartons come from Shipping Label, Keep in stock.</DemoNote>
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(x) => x.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(p) => set({ page: String(p) })}
        toolbar={<SearchInput value={get("q")} onChange={(q) => set({ q })} placeholder="Part Code, customer, order, lot, label" />}
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") ? "No finished goods match your search." : "Nothing in stock yet. Choose Keep in stock when making shipping labels."}</p>}
      />
    </>
  );
}
