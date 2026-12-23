import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { DataTable, type Column } from "@/components/common";
import { ColourField, FormDialog, type Picked } from "@/components/forms";
import { StatusBadge } from "@/components/status";
import { Button, Field, Input, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { cn, formatQty } from "@/lib/utils";
import { MaterialPicker, type PickedMaterial } from "@/modules/bom/material-picker";

/** Ink Batch › Formulas: the recipe of an ink in %, used to fill in a new batch. */

export interface Formula {
  id: string;
  code: string;
  name: string;
  colour: { id: string; code: string; name: string } | null;
  remarks: string | null;
  status: "ACTIVE" | "INACTIVE";
  batchCount: number;
  lines: { material: PickedMaterial; sharePct: string }[];
}
export const useFormulas = (status?: "ACTIVE") => useQuery({ queryKey: ["ink", "formulas", status ?? ""], queryFn: () => api.get<Formula[]>(`/ink/formulas${qs({ status })}`) });

export function Formulas({ manage, adding, onClose }: { manage: boolean; adding: boolean; onClose: () => void }) {
  const list = useFormulas();
  const [editing, setEditing] = useState<Formula | null>(null);
  const [toggling, setToggling] = useState<Formula | null>(null);
  const columns: Column<Formula>[] = [
    {
      key: "code",
      header: "Formula",
      cell: (f) => (
        <div>
          <p className="font-medium whitespace-nowrap">{f.code}</p>
          <p className="text-xs text-muted">{f.name}</p>
        </div>
      ),
    },
    { key: "colour", header: "Colour standard", cell: (f) => f.colour?.code ?? "—" },
    { key: "lines", header: "Components", mobile: "row", cell: (f) => <span className="text-sm">{f.lines.map((l) => `${l.material.description} ${formatQty(l.sharePct)}%`).join(", ")}</span> },
    { key: "used", header: "Batches", hideOnMobile: true, className: "text-right tabular-nums", cell: (f) => formatQty(f.batchCount) },
    { key: "status", header: "Status", cell: (f) => <StatusBadge kind="record" value={f.status} /> },
    ...(manage
      ? [
          {
            key: "actions",
            header: "",
            className: "text-right",
            cell: (f: Formula) => (
              <span onClick={(e) => e.stopPropagation()}>
                <Button size="sm" variant="ghost" onClick={() => setToggling(f)}>
                  {f.status === "ACTIVE" ? "Deactivate" : "Activate"}
                </Button>
              </span>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <DataTable tools columns={columns} rows={list.data} rowKey={(f) => f.id} loading={list.isPending} error={list.error} onRetry={() => void list.refetch()} onRowClick={manage ? setEditing : undefined} empty={<p className="px-4 py-12 text-center text-sm text-muted">No ink formulas yet. A formula fills in the components when you mix a batch.</p>} />
      {(adding || editing) && (
        <FormulaDialog
          formula={editing}
          onClose={() => {
            setEditing(null);
            onClose();
          }}
        />
      )}
      {toggling && (
        <FormDialog
          title={`${toggling.status === "ACTIVE" ? "Deactivate" : "Activate"} ${toggling.code}?`}
          confirmLabel={toggling.status === "ACTIVE" ? "Deactivate" : "Activate"}
          tone={toggling.status === "ACTIVE" ? "danger" : "primary"}
          done={`${toggling.code} updated.`}
          refresh={["ink"]}
          onClose={() => setToggling(null)}
          onSave={() => api.put(`/ink/formulas/${toggling.id}/status`, { status: toggling.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" })}
        >
          {() => <p className="text-sm sm:col-span-2">{toggling.status === "ACTIVE" ? "It can't be chosen for new batches. Batches already mixed don't change." : "It can be chosen for new batches again."}</p>}
        </FormDialog>
      )}
    </>
  );
}

const newLine = () => ({ key: newTxnId(), part: null as PickedMaterial | null, sharePct: "" });

function FormulaDialog({ formula, onClose }: { formula: Formula | null; onClose: () => void }) {
  const [form, setForm] = useState({ code: formula?.code ?? "", name: formula?.name ?? "", remarks: formula?.remarks ?? "" });
  const [colour, setColour] = useState<Picked | null>(formula?.colour ? { id: formula.colour.id, label: `${formula.colour.code} – ${formula.colour.name}` } : null);
  const [lines, setLines] = useState(() => formula?.lines.map((l) => ({ key: newTxnId(), part: l.material as PickedMaterial | null, sharePct: String(Number(l.sharePct)) })) ?? [newLine(), newLine()]);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const total = Number(lines.reduce((t, l) => t + (Number(l.sharePct) || 0), 0).toFixed(4));
  return (
    <FormDialog<Formula>
      title={formula ? `Edit ${formula.code}` : "New ink formula"}
      description={formula?.batchCount ? "Batches already mixed keep what was weighed." : undefined}
      size="lg"
      refresh={["ink"]}
      done={(f) => `${f.code} saved.`}
      onClose={onClose}
      onSave={() => {
        const payload = { name: form.name, remarks: form.remarks, colourStandardId: colour?.id ?? null, lines: lines.map((l) => ({ materialId: l.part?.id ?? "", sharePct: l.sharePct })) };
        return formula ? api.put(`/ink/formulas/${formula.id}`, payload) : api.post("/ink/formulas", { ...payload, code: form.code });
      }}
    >
      {(field) => (
        <>
          <Field label="Formula code" required error={field("code")} hint={formula ? "Codes can't be changed." : undefined}>
            {(p) => <Input {...p} value={form.code} disabled={!!formula} onChange={set("code")} />}
          </Field>
          <Field label="Ink name" required error={field("name")}>
            {(p) => <Input {...p} value={form.name} onChange={set("name")} placeholder="e.g. Brand red for PP white" />}
          </Field>
          <ColourField value={colour} onChange={setColour} error={field("colourStandardId")} className="sm:col-span-2" />
          <fieldset className="space-y-3 sm:col-span-2">
            <legend className="mb-2 text-sm font-semibold">Components</legend>
            {lines.map((l, i) => {
              const update = (patch: Partial<typeof l>) => setLines((all) => all.map((x) => (x.key === l.key ? { ...x, ...patch } : x)));
              return (
                <div key={l.key} className="grid grid-cols-[1fr_7rem_auto] items-start gap-3">
                  <Field label="Part" required error={field(`lines.${i}.materialId`)}>
                    {() => <MaterialPicker value={l.part} onChange={(part) => update({ part })} invalid={!!field(`lines.${i}.materialId`)} />}
                  </Field>
                  <Field label="Share (%)" required error={field(`lines.${i}.sharePct`)}>
                    {(p) => <Input {...p} inputMode="decimal" value={l.sharePct} onChange={(e) => update({ sharePct: e.target.value })} />}
                  </Field>
                  <Button variant="ghost" className="mt-6" disabled={lines.length < 2} aria-label={`Remove component ${i + 1}`} icon={<Trash2 className="size-4" />} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} />
                </div>
              );
            })}
            <div className="flex items-center justify-between gap-3">
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setLines((all) => [...all, newLine()])}>
                Add component
              </Button>
              <p className={cn("text-sm tabular-nums", total > 100 && "text-danger")}>{formatQty(total)}% of 100%</p>
            </div>
            {field("lines") && <p className="text-sm text-danger">{field("lines")}</p>}
          </fieldset>
          <Field label="Remarks" error={field("remarks")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={form.remarks} onChange={set("remarks")} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}
