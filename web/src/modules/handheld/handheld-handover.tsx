import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronRight, PenLine } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Badge, Spinner } from "@/components/ui";
import { api, ApiError, qs } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/utils";
import { HandoverFloorView, type HandoverFloor } from "@/modules/shopfloor/handover-floor";
import { useProcesses } from "@/modules/planning/api";
import { useAuth } from "@/stores/auth";
import { Alert, FormScreen, TextInput } from "./handheld-app";
import { ModuleBand } from "./handheld-home";

/** Handheld › Production › Shift handover: read and receive the last one, or write one. Same API as the desktop page. */

interface Handover {
  id: string;
  day: string;
  shift: { id: string; name: string };
  area: string | null;
  notes: string;
  floor: HandoverFloor;
  givenAt: string;
  givenBy: string | null;
  mine: boolean;
  receivedAt: string | null;
  receivedBy: string | null;
  receivedNote: string | null;
}
interface FloorAnswer {
  day: string;
  shiftId: string | null;
  shifts: { id: string; name: string; startTime: string; endTime: string }[];
  snapshot: HandoverFloor | null;
}

function Saved({ text }: { text: string }) {
  return (
    <div role="status" className="alert alert-success text-base">
      <CheckCircle2 className="size-5" /> {text}
    </div>
  );
}

function ErrorBox({ error }: { error: ApiError | null }) {
  if (!error) return null;
  return (
    <Alert tone="danger">
      <p>{error.message}</p>
      {error.issues.map((i) => (
        <p key={i.path}>• {i.message}</p>
      ))}
    </Alert>
  );
}

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Something went wrong."));

