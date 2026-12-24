import { attachPhotos, PhotoPicker } from "@/modules/qc/photos";
import { useQuery } from "@tanstack/react-query";
import { Disc3, Hand, MoveRight, Play, Unlock } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Badge, Button, Spinner, type Tone } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDate, formatQty } from "@/lib/utils";
import { useInspectionTemplates } from "@/modules/qc/api";
import { useAuth } from "@/stores/auth";
import { ScreenTitle, useListPath } from "./handheld-home";
import { ScanBox } from "./scan-box";
import { TxButton, TxError, useTransaction } from "./transaction";
import type { Session } from "./types";
import { Actions, Alert, allowLeave, Big, CheckCard, FormScreen, NumberInput, Panel, PassTiles, QtyInput, RowButton, TextInput, Tile } from "./ui";
import { useSteps } from "./use-params";

/*
 * Floor work on the handheld besides output: first article and in-process
 * inspection, rolls, ink issued to the running job and the print tools of the
 * job. Same endpoints and rules as the desktop pages; nothing is decided here.
 */

type Answer = { pass?: boolean; value?: string };
const toNumber = (v?: string) => (v?.trim() ? Number(v) : null);

/* ---------- First article / in-process inspection ---------- */
export function InspectForm({ session, onCancel, onDone }: { session: Session; onCancel: () => void; onDone: (title: string, lines: string[], ok: boolean) => void }) {
  const templates = useInspectionTemplates({ type: "IPQC", status: "ACTIVE", workOrderId: session.workOrder.id });
  const firstArticle = session.firstArticle.required && !session.firstArticle.passed;
  const [kind, setKind] = useState<"FIRST_ARTICLE" | "IN_PROCESS">(firstArticle ? "FIRST_ARTICLE" : "IN_PROCESS");
  const [templateId, setTemplateId] = useState("");
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  const [remarks, setRemarks] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const tx = useTransaction();
  const list = templates.data ?? [];
  const template = list.find((t) => t.id === templateId) ?? (list.length === 1 ? list[0] : undefined);
  const items = template?.items ?? [];
  const save = () =>
    tx.run(
      "/qc/process-inspections",
      { kind, sessionId: session.sessionId, templateId: template?.id ?? null, results: items.map((_, index) => ({ index, pass: answers[index]?.pass ?? null, value: toNumber(answers[index]?.value), note: "" })), readings: [], remarks },
      async (r: { id: string; inspNo: string; result: string }) => {
        const ok = r.result === "PASS";
        const photoNote = await attachPhotos({ processInspectionId: r.id }, photos).then(
          () => (photos.length ? [`${photos.length} photo${photos.length === 1 ? "" : "s"} saved.`] : []),
          () => ["The inspection is saved, but the photos were not. Add them on the In-Process Inspection page."],
        );
        onDone(`${r.inspNo} ${ok ? "passed" : "failed"}`, [...(ok ? (kind === "FIRST_ARTICLE" ? ["Good output can be recorded now."] : []) : ["Tell your supervisor. Good output waits for a passed first article."]), ...photoNote], ok);
      },
    );
  return (
    <FormScreen title={kind === "FIRST_ARTICLE" ? "First article" : "In-process check"} subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel} dirty={Object.keys(answers).length > 0 || !!remarks || photos.length > 0}>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="Kind of inspection">
        {(["FIRST_ARTICLE", "IN_PROCESS"] as const).map((k) => (
          <Tile key={k} on={kind === k} onClick={() => setKind(k)} className="text-center">
            {k === "FIRST_ARTICLE" ? "First article" : "In-process check"}
          </Tile>
        ))}
      </div>
      {templates.isPending && <Spinner />}
      {list.length > 1 && (
        <fieldset>
          <legend className="mb-2 text-base font-semibold">Check list</legend>
          <div className="grid gap-2">
            {list.map((t) => (
              <Tile key={t.id} on={template?.id === t.id} onClick={() => (setTemplateId(t.id), setAnswers({}))}>
                {t.name}
              </Tile>
            ))}
          </div>
        </fieldset>
      )}
      {templates.data && !list.length && <Alert tone="info">No in-process check list is set up. The result is recorded without checks.</Alert>}
      <ol className="space-y-3">
        {items.map((c, i) => {
          const a = answers[i] ?? {};
          const set = (patch: Answer) => setAnswers((all) => ({ ...all, [i]: { ...all[i], ...patch } }));
          const limits = [c.cardField && c.target ? `target ${c.target}` : null, c.min != null ? `min ${c.min}` : null, c.max != null ? `max ${c.max}` : null].filter(Boolean).join(", ");
          return (
            <CheckCard key={i} label={c.label} required={c.required} limits={limits && `${limits}${c.unit ? ` ${c.unit}` : ""}`}>
              {c.kind === "MEASURE" ? (
                <div className="mt-2">
                  <NumberInput aria-label={c.label} value={a.value ?? ""} onChange={(value) => set({ value })} unit={c.unit} negative />
                </div>
              ) : (
                <PassTiles label={c.label} value={a.pass} onChange={(pass) => set({ pass })} />
              )}
            </CheckCard>
          );
        })}
      </ol>
      <TextInput label="Note (optional)" value={remarks} onChange={setRemarks} />
      <PhotoPicker files={photos} onChange={setPhotos} large />
      <p className="text-sm text-muted">Colour readings are recorded on the In-Process Inspection page.</p>
      <TxError tx={tx} onRetry={save} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" onClick={save}>
          Save result
        </TxButton>
      </Actions>
    </FormScreen>
  );
}

