import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { rev } from "@/modules/bom/api";
import { MaterialPicker, type PickedMaterial } from "@/modules/bom/material-picker";
import { useToast } from "@/stores/toast";
import { useMasterMutation } from "./api";
import { CUSTOMER_NAMES_LIST, CustomerNameOptions, useMasterHint } from "./reference-pickers";
import { BACKINGS, GEOMETRIES, ILLUMINANTS, MEASURE_MODES, OBSERVERS, type ColourStandardDetail } from "./colour-api";

/** Forms of the Colour Standard Master: target (new standard or new revision), details, retire. */

const TARGET_KEYS = ["labL", "labA", "labB", "tolerance", "illuminant", "observer", "geometry", "measureMode", "backing", "instrument", "targetSource"] as const;
const HEAD_KEYS = ["name", "reference", "customerName", "remarks"] as const;
type TargetKey = (typeof TARGET_KEYS)[number];
type HeadForm = Record<(typeof HEAD_KEYS)[number], string>;

const toForm = <K extends string>(keys: readonly K[], from?: Partial<Record<K, unknown>>) => Object.fromEntries(keys.map((k) => [k, from?.[k] == null ? "" : String(from[k])])) as Record<K, string>;

function Footer({ form, label, pending, onClose, danger }: { form: string; label: string; pending: boolean; onClose: () => void; danger?: boolean }) {
  return (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant={danger ? "danger" : "primary"} type="submit" form={form} loading={pending}>
        {label}
      </Button>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-3 text-sm font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

/** New standard, or a new revision of an existing one. */
export function TargetDialog({ standard, onClose, onSaved }: { standard: ColourStandardDetail | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const toast = useToast();
  const { field, handle } = useFormError();
  const [code, setCode] = useState("");
  const [head, setHead] = useState<HeadForm>(() => toForm(HEAD_KEYS));
  const [form, setForm] = useState(() => toForm(TARGET_KEYS, standard?.current));
  const [substrate, setSubstrate] = useState<PickedMaterial | null>(standard?.current.substrate ? { ...standard.current.substrate, uom: "" } : null);
  const [changeNote, setChangeNote] = useState("");
  const save = useMasterMutation(() => {
    const target = { ...form, substrateId: substrate?.id ?? null };
    return standard
      ? api.post<{ id: string }>(`/colour-standards/${standard.id}/revisions`, { ...target, changeNote, expectedRevision: standard.currentRevNo })
      : api.post<{ id: string }>("/colour-standards", { code, ...head, ...target });
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, {
      onSuccess: (r) => {
        toast.success(standard ? `${standard.code} ${rev(standard.currentRevNo + 1)} saved.` : `${code.toUpperCase()} added.`);
        onClose();
        onSaved?.(r.id);
      },
      onError: handle,
    });
  };
  const set = (k: TargetKey) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const txt = (k: TargetKey, label: string, x: { required?: boolean; hint?: string; placeholder?: string } = {}) => (
    <Field label={label} required={x.required} hint={x.hint} error={field(k)}>
      {(p) => <Input {...p} value={form[k]} placeholder={x.placeholder} autoComplete="off" onChange={set(k)} />}
    </Field>
  );
  const sel = (k: TargetKey, label: string, options: Record<string, string>, required = false) => (
    <Field label={label} required={required} error={field(k)}>
      {(p) => (
        <Select {...p} value={form[k]} onChange={set(k)}>
          <option value="">{required ? "Choose…" : "Not recorded"}</option>
          {Object.entries(options).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={standard ? `Change the target of ${standard.code}` : "New colour standard"}
      description={standard ? `Saves ${rev(standard.currentRevNo + 1)}. ${rev(standard.currentRevNo)} stays on record as it is.` : undefined}
      footer={<Footer form="colour-form" label={standard ? "Save new revision" : "Add colour standard"} pending={save.isPending} onClose={onClose} />}
    >
      <form id="colour-form" onSubmit={submit} className="space-y-5" noValidate>
        {!standard && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Colour code" required error={field("code")} hint="Letters, numbers and . _ - / (no spaces), e.g. PMS-185C. Can't be changed later.">
              {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} autoFocus />}
            </Field>
            <HeadFields form={head} onChange={(patch) => setHead((h) => ({ ...h, ...patch }))} field={field} />
          </div>
        )}
        <Section title="Target">
          <div className="grid grid-cols-3 gap-4">
            {txt("labL", "L* (lightness)", { required: true })}
            {txt("labA", "a*", { required: true })}
            {txt("labB", "b*", { required: true })}
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {txt("tolerance", "Tolerance (ΔE2000)", { hint: "Largest difference the customer accepts. Empty: the ΔE is shown without pass / fail." })}
            {txt("targetSource", "Target from", { placeholder: "e.g. Customer sample, 12 Dec 2026" })}
          </div>
        </Section>
        <Section title="Measurement conditions">
          <div className="grid gap-4 sm:grid-cols-2">
            {sel("illuminant", "Illuminant", ILLUMINANTS, true)}
            {sel("observer", "Observer", OBSERVERS, true)}
            {sel("measureMode", "Measurement mode", MEASURE_MODES)}
            {sel("geometry", "Geometry", GEOMETRIES)}
            {sel("backing", "Backing", BACKINGS)}
            {txt("instrument", "Instrument", { placeholder: "Make and model" })}
            <Field label="Measured on (substrate)" className="sm:col-span-2" error={field("substrateId")} hint="Material from Product Master. The same ink gives another colour on another material.">
              {() => (
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <MaterialPicker value={substrate} onChange={setSubstrate} invalid={!!field("substrateId")} />
                  </div>
                  {substrate && (
                    <Button size="sm" variant="ghost" onClick={() => setSubstrate(null)}>
                      Clear
                    </Button>
                  )}
                </div>
              )}
            </Field>
          </div>
        </Section>
        {standard && (
          <Field label="Why the target changes" required error={field("changeNote")}>
            {(p) => <Textarea {...p} rows={2} value={changeNote} onChange={(e) => setChangeNote(e.target.value)} />}
          </Field>
        )}
      </form>
    </Dialog>
  );
}

function HeadFields({ form, onChange, field }: { form: HeadForm; onChange: (patch: Partial<HeadForm>) => void; field: (k: string) => string | undefined }) {
  const customerHint = useMasterHint("customerName", form.customerName);
  return (
    <>
      <Field label="Name" required error={field("name")}>
        {(p) => <Input {...p} value={form.name} onChange={(e) => onChange({ name: e.target.value })} />}
      </Field>
      <Field label="Customer" error={field("customerName")} hint={customerHint}>
        {(p) => (
          <>
            <Input {...p} list={CUSTOMER_NAMES_LIST} value={form.customerName} onChange={(e) => onChange({ customerName: e.target.value })} />
            <CustomerNameOptions />
          </>
        )}
      </Field>
      <Field label="Reference" error={field("reference")}>
        {(p) => <Input {...p} value={form.reference} onChange={(e) => onChange({ reference: e.target.value })} placeholder="e.g. Pantone or customer number" />}
      </Field>
      <Field label="Remarks" className="sm:col-span-2" error={field("remarks")}>
        {(p) => <Textarea {...p} rows={2} value={form.remarks} onChange={(e) => onChange({ remarks: e.target.value })} />}
      </Field>
    </>
  );
}

/** Name, customer, reference, remarks: no new revision. */
export function DetailsDialog({ s, onClose }: { s: ColourStandardDetail; onClose: () => void }) {
  const toast = useToast();
  const { field, handle } = useFormError();
  const [form, setForm] = useState<HeadForm>(() => toForm(HEAD_KEYS, s));
  const save = useMasterMutation(() => api.patch(`/colour-standards/${s.id}`, form));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success(`${s.code} saved.`), onClose()), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${s.code}`}
      description="The target, its conditions and the tolerance are changed with Change target."
      footer={<Footer form="colour-details" label="Save" pending={save.isPending} onClose={onClose} />}
    >
      <form id="colour-details" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <HeadFields form={form} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} field={field} />
      </form>
    </Dialog>
  );
}

export function StatusDialog({ s, onClose }: { s: ColourStandardDetail; onClose: () => void }) {
  const toast = useToast();
  const { field, handle } = useFormError();
  const activate = s.status !== "ACTIVE";
  const [reason, setReason] = useState("");
  const save = useMasterMutation(() => api.put(`/colour-standards/${s.id}/status`, { status: activate ? "ACTIVE" : "INACTIVE", reason }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success(`${s.code} ${activate ? "reactivated" : "retired"}.`), onClose()), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${activate ? "Reactivate" : "Retire"} ${s.code}?`}
      description={activate ? "It can be used again." : "A retired colour stays on record with all its revisions."}
      footer={<Footer form="colour-status" label={activate ? "Reactivate" : "Retire"} pending={save.isPending} onClose={onClose} danger={!activate} />}
    >
      <form id="colour-status" onSubmit={submit} noValidate>
        <Field label={activate ? "Note" : "Reason"} required={!activate} error={field("reason")}>
          {(p) => <Textarea {...p} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}
