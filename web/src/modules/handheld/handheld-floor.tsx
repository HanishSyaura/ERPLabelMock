import { attachPhotos, PhotoPicker } from "@/modules/qc/photos";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ChevronRight, Hand, MoveRight, Play, Unlock } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Badge, Spinner, type Tone } from "@/components/ui";
import { api, ApiError, qs } from "@/lib/api";
import { cn, formatDate, formatQty } from "@/lib/utils";
import { useInspectionTemplates } from "@/modules/qc/api";
import { useAuth } from "@/stores/auth";
import { Alert, FormScreen, QtyInput, TextInput, TxButton, TxError, useTransaction, type Session } from "./handheld-app";
import { ModuleBand } from "./handheld-home";
import { ScanBox } from "./scan-box";

/*
 * Floor work on the handheld besides output: first article and in-process
 * inspection, rolls, ink issued to the running job and the print tools of the
 * job. Same endpoints and rules as the desktop pages; nothing is decided here.
 */

type Answer = { pass?: boolean; value?: string };
const toNumber = (v?: string) => (v?.trim() ? Number(v.replace(",", ".")) : null);

const OkTiles = ({ label, value, onChange }: { label: string; value?: boolean; onChange: (v: boolean) => void }) => (
  <div className="mt-2 grid grid-cols-2 gap-2">
    {[true, false].map((v) => (
      <button key={String(v)} type="button" aria-pressed={value === v} aria-label={`${label}: ${v ? "OK" : "not OK"}`} onClick={() => onChange(v)} className={cn("h-14 rounded-md edge text-lg font-semibold", value !== v ? "bg-surface" : v ? "bg-success-fill text-on-fill" : "bg-danger-fill text-on-fill")}>
        {v ? "OK" : "Not OK"}
      </button>
    ))}
  </div>
);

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
    <FormScreen title={kind === "FIRST_ARTICLE" ? "First article" : "In-process check"} subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel}>
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Kind of inspection">
        {(["FIRST_ARTICLE", "IN_PROCESS"] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className={cn("min-h-14 rounded-md edge p-2 text-base font-semibold", kind === k ? "bg-action text-on-fill" : "bg-surface")}>
            {k === "FIRST_ARTICLE" ? "First article" : "In-process check"}
          </button>
        ))}
      </div>
      {templates.isPending && <Spinner />}
      {list.length > 1 && (
        <fieldset>
          <legend className="mb-2 text-base font-semibold">Check list</legend>
          <div className="grid gap-2">
            {list.map((t) => (
              <button key={t.id} type="button" aria-pressed={template?.id === t.id} onClick={() => (setTemplateId(t.id), setAnswers({}))} className={cn("min-h-14 rounded-md edge px-3 text-left text-base font-medium", template?.id === t.id ? "bg-primary-soft" : "bg-surface")}>
                {t.name}
              </button>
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
            <li key={i} className="rounded-md edge bg-surface p-3">
              <p className="text-lg font-semibold">
                {c.label}
                {c.required && <span className="ml-1 text-danger">*</span>}
              </p>
              {limits && <p className="text-base text-muted">{limits}{c.unit ? ` ${c.unit}` : ""}</p>}
              {c.kind === "MEASURE" ? (
                <label className="mt-2 flex items-center gap-2">
                  <input inputMode="decimal" aria-label={c.label} value={a.value ?? ""} onChange={(e) => set({ value: e.target.value })} className="input h-14 w-full min-w-0 text-lg" />
                  {c.unit && <span className="text-lg">{c.unit}</span>}
                </label>
              ) : (
                <OkTiles label={c.label} value={a.pass} onChange={(v) => set({ pass: v })} />
              )}
            </li>
          );
        })}
      </ol>
      <TextInput label="Note" value={remarks} onChange={setRemarks} />
      <PhotoPicker files={photos} onChange={setPhotos} large />
      <p className="text-sm text-muted">Colour readings are recorded on the In-Process Inspection page.</p>
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" onClick={save}>
        Save result
      </TxButton>
      <TxError tx={tx} onRetry={save} />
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
    <FormScreen title="Register rolls" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel}>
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
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={!step || !qty} onClick={save}>
        Register rolls
      </TxButton>
      <TxError tx={tx} onRetry={save} />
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
    <FormScreen title="Issue ink to this job" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel}>
      {!picked ? (
        <>
          <ScanBox label="Scan the ink batch label, or type its number or colour" placeholder="e.g. INK-2026-00001" onScan={setSearch} />
          {batches.isPending && <Spinner />}
          {batches.data?.length === 0 && <Alert tone="info">No ink batch with ink left{search ? ` matches “${search}”` : ""}.</Alert>}
          <div className="grid gap-2">
            {batches.data?.map((b) => (
              <button key={b.id} type="button" disabled={b.expired} onClick={() => setPicked(b)} className="flex min-h-16 items-center gap-3 rounded-md edge bg-surface p-3 text-left disabled:opacity-60">
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-semibold">{b.batchNo}</span>
                  <span className="block text-base">{b.name}{b.colour ? `, ${b.colour.code}` : ""}</span>
                  <span className="block text-sm text-muted">
                    {formatQty(b.balanceQty)} {b.uom} left{b.expiryDate ? `, use by ${formatDate(b.expiryDate)}` : ""}
                  </span>
                </span>
                {b.expired ? <Badge tone="danger">Expired</Badge> : <ChevronRight className="size-6 text-muted" />}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="rounded-md edge bg-surface p-3">
            <p className="text-lg font-semibold">{picked.batchNo}</p>
            <p className="text-base">{picked.name}</p>
            <p className="text-sm text-muted">{formatQty(picked.balanceQty)} {picked.uom} left</p>
          </div>
          <QtyInput label="Quantity taken to the press" value={qty} onChange={setQty} unit={picked.uom} autoFocus />
          <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={!qty} onClick={save}>
            Issue ink
          </TxButton>
          <TxError tx={tx} onRetry={save} />
          <button type="button" className="btn btn-ghost w-full" onClick={() => (setPicked(null), setQty(""))}>
            Choose another batch
          </button>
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
    <details className="rounded-md edge bg-surface p-3">
      <summary className="cursor-pointer text-base font-semibold">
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

export function HandheldRolls() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [roll, setRoll] = useState<Roll | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<"MOVE" | "HOLD" | "RELEASE" | "USE" | null>(null);
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);

  const find = async (c: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    setRoll(null);
    try {
      const rows = await api.get<Roll[]>(`/rolls${qs({ q: c.trim(), page: 1, pageSize: 5 })}`);
      const exact = rows.find((r) => r.rollNo.toUpperCase() === c.trim().toUpperCase()) ?? (rows.length === 1 ? rows[0] : undefined);
      if (exact) setRoll(exact);
      else setError(rows.length ? "More than one roll matches. Scan the roll label." : `No roll ${c}.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Scan failed.");
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!roll || !action) return;
    setSaving(true);
    setSaveError(null);
    try {
      await api.post(`/rolls/${roll.id}/action`, { action, location: action === "MOVE" ? location.trim() || null : null, note: note.trim() || null });
      const words = { MOVE: `moved to ${location.trim() || "no location"}`, HOLD: "put on hold", RELEASE: "released", USE: "used by the next process" };
      setDone(`${roll.rollNo} ${words[action]}.`);
      setAction(null);
      setNote("");
      setLocation("");
      await find(roll.rollNo);
    } catch (e) {
      setSaveError(e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Something went wrong."));
    } finally {
      setSaving(false);
    }
  };
  const manage = can("shopfloor.roll.manage");
  const buttons: { a: "MOVE" | "HOLD" | "RELEASE" | "USE"; label: string; icon: typeof Play; show: boolean }[] = roll
    ? [
        { a: "MOVE", label: "Move", icon: MoveRight, show: roll.status === "OPEN" || roll.status === "HOLD" },
        { a: "USE", label: "Use on next process", icon: Play, show: roll.status === "OPEN" },
        { a: "HOLD", label: "Hold", icon: Hand, show: roll.status === "OPEN" },
        { a: "RELEASE", label: "Release", icon: Unlock, show: roll.status === "HOLD" },
      ]
    : [];

  return (
    <div className="space-y-4">
      <ModuleBand module="production" title="Rolls" onBack={() => navigate("/hh/module/production")} />
      <ScanBox label="Scan the roll label, or type the roll number" placeholder="e.g. ROL-2026-000001" onScan={(c) => void find(c)} busy={busy} autoFocus />
      {error && <Alert tone="danger">{error}</Alert>}
      {done && (
        <div role="status" className="alert alert-success text-base">
          <CheckCircle2 className="size-5" /> {done}
        </div>
      )}
      {roll && (
        <section className="space-y-3 rounded-md edge bg-surface p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-2xl font-bold">{roll.rollNo}</p>
              <p className="text-base">{roll.workOrder.woNo}, {roll.process}</p>
              <p className="line-clamp-2 text-sm text-muted">{roll.labelDescription}</p>
            </div>
            <Badge tone={ROLL_STATUS[roll.status][1]}>{ROLL_STATUS[roll.status][0]}</Badge>
          </div>
          <p className="text-lg">
            <span className="font-bold">{formatQty(roll.qty)}</span> {roll.uom}
            {roll.location ? `, at ${roll.location}` : ", no location"}
          </p>
          {manage && !action && (
            <div className="grid gap-2">
              {buttons.filter((b) => b.show).map((b) => (
                <button key={b.a} type="button" onClick={() => setAction(b.a)} className={cn("btn btn-xl h-14 justify-start", b.a === "HOLD" ? "btn-error btn-soft" : b.a === "USE" ? "btn-primary" : "")}>
                  <b.icon className="size-6" /> {b.label}
                </button>
              ))}
            </div>
          )}
          {action && (
            <div className="space-y-3">
              {action === "MOVE" && <TextInput label="New location" value={location} onChange={setLocation} hint="Warehouse / location, e.g. WIP/A2" />}
              <TextInput label={action === "HOLD" ? "Why is it held? (optional)" : "Note (optional)"} value={note} onChange={setNote} />
              {saveError && (
                <Alert tone="danger">
                  <p>{saveError.message}</p>
                  {saveError.issues.map((i) => <p key={i.path}>• {i.message}</p>)}
                </Alert>
              )}
              <button type="button" className="btn btn-primary btn-xl h-14 w-full" disabled={saving} onClick={() => void save()}>
                {saving && <span className="loading loading-spinner" />} Save
              </button>
              <button type="button" className="btn btn-ghost w-full" onClick={() => (setAction(null), setSaveError(null))}>
                Cancel
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
