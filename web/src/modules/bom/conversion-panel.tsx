import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Card, Field, Input, Select } from "@/components/ui";
import { ErrorState, LoadingState } from "@/components/common";
import { api, qs } from "@/lib/api";
import { rev } from "./api";

type Unit = "PCS" | "M" | "M2" | "ROLL" | "KG";
const UNITS: { id: Unit; label: string; short: string }[] = [
  { id: "PCS", label: "Labels", short: "labels" },
  { id: "M", label: "Web metres", short: "m" },
  { id: "M2", label: "Web area (m²)", short: "m²" },
  { id: "ROLL", label: "Finished rolls", short: "rolls" },
  { id: "KG", label: "Web weight (kg)", short: "kg" },
];

interface Conversion {
  masterCard: { productCode: string; revisionNo: number; status: string };
  webs: { sonCode: string; materialCode: string; materialDescription: string; widthMm: number | null; gsm: number | null }[];
  sonCode: string | null;
  results: { unit: Unit; value: string | null; formula: string; missing: string[] }[];
}

/** "1234.5" -> "1,234.5": the server's decimal string, grouped but never rounded. */
const group = (v: string) => {
  const [int, dec] = v.split(".");
  return int!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dec ? `.${dec}` : "");
};

/** Units a record may carry that this panel can start from. */
const startUnit = (uom?: string): Unit | null => {
  if (uom === "RM") return "M";
  return UNITS.find((u) => u.id === uom)?.id ?? null;
};

/**
 * One quantity in every unit, with the working. The server does the maths from
 * the Master Card (`path` = a `/conversion` endpoint); nothing is calculated here.
 */
export function ConversionPanel({ path, initialQty, uom }: { path: string; initialQty?: string; uom?: string }) {
  const start = startUnit(uom);
  const [qty, setQty] = useState(start && initialQty ? initialQty : "1000");
  const [unit, setUnit] = useState<Unit>(start ?? "PCS");
  const [sonCode, setSonCode] = useState("");
  const [asked, setAsked] = useState(qty);
  useEffect(() => {
    const t = setTimeout(() => setAsked(qty.trim()), 300);
    return () => clearTimeout(t);
  }, [qty]);
  const valid = /^\d{1,14}(\.\d{1,4})?$/.test(asked) && Number(asked) > 0;
  const c = useQuery({
    queryKey: ["conversion", path, asked, unit, sonCode],
    queryFn: () => api.get<Conversion>(`${path}${qs({ qty: asked, unit, sonCode })}`),
    enabled: valid,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const web = c.data?.webs.find((w) => w.sonCode === c.data.sonCode);
  return (
    <Card title={`Unit conversion${c.data ? ` · Master Card ${rev(c.data.masterCard.revisionNo)}` : ""}`}>
      <div className="grid gap-3 sm:grid-cols-[10rem_12rem_minmax(0,1fr)]">
        <Field label="Quantity" error={qty.trim() && qty.trim() === asked && !valid ? "Enter a quantity greater than 0 (max 4 decimals)" : undefined}>
          {(p) => <Input {...p} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />}
        </Field>
        <Field label="Unit">
          {(p) => (
            <Select {...p} value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
              {UNITS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {c.data && c.data.webs.length > 0 && (
          <Field label="Web part" hint={web ? `Width ${web.widthMm ?? "not set"}${web.widthMm ? " mm" : ""} · ${web.gsm ?? "gsm not set"}${web.gsm ? " gsm" : ""}. Used for m² and kg.` : undefined}>
            {(p) => (
              <Select {...p} value={c.data.sonCode ?? ""} onChange={(e) => setSonCode(e.target.value)}>
                {c.data.webs.map((w) => (
                  <option key={w.sonCode} value={w.sonCode}>
                    {w.materialCode} – {w.materialDescription}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
      </div>
      <div className="mt-4">
        {c.error ? (
          <ErrorState error={c.error} />
        ) : !valid ? (
          <p className="py-4 text-center text-sm text-muted">Enter a quantity to convert.</p>
        ) : !c.data ? (
          <LoadingState />
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line" aria-busy={c.isFetching}>
            {c.data.results.map((r) => {
              const u = UNITS.find((x) => x.id === r.unit)!;
              return (
                <li key={r.unit} className="grid gap-x-4 gap-y-1 px-3 py-2 text-sm sm:grid-cols-[10rem_12rem_minmax(0,1fr)] sm:items-center">
                  <span className="text-muted">{u.label}</span>
                  <span className="font-semibold tabular-nums">
                    {r.value === null ? "—" : group(r.value)} {r.value !== null && <span className="text-xs font-normal text-muted">{u.short}</span>}
                  </span>
                  <span className={r.missing.length ? "text-xs text-warning" : "font-mono text-xs break-words text-muted"}>{r.formula}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="mt-3 text-xs text-muted">
        Metres are running metres of the full web, before slitting. Rolls are finished rolls. Weight uses the gsm in Product Master, which must be the total of face, adhesive and liner. Results are not rounded to whole labels or rolls.
      </p>
    </Card>
  );
}
