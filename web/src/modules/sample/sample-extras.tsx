import { useCustomers } from "@/modules/master-data/reference-api";
import { CustomerSelect } from "@/modules/master-data/reference-pickers";
import { useQuery } from "@tanstack/react-query";
import { Paperclip, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { FormDialog } from "@/components/forms";
import { Badge, Button, Field, Input, Select, Spinner } from "@/components/ui";
import { ApiError, api, uploadFile } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import { fileUrl, type FileInfo } from "@/modules/bom/api";

/**
 * Sample › customer files, label set-up and colour variants. Rules live on the
 * server (sample.service.ts): files are kept once and never changed, the label
 * set-up makes the Parent Code, part and first Master Card draft, a chosen
 * variant's colours become the colour standard targets.
 */

export type SampleFileKind = "CUSTOMER_ARTWORK" | "CUSTOMER_SAMPLE" | "EVIDENCE" | "OTHER";
export interface SampleFile {
  id: string;
  fileId: string;
  kind: SampleFileKind;
  roundId: string | null;
  note: string | null;
  name: string;
  previewKind: string;
  hasThumbnail: boolean;
  createdAt: string;
  createdBy: string | null;
}
export interface Compare {
  deltaE: number;
  direction: string[];
  tolerance: number | null;
  pass: boolean | null;
}
export interface Variant {
  code: string;
  description: string | null;
  chosen: boolean;
  readings: { index: number; colour: string | null; labL: number; labA: number; labB: number; standard: { code: string; revisionNo: number } | null; compare: Compare | null }[];
}

export const FILE_KIND: Record<SampleFileKind, string> = {
  CUSTOMER_ARTWORK: "Customer's draft artwork",
  CUSTOMER_SAMPLE: "Customer's sample (photo / scan)",
  EVIDENCE: "Evidence of the answer",
  OTHER: "Other",
};
const REFRESH = ["samples", "products", "approvals", "colour-standards"];

/** Pick a file and upload it at once; nothing is kept until the dialog is saved. */
export function UploadPick({ label, required, error, hint, value, onChange }: { label: string; required?: boolean; error?: string; hint?: string; value: FileInfo | null; onChange: (f: FileInfo | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setProblem(null);
    try {
      onChange((await uploadFile<{ file: FileInfo }>("/bom-files", file)).file);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "Upload failed.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <Field label={label} required={required} error={problem ?? error} hint={hint ?? "PDF, PNG, JPG, SVG, AI or EPS"} className="sm:col-span-2">
      {(p) => (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={input} id={p.id} type="file" className="sr-only" accept=".pdf,.png,.jpg,.jpeg,.svg,.ai,.eps" onChange={(e) => void pick(e.target.files?.[0])} />
          <Button icon={busy ? <Spinner /> : <Upload className="size-4" />} disabled={busy} onClick={() => input.current?.click()}>
            {value ? "Choose another file" : "Choose file"}
          </Button>
          {value && <span className="min-w-0 truncate text-sm">{value.originalName}</span>}
        </div>
      )}
    </Field>
  );
}

export function FileList({ files, empty }: { files: SampleFile[]; empty?: string }) {
  if (!files.length) return empty ? <p className="text-muted">{empty}</p> : null;
  return (
    <ul className="space-y-1">
      {files.map((f) => (
        <li key={f.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <Paperclip className="size-3.5 shrink-0 self-center text-muted" aria-hidden />
          <a href={fileUrl(f.fileId)} target="_blank" rel="noreferrer" className="min-w-0 truncate text-primary underline underline-offset-2">
            {f.name}
          </a>
          <Badge tone="neutral">{FILE_KIND[f.kind]}</Badge>
          <span className="text-xs text-muted">
            {formatDateTime(f.createdAt)}
            {f.createdBy ? `, ${f.createdBy}` : ""}
          </span>
          {f.note && <span className="w-full text-xs">{f.note}</span>}
        </li>
      ))}
    </ul>
  );
}

export function AddFileDialog({ requestId, roundId, onClose }: { requestId: string; roundId?: string; onClose: () => void }) {
  const [file, setFile] = useState<FileInfo | null>(null);
  const [form, setForm] = useState({ kind: roundId ? "EVIDENCE" : "CUSTOMER_ARTWORK", note: "" });
  return (
    <FormDialog
      title="Add a file"
      description="Kept with the sample for everyone who sees it. A file can't be removed afterwards."
      confirmLabel="Add file"
      done="File added."
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => api.post(`/samples/${requestId}/files`, { fileId: file?.id ?? "", kind: form.kind, roundId: roundId ?? null, note: form.note })}
    >
      {(field) => (
        <>
          <UploadPick label="File" required value={file} onChange={setFile} error={field("fileId")} />
          <Field label="What it is" required error={field("kind")}>
            {(p) => (
              <Select {...p} value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}>
                {Object.entries(FILE_KIND).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Note" error={field("note")} className="sm:col-span-2">
            {(p) => <Input {...p} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

/** New product: our artwork → Parent Code → finished-good part → first Master Card draft, linked to the request. */
export function SetupLabelDialog({ requestId, description, customerName, onClose }: { requestId: string; description: string; customerName: string | null; onClose: () => void }) {
  const [file, setFile] = useState<FileInfo | null>(null);
  const [form, setForm] = useState({ labelDescription: description, customerCode: "" });
  const customers = useCustomers({ status: "ACTIVE" });
  const customerCode = form.customerCode || (customers.data?.find((c) => c.name === customerName || c.code === customerName)?.code ?? "");
  return (
    <FormDialog<{ partCode: string; fatherCode: string }>
      title="Set up the label"
      description="Makes the Parent Code from the artwork we will print, the finished-good part with the same code, and its first Master Card draft. Complete the draft before the sample is made."
      size="lg"
      confirmLabel="Set up label"
      done={(x) => `${x.partCode} set up.`}
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => api.post(`/samples/${requestId}/setup-label`, { ...form, customerCode, fileId: file?.id ?? "" })}
    >
      {(field) => (
        <>
          <UploadPick label="Artwork we will print" required value={file} onChange={setFile} error={field("fileId")} hint="Our redrawn artwork, not the customer's draft (keep that as a file of the request)." />
          <Field label="Customer" required error={field("customerCode")} hint="The Art No and Part Code are its code with the next running number.">
            {(p) => <CustomerSelect {...p} value={customerCode} onChange={(v) => setForm((f) => ({ ...f, customerCode: v }))} />}
          </Field>
          <Field label="Label description" required error={field("labelDescription")} className="sm:col-span-2">
            {(p) => <Input {...p} value={form.labelDescription} onChange={(e) => setForm((f) => ({ ...f, labelDescription: e.target.value }))} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

export function VariantList({ variants }: { variants: Variant[] }) {
  if (!variants.length) return null;
  return (
    <ul className="space-y-2">
      {variants.map((v) => (
        <li key={v.code} className={v.chosen ? "rounded-md bg-success-soft p-2" : "p-0"}>
          <p>
            <span className="font-semibold">Variant {v.code}</span>
            {v.chosen && (
              <Badge tone="success" className="ml-2">
                Chosen by the customer
              </Badge>
            )}
            {v.description && <span className="ml-2 text-muted">{v.description}</span>}
          </p>
          <ul className="text-xs">
            {v.readings.map((m) => (
              <li key={m.index}>
                {m.colour ?? `Colour ${m.index + 1}`}: L* {m.labL}, a* {m.labA}, b* {m.labB}
                {m.compare && m.standard ? (
                  <span className="text-muted">
                    {" "}
                    · ΔE00 {m.compare.deltaE} to {m.standard.code} Rev {m.standard.revisionNo}
                    {m.compare.direction.length ? ` (${m.compare.direction.join(", ")})` : ""}{" "}
                    {m.compare.pass !== null && <Badge tone={m.compare.pass ? "success" : "warning"}>{m.compare.pass ? "Within tolerance" : "Outside tolerance"}</Badge>}
                  </span>
                ) : (
                  <span className="text-muted"> · no colour standard to compare with</span>
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** A shade printed on the sample card, measured per colour of the round's card. */
export function VariantDialog({ roundId, roundNo, colours, taken, onClose }: { roundId: string; roundNo: number; colours: { index: number; name: string }[]; taken: string[]; onClose: () => void }) {
  const next = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").find((c) => !taken.includes(c)) ?? "";
  const [form, setForm] = useState({ code: next, description: "" });
  const [lab, setLab] = useState<Record<number, { l: string; a: string; b: string }>>({});
  const readings = Object.entries(lab)
    .filter(([, v]) => v.l !== "" || v.a !== "" || v.b !== "")
    .map(([i, v]) => ({ index: Number(i), labL: Number(v.l), labA: Number(v.a), labB: Number(v.b) }));
  const set = (i: number, k: "l" | "a" | "b", value: string) => setLab((x) => ({ ...x, [i]: { l: x[i]?.l ?? "", a: x[i]?.a ?? "", b: x[i]?.b ?? "", [k]: value } }));
  return (
    <FormDialog
      title={`Colour variant of round ${roundNo}`}
      description="One shade printed on the sample card. Measure the colours you changed; the customer chooses one variant when they answer, and its colours become the new colour standard targets."
      size="lg"
      confirmLabel="Add variant"
      done="Variant added."
      refresh={REFRESH}
      onClose={onClose}
      onSave={() => api.post(`/samples/rounds/${roundId}/variants`, { ...form, readings })}
    >
      {(field) => (
        <>
          <Field label="Variant" required error={field("code")} hint="A, B, C … as printed on the card">
            {(p) => <Input {...p} value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))} />}
          </Field>
          <Field label="Description" error={field("description")}>
            {(p) => <Input {...p} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="e.g. 5 % lighter" />}
          </Field>
          <fieldset className="sm:col-span-2">
            <legend className="mb-1 text-sm font-medium">Measured L*a*b*</legend>
            {field("readings") && <p className="mb-1 text-xs text-danger">{field("readings")}</p>}
            <div className="divide-y divide-line rounded-md border border-line">
              {colours.map((c) => (
                <div key={c.index} className="grid grid-cols-[minmax(0,1fr)_5rem_5rem_5rem] items-center gap-2 px-2 py-1.5 text-sm">
                  <span className="min-w-0 truncate">{c.name}</span>
                  {(["l", "a", "b"] as const).map((k) => (
                    <Input key={k} aria-label={`${c.name} ${k}*`} placeholder={`${k.toUpperCase()}*`} inputMode="decimal" value={lab[c.index]?.[k] ?? ""} onChange={(e) => set(c.index, k, e.target.value)} />
                  ))}
                </div>
              ))}
            </div>
          </fieldset>
        </>
      )}
    </FormDialog>
  );
}

export const useSamplePeople = (enabled: boolean) =>
  useQuery({ queryKey: ["samples", "people"], queryFn: () => api.get<{ id: string; fullName: string }[]>("/samples/people"), enabled, staleTime: 60_000 });

