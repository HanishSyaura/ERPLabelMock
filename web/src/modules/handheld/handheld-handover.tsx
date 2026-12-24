import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, PenLine } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Badge, Button, Spinner } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/utils";
import { HandoverFloorView, type HandoverFloor } from "@/modules/shopfloor/handover-floor";
import { useProcesses } from "@/modules/planning/api";
import { useAuth } from "@/stores/auth";
import { ScreenTitle, useListPath } from "./handheld-home";
import { TxButton, TxError, useTransaction } from "./transaction";
import { Actions, Alert, allowLeave, FormScreen, Panel, RowButton, Section, TextInput } from "./ui";
import { useSteps } from "./use-params";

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

export function HandheldHandover() {
  const listPath = useListPath("production");
  const navigate = useNavigate();
  const { can } = useAuth();
  const qc = useQueryClient();
  const steps = useSteps();
  const record = can("shopfloor.handover.record");
  const list = useQuery({ queryKey: ["handovers", "hh"], queryFn: () => api.get<Handover[]>(`/shopfloor/handovers${qs({ open: "1", page: 1, pageSize: 10 })}`) });
  // Already received: still readable on the floor (an operator who comes in after the shift leader received it).
  const recent = useQuery({ queryKey: ["handovers", "hh", "recent"], queryFn: () => api.get<Handover[]>(`/shopfloor/handovers${qs({ page: 1, pageSize: 10 })}`) });
  const received = (recent.data ?? []).filter((h) => h.receivedAt).slice(0, 5);
  const [done, setDone] = useState<string | null>(null);
  const openId = steps.params.get("id");
  const open = openId ? [...(list.data ?? []), ...(recent.data ?? [])].find((h) => h.id === openId) : undefined;
  const back = () => steps.back("do", "id");
  const finished = (text: string) => {
    allowLeave();
    setDone(text);
    back();
    void qc.invalidateQueries({ queryKey: ["handovers"] });
    void qc.invalidateQueries({ queryKey: ["hh"] });
  };

  if (steps.params.get("do") === "write" && record) return <WriteForm onCancel={back} onDone={() => finished("Handover saved. The next shift sees it in the notifications.")} />;
  if (open) return <ReadForm h={open} record={record} onCancel={back} onDone={() => finished(`${open.shift.name}, ${formatDate(open.day)} received.`)} />;

  const show = (h: Handover) => <Row key={h.id} h={h} onOpen={() => (setDone(null), steps.open({ id: h.id }))} />;
  return (
    <div className="space-y-5">
      <ScreenTitle icon={ClipboardList} title="Shift handover" onBack={() => navigate(listPath)} />
      {done && <Alert tone="success">{done}</Alert>}
      {record && (
        <Button size="xl" variant="primary" className="w-full" icon={<PenLine className="size-6" />} onClick={() => (setDone(null), steps.open({ do: "write" }))}>
          Write a handover
        </Button>
      )}
      <div className="grid items-start gap-5 md:grid-cols-2">
        <Section title="Not received yet">
          {list.data ? list.data.length ? list.data.map(show) : <p className="text-base text-muted">Every handover was received.</p> : list.error ? <Alert tone="danger">{(list.error as Error).message}</Alert> : <Spinner />}
        </Section>
        {received.length > 0 && <Section title="Received recently">{received.map(show)}</Section>}
      </div>
    </div>
  );
}

const Row = ({ h, onOpen }: { h: Handover; onOpen: () => void }) => (
  <RowButton
    title={`${h.shift.name}, ${formatDate(h.day)}${h.area ? `, ${h.area}` : ""}`}
    sub={
      <>
        <span className="line-clamp-2 block text-text">{h.notes}</span>
        <span className="block">
          {h.givenBy}, {formatDateTime(h.givenAt)}
          {h.receivedAt && `, received by ${h.receivedBy ?? "—"}`}
        </span>
      </>
    }
    aside={h.mine && <Badge tone="neutral">Yours</Badge>}
    onClick={onOpen}
  />
);

function ReadForm({ h, record, onCancel, onDone }: { h: Handover; record: boolean; onCancel: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const tx = useTransaction();
  const receive = () => tx.run(`/shopfloor/handovers/${h.id}/receive`, { note: note.trim() || null }, onDone);
  const mayReceive = !h.receivedAt && record && !h.mine;
  return (
    <FormScreen title={`${h.shift.name}, ${formatDate(h.day)}${h.area ? `, ${h.area}` : ""}`} subtitle={`From ${h.givenBy ?? "—"}, ${formatDateTime(h.givenAt)}`} onCancel={onCancel} cancelLabel="Back" dirty={!!note}>
      <Panel>
        <p className="text-lg whitespace-pre-line">{h.notes}</p>
      </Panel>
      <Panel>
        <HandoverFloorView floor={h.floor} links={false} />
      </Panel>
      {h.receivedAt ? (
        <p className="text-base text-muted">
          Received by {h.receivedBy ?? "—"}, {formatDateTime(h.receivedAt)}
          {h.receivedNote && `: ${h.receivedNote}`}
        </p>
      ) : (
        !mayReceive && <p className="text-base text-muted">{h.mine ? "Somebody from the next shift receives it." : "You may read it; receiving needs the right to record handovers."}</p>
      )}
      {mayReceive && (
        <>
          <TextInput label="Note (optional)" value={note} onChange={setNote} />
          <TxError tx={tx} onRetry={receive} />
          <Actions>
            <TxButton tx={tx} size="xl" variant="primary" className="flex-1" onClick={receive}>
              I have read it, receive
            </TxButton>
          </Actions>
        </>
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
  const tx = useTransaction();
  const chosen = shiftId || floor.data?.shiftId || "";
  const save = () => tx.run("/shopfloor/handovers", { day: floor.data?.day, shiftId: chosen, area: area || null, notes }, onDone);
  return (
    <FormScreen title="Write a shift handover" subtitle={floor.data ? `Day ${formatDate(floor.data.day)}` : undefined} onCancel={onCancel} dirty={!!notes.trim()}>
      {floor.error && !floor.data && <Alert tone="danger">{(floor.error as Error).message}</Alert>}
      <label className="block">
        <span className="mb-1.5 block text-base font-medium">Shift that leaves</span>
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
        <span className="mb-1.5 block text-base font-medium">Area</span>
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
        <span className="mb-1.5 block text-base font-medium">What the next shift must know</span>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={5} maxLength={2000} className="textarea w-full text-lg" />
      </label>
      <details className="rounded-box border border-edge bg-base-100 p-3">
        <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium">Added automatically</summary>
        <div className="mt-3">{floor.data?.snapshot ? <HandoverFloorView floor={floor.data.snapshot} links={false} /> : floor.isPending ? <Spinner /> : <p className="text-sm text-muted">Choose a shift that has started.</p>}</div>
      </details>
      <TxError tx={tx} onRetry={save} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!notes.trim() || !chosen} onClick={save}>
          Hand over
        </TxButton>
      </Actions>
    </FormScreen>
  );
}
