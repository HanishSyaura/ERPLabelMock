import { PackageCheck } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, Paged, SearchInput, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { statusLabel, StatusBadge } from "@/components/status";
import { Button, Card, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { DemoNote, Info, TransferLogCard } from "@/modules/sales/parts";
import { usePurchaseRequest, usePurchaseRequests, WMS_REFRESH, type PrRow, type PurchaseRequest } from "./api";

const LIST = "/wms/purchase-request";

export function PurchaseRequestListPage() {
  const navigate = useNavigate();
  const { get, set, page } = useUrlFilters();
  const list = usePurchaseRequests({ page, q: get("q"), status: get("status") });
  const columns: Column<PrRow>[] = [
    {
      key: "no",
      header: "Purchase request",
      cell: (x) => (
        <div>
          <p className="font-medium whitespace-nowrap">{x.prNo}</p>
          <p className="text-xs text-muted">{formatDateTime(x.createdAt)}</p>
        </div>
      ),
    },
    { key: "lines", header: "Materials", cell: (x) => <ul>{x.lines.map((l, i) => <li key={i}>{l.materialCode}: {formatQty(l.qty)} {l.uom}</li>)}</ul> },
    { key: "mrs", header: "For", hideOnMobile: true, cell: (x) => <div><p className="whitespace-nowrap">{x.mrsNo}</p><p className="text-xs text-muted">{x.pjoNo}</p></div> },
    { key: "required", header: "Order required", hideOnMobile: true, cell: (x) => <span className="whitespace-nowrap">{formatDate(x.requiredDate)}</span> },
    { key: "status", header: "Status", cell: (x) => <StatusBadge kind="purchaseRequest" value={x.status} /> },
  ];
  return (
    <>
      <PageHeader title="Purchase request" description="Material that was short for a request. It is raised from the material request." crumbs={[{ label: "WMS" }, { label: "Purchase request" }]} />
      <DemoNote>This window stands in for the Purchase module. The records and their status are real.</DemoNote>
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
            <SearchInput value={get("q")} onChange={(q) => set({ q })} placeholder="PR, MRS, material" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">All statuses</option>
              {(["OPEN", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"] as const).map((s) => <option key={s} value={s}>{statusLabel("purchaseRequest", s)}</option>)}
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") || get("status") ? "No purchase requests match your filters." : "No purchase requests yet."}</p>}
      />
    </>
  );
}

export function PurchaseRequestDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const pr = usePurchaseRequest(id);
  const [dialog, setDialog] = useState<"receive" | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  if (pr.isPending) return <LoadingState />;
  if (pr.error) return <ErrorState error={pr.error} onRetry={() => void pr.refetch()} />;
  const x = pr.data;
  const open = x.status === "OPEN" || x.status === "PARTIALLY_RECEIVED";
  return (
    <>
      <PageHeader
        title={x.prNo}
        description={`For ${x.mrs.mrsNo}, ${x.pjo.pjoNo}`}
        crumbs={[{ label: "WMS" }, { label: "Purchase request", to: LIST }, { label: x.prNo }]}
        actions={
          open && (
            <>
              {can("wms.pr.manage") && <Button onClick={() => setDialog("cancel")}>Cancel request</Button>}
              {can("wms.stock.manage") && <Button variant="primary" icon={<PackageCheck className="size-4" />} onClick={() => setDialog("receive")}>Receive material</Button>}
            </>
          )
        }
      />
      <DemoNote>{open ? "This window stands in for the Purchase module. Receive the material when the supplier delivers." : "This window stands in for the Purchase module."}</DemoNote>
      <Card title="Purchase request" className="mb-4">
        <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[10rem_1fr]">
          <Info label="Status"><StatusBadge kind="purchaseRequest" value={x.status} /></Info>
          {x.cancelReason && <Info label="Reason">{x.cancelReason}</Info>}
          <Info label="Material request"><Link to={`/wms/material-request/${x.mrs.id}`} className="text-primary hover:underline">{x.mrs.mrsNo}</Link></Info>
          <Info label="Production Job Order">{can("planning.pjo.view") ? <Link to={`/planning/production-job-order/${x.pjo.id}`} className="text-primary hover:underline">{x.pjo.pjoNo}</Link> : x.pjo.pjoNo}</Info>
          <Info label="Order required">{formatDate(x.pjo.requiredDate)}</Info>
          <Info label="Raised">{x.createdBy ?? "—"}, {formatDateTime(x.createdAt)}</Info>
        </dl>
      </Card>
      <Card title="Materials">
        <Paged rows={x.lines}>
          {(rows) => (
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="px-2 py-2">Material</th>
                    <th className="px-2 py-2 text-right">Asked for</th>
                    <th className="px-2 py-2 text-right">Received</th>
                    <th className="px-2 py-2">Lots</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((l) => (
                    <tr key={l.id} className="align-top">
                      <td className="px-2 py-2">
                        <p className="font-medium">{l.materialCode}</p>
                        <p className="text-xs text-muted">{l.materialDescription}{l.requireIqc ? ", needs IQC" : ""}</p>
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">{formatQty(l.qty)} <span className="text-xs text-muted">{l.uom}</span></td>
                      <td className="px-2 py-2 text-right tabular-nums">{formatQty(l.received)}</td>
                      <td className="px-2 py-2">
                        {l.lots.length === 0 && "—"}
                        <ul className="space-y-1">
                          {l.lots.map((s) => <li key={s.lotRef} className="flex flex-wrap items-center gap-2">{s.lotRef} <StatusBadge kind="stockLot" value={s.status} /></li>)}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Paged>
      </Card>
      <TransferLogCard log={x.log} selfId={x.id} />
      {dialog === "receive" && <ReceiveDialog pr={x} onClose={() => setDialog(null)} />}
      {dialog === "cancel" && (
        <FormDialog title={`Cancel ${x.prNo}?`} description="The material request is short again. What was already received stays in stock." confirmLabel="Cancel purchase request" tone="danger" onSave={() => api.post(`/wms/purchase-requests/${id}/cancel`, { reason })} done={`${x.prNo} cancelled.`} refresh={WMS_REFRESH} onClose={() => setDialog(null)}>
          {(field) => <Field label="Reason" required className="sm:col-span-2" error={field("reason")}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>}
        </FormDialog>
      )}
    </>
  );
}

/** What the supplier delivered: one lot per line, an empty quantity = not delivered yet. */
function ReceiveDialog({ pr, onClose }: { pr: PurchaseRequest; onClose: () => void }) {
  const open = pr.lines.filter((l) => Number(l.remaining) > 0);
  // The lot no. is on the supplier's label; for a demo one is filled in that isn't used yet.
  const [form, setForm] = useState(() => Object.fromEntries(open.map((l) => [l.id, { qty: l.remaining, lotRef: `${pr.prNo}-${l.lineNo}${l.lots.length ? `-${l.lots.length + 1}` : ""}` }])));
  const set = (id: string, patch: Partial<{ qty: string; lotRef: string }>) => setForm((f) => ({ ...f, [id]: { ...f[id]!, ...patch } }));
  const lines = open.filter((l) => form[l.id]!.qty.trim() !== "");
  return (
    <FormDialog
      title={`Receive ${pr.prNo}`}
      description="Leave a quantity empty when that material has not come yet."
      confirmLabel="Receive"
      disabled={!lines.length}
      onSave={() => api.post<{ status: string; atIqc: string[] }>(`/wms/purchase-requests/${pr.id}/receive`, { lines: lines.map((l) => ({ lineId: l.id, ...form[l.id]! })) })}
      done={(r) => (r.atIqc.length ? `Received. ${r.atIqc.join(", ")} waits for IQC.` : "Received and booked.")}
      refresh={WMS_REFRESH}
      onClose={onClose}
    >
      {(field) =>
        open.map((l) => {
          const at = lines.indexOf(l);
          return (
            <fieldset key={l.id} className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
              <legend className="mb-1 text-sm font-medium">{l.materialCode}{l.requireIqc && <span className="font-normal text-muted">, goes to IQC first</span>}</legend>
              <Field label={`Quantity (${l.uom})`} error={at < 0 ? undefined : field(`lines.${at}.qty`)} hint={`${formatQty(l.remaining)} still to come`}>{(p) => <Input {...p} inputMode="decimal" value={form[l.id]!.qty} onChange={(e) => set(l.id, { qty: e.target.value })} />}</Field>
              <Field label="Lot / roll no." error={at < 0 ? undefined : field(`lines.${at}.lotRef`)}>{(p) => <Input {...p} value={form[l.id]!.lotRef} onChange={(e) => set(l.id, { lotRef: e.target.value })} />}</Field>
            </fieldset>
          );
        })
      }
    </FormDialog>
  );
}
