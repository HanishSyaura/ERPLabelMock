import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera } from "lucide-react";
import { useRef, useState } from "react";
import { Card } from "@/components/ui";
import { api, ApiError, qs, uploadFile } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import { fileUrl, thumbUrl } from "@/modules/bom/api";
import { useAuth } from "@/stores/auth";

/** Photo evidence of one inspection or NCR (server: qc/photos.routes.ts). Upload first, then attach. */
export type PhotoTarget = { inspectionId: string } | { processInspectionId: string } | { ncrId: string };
interface Photo {
  id: string;
  file: { id: string; name: string; previewKind: string; hasThumbnail: boolean };
  note: string | null;
  createdAt: string;
  createdBy: string | null;
}

const ADD_KEYS = ["qc.iqc.inspect", "qc.oqc.inspect", "qc.ipqc.inspect", "qc.ncr.manage"];

/** Upload photos taken now (camera on a phone / handheld) and attach them to the record. */
export async function attachPhotos(target: PhotoTarget, files: File[], note?: string) {
  if (!files.length) return;
  const ids: string[] = [];
  for (const f of files) ids.push((await uploadFile<{ file: { id: string } }>("/bom-files", f)).file.id);
  await api.post("/qc/photos", { ...target, fileIds: ids, note: note || null });
}

/** A camera button that keeps the chosen photos until the form is saved. */
export function PhotoPicker({ files, onChange, large }: { files: File[]; onChange: (f: File[]) => void; large?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      <input ref={input} type="file" accept="image/jpeg,image/png" capture="environment" multiple hidden onChange={(e) => (onChange([...files, ...Array.from(e.target.files ?? [])].slice(0, 10)), (e.target.value = ""))} />
      <button type="button" onClick={() => input.current?.click()} className={large ? "btn btn-xl h-14 w-full justify-start" : "btn btn-sm"}>
        <Camera className={large ? "size-6" : "size-4"} /> {files.length ? `${files.length} photo${files.length === 1 ? "" : "s"} – add another` : "Add a photo"}
      </button>
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <li key={i} className="flex items-center gap-1 rounded-md edge bg-surface px-2 py-1 text-sm">
              {f.name}
              <button type="button" className="text-muted" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Photos of a record, with "Add a photo" for those who may record. */
export function PhotoEvidence({ target, title = "Photos" }: { target: PhotoTarget; title?: string }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const key = ["qc", "photos", target];
  const list = useQuery({ queryKey: key, queryFn: () => api.get<Photo[]>(`/qc/photos${qs(target)}`) });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await attachPhotos(target, files);
      setFiles([]);
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The photo could not be saved.");
    } finally {
      setBusy(false);
    }
  };
  const may = ADD_KEYS.some((k) => can(k));
  if (!list.data?.length && !may) return null;
  return (
    <Card title={title}>
      {list.data?.length ? (
        <ul className="mb-3 flex flex-wrap gap-3">
          {list.data.map((p) => (
            <li key={p.id} className="w-32 text-xs">
              <a href={fileUrl(p.file.id)} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-md edge">
                {p.file.hasThumbnail ? <img src={thumbUrl(p.file.id)} alt={p.file.name} className="h-24 w-full object-cover" /> : <span className="block p-2">{p.file.name}</span>}
              </a>
              <span className="block text-muted">{[formatDateTime(p.createdAt), p.createdBy].filter(Boolean).join(", ")}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-sm text-muted">No photos yet.</p>
      )}
      {may && (
        <div className="flex flex-wrap items-start gap-2">
          <PhotoPicker files={files} onChange={setFiles} />
          {files.length > 0 && (
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void add()}>
              {busy && <span className="loading loading-spinner loading-xs" />} Save {files.length === 1 ? "photo" : "photos"}
            </button>
          )}
          {error && <p className="w-full text-sm text-danger">{error}</p>}
        </div>
      )}
    </Card>
  );
}
