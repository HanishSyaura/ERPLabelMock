import { ClipboardCheck, ShoppingCart } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { statusLabel, StatusBadge } from "@/components/status";
import { Button, Card, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { DemoNote, Info, TransferLogCard } from "@/modules/sales/parts";
import { useRequest, useRequests, WMS_REFRESH, type RequestRow, type WmsStatus } from "./api";
import { WmsMaterialCard } from "./parts";

const LIST = "/wms/material-request";

export function MaterialRequestListPage() {
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const list = useRequests({ page, q: get("q"), status: get("status") });
  const columns: Column<RequestRow>[] = [
    {
      key: "no",
      header: "Request",
      cell: (x) => (
        <div>
          <p className="font-medium whitespace-nowrap">{x.mrsNo}</p>
          <p className="text-xs text-muted">{formatDateTime(x.createdAt)}</p>
        </div>
      ),
    },
    {
      key: "pjo",
      header: "Production Job Order",
      cell: (x) => (
        <div>
          <p className="whitespace-nowrap">{x.pjoNo}</p>
          <p className="text-xs text-muted">{x.partCode}</p>
        </div>
      ),
    },
    { key: "status", header: "Status", cell: (x) => <StatusBadge kind="wms" value={x.wmsStatus} /> },
    { key: "materials", header: "Materials", hideOnMobile: true, cell: (x) => <span className="line-clamp-2 max-w-xs">{x.materials.join(", ")}</span> },
    { key: "required", header: "Order required", hideOnMobile: true, cell: (x) => <span className="whitespace-nowrap">{formatDate(x.requiredDate)}</span> },
    { key: "priority", header: "Priority", hideOnMobile: true, cell: (x) => <StatusBadge kind="priority" value={x.priority} /> },
    { key: "pr", header: "Purchase requests", hideOnMobile: true, cell: (x) => x.prNos.join(", ") || "—" },
  ];
  return (
    <>
      <PageHeader title="Material request" description="What the MES asks for when a Production Job Order is released. Check the stock, book it, and raise a purchase request for what is short." crumbs={[{ label: "WMS" }, { label: "Material request" }]} />
      <DemoNote>This window stands in for the WMS module. The records and their status are real.</DemoNote>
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
        onRowClick={(x) => navigate(`${LIST}/${x.id}`)}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(q) => set({ q })} placeholder="MRS, PJO, Part Code, material" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-48" aria-label="Status">
              <option value="">All statuses</option>
              {(["REQUESTED", "SHORT", "WAITING", "READY", "RELEASED"] as const).map((s) => <option key={s} value={s}>{statusLabel("wms", s)}</option>)}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") || get("status") ? "No requests match your filters." : "No material requested yet. A request comes in when the planner releases a Production Job Order."}</p>}
      />
    </>
  );
}

const NOTE: Record<WmsStatus, string> = {
  REQUESTED: "The MES asked for this material. Check the stock to book what is there.",
  SHORT: "Not enough stock. Raise a purchase request for the rest.",
  WAITING: "The rest is on its way or waits for IQC. It is booked as soon as it can be used.",
  READY: "Everything still to issue is booked. The MES sees this status.",
  RELEASED: "This request is closed. Its bookings were given back.",
};

export function MaterialRequestDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const request = useRequest(id);
  const [dialog, setDialog] = useState<"check" | "pr" | null>(null);
  if (request.isPending) return <LoadingState />;
  if (request.error) return <ErrorState error={request.error} onRetry={() => void request.refetch()} />;
  const x = request.data;
  const open = x.status !== "CLOSED" && x.status !== "CANCELLED" && x.wmsStatus !== "RELEASED";
  const missing = x.lines.some((l) => Number(l.short) > 0);
  const toOrder = x.lines.filter((l) => Number(l.toOrder) > 0);
  const checked = x.wmsStatus !== "REQUESTED";
  const canOrder = open && checked && toOrder.length > 0 && can("wms.pr.manage");
  return (
    <>
      <PageHeader
        title={x.mrsNo}
        description={`Material for ${x.pjo.pjoNo}, ${x.labelDescription} (${x.partCode})`}
        crumbs={[{ label: "WMS" }, { label: "Material request", to: LIST }, { label: x.mrsNo }]}
        actions={
          <>
            {open && missing && can("wms.stock.manage") && (
              <Button variant={checked ? "secondary" : "primary"} icon={<ClipboardCheck className="size-4" />} onClick={() => setDialog("check")}>
                {checked ? "Check stock again" : "Check stock and book"}
              </Button>
            )}
            {canOrder && <Button variant="primary" icon={<ShoppingCart className="size-4" />} onClick={() => setDialog("pr")}>Raise purchase request</Button>}
          </>
        }
      />
      <DemoNote>{NOTE[x.wmsStatus]}</DemoNote>
      <Card title="Request" className="mb-4">
        <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[10rem_1fr]">
          <Info label="Material status"><StatusBadge kind="wms" value={x.wmsStatus} /></Info>
          <Info label="Production Job Order">{can("planning.pjo.view") ? <Link to={`/planning/production-job-order/${x.pjo.id}`} className="text-primary hover:underline">{x.pjo.pjoNo}</Link> : x.pjo.pjoNo}</Info>
          <Info label="MRS">{can("planning.mrs.view") ? <Link to={`/planning/material-requisition-sheet/${x.id}`} className="text-primary hover:underline">{x.mrsNo}</Link> : x.mrsNo} <StatusBadge kind="mrs" value={x.status} /></Info>
          <Info label="Order required">{formatDate(x.pjo.requiredDate)}</Info>
          <Info label="Priority"><StatusBadge kind="priority" value={x.priority} /></Info>
        </dl>
      </Card>
      <WmsMaterialCard view={x} title="Materials" />
      <TransferLogCard log={x.log} selfId={x.id} />
      {dialog === "check" && (
        <FormDialog
          title={`Check stock for ${x.mrsNo}?`}
          confirmLabel="Check and book"
          onSave={() => api.post<{ status: WmsStatus }>(`/wms/requests/${id}/check`)}
          done={(r) => `${x.mrsNo}: ${statusLabel("wms", r.status).toLowerCase()}.`}
          refresh={WMS_REFRESH}
          onClose={() => setDialog(null)}
        >
          {() => (
            <div className="space-y-2 text-sm sm:col-span-2">
              <p>Free stock is booked for this request, oldest lot first:</p>
              <ul className="space-y-1">
                {x.lines.filter((l) => Number(l.short) > 0).map((l) => (
                  <li key={l.lineId}><span className="font-medium">{l.materialCode}</span>: {formatQty(l.short)} {l.uom} needed, {formatQty(l.free)} free</li>
                ))}
              </ul>
            </div>
          )}
        </FormDialog>
      )}
      {dialog === "pr" && (
        <FormDialog
          title={`Raise a purchase request for ${x.mrsNo}?`}
          confirmLabel="Raise purchase request"
          onSave={() => api.post<{ id: string; prNo: string }>(`/wms/requests/${id}/purchase-request`)}
          done={(r) => `${r.prNo} raised.`}
          onDone={(r) => navigate(`/wms/purchase-request/${r.id}`)}
          refresh={WMS_REFRESH}
          onClose={() => setDialog(null)}
        >
          {() => (
            <div className="space-y-2 text-sm sm:col-span-2">
              <p>Only what is short is asked for:</p>
              <ul className="space-y-1">
                {toOrder.map((l) => <li key={l.lineId}><span className="font-medium">{l.materialCode}</span>: {formatQty(l.toOrder)} {l.uom}</li>)}
              </ul>
            </div>
          )}
        </FormDialog>
      )}
    </>
  );
}
