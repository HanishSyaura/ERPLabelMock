import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertOctagon, ArrowLeft, CheckCircle2, ClipboardCheck, ClipboardList, Disc3, Droplet, Gauge, LogOut, Pause, Play, Square, Wrench, XCircle } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, Outlet, useNavigate, useParams, useSearchParams } from "react-router";
import { APP_NAME, LogoIcon } from "@/components/logo";
import { checkoutLabel, CHECKOUT_TYPES, StatusBadge, statusLabel } from "@/components/status";
import { Badge, Button, Spinner } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { cn, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { ArtworkThumb } from "@/modules/bom/artwork";
import type { MachineStatus, Quantities, WoView } from "@/modules/planning/api";
import type { Interruption } from "@/modules/planning/schedule-api";
import { ModuleBand } from "./handheld-home";
import { ScanBox } from "./scan-box";
import { useShopfloorReference, useWasteReady, wastePayload, type WasteDraft } from "@/modules/shopfloor/waste";
import { useDowntimeReasons, type OpenStop } from "@/modules/shopfloor/downtime";
import { rejectNotice, type RejectLimit } from "@/modules/shopfloor/reject";
import { InkIssueForm, InspectForm, JobTools, RollsForm } from "./handheld-floor";
import { SetupForm } from "./setup-form";
import { WasteEditor } from "./waste-editor";
import { EarlyStartDialog } from "@/modules/planning/order-dialogs";
import { ReasonCodeSelect } from "@/modules/planning/reason-select";

/**
 * Handheld app (/hh). Mobile-first, scanner-first. Same API and server rules
 * as the desktop; nothing is committed on the device: every action is a
 * server transaction with an idempotency key, retried with the same key after
 * a network failure.
 */

const DEVICE_KEY = "mes.deviceId";
function ensureDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = `hh-${newTxnId()}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

interface Blocker {
  code: string;
  message: string;
}
export interface Dashboard {
  machine: { id: string; code: string; name: string; status: MachineStatus; statusChangedAt: string; isActive: boolean; category: { code: string; name: string } };
  blockers: Blocker[];
  current: {
    sessionId: string;
    sessionNo: string;
    operator: string | null;
    isMine: boolean;
    checkInAt: string;
    machineGood: string;
    machineReject: string;
    /** Standing still with a reason; null = running. */
    stop: OpenStop | null;
    firstArticle: { required: boolean; passed: boolean; inspNo: string | null };
    /** Set-up sheet of the process; null = none. */
    setup: { template: string; recorded: boolean } | null;
    /** Process parameters of the process; null = none. ok = latest record within limits. */
    parameters: { template: string; lastAt: string | null; ok: boolean | null } | null;
    workOrder: { id: string; woNo: string; status: string; quantity: string; uom: string; pjo: WoView["pjo"] };
    process: { id: string; name: string; seq: number; routeLength: number; quantities: Quantities; rejectLimit: RejectLimit; allowSplit: boolean };
  } | null;
  /** Cut queue instructions for this machine. */
  cutQueue: { stop: Interruption | null; next: Interruption | null; resume: (Interruption & { approvalPending: boolean })[] };
  today: { good: string; reject: string };
  pausedWork: { woProcessId: string; workOrderId: string; woNo: string; woStatus: string; process: string; good: string; cutQueueBy: string | null }[];
  openBreakdown: { id: string; breakdownNo: string; reason: string; status: string; reportedAt: string } | null;
}

const STATUS_BANNER: Record<MachineStatus, string> = {
  AVAILABLE: "bg-success-fill text-on-fill",
  RUNNING: "bg-action text-on-fill",
  IDLE: "bg-info-fill text-on-fill",
  BREAKDOWN: "bg-danger-fill text-on-fill",
  MAINTENANCE: "bg-warning-fill text-on-fill",
  OFFLINE: "bg-neutral-soft text-text",
};

// ---------------------------------------------------------------------------
// Shell, sign-in
// ---------------------------------------------------------------------------

export function HandheldShell() {
  const { session, loading, signOut } = useAuth();
  useEffect(() => {
    ensureDeviceId();
    document.title = `${APP_NAME} – Handheld`;
  }, []);
  if (loading) return <Centered><Spinner className="size-8" /></Centered>;
  if (!session) return <HandheldLogin />;
  if (session.user.mustChangePassword) return <Navigate to="/account/password" replace />;
  if (!session.permissions.includes("shopfloor.handheld")) {
    return (
      <Centered>
        <XCircle className="size-12 text-danger" />
        <p className="text-lg font-semibold">This account can't use the handheld app.</p>
        <Button size="lg" onClick={() => void signOut()}>Sign out</Button>
      </Centered>
    );
  }
  return (
    <div className="mx-auto flex min-h-full max-w-xl flex-col bg-bg">
      <header className="sticky top-0 z-20 flex items-center gap-3 edge-b bg-surface px-4 py-3">
        <a href="/hh?home=1" className="grid size-10 place-items-center rounded-md edge bg-action text-lg font-bold text-on-fill" aria-label="Modules">L</a>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate font-semibold">{session.user.fullName}</p>
          <p className="text-xs text-muted">{session.user.employeeNo ?? session.user.username}</p>
        </div>
        <button onClick={() => void signOut()} className="flex items-center gap-1 rounded-lg px-3 py-2 text-sm hover:bg-neutral-soft" aria-label="Sign out">
          <LogOut className="size-5" /> Sign out
        </button>
      </header>
      <main className="flex-1 p-4">
        <Outlet />
      </main>
    </div>
  );
}

export const Centered = ({ children }: { children: ReactNode }) => <div className="flex min-h-full flex-col items-center justify-center gap-4 p-6 text-center">{children}</div>;

function HandheldLogin() {
  const { signIn } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(username.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-6 p-6">
      <div className="flex items-center gap-3">
        <LogoIcon className="size-12" />
        <div>
          <h1 className="text-2xl font-bold">{APP_NAME} Handheld</h1>
          <p className="text-sm text-muted">Machine work and material moves</p>
        </div>
      </div>
      <form onSubmit={submit} className="space-y-4">
        {error && <p role="alert" className="rounded-xl bg-danger-soft p-3 text-base text-danger">{error}</p>}
        <label className="block">
          <span className="mb-1 block text-base font-medium">Employee no. / username</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" autoCapitalize="none" className="h-14 w-full rounded-md edge bg-surface px-4 text-lg" placeholder="Scan badge or type" />
        </label>
        <label className="block">
          <span className="mb-1 block text-base font-medium">Password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className="h-14 w-full rounded-md edge bg-surface px-4 text-lg" />
        </label>
        <Button type="submit" variant="primary" size="xl" className="w-full" loading={busy}>
          Sign in
        </Button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 2 – identify the machine
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Machine dashboard (Steps 3–6)
// ---------------------------------------------------------------------------

type Panel = { kind: "output" } | { kind: "setup" } | { kind: "parameters" } | { kind: "inspect" } | { kind: "rolls" } | { kind: "ink" } | { kind: "stop" } | { kind: "checkout" } | { kind: "breakdown" } | { kind: "result"; ok: boolean; title: string; lines: string[]; notice?: Notice } | null;
export type Notice = ReturnType<typeof rejectNotice>;

/** Cut queue: stop this job, start the urgent one, continue the stopped one. */
export function CutQueueNotice({ d, onStop, onStart }: { d: Dashboard; onStop?: () => void; onStart?: (woNo: string, workOrderId: string) => void }) {
  const { stop, next, resume } = d.cutQueue;
  const ready = !d.current && d.machine.isActive && !["BREAKDOWN", "MAINTENANCE", "OFFLINE"].includes(d.machine.status) && d.blockers.length === 0;
  return (
    <>
      {stop && (
        <Alert tone="danger">
          <p className="text-lg font-bold">
            Stop {stop.woNo}, make way for {stop.urgentWoNo}
          </p>
          <p>
            {stop.reason ? `${stop.reason}. ` : ""}Count the real output and check out. {stop.woNo} continues {stop.action === "MOVE" ? `on ${stop.resumeMachine.code}` : `here after ${stop.urgentWoNo}`}.
          </p>
          {onStop && (
            <Button size="xl" variant="danger" className="mt-2 w-full" icon={<Square className="size-6" />} onClick={onStop}>
              Stop and check out
            </Button>
          )}
        </Alert>
      )}
      {next && !d.current && (
        <Alert tone="danger">
          <p className="text-lg font-bold">Next: {next.urgentWoNo} (cut queue)</p>
          <p>{next.held ? `${next.woNo} continues here when it is done.` : `${next.woNo} continues on ${next.resumeMachine.code}.`}</p>
          {ready && onStart && (
            <Button size="xl" variant="primary" className="mt-2 w-full" icon={<Play className="size-6" />} onClick={() => onStart(next.urgentWoNo, next.urgentWorkOrderId)}>
              Start {next.urgentWoNo}
            </Button>
          )}
        </Alert>
      )}
      {resume.map((r) => (
        <Alert key={r.id} tone="info">
          <p className="text-lg font-bold">
            Continue {r.woNo}: {formatQty(r.remaining)} {r.uom} left
          </p>
          <p>
            Stopped on {r.machine.code} for {r.urgentWoNo}.{r.approvalPending ? " The move to this machine waits for a supervisor." : d.current ? " Start it after the job running now." : ""}
          </p>
          {ready && !r.approvalPending && onStart && (
            <Button size="xl" variant="primary" className="mt-2 w-full" icon={<Play className="size-6" />} onClick={() => onStart(r.woNo, r.workOrderId)}>
              Continue {r.woNo}
            </Button>
          )}
        </Alert>
      ))}
    </>
  );
}

export function HandheldMachine() {
  const { machineId = "" } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const dash = useQuery({ queryKey: ["hh", "dash", machineId], queryFn: () => api.get<Dashboard>(`/shopfloor/machines/${machineId}/dashboard`), refetchInterval: 15_000 });
  const [panel, setPanel] = useState<Panel>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["hh"] });

  if (dash.isPending) return <Centered><Spinner className="size-8" /></Centered>;
  if (dash.error) return <ErrorPanel message={(dash.error as Error).message} onRetry={() => void dash.refetch()} />;
  const d = dash.data;
  const m = d.machine;
  const cur = d.current;
  const reject = cur ? rejectNotice(cur.process.name, cur.process.rejectLimit) : null;
  const canWork = cur ? cur.isMine || can("shopfloor.session.supervise") : false;

  if (panel?.kind === "result") {
    return <ResultPanel ok={panel.ok} title={panel.title} lines={panel.lines} notice={panel.notice} onDone={() => (setPanel(null), void refresh())} />;
  }
  if (panel?.kind === "output" && cur) return <OutputForm session={cur} onCancel={() => setPanel(null)} onDone={(lines, notice) => setPanel({ kind: "result", ok: true, title: "Output saved", lines, notice })} />;
  if (panel?.kind === "checkout" && cur) return <CheckOutForm session={cur} cut={d.cutQueue.stop} onCancel={() => setPanel(null)} onDone={(title, lines, _type, notice) => setPanel({ kind: "result", ok: true, title, lines, notice })} />;
  if (panel?.kind === "stop" && cur) return <StopForm session={cur} onCancel={() => setPanel(null)} onDone={() => (setPanel(null), void refresh())} />;
  if (panel?.kind === "parameters" && cur)
    return (
      <SetupForm
        kind="PARAMETERS"
        sessionId={cur.sessionId}
        subtitle={`${cur.workOrder.woNo}, ${cur.process.name}`}
        onCancel={() => setPanel(null)}
        onDone={(ok) => setPanel({ kind: "result", ok, title: "Parameters saved", lines: ok ? [] : ["A parameter is outside its limits. Your supervisor is notified; correct the machine and record again."] })}
      />
    );
  if (panel?.kind === "setup" && cur)
    return (
      <SetupForm
        sessionId={cur.sessionId}
        subtitle={`${cur.workOrder.woNo}, ${cur.process.name}`}
        onCancel={() => setPanel(null)}
        onDone={(ok) => setPanel({ kind: "result", ok: true, title: "Set-up saved", lines: ok ? [] : ["Something is outside its limits. Tell your supervisor."] })}
      />
    );
  if (panel?.kind === "inspect" && cur) return <InspectForm session={cur} onCancel={() => setPanel(null)} onDone={(title, lines, ok) => setPanel({ kind: "result", ok, title, lines })} />;
  if (panel?.kind === "rolls" && cur) return <RollsForm session={cur} onCancel={() => setPanel(null)} onDone={(title, lines) => setPanel({ kind: "result", ok: true, title, lines })} />;
  if (panel?.kind === "ink" && cur) return <InkIssueForm session={cur} onCancel={() => setPanel(null)} onDone={(title, lines) => setPanel({ kind: "result", ok: true, title, lines })} />;
  if (panel?.kind === "breakdown") return <BreakdownForm machine={m} session={cur} onCancel={() => setPanel(null)} onDone={(lines) => setPanel({ kind: "result", ok: true, title: "Breakdown reported", lines })} />;

  const scanWo = (code: string) => {
    setScanError(null);
    navigate(`/hh/m/${m.id}/wo/${encodeURIComponent(code.toUpperCase())}`);
  };

  return (
    <div className="space-y-4">
      <ModuleBand module="production" title={`Machine ${m.code}`} onBack={() => navigate("/hh/module/production")} />
      <div className={cn("rounded-md edge lift p-4", STATUS_BANNER[m.status])}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-2xl font-bold">{m.code}</p>
            <p className="text-base">{m.name}</p>
          </div>
          <span className="text-xl font-bold">{statusLabel("machine", m.status)}</span>
        </div>
        <p className="mt-2 text-base">
          Today: {formatQty(d.today.good)} good, {formatQty(d.today.reject)} reject
        </p>
      </div>

      {d.openBreakdown && (
        <Alert tone="danger">
          {d.openBreakdown.breakdownNo}: {d.openBreakdown.reason.replace(/_/g, " ").toLowerCase()} – {d.openBreakdown.status === "UNDER_MAINTENANCE" ? "under maintenance" : "waiting for maintenance"}. No production until a supervisor releases the machine.
        </Alert>
      )}
      <CutQueueNotice d={d} onStop={canWork ? () => setPanel({ kind: "checkout" }) : undefined} onStart={scanWo} />
      {!cur && d.blockers.filter((b) => b.code !== "MACHINE_BLOCKED").map((b) => <Alert key={b.code} tone="danger">{b.message}</Alert>)}

      {cur ? (
        <section className="space-y-3 rounded-md edge lift bg-surface p-4">
          <WoHeader pjo={cur.workOrder.pjo} woNo={cur.workOrder.woNo} process={`${cur.process.seq}/${cur.process.routeLength} ${cur.process.name}`} />
          <div className="grid grid-cols-2 gap-2">
            <Big label="Good on this machine" value={cur.machineGood} unit={cur.workOrder.uom} strong />
            <Big label="Reject on this machine" value={cur.machineReject} unit={cur.workOrder.uom} />
            <Big label="Good, all machines" value={cur.process.quantities.good} unit={`of ${formatQty(cur.process.quantities.target)}`} />
            <Big label="Still to make" value={cur.process.quantities.outstanding} unit={cur.workOrder.uom} />
          </div>
          <Progress good={cur.process.quantities.good} target={cur.process.quantities.target} />
          {reject && <Alert tone={reject.tone}>{reject.text}</Alert>}
          <p className="text-sm text-muted">
            Started {formatDateTime(cur.checkInAt)} by {cur.operator}
          </p>
          {cur.firstArticle.required && !cur.firstArticle.passed && (
            <Alert tone="warning">
              <p>{cur.firstArticle.inspNo ? `First article ${cur.firstArticle.inspNo} failed.` : "Waiting for the first article."} Good output counts after QC passed it; waste can be recorded now.</p>
              {can("qc.ipqc.inspect") && (
                <Button size="lg" className="mt-2 w-full" onClick={() => setPanel({ kind: "inspect" })}>
                  Inspect now
                </Button>
              )}
            </Alert>
          )}
          {cur.stop && <StopNotice session={cur} canWork={canWork} onDone={() => void refresh()} />}
          <JobTools workOrderId={cur.workOrder.id} />
          {canWork ? (
            <div className="grid gap-2">
              {cur.setup && can("shopfloor.output.record") && (
                <Button size="xl" icon={<Wrench className="size-6" />} onClick={() => setPanel({ kind: "setup" })}>
                  {cur.setup.recorded ? "Set-up sheet (recorded)" : "Set-up sheet"}
                </Button>
              )}
              {cur.parameters && can("shopfloor.output.record") && (
                <Button size="xl" icon={<Gauge className="size-6" />} onClick={() => setPanel({ kind: "parameters" })}>
                  {cur.parameters.lastAt ? `Process parameters (last ${formatDateTime(cur.parameters.lastAt)}${cur.parameters.ok === false ? ", outside" : ""})` : "Process parameters"}
                </Button>
              )}
              {!cur.stop && can("shopfloor.output.record") && (
                <Button size="xl" icon={<Pause className="size-6" />} onClick={() => setPanel({ kind: "stop" })}>
                  Machine stopped
                </Button>
              )}
              <Button size="xl" icon={<ClipboardList className="size-6" />} onClick={() => setPanel({ kind: "output" })}>
                Record output
              </Button>
              <Button size="xl" variant="primary" icon={<Square className="size-6" />} onClick={() => setPanel({ kind: "checkout" })}>
                Check Out (end work)
              </Button>
              {(can("qc.ipqc.inspect") || can("shopfloor.roll.manage") || can("planning.ink.manage")) && (
                <div className="grid grid-cols-1 gap-2 pt-1 min-[380px]:grid-cols-3">
                  {can("qc.ipqc.inspect") && (
                    <Button size="lg" icon={<ClipboardCheck className="size-5" />} onClick={() => setPanel({ kind: "inspect" })}>
                      Inspect
                    </Button>
                  )}
                  {can("shopfloor.roll.manage") && (
                    <Button size="lg" icon={<Disc3 className="size-5" />} onClick={() => setPanel({ kind: "rolls" })}>
                      Rolls
                    </Button>
                  )}
                  {can("planning.ink.manage") && (
                    <Button size="lg" icon={<Droplet className="size-5" />} onClick={() => setPanel({ kind: "ink" })}>
                      Ink
                    </Button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <Alert tone="info">This session belongs to {cur.operator}. Only they or a supervisor can record on it.</Alert>
          )}
        </section>
      ) : (
        m.status !== "BREAKDOWN" &&
        m.status !== "MAINTENANCE" &&
        m.status !== "OFFLINE" &&
        d.blockers.length === 0 && (
          <section className="space-y-3">
            <ScanBox label="Scan the Job Order barcode" placeholder="e.g. JO-2026-00001" onScan={scanWo} />
            {scanError && <Alert tone="danger">{scanError}</Alert>}
            <Button size="lg" className="w-full" onClick={() => setListOpen((o) => !o)}>
              {listOpen ? "Hide list" : "Choose from a list"}
            </Button>
            {listOpen && <EligibleList machineId={m.id} onPick={scanWo} />}
          </section>
        )
      )}

      {d.pausedWork.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-base font-semibold">Paused work on this machine</h3>
          {d.pausedWork.map((p) => (
            <div key={p.woProcessId} className="flex items-center gap-3 rounded-md edge bg-surface p-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{p.woNo}</p>
                <p className="text-sm text-muted">
                  {p.process}, {formatQty(p.good)} good so far{p.woStatus === "ON_HOLD" ? ", on hold" : ""}
                </p>
                {p.cutQueueBy && <p className="text-sm text-danger">Paused – cut queue by {p.cutQueueBy}</p>}
              </div>
              {!cur && !p.cutQueueBy && m.status !== "BREAKDOWN" && m.status !== "MAINTENANCE" && p.woStatus !== "ON_HOLD" && (
                <Button size="lg" variant="primary" icon={<Play className="size-5" />} onClick={() => scanWo(p.woNo)}>
                  Resume
                </Button>
              )}
              {can("shopfloor.machine.change") && (
                <Button size="lg" onClick={() => navigate(`/hh/m/${m.id}/change/${p.woProcessId}?wo=${encodeURIComponent(p.woNo)}`)}>
                  Change machine
                </Button>
              )}
            </div>
          ))}
        </section>
      )}

      <div className="grid gap-2 pt-2">
        {can("shopfloor.breakdown.report") && m.status !== "BREAKDOWN" && (
          <Button size="xl" variant="danger" icon={<AlertOctagon className="size-6" />} onClick={() => setPanel({ kind: "breakdown" })}>
            Report breakdown
          </Button>
        )}
        <Button
          size="lg"
          icon={<ArrowLeft className="size-5" />}
          onClick={() => navigate("/hh?another=1")}
        >
          Use another machine
        </Button>
      </div>
    </div>
  );
}

export function EligibleList({ machineId, onPick }: { machineId: string; onPick: (woNo: string, workOrderId: string) => void }) {
  const list = useQuery({
    queryKey: ["hh", "eligible", machineId],
    queryFn: () =>
      api.get<{ id: string; woNo: string; priority: string; fatherCode: string; labelDescription: string; process: string; available: string; outstanding: string; uom: string; plan: { seq: number; plannedStart: string } | null; moved: boolean }[]>(
        `/shopfloor/machines/${machineId}/eligible-work-orders`,
      ),
  });
  if (list.isPending) return <Spinner />;
  if (list.error) return <Alert tone="danger">{(list.error as Error).message}</Alert>;
  if (!list.data.length) return <Alert tone="info">No released Job Order can start on this machine now. Scan one to see what it waits for.</Alert>;
  const firstPlanned = list.data.find((w) => w.plan);
  return (
    <div className="space-y-2">
      {firstPlanned && <p className="text-sm text-muted">In the order of the production schedule for this machine. Planned jobs come first.</p>}
      {list.data.map((w) => (
        <button key={w.id} onClick={() => onPick(w.woNo, w.id)} className={`block w-full rounded-md edge p-3 text-left active:bg-primary-soft ${w === firstPlanned ? "lift bg-primary-soft" : "bg-surface"}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-lg font-semibold">{w.woNo}</span>
            <span className="flex items-center gap-1">
              {w.plan ? <Badge tone={w === firstPlanned ? "primary" : "neutral"}>{w === firstPlanned ? "Do this next" : `Plan ${w.plan.seq}`}</Badge> : w.moved ? <Badge tone="info">Moved here</Badge> : firstPlanned && <Badge tone="warning">Not planned here</Badge>}
              <StatusBadge kind="priority" value={w.priority} />
            </span>
          </div>
          <p className="text-sm">
            {w.process}, {w.fatherCode}
          </p>
          <p className="truncate text-sm text-muted">{w.labelDescription}</p>
          <p className="text-sm">
            {formatQty(w.available)} {w.uom} ready to run, {formatQty(w.outstanding)} still to make
          </p>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 3 / 4 – Job Order preview and CHECK IN
// ---------------------------------------------------------------------------

export function HandheldWorkOrder() {
  const { can } = useAuth();
  const { machineId = "", woNo = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scan = useQuery({
    queryKey: ["hh", "wo", woNo, machineId],
    queryFn: () => api.get<WoView & { eligibility: { canStart: boolean; woProcessId: string | null; process: string | null; blockers: Blocker[]; warnings?: Blocker[]; change: { woProcessId: string; process: string } | null } }>(`/shopfloor/work-orders/by-number/${encodeURIComponent(woNo)}?machineId=${machineId}`),
    retry: false,
  });
  const tx = useTransaction();
  const [result, setResult] = useState<{ title: string; lines: string[]; notice?: Notice } | null>(null);
  const [early, setEarly] = useState(false);

  if (result) return <ResultPanel ok title={result.title} lines={result.lines} notice={result.notice} onDone={() => (void qc.invalidateQueries({ queryKey: ["hh"] }), navigate(`/hh/m/${machineId}`, { replace: true }))} />;
  if (scan.isPending) return <Centered><Spinner className="size-8" /></Centered>;
  if (scan.error) return <ErrorPanel message={(scan.error as Error).message} onRetry={() => navigate(`/hh/m/${machineId}`)} retryLabel="Back to machine" />;
  const wo = scan.data;
  const e = wo.eligibility;
  const step = wo.processes.find((p) => p.id === e.woProcessId) ?? wo.processes.find((p) => p.seq === wo.currentSeq) ?? null;

  const checkIn = () =>
    tx.run("/shopfloor/check-in", { machineId, workOrderId: wo.id }, (r: { sessionNo: string; process: string; available: string; warnings?: string[] }) =>
      setResult({
        title: "Production started",
        lines: [`${wo.woNo} – ${r.process}`, `Session ${r.sessionNo}`, `Available to produce: ${r.available} ${wo.uom}`],
        notice: r.warnings?.length ? { tone: "warning", text: `${r.warnings.join(" ")} Tell the material controller.` } : undefined,
      }),
    );

  return (
    <div className="space-y-4">
      <BackLink onClick={() => navigate(`/hh/m/${machineId}`)} />
      <section className="space-y-3 rounded-md edge lift bg-surface p-4">
        <WoHeader pjo={wo.pjo} woNo={wo.woNo} process={step ? `${step.seq}/${wo.processes.length} ${step.process.name}` : "—"} />
        <div className="flex flex-wrap gap-2">
          <StatusBadge kind="wo" value={wo.status} />
          {step && <StatusBadge kind="process" value={step.status} />}
        </div>
        {step && (
          <div className="grid grid-cols-2 gap-2">
            <Big label="Target" value={step.quantities.target} unit={wo.uom} />
            <Big label="Ready to run now" value={step.quantities.available} unit={wo.uom} strong />
            <Big label="Good so far" value={step.quantities.good} unit={wo.uom} />
            <Big label="Still to make" value={step.quantities.outstanding} unit={wo.uom} />
          </div>
        )}
        <ol className="space-y-1 text-sm">
          {wo.processes.map((p) => (
            <li key={p.id} className={cn("flex items-center justify-between rounded-lg px-2 py-1", p.id === step?.id && "bg-primary-soft")}>
              <span>
                {p.seq}. {p.process.name}
                {(p.assignedMachine ?? p.plannedMachine) && <span className="text-muted"> on {(p.assignedMachine ?? p.plannedMachine)!.code}</span>}
              </span>
              <StatusBadge kind="process" value={p.status} />
            </li>
          ))}
        </ol>
      </section>
      {e.canStart &&
        e.warnings?.map((w, i) => (
          <Alert key={i} tone="warning">
            {w.message} You can still start.
          </Alert>
        ))}
      {e.canStart ? (
        <TxButton tx={tx} size="xl" variant="primary" className="w-full" icon={<Play className="size-6" />} onClick={checkIn}>
          Check In (start work)
        </TxButton>
      ) : (
        <div className="space-y-2">
          {e.blockers.map((b, i) => (
            <Alert key={i} tone="danger">
              {b.message}
            </Alert>
          ))}
          {e.change && can("shopfloor.machine.change") && <RunHere key={e.change.woProcessId} woNo={wo.woNo} woProcessId={e.change.woProcessId} machineId={machineId} onDone={() => void scan.refetch()} />}
          {can("shopfloor.machine.change") && e.blockers.some((b) => b.code === "CHANGE_PENDING") && (
            <Button size="lg" className="w-full" onClick={() => navigate("/hh/changes")}>
              {can("shopfloor.machine.change.approve") ? "Approve or reject it" : "See the request"}
            </Button>
          )}
          {can("shopfloor.start.early") && e.blockers.some((b) => b.code === "NOT_PLANNED_YET") && (
            <Button size="lg" className="w-full" onClick={() => setEarly(true)}>
              Allow early start (supervisor)
            </Button>
          )}
          {early && <EarlyStartDialog wo={wo} onClose={() => (setEarly(false), void scan.refetch())} />}
          {can("shopfloor.process.authorize") && e.blockers.some((b) => b.code === "PREVIOUS_NOT_DONE" || b.code === "ALREADY_RUNNING") && (
            <Button size="lg" className="w-full" onClick={() => navigate(`/flows/authorise?wo=${wo.id}`)}>
              Authorise (supervisor)
            </Button>
          )}
        </div>
      )}
      <TxError tx={tx} onRetry={checkIn} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 5 – output, Step 6 – CHECK OUT, breakdown
// ---------------------------------------------------------------------------

export type Session = NonNullable<Dashboard["current"]>;

/** The machine stands still but the job stays checked in. A broken machine is a breakdown instead. */
export function StopForm({ session, onCancel, onDone }: { session: Session; onCancel: () => void; onDone: () => void }) {
  const reasons = useDowntimeReasons();
  const [remarks, setRemarks] = useState("");
  const [reasonCodeId, setReason] = useState("");
  const tx = useTransaction();
  const save = () => tx.run(`/shopfloor/sessions/${session.sessionId}/downtime`, { reasonCodeId, remarks }, onDone);
  return (
    <FormScreen title="Why did the machine stop?" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel}>
      {reasons.isPending ? <Spinner /> : reasons.error ? <Alert tone="danger">{(reasons.error as Error).message}</Alert> : null}
      {reasons.data && !reasons.data.length && <Alert tone="info">No stop reasons are set up yet. A supervisor adds them under Master Data › Reason Code.</Alert>}
      <div className="grid gap-2">
        {reasons.data?.map((r) => (
          <button key={r.id} type="button" aria-pressed={reasonCodeId === r.id} onClick={() => setReason(r.id)} className={cn("block w-full rounded-xl border-2 border-edge p-4 text-left text-lg font-semibold", reasonCodeId === r.id ? "bg-primary-soft ring-4 ring-action" : "bg-surface")}>
            {r.description}
          </button>
        ))}
      </div>
      <label className="block">
        <span className="mb-1 block text-base font-semibold">Note</span>
        <input value={remarks} onChange={(e) => setRemarks(e.target.value)} className="h-14 w-full rounded-md edge bg-surface px-4 text-lg" />
      </label>
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={!reasonCodeId} onClick={save}>
        Save stop
      </TxButton>
      <TxError tx={tx} onRetry={save} />
    </FormScreen>
  );
}

export function StopNotice({ session, canWork, onDone }: { session: Session; canWork: boolean; onDone: () => void }) {
  const tx = useTransaction();
  const resume = () => tx.run(`/shopfloor/sessions/${session.sessionId}/resume`, {}, onDone);
  return (
    <Alert tone="warning">
      <p className="text-lg font-bold">Stopped: {session.stop!.reason}</p>
      <p>
        Since {formatDateTime(session.stop!.startedAt)}
        {session.stop!.remarks && `. ${session.stop!.remarks}`}
      </p>
      {canWork && (
        <TxButton tx={tx} size="xl" variant="primary" className="mt-2 w-full" icon={<Play className="size-6" />} onClick={resume}>
          Running again
        </TxButton>
      )}
      <TxError tx={tx} onRetry={resume} />
    </Alert>
  );
}

export function OutputForm({ session, onCancel, onDone }: { session: Session; onCancel: () => void; onDone: (lines: string[], notice: Notice) => void }) {
  const [good, setGood] = useState("");
  const [waste, setWaste] = useState<WasteDraft[]>([]);
  const wasteReady = useWasteReady(waste);
  const tx = useTransaction();
  const save = () =>
    tx.run(`/shopfloor/sessions/${session.sessionId}/outputs`, { goodQty: good || 0, waste: wastePayload(waste) }, (r: { addedReject: string; sessionGood: string; sessionReject: string; rejectLimit: RejectLimit }) =>
      onDone([`+${formatQty(good || 0)} good, +${formatQty(r.addedReject)} reject`, `This session now: ${formatQty(r.sessionGood)} good / ${formatQty(r.sessionReject)} reject`], rejectNotice(session.process.name, r.rejectLimit)),
    );
  return (
    <FormScreen title="Record output" subtitle={`${session.workOrder.woNo} · ${session.process.name}`} onCancel={onCancel}>
      <QtyInput label="Good quantity (add)" value={good} onChange={setGood} unit={session.workOrder.uom} autoFocus />
      <WasteEditor workOrderId={session.workOrder.id} uom={session.workOrder.uom} lines={waste} onChange={setWaste} />
      <p className="text-sm text-muted">
        Session so far: {formatQty(session.machineGood)} good / {formatQty(session.machineReject)} reject. Can still add {formatQty(session.process.quantities.available)} {session.workOrder.uom}.
      </p>
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={(!Number(good) && !waste.length) || !wasteReady} onClick={save}>
        Save output
      </TxButton>
      <TxError tx={tx} onRetry={save} />
    </FormScreen>
  );
}

interface AltMachine {
  id: string;
  code: string;
  name: string;
  available: boolean;
  note: string | null;
}

export function CheckOutForm({ session, cut, onCancel, onDone }: { session: Session; cut?: Interruption | null; onCancel: () => void; onDone: (title: string, lines: string[], type: string | null, notice: Notice) => void }) {
  const { can } = useAuth();
  const [type, setType] = useState<(typeof CHECKOUT_TYPES)[number]["value"] | null>(cut ? "PARTIAL" : null);
  const [good, setGood] = useState(session.machineGood);
  // What this form was opened with: the server refuses it if a supervisor corrected the output since.
  const [recordedGood] = useState(session.machineGood);
  const [waste, setWaste] = useState<WasteDraft[]>([]);
  const wasteReady = useWasteReady(waste);
  const [remarks, setRemarks] = useState(cut ? `Cut queue by ${cut.urgentWoNo}` : "");
  const [toMachineId, setTo] = useState("");
  const [changeReason, setChangeReason] = useState("");
  const [changeReasonCodeId, setChangeReasonCodeId] = useState("");
  const changeReasons = useShopfloorReference().data?.machineChangeReasons;
  const [breakdownReason, setBreakdownReason] = useState("");
  const reasons = useReference();
  const alts = useQuery({
    queryKey: ["hh", "alts", session.process.id],
    queryFn: () => api.get<AltMachine[]>(`/shopfloor/work-order-processes/${session.process.id}/alternative-machines`),
    enabled: type === "MACHINE_CHANGE",
  });
  const tx = useTransaction();
  const types = CHECKOUT_TYPES.filter((t) => (t.value === "MACHINE_CHANGE" ? can("shopfloor.machine.change") : t.value === "MACHINE_BREAKDOWN" ? can("shopfloor.breakdown.report") : true));
  const target = Number(session.process.quantities.target);
  const processGoodAfter = Number(session.process.quantities.good) - Number(session.machineGood) + Number(good || 0);

  const submit = () =>
    tx.run(
      `/shopfloor/sessions/${session.sessionId}/check-out`,
      { type, totalGood: good || 0, recordedGood, waste: wastePayload(waste), remarks: remarks || null, toMachineId: toMachineId || null, changeReason: changeReason || null, changeReasonCodeId: type === "MACHINE_CHANGE" ? changeReasonCodeId || null : null, breakdownReason: breakdownReason || null },
      (r: { status: string; sessionGood: string; sessionReject: string; processGood: string; outstanding: string; breakdownNo: string | null; machineChange: { status: string } | null; rejectLimit: RejectLimit }) =>
        onDone("Production ended", [
          `${session.workOrder.woNo} – ${checkoutLabel(type)}`,
          `This session: ${formatQty(r.sessionGood)} good / ${formatQty(r.sessionReject)} reject`,
          `Process total: ${formatQty(r.processGood)} · outstanding ${formatQty(r.outstanding)}`,
          ...(r.breakdownNo ? [`Breakdown ${r.breakdownNo} recorded. Machine blocked until released.`] : []),
          ...(r.machineChange ? [r.machineChange.status === "APPROVED" ? "Machine change applied. Check In on the new machine." : "Machine change waiting for supervisor approval."] : []),
          ...(cut ? [`Next on this machine: ${cut.urgentWoNo} (cut queue)`] : []),
        ], type, rejectNotice(session.process.name, r.rejectLimit)),
    );

  return (
    <FormScreen title="Check Out (end work)" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel}>
      {cut && (
        <Alert tone="danger">
          Stopping for {cut.urgentWoNo}. Key in the real count; the rest continues {cut.action === "MOVE" ? `on ${cut.resumeMachine.code}` : "here afterwards"}.
        </Alert>
      )}
      <QtyInput label="Total good this session" value={good} onChange={setGood} unit={session.workOrder.uom} />
      <p className="text-sm text-muted">Already recorded: {formatQty(session.machineGood)} good / {formatQty(session.machineReject)} reject. The good total can't be lower; add only waste that isn't recorded yet.</p>
      <WasteEditor workOrderId={session.workOrder.id} uom={session.workOrder.uom} lines={waste} onChange={setWaste} />
      <fieldset className="space-y-2">
        <legend className="mb-1 text-base font-semibold">Why are you stopping?</legend>
        {types.map((t) => (
          <button
            key={t.value}
            type="button"
            onClick={() => setType(t.value)}
            className={cn("block w-full rounded-xl border-2 p-3 text-left", type === t.value ? "border-edge bg-primary-soft ring-4 ring-action" : "border-edge bg-surface")}
            aria-pressed={type === t.value}
          >
            <span className="flex items-center gap-2 text-lg font-semibold">
              {t.value === "COMPLETED" ? <CheckCircle2 className="size-5 text-success" /> : t.value === "MACHINE_BREAKDOWN" ? <AlertOctagon className="size-5 text-danger" /> : t.value === "MACHINE_CHANGE" ? <Wrench className="size-5" /> : <Pause className="size-5" />}
              {t.label}
            </span>
            <span className="text-sm text-muted">{t.hint}</span>
          </button>
        ))}
      </fieldset>
      {type === "COMPLETED" && processGoodAfter < target && <Alert tone="warning">Process good output {processGoodAfter} is below the target {target}. Give a reason below.</Alert>}
      {type === "MACHINE_CHANGE" && (
        <div className="space-y-2">
          <p className="text-base font-semibold">Continue on</p>
          {alts.data?.map((m) => (
            <button key={m.id} type="button" disabled={!m.available} onClick={() => setTo(m.id)} className={cn("block w-full rounded-xl border-2 p-3 text-left disabled:opacity-50", toMachineId === m.id ? "border-edge bg-primary-soft ring-4 ring-action" : "border-edge bg-surface")}>
              <span className="text-lg font-semibold">{m.code}</span> <span className="text-muted">{m.name}</span>
              {m.note && <span className="block text-sm text-muted">{m.note}</span>}
            </button>
          ))}
          {alts.data?.length === 0 && <Alert tone="warning">No other machine can do this process.</Alert>}
          <ReasonCodeSelect large reasons={changeReasons} value={changeReasonCodeId} onPick={(r) => (setChangeReasonCodeId(r?.id ?? ""), r && !changeReason.trim() && setChangeReason(r.description))} />
          <TextInput label="Reason for machine change" value={changeReason} onChange={setChangeReason} />
        </div>
      )}
      {type === "MACHINE_BREAKDOWN" && <ReasonTiles reasons={reasons} value={breakdownReason} onChange={setBreakdownReason} />}
      <TextInput label={type === "COMPLETED" && processGoodAfter < target ? "Reason (required)" : "Remarks"} value={remarks} onChange={setRemarks} />
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={!type || !wasteReady} onClick={submit}>
        Confirm Check Out
      </TxButton>
      <TxError tx={tx} onRetry={submit} />
    </FormScreen>
  );
}

export function BreakdownForm({ machine, session, onCancel, onDone }: { machine: Dashboard["machine"]; session: Session | null; onCancel: () => void; onDone: (lines: string[]) => void }) {
  const reasons = useReference();
  const [reason, setReason] = useState("");
  const [remarks, setRemarks] = useState("");
  const [good, setGood] = useState(session?.machineGood ?? "");
  const [recordedGood] = useState(session?.machineGood);
  const [waste, setWaste] = useState<WasteDraft[]>([]);
  const wasteReady = useWasteReady(waste);
  const tx = useTransaction();
  const submit = () =>
    tx.run(`/shopfloor/machines/${machine.id}/breakdowns`, { reason, remarks: remarks || null, ...(session ? { totalGood: good || 0, recordedGood, waste: wastePayload(waste) } : {}) }, (r: { breakdownNo: string; sessionNo: string | null; outstanding: string | null }) =>
      onDone([`${r.breakdownNo} on ${machine.code}`, ...(r.sessionNo ? [`Session ${r.sessionNo} ended with your latest output. Outstanding ${r.outstanding}.`] : []), "The machine is blocked until maintenance releases it."]),
    );
  return (
    <FormScreen title={`Report breakdown – ${machine.code}`} subtitle={session ? `${session.workOrder.woNo} · ${session.process.name} will be stopped` : "No running session"} onCancel={onCancel}>
      {session && (
        <>
          <QtyInput label="Latest total good this session" value={good} onChange={setGood} unit={session.workOrder.uom} />
          <p className="text-sm text-muted">Already recorded: {formatQty(session.machineGood)} good / {formatQty(session.machineReject)} reject.</p>
          <WasteEditor workOrderId={session.workOrder.id} uom={session.workOrder.uom} lines={waste} onChange={setWaste} />
        </>
      )}
      <ReasonTiles reasons={reasons} value={reason} onChange={setReason} />
      <TextInput label="What happened" value={remarks} onChange={setRemarks} />
      <Alert tone="warning">Stop the machine and follow the factory's safety procedure. This report records the breakdown; it doesn't replace physical safety steps.</Alert>
      <TxButton tx={tx} size="xl" variant="danger" className="w-full" disabled={!reason || !wasteReady} onClick={submit}>
        Report breakdown
      </TxButton>
      <TxError tx={tx} onRetry={submit} />
    </FormScreen>
  );
}

/** The scanned job belongs to another machine: ask to run it on this one. */
function RunHere({ woNo, woProcessId, machineId, onDone }: { woNo: string; woProcessId: string; machineId: string; onDone: () => void }) {
  const { can } = useAuth();
  const [reason, setReason] = useState("");
  const [reasonCodeId, setReasonCodeId] = useState("");
  const changeReasons = useShopfloorReference().data?.machineChangeReasons;
  const tx = useTransaction();
  const approver = can("shopfloor.machine.change.approve");
  const submit = () => tx.run("/shopfloor/machine-changes", { woProcessId, toMachineId: machineId, reason, reasonCodeId: reasonCodeId || null }, onDone);
  return (
    <section className="space-y-3 rounded-md edge lift bg-surface p-4">
      <p className="text-lg font-bold">Run {woNo} here instead?</p>
      <ReasonCodeSelect large reasons={changeReasons} value={reasonCodeId} onPick={(r) => (setReasonCodeId(r?.id ?? ""), r && !reason.trim() && setReason(r.description))} />
      <TextInput label="Reason" value={reason} onChange={setReason} />
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={!reason.trim()} onClick={submit}>
        {approver ? "Move it to this machine" : "Request machine change"}
      </TxButton>
      {!approver && <p className="text-sm text-muted">A supervisor must approve before you can Check In.</p>}
      <TxError tx={tx} onRetry={submit} />
    </section>
  );
}

/** Change Machine for work that is stopped or not started. */
export function HandheldChangeMachine() {
  const { machineId = "", woProcessId = "" } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const [query] = useSearchParams();
  const woNo = query.get("wo") ?? "";
  const back = query.get("back") === "changes" ? "/hh/changes" : `/hh/m/${machineId}`;
  const alts = useQuery({ queryKey: ["hh", "alts", woProcessId], queryFn: () => api.get<AltMachine[]>(`/shopfloor/work-order-processes/${woProcessId}/alternative-machines`) });
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [reasonCodeId, setReasonCodeId] = useState("");
  const changeReasons = useShopfloorReference().data?.machineChangeReasons;
  const tx = useTransaction();
  const [done, setDone] = useState<string | null>(null);
  const submit = () => tx.run("/shopfloor/machine-changes", { woProcessId, toMachineId: to, reason, reasonCodeId: reasonCodeId || null }, (r: { status: string }) => setDone(r.status));
  if (done) {
    return (
      <ResultPanel
        ok
        title={done === "APPROVED" ? "Machine changed" : "Change requested"}
        lines={[woNo, done === "APPROVED" ? "Go to the new machine, scan it and the Job Order, then Check In." : "A supervisor must approve the change before work can start on the new machine."]}
        onDone={() => navigate(back, { replace: true })}
      />
    );
  }
  return (
    <FormScreen title={`Change machine – ${woNo}`} subtitle={can("shopfloor.machine.change.approve") ? "Applies immediately" : "Needs supervisor approval"} onCancel={() => navigate(back)}>
      {alts.data?.map((m) => (
        <button key={m.id} type="button" disabled={!m.available} onClick={() => setTo(m.id)} className={cn("block w-full rounded-xl border-2 p-3 text-left disabled:opacity-50", to === m.id ? "border-edge bg-primary-soft ring-4 ring-action" : "border-edge bg-surface")}>
          <span className="text-lg font-semibold">{m.code}</span> <span className="text-muted">{m.name}</span>
          {m.note && <span className="block text-sm text-muted">{m.note}</span>}
        </button>
      ))}
      {alts.data?.length === 0 && <Alert tone="warning">No other machine can do this process.</Alert>}
      <ReasonCodeSelect large reasons={changeReasons} value={reasonCodeId} onPick={(r) => (setReasonCodeId(r?.id ?? ""), r && !reason.trim() && setReason(r.description))} />
      <TextInput label="Reason" value={reason} onChange={setReason} />
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={!to || !reason.trim()} onClick={submit}>
        {can("shopfloor.machine.change.approve") ? "Change machine" : "Request change"}
      </TxButton>
      <TxError tx={tx} onRetry={submit} />
    </FormScreen>
  );
}

// ---------------------------------------------------------------------------
// Transactions with idempotency + retry
// ---------------------------------------------------------------------------

export interface Tx {
  busy: boolean;
  error: ApiError | null;
  /** Keeps the same transaction id until the server confirms, so a retry never doubles. */
  run: <R>(path: string, body: Record<string, unknown>, onOk: (r: R) => void) => Promise<void>;
}

export function useTransaction(): Tx {
  const [txnId, setTxnId] = useState(newTxnId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run: Tx["run"] = async (path, body, onOk) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<Parameters<typeof onOk>[0]>(path, { ...body, clientTxnId: txnId });
      setTxnId(newTxnId());
      onOk(r);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Something went wrong.");
      // A refused request (4xx) was not applied: new id for the next attempt.
      if (err.status !== 0 && err.status < 500) setTxnId(newTxnId());
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function TxButton({ tx, children, ...rest }: { tx: Tx } & React.ComponentProps<typeof Button>) {
  return (
    <Button {...rest} loading={tx.busy}>
      {children}
    </Button>
  );
}

export function TxError({ tx, onRetry }: { tx: Tx; onRetry: () => void }) {
  if (!tx.error) return null;
  const network = tx.error.status === 0 || tx.error.status >= 500;
  return (
    <div role="alert" className="space-y-2 rounded-xl border-2 border-danger bg-danger-soft p-3 text-base text-danger">
      <p className="font-semibold">{network ? "Not saved – no connection to the server." : "Not saved."}</p>
      <p>{tx.error.message}</p>
      {tx.error.issues.map((i) => (
        <p key={i.path}>• {i.message}</p>
      ))}
      {network && (
        <Button size="lg" variant="danger" className="w-full" loading={tx.busy} onClick={onRetry}>
          Retry (safe – it won't be saved twice)
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small UI pieces
// ---------------------------------------------------------------------------

const useReference = () => useShopfloorReference().data?.breakdownReasons ?? [];

function ReasonTiles({ reasons, value, onChange }: { reasons: { code: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-base font-semibold">Breakdown reason</legend>
      <div className="grid grid-cols-2 gap-2">
        {reasons.map((r) => (
          <button key={r.code} type="button" onClick={() => onChange(r.code)} aria-pressed={value === r.code} className={cn("min-h-14 rounded-xl border-2 p-2 text-base font-medium", value === r.code ? "border-edge bg-danger-fill text-on-fill" : "border-edge bg-surface")}>
            {r.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function WoHeader({ pjo, woNo, process }: { pjo: WoView["pjo"]; woNo: string; process: string }) {
  return (
    <div className="flex gap-3">
      <ArtworkThumb file={pjo.artworkFile} className="size-20" />
      <div className="min-w-0">
        <p className="text-2xl font-bold">{woNo}</p>
        <p className="text-base font-medium">{process}</p>
        <p className="text-sm text-muted">
          {pjo.fatherCode}, Artwork Rev {String(pjo.artworkRevision).padStart(2, "0")}
        </p>
        <p className="line-clamp-2 text-sm">{pjo.labelDescription}</p>
      </div>
    </div>
  );
}

const Big = ({ label, value, unit, strong }: { label: string; value: string; unit?: string; strong?: boolean }) => (
  <div className={cn("rounded-xl px-3 py-2", strong ? "bg-primary-soft" : "bg-surface-2")}>
    <p className="text-xs text-muted">{label}</p>
    <p className="text-2xl font-bold tabular-nums">
      {formatQty(value)} <span className="text-sm font-normal text-muted">{unit}</span>
    </p>
  </div>
);

function Progress({ good, target }: { good: string; target: string }) {
  const pct = Number(target) ? Math.min(100, Math.round((Number(good) / Number(target)) * 100)) : 0;
  return (
    <div>
      <div className="h-5 overflow-hidden rounded-md edge bg-surface" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Process progress">
        <div className="h-full bg-action" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-right text-sm text-muted">{pct}% of target</p>
    </div>
  );
}

export function QtyInput({ label, value, onChange, unit, autoFocus }: { label: string; value: string; onChange: (v: string) => void; unit: string; autoFocus?: boolean }) {
  return (
    <label className="block">
      <span className="mb-1 block text-base font-medium">{label}</span>
      <div className="flex items-center gap-2">
        <input
          value={value}
          // Leading zeros dropped: typing over a prefilled "0" gives 1500, not 01500.
          onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, "").replace(/^0+(?=\d)/, ""))}
          // Select the figure so a new count replaces it instead of adding digits.
          onFocus={(e) => e.currentTarget.select()}
          inputMode="decimal"
          autoFocus={autoFocus}
          className="h-14 min-w-0 flex-1 rounded-md edge bg-surface px-4 text-2xl font-semibold tabular-nums focus:border-focus focus:ring-2 focus:ring-focus/30 focus:outline-none"
        />
        <span className="w-14 text-base text-muted">{unit}</span>
      </div>
    </label>
  );
}

export function TextInput({ label, value, onChange, list, hint }: { label: string; value: string; onChange: (v: string) => void; list?: string; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-base font-medium">{label}</span>
      <input value={value} list={list} onChange={(e) => onChange(e.target.value)} maxLength={500} className="h-14 w-full rounded-md edge bg-surface px-4 text-lg focus:border-focus focus:ring-2 focus:ring-focus/30 focus:outline-none" />
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function FormScreen({ title, subtitle, onCancel, children }: { title: string; subtitle?: string; onCancel: () => void; children: ReactNode }) {
  return (
    <div className="space-y-4">
      <BackLink onClick={onCancel} label="Cancel" />
      <div>
        <h2 className="text-xl font-semibold">{title}</h2>
        {subtitle && <p className="text-base text-muted">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

export const BackLink = ({ onClick, label = "Back" }: { onClick: () => void; label?: string }) => (
  <button onClick={onClick} className="flex min-h-11 items-center gap-1 text-base font-medium text-primary">
    <ArrowLeft className="size-5" /> {label}
  </button>
);

export function Alert({ tone, children }: { tone: "danger" | "warning" | "info"; children: ReactNode }) {
  const cls = { danger: "bg-danger-soft text-danger", warning: "bg-warning-soft text-warning", info: "bg-info-soft text-info" }[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("rounded-md edge p-3 text-base", cls)}>
      {children}
    </div>
  );
}

export function ResultPanel({ ok, title, lines, notice, onDone }: { ok: boolean; title: string; lines: string[]; notice?: Notice; onDone: () => void }) {
  return (
    <div className={cn("flex flex-col items-center gap-4 rounded-md edge lift p-6 text-center", ok ? "bg-success-soft" : "bg-danger-soft")} role="status">
      {ok ? <CheckCircle2 className="size-16 text-success" /> : <XCircle className="size-16 text-danger" />}
      <p className="text-2xl font-bold">{title}</p>
      <div className="space-y-1 text-lg">
        {lines.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
      </div>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Button size="xl" variant="primary" className="w-full" onClick={onDone} autoFocus>
        OK
      </Button>
    </div>
  );
}

export function ErrorPanel({ message, onRetry, retryLabel = "Try again" }: { message: string; onRetry: () => void; retryLabel?: string }) {
  return (
    <div className="space-y-4 rounded-md edge lift bg-danger-soft p-6 text-center">
      <XCircle className="mx-auto size-14 text-danger" />
      <p className="text-lg">{message}</p>
      <Button size="xl" className="w-full" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}
