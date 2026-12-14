import { Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { formatDateTime } from "@/lib/utils";
import { newWasteLine, useConverted, useShopfloorReference, wastePayload, type WasteDraft } from "@/modules/shopfloor/waste";
import { useToast } from "@/stores/toast";
import { usePlanningMutation, type OutputEntry, type WoView } from "./api";

/** Supervisor correction: the right figures of one recorded entry, and why. */
export function CorrectOutputDialog({ wo, entry, sessionNo, process, onClose }: { wo: WoView; entry: OutputEntry; sessionNo: string; process: string; onClose: () => void }) {
  const toast = useToast();
  const ref = useShopfloorReference();
  const [good, setGood] = useState(entry.goodQty);
  const [lines, setLines] = useState<WasteDraft[]>(() => entry.waste.map((x) => newWasteLine({ type: x.type, qty: x.qty, unit: x.unit, defectCodeId: x.defect?.id ?? "", remark: x.remark ?? "" })));
  const [reason, setReason] = useState("");
  const [txn] = useState(newTxnId);
  const save = usePlanningMutation(() => api.post<{ sessionGood: string; sessionReject: string }>(`/shopfloor/outputs/${entry.id}/corrections`, { goodQty: good || 0, waste: wastePayload(lines), reason, clientTxnId: txn }));
  const error = save.error instanceof ApiError ? save.error : null;
  const field = (path: string) => error?.field(path);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, {
      onSuccess: (r) => {
        toast.success(`Corrected. ${sessionNo} now has ${r.sessionGood} good / ${r.sessionReject} reject.`);
        onClose();
      },
    });
  };
  const patch = (key: number, p: Partial<WasteDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const types = ref.data?.wasteTypes ?? [];
  // Defects of this entry stay selectable even when switched off since.
  const defects = [...(ref.data?.productionDefects ?? []), ...entry.waste.flatMap((x) => (x.defect && !ref.data?.productionDefects.some((d) => d.id === x.defect!.id) ? [x.defect] : []))].filter((d, i, all) => all.findIndex((x) => x.id === d.id) === i);
  const cancels = !Number(good) && !lines.length;
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Correct output – ${process}`}
      description={`${sessionNo}, recorded ${formatDateTime(entry.recordedAt)}: ${entry.goodQty} good / ${entry.rejectQty} reject ${wo.uom}. The recorded entry is kept; the correction is added to it.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="correct-form" loading={save.isPending} disabled={!ref.data}>
            Save correction
          </Button>
        </>
      }
    >
      <form id="correct-form" onSubmit={submit} className="min-w-0 space-y-4" noValidate>
        {save.error && !error?.issues.length && (
          <p role="alert" className="rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
            {save.error instanceof Error ? save.error.message : "The correction couldn't be saved."}
          </p>
        )}
        {ref.error && <p className="text-sm text-danger">The waste types couldn't be loaded. Close this and try again.</p>}
        <Field label={`Right good quantity (${wo.uom})`} required error={field("goodQty")} className="sm:max-w-64">
          {(p) => <Input {...p} inputMode="decimal" value={good} onChange={(e) => setGood(e.target.value)} />}
        </Field>
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1.5 text-sm font-medium">Right waste</legend>
          {Number(entry.unexplainedReject) > 0 && (
            <p className="text-xs text-warning">
              {entry.unexplainedReject} {wo.uom} of the recorded reject has no cause. Add it as waste below, or it is left out.
            </p>
          )}
          {lines.map((l, i) => {
            const type = types.find((t) => t.code === l.type);
            const recorded = entry.waste.find((x) => x.type === l.type && x.unit === l.unit && Number(x.qty) === Number(l.qty));
            const problem = ["qty", "unit", "defectCodeId", "remark", "type"].map((k) => field(`waste.${i}.${k}`)).find(Boolean);
            return (
              <div key={l.key} className="rounded-md border border-line p-2">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-[8rem_7rem_6rem_minmax(0,1fr)_auto]">
                  <Select aria-label="Waste type" value={l.type} onChange={(e) => patch(l.key, { type: e.target.value })}>
                    {types.map((t) => (
                      <option key={t.code} value={t.code}>
                        {t.label}
                      </option>
                    ))}
                  </Select>
                  <Input aria-label="Waste quantity" inputMode="decimal" value={l.qty} onChange={(e) => patch(l.key, { qty: e.target.value })} aria-invalid={!!field(`waste.${i}.qty`)} />
                  <Select aria-label="Unit" value={l.unit} onChange={(e) => patch(l.key, { unit: e.target.value })}>
                    {[...new Set([wo.uom, "M", "KG", l.unit])].map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </Select>
                  <Select aria-label="Defect" value={l.defectCodeId} onChange={(e) => patch(l.key, { defectCodeId: e.target.value })} aria-invalid={!!field(`waste.${i}.defectCodeId`)}>
                    <option value="">{type?.needsDefect ? "Choose the defect…" : "No defect"}</option>
                    {defects.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} – {d.name}
                      </option>
                    ))}
                  </Select>
                  <Button variant="ghost" icon={<Trash2 className="size-4" />} aria-label="Remove waste line" className="max-sm:order-last max-sm:justify-self-end" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
                  <Input aria-label="Waste note" placeholder="Note" className="sm:col-span-5" value={l.remark} onChange={(e) => patch(l.key, { remark: e.target.value })} />
                </div>
                {problem && <p className="mt-1 text-xs text-danger">{problem}</p>}
                {type?.planned ? (
                  <p className="mt-1 text-xs text-muted">Planned waste, not a reject</p>
                ) : recorded ? (
                  recorded.formula && <p className="mt-1 text-xs text-muted">As recorded: {recorded.formula}</p>
                ) : (
                  l.unit !== wo.uom && Number(l.qty) > 0 && <Converted wo={wo} line={l} />
                )}
              </div>
            );
          })}
          <Button size="sm" icon={<Plus className="size-4" />} disabled={!types.length || lines.length >= 20} onClick={() => setLines((ls) => [...ls, newWasteLine({ type: types[0]!.code, unit: wo.uom })])}>
            Add waste
          </Button>
        </fieldset>
        <Field label="Reason for the correction" required error={field("reason")}>
          {(p) => <Textarea {...p} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        {cancels && <p className="text-sm text-warning">No good output and no waste: this cancels the entry.</p>}
      </form>
    </Dialog>
  );
}

function Converted({ wo, line }: { wo: WoView; line: WasteDraft }) {
  const c = useConverted(wo.id, line.qty, line.unit, wo.uom);
  return <p className={`mt-1 text-xs ${c.status === "failed" ? "text-warning" : "text-muted"}`}>{c.text}</p>;
}
