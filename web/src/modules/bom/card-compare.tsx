import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorState, LoadingState } from "@/components/common";
import { Card, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { humanize } from "@/lib/utils";
import { rev } from "./api";
import type { ProductDetail } from "./product-api";

/** Two Master Card revisions side by side; the differences come from the server (bom/card-compare.ts). */
type Scalar = string | number | boolean | null;
interface Change {
  path: string;
  before: Scalar;
  after: Scalar;
}
interface LineChange {
  sonCode: string;
  materialCode?: string;
  materialDescription?: string;
  quantity?: string | null;
  uom?: string | null;
  remarks?: string | null;
}
interface Comparison {
  from: { revisionNo: number; changeNote: string | null };
  to: { revisionNo: number; changeNote: string | null };
  header: Change[];
  components: { added: LineChange[]; modified: { sonCode: string; materialCode: string; before: Partial<LineChange>; after: Partial<LineChange> }[]; removed: LineChange[] };
  spec: Change[];
}

const HEADER: Record<string, string> = { artwork: "Artwork revision", labelDescription: "Label description", componentRevision: "BOM revision", routine: "Routine" };
/** "processDetail.seq 2.runningWastePct" → "Process detail › seq 2 › Running waste pct". */
const pathLabel = (p: string) =>
  p
    .split(".")
    .map((x) => (/^seq \d+$|^\d+$/.test(x) || /[A-Z]{2,}|-/.test(x) ? x : humanize(x.replace(/([a-z])([A-Z])/g, "$1_$2"))))
    .join(" › ");
const show = (v: Scalar | undefined) => (v === null || v === undefined || v === "" ? "—" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));
const lineText = (l: Partial<LineChange>) => [l.materialCode, l.materialDescription, l.quantity != null && `${l.quantity} ${l.uom ?? ""}`, l.remarks].filter(Boolean).join(", ") || "—";

export function CompareRevisions({ p }: { p: ProductDetail }) {
  const cards = [...p.cards].sort((a, b) => b.revisionNo - a.revisionNo);
  const [to, setTo] = useState(cards[0]?.id ?? "");
  const [from, setFrom] = useState(cards[1]?.id ?? "");
  const ready = !!from && !!to && from !== to;
  const r = useQuery({ queryKey: ["products", p.id, "compare", from, to], queryFn: () => api.get<Comparison>(`/products/${p.id}/compare?from=${from}&to=${to}`), enabled: ready });
  if (cards.length < 2) return null;
  const pick = (value: string, set: (v: string) => void, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted">{label}</span>
      <Select value={value} onChange={(e) => set(e.target.value)} aria-label={label} className="w-auto">
        {cards.map((c) => (
          <option key={c.id} value={c.id}>
            {rev(c.revisionNo)} ({humanize(c.status).toLowerCase()})
          </option>
        ))}
      </Select>
    </label>
  );
  const rows: [string, string, string][] = r.data
    ? [
        ...r.data.header.map((c): [string, string, string] => [HEADER[c.path] ?? c.path, show(c.before), show(c.after)]),
        ...r.data.components.added.map((l): [string, string, string] => [`Material ${l.materialCode} added`, "—", lineText(l)]),
        ...r.data.components.removed.map((l): [string, string, string] => [`Material ${l.materialCode} removed`, lineText(l), "—"]),
        ...r.data.components.modified.map((m): [string, string, string] => [`Material ${m.materialCode}`, lineText(m.before), lineText(m.after)]),
        ...r.data.spec.map((c): [string, string, string] => [pathLabel(c.path), show(c.before), show(c.after)]),
      ]
    : [];
  return (
    <Card title="Compare revisions">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {pick(from, setFrom, "From")}
        {pick(to, setTo, "To")}
      </div>
      {!ready ? (
        <p className="text-sm text-muted">Choose two different revisions.</p>
      ) : r.isPending ? (
        <LoadingState />
      ) : r.error ? (
        <ErrorState error={r.error} onRetry={() => void r.refetch()} />
      ) : !rows.length ? (
        <p className="text-sm text-muted">The two revisions are the same.</p>
      ) : (
        <>
          {r.data.to.changeNote && <p className="mb-2 text-sm">Reason for {rev(r.data.to.revisionNo)}: {r.data.to.changeNote}</p>}
          <div className="overflow-x-auto">
            <table className="table table-sm">
              <thead>
                <tr>
                  <th>What changed</th>
                  <th>{rev(r.data.from.revisionNo)}</th>
                  <th>{rev(r.data.to.revisionNo)}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([what, before, after], i) => (
                  <tr key={i}>
                    <td className="font-medium">{what}</td>
                    <td className="text-muted">{before}</td>
                    <td>{after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
