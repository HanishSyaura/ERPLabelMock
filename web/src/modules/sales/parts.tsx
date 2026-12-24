import { ArrowRight, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Paged } from "@/components/common";
import { Badge, Button, Card } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import type { TransferEntry } from "./api";

/** Says on every page of the demo windows (Sales, WMS) that they are not the real module. */
export const DemoNote = ({ children }: { children: ReactNode }) => (
  <p className="mb-4 flex flex-wrap items-center gap-2 rounded-md bg-info-soft px-4 py-2 text-sm">
    <Badge tone="info">Demo</Badge> {children}
  </p>
);

export const Info = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="contents">
    <dt className="text-muted">{label}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </div>
);

const MODULE = { SALES: "Sales", MES: "MES", WMS: "WMS", PURCHASE: "Purchase" } as const;
const PAGE: Record<string, { path: string; permission: string }> = {
  product: { path: "/bom/products", permission: "bom.view" },
  production_job_order: { path: "/planning/production-job-order", permission: "planning.pjo.view" },
  material_requisition: { path: "/planning/material-requisition-sheet", permission: "planning.mrs.view" },
  qc_inspection: { path: "/qc/oqc-check-in-out", permission: "qc.oqc.view" },
  sales_order: { path: "/sales/order", permission: "sales.order.view" },
  delivery_order: { path: "/sales/delivery-order", permission: "sales.delivery.view" },
  purchase_request: { path: "/wms/purchase-request", permission: "wms.view" },
};

/** What went from one module to the other, newest first. `selfId` = the record on the page: the other side of the entry is shown. */
export function TransferLogCard({ log, selfId }: { log: TransferEntry[]; selfId?: string }) {
  const { can } = useAuth();
  return (
    <Card title="Send / receive log" className="mt-4">
      {!log.length ? (
        <p className="py-4 text-center text-sm text-muted">Nothing was sent yet.</p>
      ) : (
        <Paged rows={log}>
          {(rows) => (
            <ul className="divide-y divide-line text-sm">
              {rows.map((t) => {
                const other = selfId && t.target?.id === selfId ? t.source : t.target;
                const page = other && PAGE[other.type];
                return (
                  <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <span className="inline-flex items-center gap-1 font-medium whitespace-nowrap">
                      {MODULE[t.from]} <ArrowRight className="size-3.5 text-muted" aria-label="to" /> {MODULE[t.to]}
                    </span>
                    <span>{t.message}</span>
                    {other && (page && can(page.permission) ? <Link to={`${page.path}/${other.id}`} className="font-medium text-primary hover:underline">{other.ref}</Link> : <span className="font-medium">{other.ref}</span>)}
                    {t.detail && <span className="text-muted">{t.detail}</span>}
                    <span className="ml-auto text-xs text-muted">
                      {t.by ?? "—"}, {formatDateTime(t.at)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Paged>
      )}
    </Card>
  );
}

export const RemoveButton = ({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) => <Button type="button" variant="ghost" size="sm" icon={<Trash2 className="size-4" />} aria-label={label} title={label} disabled={disabled} onClick={onClick} />;
