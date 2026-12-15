import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ErrorState, LoadingState } from "@/components/common";
import { Card, Field, Input } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { rev } from "./api";

/** Material a quantity needs, calculated by the server (bom/requirement.ts). */
export interface MaterialNeed {
  net: string | null;
  setup: string | null;
  running: string | null;
  /** null = can't be calculated; `missing` says why. */
  total: string | null;
  formula: string;
  missing: string[];
  /** BOM = the BOM quantity taken as per label (basis not confirmed): show it as something to check. */
  qpaSource: "MANUAL" | "CALCULATED" | "BOM" | "MISSING";
}
export interface MaterialRequirement {
  masterCard: { productCode: string; revisionNo: number; status: string };
  qty: string;
  uom: string;
  labels: string | null;
  allowance: { seq: number; process: string | null; setupWasteM: string; runningWastePct: string }[];
  lines: ({ sonCode: string; materialCode: string; materialDescription: string; uom: string; qpa: number | null } & MaterialNeed)[];
}

const QTY = /^\d{1,14}(\.\d{1,4})?$/;
export const validQty = (v: string) => QTY.test(v.trim()) && Number(v) > 0;

/** "1234.5" -> "1,234.5": the server's decimal string, grouped but never rounded. */
export const groupQty = (v: string) => {
  const [int, dec] = v.split(".");
  return int!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dec ? `.${dec}` : "");
};

/** Query of one quantity on a Master Card revision. */
export const requirementQuery = (productId: string, cardId: string, qty: string, uom: string) => ({
  queryKey: ["material-requirement", cardId, qty, uom],
  queryFn: () => api.get<MaterialRequirement>(`/products/${productId}/cards/${cardId}/material-requirement${qs({ qty, uom })}`),
  retry: false,
});

/** "838.2 net + 33 setup + 25.146 running"; empty when there is no allowance to show. */
export function needParts(n: Pick<MaterialNeed, "net" | "setup" | "running"> | null | undefined) {
  if (!n?.net || !n.setup || !n.running) return "";
  if (!Number(n.setup) && !Number(n.running)) return "";
  return `${groupQty(n.net)} net + ${groupQty(n.setup)} setup + ${groupQty(n.running)} running`;
}

export const BOM_QTY_WARNING = "Uses the BOM quantity as the quantity per label. Check it, or set a Manual QPA on the Master Card.";

/** "Printing: 80 m setup, 2% running · …" */
export const allowanceText = (a: MaterialRequirement["allowance"]) =>
  a
    .map((s) => `${s.process ?? `Step ${s.seq}`}: ${[...(Number(s.setupWasteM) ? [`${groupQty(s.setupWasteM)} m setup`] : []), ...(Number(s.runningWastePct) ? [`${s.runningWastePct}% running`] : [])].join(", ")}`)
    .join(" · ");

/** Net, setup, running and total of every Component Code for one quantity on a Master Card. */
export function MaterialNeedPanel({ productId, cardId, uom }: { productId: string; cardId: string; uom: string }) {
  const [qty, setQty] = useState("10000");
  const [asked, setAsked] = useState(qty);
  useEffect(() => {
    const t = setTimeout(() => setAsked(qty.trim()), 300);
    return () => clearTimeout(t);
  }, [qty]);
  const valid = validQty(asked);
  const r = useQuery({ ...requirementQuery(productId, cardId, asked, uom), enabled: valid, placeholderData: keepPreviousData });
  return (
    <Card title={`Material needed${r.data ? ` · Master Card ${rev(r.data.masterCard.revisionNo)}` : ""}`}>
      <Field label={`Job Order quantity (${uom})`} className="max-w-52" error={qty.trim() && qty.trim() === asked && !valid ? "Enter a quantity greater than 0 (max 4 decimals)" : undefined}>
        {(p) => <Input {...p} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />}
      </Field>
      <div className="mt-4">
        {r.error ? (
          <ErrorState error={r.error} />
        ) : !valid ? (
          <p className="py-4 text-center text-sm text-muted">Enter a quantity to see the material it needs.</p>
        ) : !r.data ? (
          <LoadingState />
        ) : !r.data.lines.length ? (
          <p className="py-4 text-center text-sm text-muted">The Parent Code has no Component Codes yet.</p>
        ) : (
          <>
            <p className="mb-2 text-xs text-muted">{r.data.allowance.length ? `Waste allowance – ${allowanceText(r.data.allowance)}` : "This card has no waste allowance: the material is QPA × quantity."}</p>
            <ul className="divide-y divide-line rounded-md border border-line" aria-busy={r.isFetching}>
              {r.data.lines.map((l) => (
                <li key={l.sonCode} className="px-3 py-2.5 text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="font-medium">{l.materialCode}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted">
                      {l.sonCode} · {l.materialDescription}
                    </span>
                    <span className="font-semibold tabular-nums">
                      {l.total === null ? "—" : groupQty(l.total)} <span className="text-xs font-normal text-muted">{l.uom}</span>
                    </span>
                  </div>
                  <p className={`mt-0.5 text-xs break-words ${l.missing.length ? "text-warning" : "font-mono text-muted"}`}>{l.formula}</p>
                  {l.qpaSource === "BOM" && !l.missing.length && <p className="mt-0.5 text-xs text-warning">{BOM_QTY_WARNING}</p>}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <p className="mt-3 text-xs text-muted">Setup metres are full web, needed once for each Job Order. The MRS of a Job Order suggests these totals.</p>
    </Card>
  );
}
