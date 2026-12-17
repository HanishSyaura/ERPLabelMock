import { useQuery } from "@tanstack/react-query";
import { ErrorState, LoadingState } from "@/components/common";
import { Badge, Card } from "@/components/ui";
import { api } from "@/lib/api";
import { formatQty, humanize } from "@/lib/utils";

/** Yield and reconciliation of one Job Order: figures from the server (planning/reconciliation.ts), never added here. */
export interface Reconciliation {
  workOrder: { id: string; woNo: string; status: string; quantity: string; uom: string };
  summary: { target: string; started: string; finalGood: string; reject: string; unaccounted: string; overallYieldPct: string | null; achievementPct: string | null };
  steps: {
    seq: number;
    process: string;
    status: string;
    input: string | null;
    good: string;
    reject: string;
    yieldPct: string | null;
    waiting: string | null;
    unaccounted: string | null;
    unaccountedPct: string | null;
    warnPct: string | null;
    warn: boolean;
    plannedWaste: { type: string; qty: string; unit: string }[];
  }[];
  material: {
    sonCode: string | null;
    materialCode: string;
    materialDescription: string;
    uom: string;
    issued: string;
    returned: string;
    rejected: string;
    scrapped: string;
    used: string;
    expected: string | null;
    variance: string | null;
    variancePct: string | null;
    missing: string[];
  }[];
  formulas: Record<string, string>;
}

export const useReconciliation = (workOrderId: string) =>
  useQuery({ queryKey: ["planning", "wo-reconciliation", workOrderId], queryFn: () => api.get<Reconciliation>(`/planning/work-orders/${workOrderId}/reconciliation`) });

const pct = (v: string | null) => (v === null ? "—" : `${formatQty(v)}%`);

export function ReconciliationPanel({ workOrderId }: { workOrderId: string }) {
  const r = useReconciliation(workOrderId);
  if (r.isPending) return <LoadingState />;
  if (r.error) return <ErrorState error={r.error} onRetry={() => void r.refetch()} />;
  const { summary: s, steps, material, formulas, workOrder: wo } = r.data;
  const tiles: [string, string][] = [
    ["Target", `${formatQty(s.target)} ${wo.uom}`],
    ["Final good", `${formatQty(s.finalGood)} ${wo.uom}`],
    ["Reject (all processes)", `${formatQty(s.reject)} ${wo.uom}`],
    ["Not accounted for", `${formatQty(s.unaccounted)} ${wo.uom}`],
    ["Overall yield", pct(s.overallYieldPct)],
    ["Achievement", pct(s.achievementPct)],
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-md edge bg-surface p-3">
            <p className="text-xs text-muted">{label}</p>
            <p className="text-lg font-semibold">{value}</p>
          </div>
        ))}
      </div>

      <Card title="Process balance">
        <div className="overflow-x-auto">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>Process</th>
                <th className="text-right">Input</th>
                <th className="text-right">Good</th>
                <th className="text-right">Reject</th>
                <th className="text-right">Yield</th>
                <th className="text-right">Waiting / not accounted</th>
                <th>Planned waste</th>
              </tr>
            </thead>
            <tbody>
              {steps.map((x) => (
                <tr key={x.seq}>
                  <td>
                    {x.seq}. {x.process} <span className="text-xs text-muted">{humanize(x.status).toLowerCase()}</span>
                  </td>
                  <td className="text-right">{x.input === null ? <span className="text-muted">from material</span> : formatQty(x.input)}</td>
                  <td className="text-right">{formatQty(x.good)}</td>
                  <td className="text-right">{formatQty(x.reject)}</td>
                  <td className="text-right">{pct(x.yieldPct)}</td>
                  <td className="text-right">
                    {x.unaccounted !== null ? (
                      <span className={x.warn ? "font-semibold text-danger" : Number(x.unaccounted) !== 0 ? "text-warning" : undefined}>
                        {formatQty(x.unaccounted)} ({pct(x.unaccountedPct)}){x.warn && <Badge tone="danger" className="ml-1">above {formatQty(x.warnPct)}%</Badge>}
                      </span>
                    ) : x.waiting !== null ? (
                      <span className="text-muted">{formatQty(x.waiting)} waiting</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="text-sm">{x.plannedWaste.length ? x.plannedWaste.map((w) => `${humanize(w.type)} ${formatQty(w.qty)} ${w.unit}`).join(", ") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Material used vs Master Card">
        {!material.length ? (
          <p className="text-sm text-muted">No material was requested for this Job Order.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table table-sm">
              <thead>
                <tr>
                  <th>Material</th>
                  <th className="text-right">Issued</th>
                  <th className="text-right">Returned</th>
                  <th className="text-right">Reject / scrap</th>
                  <th className="text-right">Used</th>
                  <th className="text-right">Expected</th>
                  <th className="text-right">Variance</th>
                </tr>
              </thead>
              <tbody>
                {material.map((m) => (
                  <tr key={`${m.sonCode ?? m.materialCode}-${m.uom}`}>
                    <td>
                      <span className="font-medium">{m.materialCode}</span> <span className="text-xs text-muted">{m.materialDescription}</span>
                    </td>
                    <td className="text-right">{formatQty(m.issued)} {m.uom}</td>
                    <td className="text-right">{formatQty(m.returned)}</td>
                    <td className="text-right">{formatQty(m.rejected)} / {formatQty(m.scrapped)}</td>
                    <td className="text-right font-medium">{formatQty(m.used)}</td>
                    <td className="text-right">{m.expected === null ? <span className="text-xs text-muted" title={`Needs ${m.missing.join(", ")}`}>needs {m.missing.join(", ")}</span> : formatQty(m.expected)}</td>
                    <td className="text-right">{m.variance === null ? "—" : <span className={Number(m.variance) > 0 ? "text-warning" : undefined}>{formatQty(m.variance)} ({pct(m.variancePct)})</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ul className="space-y-0.5 text-xs text-muted">
        {Object.values(formulas).map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
    </div>
  );
}
