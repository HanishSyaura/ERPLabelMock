import { CustomerSelect } from "@/modules/master-data/reference-pickers";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { Tabs } from "@/components/common";
import { Button, Checkbox, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { useBom, useNextPartCode, useUoms, type BomDetail, type ComponentLine, type DuplicateWarning } from "./api";
import { ArtworkDetailFields, detailBody, detailText, detailValues, NEW_ARTWORK_DETAILS } from "./artwork-details";
import { ArtworkDropzone, ArtworkPreview, DuplicateWarnings, type UploadResult } from "./artwork";
import { PartCodeChooser } from "./part-code-chooser";
import { MaterialPicker, type PickedMaterial } from "./material-picker";
import { ReasonCodeSelect, type ReasonOption } from "@/modules/planning/reason-select";

/** Refresh every BOM query (list, detail, revisions, history). */
function useBomMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ["boms"] }), qc.invalidateQueries({ queryKey: ["products"] })]) });
}

/** Field errors go to the form; everything else to a toast. Returns the ApiError for special codes. */
function useErrorRouting() {
  const toast = useToast();
  const [error, setError] = useState<ApiError | null>(null);
  const handle = (e: unknown) => {
    if (e instanceof ApiError && e.issues.length) setError(e);
    else toast.error(e);
  };
  return { error, setError, handle };
}

function useDebouncedDuplicateCheck(labelDescription: string, excludeBomId?: string) {
  const [warnings, setWarnings] = useState<DuplicateWarning[]>([]);
  useEffect(() => {
    const text = labelDescription.trim();
    if (text.length < 3) return setWarnings([]);
    const t = setTimeout(() => {
      api
        .post<DuplicateWarning[]>("/boms/duplicate-check", { labelDescription: text, excludeBomId })
        .then(setWarnings)
        .catch(() => setWarnings([]));
    }, 400);
    return () => clearTimeout(t);
  }, [labelDescription, excludeBomId]);
  return warnings;
}

const NoteField = ({ value, onChange, label = "Change note", hint, required, error }: { value: string; onChange: (v: string) => void; label?: string; hint?: string; required?: boolean; error?: string }) => (
  <Field label={label} hint={hint ?? "Optional. Shown in the revision history."} required={required} error={error}>
    {(p) => <Input {...p} value={value} maxLength={500} onChange={(e) => onChange(e.target.value)} />}
  </Field>
);

// ---------------------------------------------------------------------------

/**
 * The Part Code window: a new label, or new artwork for an existing Part Code
 * (chosen first). `onCreated`: used inside New Master Card, which needs a new
 * code only and carries on with it.
 */
export function PartCodeDialog({ onClose }: { onClose: () => void }) {
  const { can } = useAuth();
  const canUpdate = can("bom.artwork.upload");
  const [mode, setMode] = useState<"new" | "update">(can("bom.create") ? "new" : "update");
  const [bomId, setBomId] = useState("");
  const bom = useBom(bomId, !!bomId);
  const tabs =
    can("bom.create") && canUpdate ? (
      <Tabs<"new" | "update">
        value={mode}
        onChange={(m) => {
          setMode(m);
          setBomId("");
        }}
        tabs={[
          { id: "new", label: "New Part Code" },
          { id: "update", label: "Update artwork" },
        ]}
      />
    ) : null;
  if (mode === "new") return <NewFatherCodeDialog onClose={onClose} top={tabs} />;
  if (bomId && bom.data) return <UpdateArtworkDialog bom={bom.data} onClose={onClose} onBack={() => setBomId("")} />;
  return (
    <Dialog open onClose={onClose} size="lg" title="Update artwork" description="Choose the Part Code first." footer={<Button onClick={onClose}>Cancel</Button>}>
      {tabs}
      {bom.error && <p className="mb-2 text-sm text-danger">{bom.error.message}</p>}
      <PartCodeChooser value={bomId} onChange={(b) => setBomId(b.id)} />
    </Dialog>
  );
}