export function HandheldHandover() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const qc = useQueryClient();
  const record = can("shopfloor.handover.record");
  const list = useQuery({ queryKey: ["handovers", "hh"], queryFn: () => api.get<Handover[]>(`/shopfloor/handovers${qs({ open: "1", page: 1, pageSize: 10 })}`) });
  // Already received: still readable on the floor (an operator who comes in after the shift leader received it).
  const recent = useQuery({ queryKey: ["handovers", "hh", "recent"], queryFn: () => api.get<Handover[]>(`/shopfloor/handovers${qs({ page: 1, pageSize: 10 })}`) });
  const received = (recent.data ?? []).filter((h) => h.receivedAt).slice(0, 5);
  const [open, setOpen] = useState<Handover | null>(null);
  const [writing, setWriting] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const finished = (text: string) => {
    setDone(text);
    setOpen(null);
    setWriting(false);
    void qc.invalidateQueries({ queryKey: ["handovers"] });
  };

  if (writing) return <WriteForm onCancel={() => setWriting(false)} onDone={() => finished("Handover saved. The next shift sees it in the notifications.")} />;
  if (open) return <ReadForm h={open} record={record} onCancel={() => setOpen(null)} onDone={() => finished(`${open.shift.name}, ${formatDate(open.day)} received.`)} />;

  return (
    <div className="space-y-4">
      <ModuleBand module="production" title="Shift handover" onBack={() => navigate("/hh/module/production")} />
      {done && <Saved text={done} />}
      {record && (
        <button type="button" className="btn btn-primary btn-xl h-14 w-full justify-start" onClick={() => (setDone(null), setWriting(true))}>
          <PenLine className="size-6" /> Write a handover
        </button>
      )}
      <h2 className="text-lg font-semibold">Not received yet</h2>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <Alert tone="danger">{(list.error as Error).message}</Alert>
      ) : !list.data.length ? (
        <p className="text-base text-muted">Every handover was received.</p>
      ) : (
        <div className="grid gap-2">
          {list.data.map((h) => (
            <Row key={h.id} h={h} onOpen={() => (setDone(null), setOpen(h))} />
          ))}
        </div>
      )}
      {received.length > 0 && (
        <>
          <h2 className="text-lg font-semibold">Received recently</h2>
          <div className="grid gap-2">
            {received.map((h) => (
              <Row key={h.id} h={h} onOpen={() => (setDone(null), setOpen(h))} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Row({ h, onOpen }: { h: Handover; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-h-16 w-full items-center gap-3 rounded-md edge press bg-surface p-3 text-left">
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-semibold">
          {h.shift.name}, {formatDate(h.day)}
          {h.area && `, ${h.area}`}
        </span>
        <span className="line-clamp-2 block text-sm text-muted">{h.notes}</span>
        <span className="block text-xs text-muted">
          {h.givenBy}, {formatDateTime(h.givenAt)}
          {h.receivedAt && ` · received by ${h.receivedBy ?? "—"}`}
        </span>
      </span>
      {h.mine && <Badge tone="neutral">Yours</Badge>}
      <ChevronRight className="size-6 text-muted" />
    </button>
  );
}

function ReadForm({ h, record, onCancel, onDone }: { h: Handover; record: boolean; onCancel: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const receive = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.post(`/shopfloor/handovers/${h.id}/receive`, { note: note.trim() || null });
      onDone();
    } catch (e) {
      setError(asApiError(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <FormScreen title={`${h.shift.name}, ${formatDate(h.day)}${h.area ? `, ${h.area}` : ""}`} subtitle={`From ${h.givenBy ?? "—"}, ${formatDateTime(h.givenAt)}`} onCancel={onCancel}>
      <p className="rounded-md edge bg-surface p-3 text-lg whitespace-pre-line">{h.notes}</p>
      <div className="rounded-md edge bg-surface p-3">
        <HandoverFloorView floor={h.floor} links={false} />
      </div>
      {h.receivedAt ? (
        <p className="text-base text-muted">
          Received by {h.receivedBy ?? "—"}, {formatDateTime(h.receivedAt)}
          {h.receivedNote && `: ${h.receivedNote}`}
        </p>
      ) : record && !h.mine ? (
        <>
          <TextInput label="Note (optional)" value={note} onChange={setNote} />
          <ErrorBox error={error} />
          <button type="button" className="btn btn-primary btn-xl h-14 w-full" disabled={saving} onClick={() => void receive()}>
            {saving && <span className="loading loading-spinner" />} I have read it, receive
          </button>
        </>
      ) : (
        <p className="text-base text-muted">{h.mine ? "Somebody from the next shift receives it." : "You may read it; receiving needs the right to record handovers."}</p>
      )}
    </FormScreen>
  );
}

function WriteForm({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const [shiftId, setShiftId] = useState("");
  const floor = useQuery({ queryKey: ["handovers", "floor", "hh", shiftId], queryFn: () => api.get<FloorAnswer>(`/shopfloor/handovers/floor${qs({ shiftId })}`), staleTime: 0, placeholderData: (prev) => prev });
  const [notes, setNotes] = useState("");
  const [area, setArea] = useState("");
  const processes = useProcesses("ACTIVE");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const chosen = shiftId || floor.data?.shiftId || "";
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.post("/shopfloor/handovers", { day: floor.data?.day, shiftId: chosen, area: area || null, notes });
      onDone();
    } catch (e) {
      setError(asApiError(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <FormScreen title="Write a shift handover" subtitle={floor.data ? `Day ${formatDate(floor.data.day)}` : undefined} onCancel={onCancel}>
      <label className="block">
        <span className="mb-1 block text-base font-medium">Shift that leaves</span>
        <select value={chosen} onChange={(e) => setShiftId(e.target.value)} className="select h-14 w-full text-lg">
          <option value="">Choose…</option>
          {floor.data?.shifts.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.startTime}–{s.endTime})
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="mb-1 block text-base font-medium">Area</span>
        <select value={area} onChange={(e) => setArea(e.target.value)} className="select h-14 w-full text-lg">
          <option value="">Whole floor</option>
          {processes.data?.map((p) => (
            <option key={p.id} value={p.name}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="mb-1 block text-base font-medium">What the next shift must know</span>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={5} maxLength={2000} className="textarea w-full text-lg" />
      </label>
      <details className="rounded-md edge bg-surface p-3">
        <summary className="cursor-pointer text-base font-medium">Added automatically</summary>
        <div className="mt-3">{floor.data?.snapshot ? <HandoverFloorView floor={floor.data.snapshot} links={false} /> : floor.isPending ? <Spinner /> : <p className="text-sm text-muted">Choose a shift that has started.</p>}</div>
      </details>
      <ErrorBox error={error} />
      <button type="button" className="btn btn-primary btn-xl h-14 w-full" disabled={saving || !notes.trim() || !chosen} onClick={() => void save()}>
        {saving && <span className="loading loading-spinner" />} Hand over
      </button>
    </FormScreen>
  );
}