/* ---------- Register rolls from the good output of this step ---------- */
interface JobRolls {
  uom: string;
  steps: { id: string; seq: number; process: string; good: string; unassigned: string }[];
}
export function RollsForm({ session, onCancel, onDone }: { session: Session; onCancel: () => void; onDone: (title: string, lines: string[]) => void }) {
  const job = useQuery({ queryKey: ["hh", "rolls", session.workOrder.id], queryFn: () => api.get<JobRolls>(`/rolls/job/${session.workOrder.id}`) });
  const step = job.data?.steps.find((s) => s.seq === session.process.seq);
  const [qty, setQty] = useState("");
  const [count, setCount] = useState("1");
  const [location, setLocation] = useState("");
  const tx = useTransaction();
  const save = () =>
    tx.run("/rolls", { woProcessId: step?.id ?? "", qty, count: Number(count) || 1, location: location.trim() || null, remarks: null }, (r: { rolls: { rollNo: string }[] }) =>
      onDone(`${r.rolls.length} roll${r.rolls.length === 1 ? "" : "s"} registered`, [r.rolls.map((x) => x.rollNo).join(", "), "Write the roll numbers on the cores."]),
    );
  return (
    <FormScreen title="Register rolls" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel} dirty={!!qty || !!location}>
      {job.isPending && <Spinner />}
      {job.error && <Alert tone="danger">{(job.error as Error).message}</Alert>}
      {step && (
        <p className="text-base">
          Good output not on a roll yet: <span className="font-bold">{formatQty(step.unassigned)}</span> {job.data!.uom}
        </p>
      )}
      <QtyInput label="Quantity on each roll" value={qty} onChange={setQty} unit={session.workOrder.uom} autoFocus />
      <QtyInput label="Number of rolls" value={count} onChange={(v) => setCount(v.replace(/\D/g, ""))} unit="rolls" />
      <TextInput label="Where they go (optional)" value={location} onChange={setLocation} hint="Warehouse / location, e.g. WIP/A1" />
      <TxError tx={tx} onRetry={save} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!step || !Number(qty) || !Number(count)} onClick={save}>
          Register rolls
        </TxButton>
      </Actions>
    </FormScreen>
  );
}

