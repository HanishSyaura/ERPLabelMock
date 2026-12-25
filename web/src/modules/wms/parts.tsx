import { Link } from "react-router";
import { Paged } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Card } from "@/components/ui";
import { formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import type { CoverageLine, WmsView } from "./api";

const some = (v: string) => Number(v) > 0;

/** Where the part of a line that isn't booked is. */
function Missing({ l }: { l: CoverageLine }) {
  const rows: [string, string, string][] = [
    ["on a purchase request", l.onOrder, "text-muted"],
    ["waiting for IQC", l.atIqc, "text-warning"],
    ["to order", l.toOrder, "text-danger"],
  ];
  return (
    <>
      {rows.filter(([, v]) => some(v)).map(([label, v, tone]) => (
        <p key={label} className={`text-xs ${tone}`}>{formatQty(v)} {label}</p>
      ))}
      {some(l.free) && some(l.short) && <p className="text-xs text-muted">{formatQty(l.free)} free in stock</p>}
    </>
  );
}

/** Material of an MRS as the WMS sees it: needed, booked, still short and where the rest is. */
export function WmsMaterialCard({ view, title = "Material in the WMS", className }: { view: WmsView; title?: string; className?: string }) {
  const { can } = useAuth();
  return (
    <Card title={title} className={className}>
      <Paged rows={view.lines}>
        {(rows) => (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="px-2 py-2">Material</th>
                  <th className="px-2 py-2 text-right">Requested</th>
                  <th className="px-2 py-2 text-right">Issued</th>
                  <th className="px-2 py-2 text-right">Booked</th>
                  <th className="px-2 py-2 text-right">Short</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((l) => (
                  <tr key={l.lineId} className="align-top">
                    <td className="px-2 py-2">
                      <p className="font-medium">{l.materialCode}</p>
                      <p className="text-xs text-muted">{l.materialDescription}{l.requireIqc ? ", needs IQC" : ""}</p>
                    </td>
                    <td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">{formatQty(l.requested)} <span className="text-xs text-muted">{l.uom}</span></td>
                    <td className="px-2 py-2 text-right tabular-nums">{formatQty(l.issued)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">
                      {formatQty(l.booked)}
                      {l.lots.map((x) => <p key={x.lotRef} className="text-xs text-muted">{x.lotRef}: {formatQty(x.qty)}</p>)}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">
                      <span className={some(l.short) ? "font-medium text-danger" : ""}>{formatQty(l.short)}</span>
                      <Missing l={l} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Paged>
      {view.purchaseRequests.length > 0 && (
        <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3 text-sm">
          <span className="text-muted">Purchase requests</span>
          {view.purchaseRequests.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-2">
              {can("wms.view") ? <Link to={`/wms/purchase-request/${p.id}`} className="font-medium text-primary hover:underline">{p.prNo}</Link> : <span className="font-medium">{p.prNo}</span>}
              <StatusBadge kind="purchaseRequest" value={p.status} />
            </span>
          ))}
        </p>
      )}
    </Card>
  );
}
