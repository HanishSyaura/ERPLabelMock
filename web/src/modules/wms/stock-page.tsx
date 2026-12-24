import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { DataTable, PageHeader, SearchInput, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { SearchSelect } from "@/components/search-select";
import { statusLabel, StatusBadge } from "@/components/status";
import { Button, Field, Input, Select } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { UomSelect } from "@/modules/master-data/reference-pickers";
import { DemoNote } from "@/modules/sales/parts";
import { useStock, WMS_REFRESH, type LotStatus, type StockLot } from "./api";

export function StockPage() {
  const { can } = useAuth();
  const { get, set, page } = useUrlFilters();
  const list = useStock({ page, q: get("q"), status: get("status") });
  const [adding, setAdding] = useState(false);
  const columns: Column<StockLot>[] = [
    {
      key: "material",
      header: "Material",
      cell: (x) => (
        <div>
          <p className="font-medium whitespace-nowrap">{x.materialCode}</p>
          <p className="line-clamp-1 max-w-xs text-xs text-muted">{x.materialDescription}</p>
        </div>
      ),
    },
    { key: "lot", header: "Lot", cell: (x) => x.lotRef },
    { key: "onHand", header: "On hand", className: "text-right", cell: (x) => <span className="whitespace-nowrap tabular-nums">{formatQty(x.onHand)} <span className="text-xs text-muted">{x.uom}</span></span> },
    {
      key: "booked",
      header: "Booked",
      hideOnMobile: true,
      className: "text-right",
      cell: (x) => (
        <div className="tabular-nums">
          {formatQty(x.booked)}
          {x.bookedFor.length > 0 && <p className="text-xs text-muted">{x.bookedFor.join(", ")}</p>}
        </div>
      ),
    },
    { key: "free", header: "Free", className: "text-right", cell: (x) => <span className="font-medium tabular-nums">{formatQty(x.free)}</span> },
    { key: "from", header: "From", hideOnMobile: true, cell: (x) => x.prNo ?? "Added by hand" },
    { key: "received", header: "Received", hideOnMobile: true, cell: (x) => <span className="whitespace-nowrap">{formatDateTime(x.receivedAt)}</span> },
    { key: "status", header: "Status", cell: (x) => <StatusBadge kind="stockLot" value={x.status} /> },
  ];
  return (
    <>
      <PageHeader title="Stock" description="Material per lot. A lot that needs IQC can be booked only after it passes." crumbs={[{ label: "WMS" }, { label: "Stock" }]} />
      <DemoNote>This window stands in for the WMS module. Add stock here to prepare a demo.</DemoNote>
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
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(q) => set({ q })} placeholder="Material or lot" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              {(["AVAILABLE", "QC_HOLD", "REJECTED"] as const).map((s) => <option key={s} value={s}>{statusLabel("stockLot", s)}</option>)}
            </Select>
            <div className="flex-1" />
            {can("wms.stock.manage") && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add stock</Button>}
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") || get("status") ? "No lots match your filters." : "No stock yet."}</p>}
      />
      {adding && <AddStockDialog onClose={() => setAdding(false)} />}
    </>
  );
}

interface FoundMaterial {
  id: string;
  code: string;
  description: string;
  uom: string;
}

function AddStockDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [f, setF] = useState({ materialId: "", lotRef: "", qty: "", uom: "" });
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim().slice(0, 60)), 200);
    return () => clearTimeout(t);
  }, [text]);
  const found = useQuery({ queryKey: ["materials", "lookup", term], queryFn: () => api.get<FoundMaterial[]>(`/materials/lookup${qs({ q: term })}`), staleTime: 30_000 });
  const [picked, setPicked] = useState<FoundMaterial | null>(null);
  const options = [...(picked && !found.data?.some((m) => m.id === picked.id) ? [picked] : []), ...(found.data ?? [])];
  return (
    <FormDialog
      title="Add stock"
      description="Free stock is booked at once for the requests that wait for it."
      confirmLabel="Add stock"
      onSave={() => api.post<{ status: LotStatus; inspNo: string | null }>("/wms/stock", f)}
      done={(r) => (r.status === "QC_HOLD" ? `Lot added. It waits for IQC${r.inspNo ? ` (${r.inspNo})` : ""}.` : "Lot added.")}
      refresh={WMS_REFRESH}
      onClose={onClose}
    >
      {(field) => (
        <>
          <Field label="Material" required className="sm:col-span-2" error={field("materialId")}>
            {(p) => (
              <SearchSelect
                {...p}
                value={f.materialId}
                onChange={(id) => {
                  const m = options.find((x) => x.id === id) ?? null;
                  setPicked(m);
                  setF((s) => ({ ...s, materialId: id, uom: m?.uom ?? s.uom }));
                }}
                onSearch={setText}
                loading={found.isPending || text.trim().slice(0, 60) !== term}
                options={options.map((m) => ({ value: m.id, label: m.code, hint: m.description }))}
              />
            )}
          </Field>
          <Field label="Lot / roll no." required error={field("lotRef")}>{(p) => <Input {...p} value={f.lotRef} onChange={(e) => setF((s) => ({ ...s, lotRef: e.target.value }))} />}</Field>
          <Field label="Quantity" required error={field("qty")}>{(p) => <Input {...p} inputMode="decimal" value={f.qty} onChange={(e) => setF((s) => ({ ...s, qty: e.target.value }))} />}</Field>
          <Field label="Unit" required error={field("uom")} hint="Only stock in the unit of the MRS line can be booked for it.">{(p) => <UomSelect {...p} value={f.uom} onChange={(uom) => setF((s) => ({ ...s, uom }))} />}</Field>
        </>
      )}
    </FormDialog>
  );
}