/* ---------- Issue an ink batch to the running job ---------- */
interface InkBatch {
  id: string;
  batchNo: string;
  name: string;
  uom: string;
  balanceQty: string;
  expiryDate: string | null;
  expired: boolean;
  colour: { code: string; name: string } | null;
}
export function InkIssueForm({ session, onCancel, onDone }: { session: Session; onCancel: () => void; onDone: (title: string, lines: string[]) => void }) {
  const [search, setSearch] = useState("");
  const batches = useQuery({ queryKey: ["hh", "ink", search], queryFn: () => api.get<InkBatch[]>(`/ink/batches${qs({ q: search || undefined, left: "1", page: 1, pageSize: 20 })}`) });
  const [picked, setPicked] = useState<InkBatch | null>(null);
  const [qty, setQty] = useState("");
  const tx = useTransaction();
  const save = () =>
    picked &&
    tx.run(`/ink/batches/${picked.id}/transactions`, { type: "ISSUE", qty, workOrderId: session.workOrder.id, remarks: `To ${session.process.name}` }, () =>
      onDone("Ink issued", [`${formatQty(qty)} ${picked.uom} of ${picked.batchNo} (${picked.name}) to ${session.workOrder.woNo}.`]),
    );
  return (
    <FormScreen title="Issue ink to this job" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel} dirty={!!picked}>
      {!picked ? (
        <>
          <ScanBox label="Scan the ink batch label, or type its number or colour" placeholder="e.g. INK-2026-00001" onScan={setSearch} />
          {batches.isPending && <Spinner />}
          {batches.data?.length === 0 && <Alert tone="info">No ink batch with ink left{search ? ` matches “${search}”` : ""}.</Alert>}
          <div className="grid gap-2">
            {batches.data?.map((b) => (
              <RowButton
                key={b.id}
                disabled={b.expired}
                onClick={() => setPicked(b)}
                title={b.batchNo}
                sub={
                  <>
                    <span className="block text-base text-text">
                      {b.name}
                      {b.colour ? `, ${b.colour.code}` : ""}
                    </span>
                    {formatQty(b.balanceQty)} {b.uom} left{b.expiryDate ? `, use by ${formatDate(b.expiryDate)}` : ""}
                  </>
                }
                aside={b.expired && <Badge tone="danger">Expired</Badge>}
              />
            ))}
          </div>
        </>
      ) : (
        <>
          <Panel className="gap-0 space-y-0 p-3">
            <p className="text-lg font-semibold">{picked.batchNo}</p>
            <p className="text-base">{picked.name}</p>
            <p className="text-sm text-muted">
              {formatQty(picked.balanceQty)} {picked.uom} left
            </p>
          </Panel>
          <QtyInput label="Quantity taken to the press" value={qty} onChange={setQty} unit={picked.uom} autoFocus />
          <Button size="lg" className="w-full" onClick={() => (setPicked(null), setQty(""), tx.clear())}>
            Choose another batch
          </Button>
          <TxError tx={tx} onRetry={save} />
          <Actions>
            <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!Number(qty)} onClick={save}>
              Issue ink
            </TxButton>
          </Actions>
        </>
      )}
    </FormScreen>
  );
}

