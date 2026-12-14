import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import { newWasteLine, useConverted, useShopfloorReference, type ShopfloorReference, type WasteDraft, type WasteTypeInfo } from "@/modules/shopfloor/waste";
import { Alert, QtyInput, TextInput } from "./handheld-app";

/** Waste lines of one output entry: type, quantity in any unit, defect, note. */
export function WasteEditor({ workOrderId, uom, lines, onChange }: { workOrderId: string; uom: string; lines: WasteDraft[]; onChange: (lines: WasteDraft[]) => void }) {
  const ref = useShopfloorReference();
  const [choosing, setChoosing] = useState(false);
  const types = ref.data?.wasteTypes ?? [];
  const add = (type: string) => {
    onChange([...lines, newWasteLine({ type, unit: uom })]);
    setChoosing(false);
  };
  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="mb-1 text-base font-semibold">Waste</legend>
      {lines.map((l) => {
        const type = types.find((t) => t.code === l.type);
        return type ? <WasteLineCard key={l.key} line={l} type={type} workOrderId={workOrderId} uom={uom} defects={ref.data!.productionDefects} onChange={(patch) => onChange(lines.map((x) => (x.key === l.key ? { ...x, ...patch } : x)))} onRemove={() => onChange(lines.filter((x) => x.key !== l.key))} /> : null;
      })}
      {choosing ? (
        <div className="space-y-2 rounded-xl border border-line p-3">
          <p className="text-base font-medium">What kind of waste?</p>
          <div className="grid grid-cols-2 gap-2">
            {types.map((t) => (
              <button key={t.code} type="button" onClick={() => add(t.code)} className="min-h-16 rounded-xl border-2 border-line bg-surface p-2 text-left">
                <span className="block text-base font-semibold">{t.label}</span>
                <span className="block text-sm text-muted">{t.planned ? `${t.hint}. Not a reject` : t.hint}</span>
              </button>
            ))}
          </div>
          <Button size="lg" className="w-full" onClick={() => setChoosing(false)}>
            Close
          </Button>
        </div>
      ) : (
        <Button size="lg" className="w-full" icon={<Plus className="size-5" />} disabled={!types.length || lines.length >= 20} onClick={() => setChoosing(true)}>
          {lines.length ? "Add another waste or cause" : "Add waste"}
        </Button>
      )}
      {ref.error && <Alert tone="danger">The waste types couldn't be loaded. Check the connection and open this screen again.</Alert>}
    </fieldset>
  );
}

function WasteLineCard({ line, type, workOrderId, uom, defects, onChange, onRemove }: { line: WasteDraft; type: WasteTypeInfo; workOrderId: string; uom: string; defects: ShopfloorReference["productionDefects"]; onChange: (patch: Partial<WasteDraft>) => void; onRemove: () => void }) {
  const [showDefects, setShowDefects] = useState(false);
  const units = [...new Set([uom, "M", "KG"])];
  const defectsOpen = type.needsDefect || showDefects || !!line.defectCodeId;
  return (
    <div className="space-y-3 rounded-xl border-2 border-line bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-lg font-semibold">{type.label}</p>
          {type.planned && <p className="text-sm text-muted">Planned waste: recorded, not counted as reject</p>}
        </div>
        <button type="button" onClick={onRemove} className="flex min-h-11 items-center gap-1 rounded-lg px-3 text-base font-medium text-danger" aria-label={`Remove ${type.label} waste`}>
          <Trash2 className="size-5" /> Remove
        </button>
      </div>
      <QtyInput label="Quantity" value={line.qty} onChange={(qty) => onChange({ qty })} unit={line.unit} autoFocus={!line.qty} />
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="Unit">
        {units.map((u) => (
          <button key={u} type="button" aria-pressed={line.unit === u} onClick={() => onChange({ unit: u })} className={cn("min-h-12 rounded-xl border-2 text-base font-medium", line.unit === u ? "border-primary bg-primary-soft text-primary" : "border-line bg-surface")}>
            {u === "M" ? "Metres" : u === "KG" ? "Kg" : u}
          </button>
        ))}
      </div>
      {!type.planned && line.unit !== uom && Number(line.qty) > 0 && <Converted workOrderId={workOrderId} qty={line.qty} unit={line.unit} uom={uom} />}
      {defectsOpen && defects.length > 0 && (
        <div>
          <p className="mb-2 text-base font-medium">{type.needsDefect ? "Defect (required)" : "Defect"}</p>
          <div className="grid grid-cols-2 gap-2">
            {defects.map((d) => (
              <button key={d.id} type="button" aria-pressed={line.defectCodeId === d.id} onClick={() => onChange({ defectCodeId: line.defectCodeId === d.id ? "" : d.id })} className={cn("min-h-14 rounded-xl border-2 p-2 text-left text-base", line.defectCodeId === d.id ? "border-danger bg-danger-soft text-danger" : "border-line bg-surface")}>
                <span className="block text-xs font-semibold opacity-80">{d.code}</span>
                {d.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {!defectsOpen && !type.planned && defects.length > 0 && (
        <button type="button" onClick={() => setShowDefects(true)} className="min-h-11 text-base font-medium text-primary">
          Add a defect (optional)
        </button>
      )}
      <TextInput label={type.needsDefect && defects.length === 0 ? "What was wrong (required)" : "Note"} value={line.remark} onChange={(remark) => onChange({ remark })} />
    </div>
  );
}

function Converted({ workOrderId, qty, unit, uom }: { workOrderId: string; qty: string; unit: string; uom: string }) {
  const c = useConverted(workOrderId, qty, unit, uom);
  if (c.status === "pending") return <p className="text-sm text-muted">{c.text}</p>;
  if (c.status === "failed") return <Alert tone="warning">{c.text}</Alert>;
  return (
    <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm break-words">
      {c.text}
      {unit === "M" && <span className="block text-muted">Metres of the full web, before slitting.</span>}
    </p>
  );
}