export function NewFatherCodeDialog({
  onClose,
  onCreated,
  top,
  customer = "",
  intro = "Key in before creating the quotation.",
}: {
  onClose: () => void;
  onCreated?: (b: { id: string; fatherCode: string; labelDescription: string; customerCode: string }) => void;
  top?: ReactNode;
  /** Customer code to start with, when the page that opens the window already has one. */
  customer?: string;
  intro?: string;
}) {
  const toast = useToast();
  const navigate = useNavigate();
  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [description, setDescription] = useState("");
  const [customerCode, setCustomerCode] = useState(customer);
  const [details, setDetails] = useState(NEW_ARTWORK_DETAILS);
  const next = useNextPartCode(customerCode);
  const { error, handle } = useErrorRouting();
  const descWarnings = useDebouncedDuplicateCheck(description);
  const create = useBomMutation(() => api.post<{ id: string; fatherCode: string }>("/boms", { fileId: upload?.file.id, labelDescription: description, customerCode, ...detailBody(details) }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(undefined, {
      onSuccess: (bom) => {
        toast.success(`Part Code ${bom.fatherCode} created.`);
        if (onCreated) onCreated({ ...bom, labelDescription: description.trim(), customerCode });
        else navigate(`/bom/${bom.id}`);
      },
      onError: handle,
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="New Part Code"
      description={intro}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="new-father" loading={create.isPending} disabled={!upload}>
            Create Part Code
          </Button>
        </>
      }
    >
      {top}
      <form id="new-father" onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <p className="mb-1.5 text-sm font-medium">
            Artwork<span className="ml-0.5 text-danger">*</span>
          </p>
          <ArtworkDropzone value={upload} onChange={setUpload} error={error?.field("fileId")} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Customer" required error={error?.field("customerCode")}>
            {(p) => <CustomerSelect {...p} value={customerCode} onChange={setCustomerCode} />}
          </Field>
          <Field label="Part Code">{(p) => <Input {...p} readOnly tabIndex={-1} className="font-semibold" value={customerCode ? (next.data?.partCode ?? "") : ""} placeholder="Choose the customer first" />}</Field>
        </div>
        <Field label="Label description" required error={error?.field("labelDescription")}>
          {(p) => <Textarea {...p} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Mango Juice 500ml – Front Label" />}
        </Field>
        <ArtworkDetailFields value={details} onChange={setDetails} field={(path) => error?.field(path)} />
        <DuplicateWarnings warnings={descWarnings} />
      </form>
    </Dialog>
  );
}

/** New artwork file for an existing Part Code: only the file and a note; everything else stays as it is (user request 2026-12-23). */
function UpdateArtworkDialog({ bom, onClose, onBack }: { bom: BomDetail; onClose: () => void; onBack: () => void }) {
  const toast = useToast();
  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [note, setNote] = useState("");
  const { error, handle } = useErrorRouting();
  const save = useBomMutation(() =>
    api.patch<{ changed: boolean; artworkRevision: number }>(`/boms/${bom.id}/artwork`, { fileId: upload?.file.id, changeNote: note || null, expectedArtworkRevNo: bom.artwork.revisionNo }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, {
      onSuccess: (r) => {
        toast.success(r.changed ? `${bom.fatherCode}: artwork revision ${r.artworkRevision} saved.` : "This is the same file as the current artwork. Nothing was changed.");
        if (r.changed) onClose();
      },
      onError: handle,
    });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Update artwork – ${bom.fatherCode}`}
      description={bom.finishedPart ? "The Master Card uses the new artwork from its next revision." : undefined}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={onBack}>
            Choose another Part Code
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="update-artwork" loading={save.isPending} disabled={!upload}>
            Save
          </Button>
        </>
      }
    >
      <form id="update-artwork" onSubmit={submit} className="space-y-4" noValidate>
        <div className="text-sm">
          <p className="font-medium">{bom.labelDescription}</p>
          {detailText(bom.artwork) && <p className="text-muted">{detailText(bom.artwork)}</p>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <p className="mb-1.5 text-sm font-medium">Current artwork</p>
            <ArtworkPreview file={bom.artwork.file} height="h-44" />
          </div>
          <div className="min-w-0">
            <p className="mb-1.5 text-sm font-medium">
              New artwork<span className="ml-0.5 text-danger">*</span>
            </p>
            <ArtworkDropzone value={upload} onChange={setUpload} error={error?.field("fileId")} />
          </div>
        </div>
        <NoteField value={note} onChange={setNote} />
      </form>
    </Dialog>
  );
}

export function EditArtworkDialog({ bom, onClose }: { bom: BomDetail; onClose: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const canFile = can("bom.artwork.upload");
  const canDesc = can("bom.edit");
  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [description, setDescription] = useState(bom.labelDescription);
  const [details, setDetails] = useState(() => detailValues(bom.artwork));
  const [note, setNote] = useState("");
  const { error, handle } = useErrorRouting();
  const descWarnings = useDebouncedDuplicateCheck(description === bom.labelDescription ? "" : description, bom.id);
  const save = useBomMutation(() =>
    api.patch<{ changed: boolean; artworkRevision: number }>(`/boms/${bom.id}/artwork`, {
      ...(upload ? { fileId: upload.file.id } : {}),
      ...(canDesc ? { labelDescription: description, ...detailBody(details) } : {}),
      changeNote: note || null,
      expectedArtworkRevNo: bom.artwork.revisionNo,
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, {
      onSuccess: (r) => {
        toast.success(r.changed ? `Saved as artwork revision ${r.artworkRevision}. The material list is unchanged.` : "No changes to save – no new revision created.");
        onClose();
      },
      onError: handle,
    });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Edit artwork – ${bom.fatherCode}`}
      description={bom.finishedPart ? "Saved as a new artwork revision. The Master Card uses it from its next revision." : "Saved as a new artwork revision."}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="edit-artwork" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="edit-artwork" onSubmit={submit} className="space-y-4" noValidate>
        {canFile ? (
          <div>
            <p className="mb-1.5 text-sm font-medium">Artwork</p>
            {upload ? (
              <ArtworkDropzone value={upload} onChange={setUpload} />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="mb-1 text-xs text-muted">Current ({bom.artwork.file.originalName})</p>
                  <ArtworkPreview file={bom.artwork.file} height="h-40" />
                </div>
                <div>
                  <p className="mb-1 text-xs text-muted">Replace with (optional)</p>
                  <ArtworkDropzone value={null} onChange={setUpload} />
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted">You can change the label description. Replacing artwork needs the "Upload artwork" permission.</p>
        )}
        <Field label="Label description" required error={error?.field("labelDescription")} hint={canDesc ? undefined : "You don't have permission to change the description."}>
          {(p) => <Textarea {...p} value={description} disabled={!canDesc} maxLength={500} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <ArtworkDetailFields value={details} onChange={setDetails} field={(path) => error?.field(path)} disabled={!canDesc} />
        <DuplicateWarnings warnings={descWarnings} />
        <NoteField value={note} onChange={setNote} hint="Optional. Why the artwork or its details changed." />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------

interface DraftLine {
  key: number;
  material: PickedMaterial | null;
  quantity: string;
  uom: string;
  remarks: string;
}
const emptyLine = (key: number): DraftLine => ({ key, material: null, quantity: "", uom: "", remarks: "" });

export function AddSonCodesDialog({ bom, onClose }: { bom: BomDetail; onClose: () => void }) {
  const toast = useToast();
  const uoms = useUoms();
  const [lines, setLines] = useState<DraftLine[]>([emptyLine(1)]);
  const [note, setNote] = useState("");
  const [dupConfirm, setDupConfirm] = useState<{ message: string } | null>(null);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const { error, setError, handle } = useErrorRouting();
  const add = useBomMutation(() =>
    api.post<{ revisionNo: number; sonCodes: string[] }>(`/boms/${bom.id}/son-codes`, {
      lines: lines.map((l) => ({ materialId: l.material?.id, quantity: l.quantity || null, uom: l.uom || null, remarks: l.remarks || null })),
      changeNote: note || null,
      allowDuplicate,
      expectedComponentRevNo: bom.componentRevision?.revisionNo ?? 0,
    }),
  );
  const set = (key: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const lineError = (i: number, field: string) => error?.field(`lines.${i}.${field}`);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (lines.some((l) => !l.material)) {
      setError(new ApiError(422, "VALIDATION_FAILED", "", lines.flatMap((l, i) => (l.material ? [] : [{ path: `lines.${i}.materialId`, message: "Choose a material" }]))));
      return;
    }
    add.mutate(undefined, {
      onSuccess: (r) => {
        toast.success(`Added ${lines.map((l) => l.material!.code).join(", ")} – BOM revision ${r.revisionNo}. Artwork unchanged.`);
        onClose();
      },
      onError: (err) => {
        if (err instanceof ApiError && err.code === "DUPLICATE_COMPONENT") setDupConfirm({ message: err.message });
        else handle(err);
      },
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Add materials – ${bom.fatherCode}`}
      description="Pick materials from the material list; description and unit fill in automatically. All lines are saved as one BOM component revision."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="add-sons" loading={add.isPending}>
            Add {lines.length} material{lines.length === 1 ? "" : "s"}
          </Button>
        </>
      }
    >
      <form id="add-sons" onSubmit={submit} className="space-y-3" noValidate>
        {lines.map((l, i) => (
          <div key={l.key} className="rounded-lg border border-line p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-muted">Line {i + 1}</span>
              {lines.length > 1 && (
                <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label={`Remove line ${i + 1}`} />
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_7rem_7rem]">
              <div className="min-w-0">
                <p className="mb-1.5 text-sm font-medium">
                  Component / Material<span className="ml-0.5 text-danger">*</span>
                </p>
                <MaterialPicker value={l.material} autoFocus={i === lines.length - 1 && !l.material} invalid={!!lineError(i, "materialId")} onChange={(m) => set(l.key, { material: m, uom: m.uom })} />
                {lineError(i, "materialId") && <p className="mt-1 text-xs text-danger">{lineError(i, "materialId")}</p>}
              </div>
              <Field label="Quantity" error={lineError(i, "quantity")}>
                {(p) => <Input {...p} inputMode="decimal" value={l.quantity} placeholder="Optional" onChange={(e) => set(l.key, { quantity: e.target.value })} />}
              </Field>
              <Field label="Unit" error={lineError(i, "uom")}>
                {(p) => (
                  <Select {...p} value={l.uom} onChange={(e) => set(l.key, { uom: e.target.value })}>
                    <option value="">—</option>
                    {uoms.data?.map((u) => (
                      <option key={u.code} value={u.code}>
                        {u.code}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <Field label="Remarks" className="mt-3" error={lineError(i, "remarks")}>
              {(p) => <Input {...p} value={l.remarks} maxLength={500} placeholder="Optional" onChange={(e) => set(l.key, { remarks: e.target.value })} />}
            </Field>
          </div>
        ))}
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setLines((ls) => [...ls, emptyLine(Math.max(...ls.map((x) => x.key)) + 1)])}>
          Add another line
        </Button>
        <NoteField value={note} onChange={setNote} />
        {dupConfirm && (
          <div className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
            <p className="flex items-start gap-1.5 font-medium text-warning">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {dupConfirm.message}
            </p>
            <div className="mt-2">
              <Checkbox label="Yes, this component is needed more than once in this BOM" checked={allowDuplicate} onChange={(e) => setAllowDuplicate(e.target.checked)} />
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}

export function EditSonCodeDialog({ bom, line, onClose }: { bom: BomDetail; line: ComponentLine; onClose: () => void }) {
  const toast = useToast();
  const uoms = useUoms();
  const [material, setMaterial] = useState<PickedMaterial>({ id: line.materialId, code: line.materialCode, description: line.materialDescription, uom: line.uom ?? "" });
  const [quantity, setQuantity] = useState(line.quantity ?? "");
  const [uom, setUom] = useState(line.uom ?? "");
  const [remarks, setRemarks] = useState(line.remarks ?? "");
  const [note, setNote] = useState("");
  const [dup, setDup] = useState<string | null>(null);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const { error, handle } = useErrorRouting();
  const save = useBomMutation(() =>
    api.patch<{ revisionNo: number; changed: boolean }>(`/boms/${bom.id}/son-codes/${line.sonCodeId}`, {
      ...(material.id !== line.materialId ? { materialId: material.id } : {}),
      quantity: quantity || null,
      uom: uom || null,
      remarks: remarks || null,
      changeNote: note || null,
      allowDuplicate,
      expectedComponentRevNo: bom.componentRevision?.revisionNo ?? 0,
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, {
      onSuccess: (r) => {
        toast.success(r.changed ? `${material.code} saved – BOM component revision ${r.revisionNo}.` : "No changes to save – no new revision created.");
        onClose();
      },
      onError: (err) => (err instanceof ApiError && err.code === "DUPLICATE_COMPONENT" ? setDup(err.message) : handle(err)),
    });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${line.materialCode}`}
      description="Saving creates a new BOM component revision. The previous list is kept."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="edit-son" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="edit-son" onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <p className="mb-1.5 text-sm font-medium">Component / Material</p>
          <MaterialPicker
            value={material}
            onChange={(m) => {
              setMaterial(m);
              setUom(m.uom);
            }}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Quantity" error={error?.field("quantity")}>
            {(p) => <Input {...p} inputMode="decimal" value={quantity} placeholder="Optional" onChange={(e) => setQuantity(e.target.value)} />}
          </Field>
          <Field label="Unit" error={error?.field("uom")}>
            {(p) => (
              <Select {...p} value={uom} onChange={(e) => setUom(e.target.value)}>
                <option value="">—</option>
                {uoms.data?.map((u) => (
                  <option key={u.code} value={u.code}>
                    {u.code} – {u.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Remarks" error={error?.field("remarks")}>
          {(p) => <Input {...p} value={remarks} maxLength={500} onChange={(e) => setRemarks(e.target.value)} />}
        </Field>
        <NoteField value={note} onChange={setNote} />
        {dup && (
          <div className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
            <p className="font-medium text-warning">{dup}</p>
            <div className="mt-2">
              <Checkbox label="Yes, keep this component twice" checked={allowDuplicate} onChange={(e) => setAllowDuplicate(e.target.checked)} />
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}

/** Confirm + note dialog shared by Remove Component Code, Restore revision and Activate / Deactivate. */
export function NoteConfirmDialog({
  title,
  message,
  confirmLabel,
  tone = "primary",
  noteLabel = "Reason",
  run,
  success,
  onClose,
  reasons,
  noteRequired,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  tone?: "primary" | "danger";
  noteLabel?: string;
  run: (note: string | null, reasonCodeId: string | null) => Promise<unknown>;
  success: string;
  onClose: () => void;
  /** Reason Code master entries to pick from (optional). */
  reasons?: ReasonOption[];
  /** The note must be given (the server refuses without one); shown as required, not "Optional". */
  noteRequired?: boolean;
}) {
  const toast = useToast();
  const [note, setNote] = useState("");
  // A field error from the server goes under the note, not only in a toast.
  const [noteError, setNoteError] = useState<string | undefined>();
  const [reasonCodeId, setReasonCodeId] = useState("");
  const m = useBomMutation((n: string | null) => run(n, reasonCodeId || null));
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={title}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant={tone === "danger" ? "danger" : "primary"}
            loading={m.isPending}
            onClick={() =>
              m.mutate(note.trim() || null, {
                onSuccess: () => {
                  toast.success(success);
                  onClose();
                },
                onError: (e) => {
                  const issue = e instanceof ApiError ? e.issues.find((i) => ["note", "reason"].includes(i.path)) : undefined;
                  if (issue) setNoteError(issue.message);
                  else toast.error(e);
                },
              })
            }
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-sm">{message}</p>
      {!!reasons?.length && (
        <div className="mb-3">
        <ReasonCodeSelect
          reasons={reasons}
          value={reasonCodeId}
          onPick={(r) => {
            setReasonCodeId(r?.id ?? "");
            if (r && !note.trim()) setNote(r.description);
          }}
        />
        </div>
      )}
      <NoteField value={note} onChange={(v) => (setNote(v), setNoteError(undefined))} label={noteLabel} required={noteRequired} error={noteError} hint={noteRequired ? "Recorded in the history." : "Optional. Recorded in the history."} />
    </Dialog>
  );
}
