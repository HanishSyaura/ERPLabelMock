import { Plus, Trash2 } from "lucide-react";
import { Link } from "react-router";
import { ColourField, type Picked } from "@/components/forms";
import { Badge, Button, Card, Field, Input } from "@/components/ui";
import { newTxnId } from "@/lib/use-form-error";
import { rev } from "./api";
import { APPROVAL_TONE, approvalText } from "./approval-page";
import type { CardView } from "./product-api";

/** Colours of a Master Card: what prints, against which colour standard, with which anilox. */

export interface ColourRow {
  key: string;
  name: string;
  standard: Picked | null;
  anilox: string;
  remark: string;
}
export const colourRows = (card: CardView): ColourRow[] =>
  card.colours.map((c) => ({ key: newTxnId(), name: c.name, standard: c.standard ? { id: c.standard.id, label: `${c.standard.code} – ${c.standard.name}`, hint: rev(c.standard.revisionNo) } : null, anilox: c.anilox ?? "", remark: c.remark ?? "" }));
export const buildColours = (rows: ColourRow[]) => rows.map((r) => ({ name: r.name.trim(), standardId: r.standard?.id ?? null, anilox: r.anilox.trim(), remark: r.remark.trim() }));

/** One line for comparing revisions. */
export const colourText = (list: { name: string; standard?: string; anilox?: string | null }[]) => list.map((c) => [c.name, c.standard, c.anilox].filter(Boolean).join(" ")).join(", ") || "—";

export function ColourEditor({ rows, setRows, field, disabled }: { rows: ColourRow[]; setRows: (fn: (rows: ColourRow[]) => ColourRow[]) => void; field: (p: string) => string | undefined; disabled: boolean }) {
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-2 text-[0.9375rem] font-semibold">Colours to print, in order</legend>
      {!rows.length && <p className="text-sm text-muted">No colours yet. Link a colour to its standard so the press, ink and inspection use the same target.</p>}
      {rows.map((r, i) => {
        const update = (patch: Partial<ColourRow>) => setRows((all) => all.map((x) => (x.key === r.key ? { ...x, ...patch } : x)));
        return (
          <div key={r.key} className="grid gap-3 border-t border-line pt-3 first-of-type:border-0 first-of-type:pt-0 sm:grid-cols-2 lg:grid-cols-[10rem_1fr_10rem_1fr_auto] lg:items-start">
            <Field label={`Colour ${i + 1}`} required error={field(`spec.colourSpec.${i}.name`)}>
              {(p) => <Input {...p} value={r.name} onChange={(e) => update({ name: e.target.value })} placeholder="e.g. Cyan, White" />}
            </Field>
            <ColourField value={r.standard} onChange={(standard) => update({ standard })} error={field(`spec.colourSpec.${i}.standardId`)} />
            <Field label="Anilox" error={field(`spec.colourSpec.${i}.anilox`)}>
              {(p) => <Input {...p} value={r.anilox} onChange={(e) => update({ anilox: e.target.value })} placeholder="e.g. 400 lpi, 3.5" />}
            </Field>
            <Field label="Remark" error={field(`spec.colourSpec.${i}.remark`)}>
              {(p) => <Input {...p} value={r.remark} onChange={(e) => update({ remark: e.target.value })} />}
            </Field>
            <Button variant="ghost" className="justify-self-start lg:mt-6" aria-label={`Remove colour ${i + 1}`} icon={<Trash2 className="size-4" />} onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))} />
          </div>
        );
      })}
      <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setRows((all) => [...all, { key: newTxnId(), name: "", standard: null, anilox: "", remark: "" }])}>
        Add colour
      </Button>
    </fieldset>
  );
}

export function ColoursCard({ card }: { card: CardView }) {
  if (!card.colours.length) return null;
  return (
    <Card title="Colours to print">
      <ol className="divide-y divide-line text-sm">
        {card.colours.map((c, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
            {c.standard ? <span aria-hidden className="size-8 shrink-0 rounded-md border border-line" style={{ backgroundColor: c.standard.preview.rgb }} title="Approximate screen colour" /> : <span className="size-8 shrink-0" />}
            <span className="min-w-0 flex-1 basis-48">
              <span className="font-semibold">
                {i + 1}. {c.name}
              </span>
              <span className="block text-xs text-muted">
                {c.standard ? (
                  <>
                    <Link to={`/master-data/colour-standard-master/${c.standard.id}`} className="text-primary hover:underline">
                      {c.standard.code}
                    </Link>{" "}
                    {rev(c.standard.revisionNo)}
                    {c.standard.tolerance && `, ΔE up to ${c.standard.tolerance}`}
                  </>
                ) : (
                  "No colour standard"
                )}
                {c.anilox && `, anilox ${c.anilox}`}
                {c.remark && `, ${c.remark}`}
              </span>
            </span>
            {c.standard && !c.standard.current && <Badge tone="warning">Standard has a newer revision</Badge>}
            {c.approval && <Badge tone={APPROVAL_TONE[c.approval.state]}>{approvalText(c.approval)}</Badge>}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-muted">Swatches are approximate. Never judge a print against a screen.</p>
    </Card>
  );
}