/* ---------- Print tools of the job (shown, never blocking) ---------- */
const TOOL_STATE: Record<string, [string, Tone]> = { READY: ["Ready", "success"], NOT_VERIFIED: ["Not checked", "warning"], OTHER_ARTWORK: ["Other artwork revision", "danger"], DAMAGED: ["Damaged", "danger"] };
export function JobTools({ workOrderId }: { workOrderId: string }) {
  const tools = useQuery({ queryKey: ["hh", "tools", workOrderId], queryFn: () => api.get<{ id: string; code: string; toolType: string; colourName: string | null; description: string | null; state: string }[]>(`/print-tools/for-work-order/${workOrderId}`) });
  if (!tools.data?.length) return null;
  const notReady = tools.data.filter((t) => t.state !== "READY").length;
  return (
    <details className="rounded-box border border-edge bg-base-100 p-3">
      <summary className="min-h-11 cursor-pointer content-center text-base font-semibold">
        Print tools for this label ({tools.data.length}){notReady ? `, ${notReady} not ready` : ""}
      </summary>
      <ul className="mt-2 divide-y divide-line">
        {tools.data.map((t) => {
          const [label, tone] = TOOL_STATE[t.state] ?? [t.state, "neutral" as Tone];
          return (
            <li key={t.id} className="flex items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                <span className="block font-semibold">{t.code}</span>
                <span className="block text-sm text-muted">{[t.toolType.toLowerCase(), t.colourName].filter(Boolean).join(", ")}</span>
              </span>
              <Badge tone={tone}>{label}</Badge>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/* ---------- Rolls: scan a roll, move, hold, release or use it ---------- */
interface Roll {
  id: string;
  rollNo: string;
  workOrder: { woNo: string };
  process: string;
  labelDescription: string;
  qty: string;
  uom: string;
  location: string | null;
  status: "OPEN" | "HOLD" | "SPLIT" | "MERGED" | "USED";
}
const ROLL_STATUS: Record<Roll["status"], [string, Tone]> = { OPEN: ["Open", "success"], HOLD: ["On hold", "danger"], SPLIT: ["Split", "neutral"], MERGED: ["Joined", "neutral"], USED: ["Used", "neutral"] };

type RollAction = "MOVE" | "HOLD" | "RELEASE" | "USE";

export function HandheldRolls() {
  const listPath = useListPath("production");
  const navigate = useNavigate();
  const { can } = useAuth();
  const steps = useSteps();
  const code = steps.params.get("code") ?? "";
  const action = steps.params.get("do") as RollAction | null;
  const [done, setDone] = useState<string | null>(null);
  const found = useQuery({ queryKey: ["hh", "roll", code], queryFn: () => api.get<Roll[]>(`/rolls${qs({ q: code, page: 1, pageSize: 5 })}`), enabled: !!code });
  const rows = found.data;
  const roll = rows?.find((r) => r.rollNo.toUpperCase() === code.toUpperCase()) ?? (rows?.length === 1 ? rows[0] : undefined);
  const scan = (c: string) => {
    setDone(null);
    if (c.toUpperCase() === code.toUpperCase()) void found.refetch();
    else steps.open({ code: c, do: null }, !!code);
  };
  const manage = can("shopfloor.roll.manage");
  const buttons: { a: RollAction; label: string; icon: typeof Play; show: boolean }[] = roll
    ? [
        { a: "USE", label: "Use on next process", icon: Play, show: roll.status === "OPEN" },
        { a: "MOVE", label: "Move", icon: MoveRight, show: roll.status === "OPEN" || roll.status === "HOLD" },
        { a: "HOLD", label: "Hold", icon: Hand, show: roll.status === "OPEN" },
        { a: "RELEASE", label: "Release", icon: Unlock, show: roll.status === "HOLD" },
      ]
    : [];

  if (roll && manage && buttons.some((b) => b.show && b.a === action))
    return (
      <RollActionForm
        key={action}
        roll={roll}
        action={action!}
        onCancel={() => steps.back("do")}
        onDone={(text) => {
          allowLeave();
          setDone(text);
          steps.back("do");
          void found.refetch();
        }}
      />
    );
  return (
    <div className="mx-auto w-full max-w-xl space-y-4">
      <ScreenTitle icon={Disc3} title="Rolls" onBack={() => navigate(listPath)} />
      <ScanBox label="Scan the roll label" placeholder="e.g. ROL-2026-000001" onScan={scan} busy={found.isFetching} />
      {found.error && !rows && <Alert tone="danger">{(found.error as Error).message}</Alert>}
      {rows && !roll && <Alert tone="danger">{rows.length ? "More than one roll matches. Scan the roll label." : `No roll ${code}.`}</Alert>}
      {done && <Alert tone="success">{done}</Alert>}
      {roll && (
        <Panel>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-display text-2xl font-semibold tracking-tight break-words">{roll.rollNo}</p>
              <p className="text-base">
                {roll.workOrder.woNo}, {roll.process}
              </p>
              <p className="line-clamp-2 text-sm text-muted">{roll.labelDescription}</p>
            </div>
            <Badge tone={ROLL_STATUS[roll.status][1]}>{ROLL_STATUS[roll.status][0]}</Badge>
          </div>
          <Big label={roll.location ? `At ${roll.location}` : "No location"} value={roll.qty} unit={roll.uom} strong />
          {manage && (
            <div className="grid gap-2">
              {buttons
                .filter((b) => b.show)
                .map((b) => (
                  <Button key={b.a} size="xl" variant={b.a === "USE" ? "primary" : "secondary"} icon={<b.icon className="size-6" />} onClick={() => (setDone(null), steps.open({ do: b.a }))}>
                    {b.label}
                  </Button>
                ))}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

const ROLL_ACTION: Record<RollAction, { title: string; save: string }> = {
  MOVE: { title: "Move the roll", save: "Save the new place" },
  HOLD: { title: "Hold the roll", save: "Put on hold" },
  RELEASE: { title: "Release the roll", save: "Release" },
  USE: { title: "Use the roll on the next process", save: "Mark as used" },
};
function RollActionForm({ roll, action, onCancel, onDone }: { roll: Roll; action: RollAction; onCancel: () => void; onDone: (text: string) => void }) {
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const tx = useTransaction();
  const save = () =>
    tx.run(`/rolls/${roll.id}/action`, { action, location: action === "MOVE" ? location.trim() || null : null, note: note.trim() || null }, () =>
      onDone(`${roll.rollNo} ${{ MOVE: `moved to ${location.trim()}`, HOLD: "put on hold", RELEASE: "released", USE: "used by the next process" }[action]}.`),
    );
  // The server asks for these too.
  const missing = (action === "MOVE" && !location.trim()) || (action === "HOLD" && !note.trim());
  return (
    <FormScreen title={ROLL_ACTION[action].title} subtitle={`${roll.rollNo}, ${formatQty(roll.qty)} ${roll.uom}`} onCancel={onCancel} dirty={!!location || !!note}>
      {action === "MOVE" && <TextInput label="New location" value={location} onChange={setLocation} hint="Warehouse / location, e.g. WIP/A2" />}
      <TextInput label={action === "HOLD" ? "Why is it held?" : "Note (optional)"} value={note} onChange={setNote} />
      <TxError tx={tx} onRetry={save} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={missing} onClick={save}>
          {ROLL_ACTION[action].save}
        </TxButton>
      </Actions>
    </FormScreen>
  );
}
