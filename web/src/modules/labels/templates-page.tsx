import { withParams } from "@/components/forms";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { ConfirmDialog, DataTable, PageHeader, Tabs, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Checkbox, Dialog, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { useLabelTemplates, useQcMutation, type LabelTemplate } from "@/modules/qc/api";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { DEFAULT_OPTIONS, fieldDef, LABEL_FIELDS, LABEL_SIZES, LABEL_TYPES, labelFieldName, SCAN_FIELD, SIZE_PRESETS, type BarcodeKind, type LabelOptions, type LabelSize, type LabelType } from "./config";
import { LabelPaper } from "./label-paper";

const BARCODE_NAME: Record<BarcodeKind, string> = { CODE128: "Code 128", QR: "QR code", NONE: "No barcode" };

/** System › Templates › Labels: what every printed label shows, and how. */
export function LabelTemplatesPage() {
  const { can } = useAuth();
  const manage = can("qc.label.template.manage");
  const [params, setParams] = useSearchParams();
  const type = LABEL_TYPES.find((t) => t.id === params.get("type"))?.id ?? "SHIPPING";
  const list = useLabelTemplates({ type });
  const [editing, setEditing] = useState<LabelTemplate | "new" | null>(null);
  const [toggling, setToggling] = useState<LabelTemplate | null>(null);
  const toast = useToast();
  const toggle = useQcMutation((t: LabelTemplate) => api.put(`/qc/label-templates/${t.id}/status`, { status: t.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" }));
  const columns: Column<LabelTemplate>[] = [
    {
      key: "name",
      header: "Template",
      mobile: "title",
      cell: (t) => (
        <div>
          <p className="font-medium">
            {t.name} {t.isDefault && <Badge tone="primary">Default</Badge>}
          </p>
          <p className="text-xs text-muted">{t.code}</p>
        </div>
      ),
    },
    { key: "size", header: "Size", cell: (t) => <span className="whitespace-nowrap tabular-nums">{t.widthMm} × {t.heightMm} mm</span> },
    { key: "fields", header: "Prints", hideOnMobile: true, cell: (t) => <span className="line-clamp-2 max-w-sm text-xs">{t.fields.map((k) => t.options?.fields[k]?.caption || labelFieldName(t.type, k)).join(", ")}</span> },
    { key: "bc", header: "Barcode", hideOnMobile: true, cell: (t) => (t.barcode === "NONE" ? BARCODE_NAME.NONE : `${BARCODE_NAME[t.barcode]}, ${labelFieldName(t.type, t.barcodeField)}`) },
    { key: "status", header: "Status", cell: (t) => <StatusBadge kind="record" value={t.status} /> },
    ...(manage
      ? [
          {
            key: "actions",
            header: "",
            className: "text-right",
            cell: (t: LabelTemplate) => (
              <Button size="sm" variant="ghost" onClick={(e) => (e.stopPropagation(), setToggling(t))}>
                {t.status === "ACTIVE" ? "Deactivate" : "Activate"}
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader title="Label Templates" description="Choose what each label prints, in which order and how large." crumbs={[{ label: "System" }, { label: "Label Templates" }]} />
      <Tabs<LabelType> tabs={LABEL_TYPES} value={type} onChange={(t) => setParams(withParams({ type: t === "SHIPPING" ? null : t }))} />
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(t) => t.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        onRowClick={manage ? setEditing : undefined}
        toolbar={
          <>
            <p className="text-sm text-muted">{LABEL_TYPES.find((t) => t.id === type)!.hint}</p>
            <div className="flex-1" />
            {manage && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
                New label template
              </Button>
            )}
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No label templates yet.</p>}
      />
      {editing && <LabelTemplateDialog type={type} template={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {toggling && (
        <ConfirmDialog
          open
          onClose={() => setToggling(null)}
          title={`${toggling.status === "ACTIVE" ? "Deactivate" : "Activate"} ${toggling.name}?`}
          message={toggling.status === "ACTIVE" ? "It can't be used for new labels." : "It can be used for new labels again."}
          confirmLabel={toggling.status === "ACTIVE" ? "Deactivate" : "Activate"}
          tone={toggling.status === "ACTIVE" ? "danger" : "primary"}
          busy={toggle.isPending}
          onConfirm={() => toggle.mutate(toggling, { onSuccess: () => (toast.success(`${toggling.name} updated.`), setToggling(null)), onError: (e) => toast.error(e) })}
        />
      )}
    </>
  );
}

const FIRST: Record<LabelType, string[]> = {
  SHIPPING: ["customerName", "productName", "productCode", "customerRef", "woNo", "lotNo", "packedDate", "qty", "cartonNo"],
  MACHINE: ["machineCode", "machineName", "category"],
  JOB_ORDER: ["woNo", "labelDescription", "qty", "plannedDate", "customerRef", "fatherCode", "route"],
  ROLL: ["rollNo", "woNo", "process", "qty", "labelDescription"],
  EPC: ["materialCode", "description", "qty", "lotNo", "wmsReceiptRef", "receivedAt"],
};

function LabelTemplateDialog({ type, template, onClose }: { type: LabelType; template: LabelTemplate | null; onClose: () => void }) {
  const toast = useToast();
  const { field, handle } = useFormError();
  const [problems, setProblems] = useState<string[]>([]);
  const [form, setForm] = useState({
    code: template?.code ?? "",
    name: template?.name ?? "",
    widthMm: String(template?.widthMm ?? 100),
    heightMm: String(template?.heightMm ?? 75),
    fields: (template?.fields ?? FIRST[type]).filter((k) => fieldDef(type, k)),
    barcode: template?.barcode ?? (type === "SHIPPING" ? "CODE128" : "QR"),
    barcodeField: template?.barcodeField ?? SCAN_FIELD[type] ?? "labelNo",
    isDefault: template?.isDefault ?? false,
    options: template?.options ?? DEFAULT_OPTIONS,
  });
  type Form = typeof form;
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const opt = (patch: Partial<LabelOptions>) => setForm((f) => ({ ...f, options: { ...f.options, ...patch } }));
  const look = (k: string, patch: { caption?: string | null; size?: LabelSize }) => opt({ fields: { ...form.options.fields, [k]: { ...form.options.fields[k], ...patch } } });
  const move = (i: number, by: number) => {
    const next = [...form.fields];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    set({ fields: next });
  };
  const save = useQcMutation(() => {
    const { code, ...rest } = form;
    return template ? api.patch(`/qc/label-templates/${template.id}`, rest) : api.post("/qc/label-templates", { code, type, ...rest });
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => (toast.success(`${form.name} saved.`), onClose()), onError: handle });
  };
  const samples = Object.fromEntries(LABEL_FIELDS[type].map(([k, , s]) => [k, s]));
  const mm = (v: string, fallback: number) => Math.min(300, Math.max(15, Number(v) || fallback));
  const off = LABEL_FIELDS[type].filter(([k]) => !form.fields.includes(k));
  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={template ? `Edit ${template.name}` : "New label template"}
      description={type === "SHIPPING" ? "Shipping labels already made keep their settings." : "Used the next time a label is printed."}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="lbl-tpl" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="min-w-0 lg:order-2">
          <div className="lg:sticky lg:top-0">
            <p className="mb-2 text-sm font-semibold">Preview with sample data, real size</p>
            <div className="overflow-x-auto rounded-lg bg-surface-2 p-3">
              <LabelPaper label={{ type, widthMm: mm(form.widthMm, 100), heightMm: mm(form.heightMm, 75), fields: form.fields, values: samples, barcode: form.barcode, barcodeValue: samples[form.barcodeField] ?? "", options: form.options }} onProblem={(p) => setProblems((old) => (old.join() === p.join() ? old : p))} />
            </div>
            {problems.map((p) => (
              <p key={p} role="status" className="mt-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
                {p}
              </p>
            ))}
          </div>
        </div>
        <form id="lbl-tpl" onSubmit={submit} className="min-w-0 space-y-6" noValidate>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Field label="Code" required error={field("code")} hint={template ? "Can't be changed." : undefined}>{(p) => <Input {...p} value={form.code} disabled={!!template} onChange={(e) => set({ code: e.target.value })} autoFocus={!template} />}</Field>
            <Field label="Name" required error={field("name")} className="sm:col-span-3">{(p) => <Input {...p} value={form.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
            <Field label="Width (mm)" required error={field("widthMm")}>{(p) => <Input {...p} inputMode="numeric" value={form.widthMm} onChange={(e) => set({ widthMm: e.target.value })} />}</Field>
            <Field label="Height (mm)" required error={field("heightMm")}>{(p) => <Input {...p} inputMode="numeric" value={form.heightMm} onChange={(e) => set({ heightMm: e.target.value })} />}</Field>
            <div className="col-span-2 flex flex-wrap content-end items-end gap-1">
              {SIZE_PRESETS[type].map(([w, h]) => (
                <Button key={`${w}x${h}`} size="sm" variant={form.widthMm === String(w) && form.heightMm === String(h) ? "primary" : "secondary"} onClick={() => set({ widthMm: String(w), heightMm: String(h) })}>
                  {w} × {h}
                </Button>
              ))}
            </div>
          </div>
          <Checkbox label="Default template for this label" checked={form.isDefault} onChange={(e) => set({ isDefault: e.target.checked })} />

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">What to print</legend>
            {field("fields") && <p className="mb-2 text-sm text-danger">{field("fields")}</p>}
            <ul className="divide-y divide-line rounded-md border border-line">
              {form.fields.map((k, i) => {
                const [, name, , normal = "half"] = fieldDef(type, k)!;
                return (
                  <li key={k} className="flex flex-wrap items-center gap-2 p-2">
                    <div className="w-full min-w-0 sm:w-36">
                      <Checkbox label={name} checked onChange={() => set({ fields: form.fields.filter((x) => x !== k) })} />
                    </div>
                    <Input className="min-w-0 flex-1" value={form.options.fields[k]?.caption ?? ""} maxLength={30} placeholder={name} aria-label={`Text printed for ${name}`} onChange={(e) => look(k, { caption: e.target.value || null })} />
                    <Select className="w-40" value={form.options.fields[k]?.size ?? normal} aria-label={`Size of ${name}`} onChange={(e) => look(k, { size: e.target.value as LabelSize })}>
                      {LABEL_SIZES.map(([s, l]) => (
                        <option key={s} value={s}>
                          {l}
                        </option>
                      ))}
                    </Select>
                    <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${name} up`} icon={<ArrowUp className="size-4" />} />
                    <Button size="sm" variant="ghost" disabled={i === form.fields.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${name} down`} icon={<ArrowDown className="size-4" />} />
                  </li>
                );
              })}
            </ul>
            {off.length > 0 && (
              <>
                <p className="mt-4 mb-2 text-sm font-semibold">Not printed</p>
                <div className="grid gap-2 sm:grid-cols-3">
                  {off.map(([k, name]) => (
                    <Checkbox key={k} label={name} checked={false} onChange={() => set({ fields: [...form.fields, k] })} />
                  ))}
                </div>
              </>
            )}
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Barcode</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Kind" error={field("barcode")}>
                {(p) => (
                  <Select {...p} value={form.barcode} onChange={(e) => set({ barcode: e.target.value as BarcodeKind })}>
                    {(Object.keys(BARCODE_NAME) as BarcodeKind[]).filter((b) => b !== "NONE" || !SCAN_FIELD[type]).map((b) => (
                      <option key={b} value={b}>
                        {BARCODE_NAME[b]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {!SCAN_FIELD[type] && form.barcode !== "NONE" && (
                <Field label="Holds" error={field("barcodeField")}>
                  {(p) => (
                    <Select {...p} value={form.barcodeField} onChange={(e) => set({ barcodeField: e.target.value })}>
                      {LABEL_FIELDS[type].map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
            </div>
            {form.barcode !== "NONE" && (
              <div className="mt-3">
                <Checkbox label="Print the code as text under it" checked={form.options.barcodeText} onChange={(e) => opt({ barcodeText: e.target.checked })} />
              </div>
            )}
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Top and bottom</legend>
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              <Checkbox label="Company name" checked={form.options.showCompany} onChange={(e) => opt({ showCompany: e.target.checked })} />
              <Checkbox label="Company logo" checked={form.options.showLogo} onChange={(e) => opt({ showLogo: e.target.checked })} />
              <Field label="Title" hint="For example: Fragile, or Shipping label">{(p) => <Input {...p} maxLength={40} value={form.options.title ?? ""} onChange={(e) => opt({ title: e.target.value || null })} />}</Field>
              <Field label="Bottom line" hint="For example: Keep dry, store below 25 °C">{(p) => <Input {...p} maxLength={120} value={form.options.footer ?? ""} onChange={(e) => opt({ footer: e.target.value || null })} />}</Field>
              <Checkbox label="Leave out fields without a value" checked={form.options.hideEmpty} onChange={(e) => opt({ hideEmpty: e.target.checked })} />
            </div>
          </fieldset>
        </form>
      </div>
    </Dialog>
  );
}
