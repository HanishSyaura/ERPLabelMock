import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertOctagon, ArrowLeftRight, ClipboardCheck, ClipboardList, Disc3, Droplet, Factory, Gauge, MoreHorizontal, Pause, Play, Square, Wrench, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Dialog, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { ArtworkThumb } from "@/modules/bom/artwork";
import type { WoView } from "@/modules/planning/api";
import { EarlyStartDialog } from "@/modules/planning/order-dialogs";
import { ReasonCodeSelect } from "@/modules/planning/reason-select";
import { rejectNotice } from "@/modules/shopfloor/reject";
import { useShopfloorReference } from "@/modules/shopfloor/waste";
import { BreakdownForm, CheckOutForm, MachineTiles, OutputForm, RunHere, StopForm, StopNotice, type AltMachine } from "./forms";
import { IssueJobMaterial, JobMaterialList, type JobMaterialLine } from "./job-material";
import { InkIssueForm, InspectForm, JobTools, RollsForm } from "./handheld-floor";
import { ScreenTitle } from "./handheld-home";
import { ScanBox } from "./scan-box";
import { SetupForm } from "./setup-form";
import { TxButton, TxError, useTransaction } from "./transaction";
import type { Blocker, Dashboard } from "./types";
import { Actions, Alert, allowLeave, Big, ErrorPanel, FormScreen, Loading, Panel, Progress, ResultPanel, RowButton, Section, TextInput, type Notice } from "./ui";
import { useSteps } from "./use-params";

/** Machine and Job Order screens of the handheld. */

/** Cut queue: stop this job, start the urgent one, continue the stopped one. */
export function CutQueueNotice({ d, onStop, onStart }: { d: Dashboard; onStop?: () => void; onStart?: (woNo: string, workOrderId: string) => void }) {
  const { stop, next, resume } = d.cutQueue;
  const ready = !d.current && d.machine.isActive && !["BREAKDOWN", "MAINTENANCE", "OFFLINE"].includes(d.machine.status) && d.blockers.length === 0;
  return (
    <>
      {stop && (
        <Alert tone="danger">
          <p className="text-lg font-semibold">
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
          <p className="text-lg font-semibold">Next: {next.urgentWoNo} (cut queue)</p>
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
          <p className="text-lg font-semibold">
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

const BLOCKED = ["BREAKDOWN", "MAINTENANCE", "OFFLINE"];

export function HandheldMachine() {
  const { machineId = "" } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const dash = useQuery({ queryKey: ["hh", "dash", machineId], queryFn: () => api.get<Dashboard>(`/shopfloor/machines/${machineId}/dashboard`), refetchInterval: 15_000 });
  const steps = useSteps();
  const panel = steps.params.get("do");
  const [result, setResult] = useState<{ ok: boolean; title: string; lines: string[]; notice?: Notice } | null>(null);
  const [more, setMore] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["hh"] });

  // Only a first load that failed replaces the screen: a refresh lost to weak Wi-Fi must not close an open form.
  if (!dash.data) return dash.error ? <ErrorPanel message={(dash.error as Error).message} onRetry={() => void dash.refetch()} /> : <Loading />;
  const d = dash.data;
  const m = d.machine;
  const cur = d.current;

  if (result) return <ResultPanel {...result} onDone={() => (setResult(null), void refresh())} />;

  const open = (what: string) => (setMore(false), steps.open({ do: what }));
  const close = () => steps.back("do");
  const finish = (r: { ok: boolean; title: string; lines: string[]; notice?: Notice } | null) => {
    allowLeave();
    setResult(r);
    close();
    void refresh();
  };
  const canWork = cur ? cur.isMine || can("shopfloor.session.supervise") : false;
  if (panel === "breakdown" && can("shopfloor.breakdown.report")) return <BreakdownForm machine={m} session={canWork ? cur : null} onCancel={close} onDone={(lines) => finish({ ok: true, title: "Breakdown reported", lines })} />;
  if (cur && panel) {
    const subtitle = `${cur.workOrder.woNo}, ${cur.process.name}`;
    if (panel === "output" && canWork) return <OutputForm session={cur} onCancel={close} onDone={(lines, notice) => finish({ ok: true, title: "Output saved", lines, notice })} />;
    if (panel === "checkout" && canWork) return <CheckOutForm session={cur} cut={d.cutQueue.stop} onCancel={close} onDone={(title, lines, _type, notice) => finish({ ok: true, title, lines, notice })} />;
    if (panel === "stop" && canWork) return <StopForm session={cur} onCancel={close} onDone={() => finish(null)} />;
    if (panel === "parameters" && canWork)
      return <SetupForm kind="PARAMETERS" sessionId={cur.sessionId} subtitle={subtitle} onCancel={close} onDone={(ok) => finish({ ok, title: "Parameters saved", lines: ok ? [] : ["A parameter is outside its limits. Your supervisor is notified; correct the machine and record again."] })} />;
    if (panel === "setup" && canWork) return <SetupForm sessionId={cur.sessionId} subtitle={subtitle} onCancel={close} onDone={(ok) => finish({ ok: true, title: "Set-up saved", lines: ok ? [] : ["Something is outside its limits. Tell your supervisor."] })} />;
    if (panel === "inspect") return <InspectForm session={cur} onCancel={close} onDone={(title, lines, ok) => finish({ ok, title, lines })} />;
    if (panel === "rolls") return <RollsForm session={cur} onCancel={close} onDone={(title, lines) => finish({ ok: true, title, lines })} />;
    if (panel === "ink") return <InkIssueForm session={cur} onCancel={close} onDone={(title, lines) => finish({ ok: true, title, lines })} />;
  }

  const startWo = (code: string) => void navigate(`/hh/m/${m.id}/wo/${encodeURIComponent(code.toUpperCase())}`);
  const reject = cur ? rejectNotice(cur.process.name, cur.process.rejectLimit) : null;
  const record = can("shopfloor.output.record");
  // Everything besides output and Check Out; what still has to be done also shows on the screen itself.
  const tools: { key: string; label: string; sub?: string; icon: LucideIcon; show: boolean }[] = [
    { key: "stop", label: "Machine stopped", sub: "Stands still with a reason; the job stays checked in", icon: Pause, show: !!cur && canWork && !cur.stop && record },
    { key: "breakdown", label: "Report breakdown", sub: "Blocks the machine until it is released", icon: AlertOctagon, show: can("shopfloor.breakdown.report") && m.status !== "BREAKDOWN" },
    { key: "setup", label: "Set-up sheet", sub: cur?.setup?.recorded ? "Recorded" : "Not recorded yet", icon: Wrench, show: !!cur?.setup && canWork && record },
    { key: "parameters", label: "Process parameters", sub: cur?.parameters?.lastAt ? `Last ${formatDateTime(cur.parameters.lastAt)}${cur.parameters.ok === false ? ", outside limits" : ""}` : "Not recorded yet", icon: Gauge, show: !!cur?.parameters && canWork && record },
    { key: "inspect", label: "Inspect", sub: "First article or in-process check", icon: ClipboardCheck, show: !!cur && can("qc.ipqc.inspect") },
    { key: "rolls", label: "Register rolls", icon: Disc3, show: !!cur && can("shopfloor.roll.manage") },
    { key: "ink", label: "Issue ink", icon: Droplet, show: !!cur && can("planning.ink.manage") },
  ];
  const shown = tools.filter((t) => t.show);
  const todo = shown.filter((t) => (t.key === "setup" && !cur!.setup!.recorded) || (t.key === "parameters" && (!cur!.parameters!.lastAt || cur!.parameters!.ok === false)));

  return (
    <div className="flex flex-1 flex-col gap-4">
      <ScreenTitle icon={Factory} title={m.code} sub={m.name} onBack={() => navigate("/hh?home=1")} aside={<StatusBadge kind="machine" value={m.status} />} />
      {d.openBreakdown && (
        <Alert tone="danger">
          {d.openBreakdown.breakdownNo}: {d.openBreakdown.reason.replace(/_/g, " ").toLowerCase()}, {d.openBreakdown.status === "UNDER_MAINTENANCE" ? "under maintenance" : "waiting for maintenance"}. No production until a supervisor releases the machine.
        </Alert>
      )}
      <CutQueueNotice d={d} onStop={canWork ? () => open("checkout") : undefined} onStart={startWo} />
      {!cur && d.blockers.filter((b) => b.code !== "MACHINE_BLOCKED").map((b) => <Alert key={b.code} tone="danger">{b.message}</Alert>)}
      {cur?.stop && <StopNotice session={cur} canWork={canWork} onDone={() => void refresh()} />}

      <div className="grid items-start gap-4 md:grid-cols-2">
        {cur ? (
          <Panel>
            <WoHeader pjo={cur.workOrder.pjo} woNo={cur.workOrder.woNo} process={`${cur.process.seq}/${cur.process.routeLength} ${cur.process.name}`} />
            <Progress good={cur.process.quantities.good} target={cur.process.quantities.target} />
            <div className="grid grid-cols-2 gap-2">
              <Big label="Good this session" value={cur.machineGood} unit={cur.workOrder.uom} strong />
              <Big label="Still to make" value={cur.process.quantities.outstanding} unit={cur.workOrder.uom} strong />
              <Big label="Good, whole process" value={cur.process.quantities.good} unit={`of ${formatQty(cur.process.quantities.target)}`} />
              <Big label="Reject this session" value={cur.machineReject} unit={cur.workOrder.uom} />
            </div>
            <p className="text-sm text-muted">
              Started {formatDateTime(cur.checkInAt)} by {cur.operator}
            </p>
          </Panel>
        ) : (
          !BLOCKED.includes(m.status) &&
          d.blockers.length === 0 && (
            <Section title="Start a job">
              <ScanBox label="Scan the Job Order" placeholder="e.g. JO-2026-00001" onScan={startWo} />
              <EligibleList machineId={m.id} onPick={startWo} />
            </Section>
          )
        )}
        <div className="min-w-0 space-y-4">
          {cur && (
            <>
              {reject && <Alert tone={reject.tone}>{reject.text}</Alert>}
              {cur.firstArticle.required && !cur.firstArticle.passed && (
                <Alert tone="warning">
                  <p>{cur.firstArticle.inspNo ? `First article ${cur.firstArticle.inspNo} failed.` : "Waiting for the first article."} Good output counts after QC passed it; waste can be recorded now.</p>
                  {can("qc.ipqc.inspect") && (
                    <Button size="lg" className="mt-2 w-full" onClick={() => open("inspect")}>
                      Inspect now
                    </Button>
                  )}
                </Alert>
              )}
              {todo.length > 0 && (
                <Section title="To do">
                  {todo.map((t) => (
                    <RowButton key={t.key} icon={t.icon} title={t.label} sub={t.sub} onClick={() => open(t.key)} />
                  ))}
                </Section>
              )}
              {!canWork && <Alert tone="info">This session belongs to {cur.operator}. Only they or a supervisor can record on it.</Alert>}
              <JobTools workOrderId={cur.workOrder.id} />
            </>
          )}
          {d.pausedWork.length > 0 && (
            <Section title="Paused work on this machine">
              {d.pausedWork.map((p) => (
                <Panel key={p.woProcessId} className="gap-2 p-3">
                  <div>
                    <p className="text-lg font-semibold">{p.woNo}</p>
                    <p className="text-sm text-muted">
                      {p.process}, {formatQty(p.good)} good so far{p.woStatus === "ON_HOLD" ? ", on hold" : ""}
                    </p>
                    {p.cutQueueBy && <p className="text-sm text-danger">Paused: cut queue by {p.cutQueueBy}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {!cur && !p.cutQueueBy && !BLOCKED.includes(m.status) && p.woStatus !== "ON_HOLD" && (
                      <Button size="lg" variant="primary" className="flex-1" icon={<Play className="size-5" />} onClick={() => startWo(p.woNo)}>
                        Resume
                      </Button>
                    )}
                    {can("shopfloor.machine.change") && (
                      <Button size="lg" className="flex-1" icon={<ArrowLeftRight className="size-5" />} onClick={() => navigate(`/hh/m/${m.id}/change/${p.woProcessId}?wo=${encodeURIComponent(p.woNo)}`)}>
                        Change machine
                      </Button>
                    )}
                  </div>
                </Panel>
              ))}
            </Section>
          )}
          <p className="text-sm text-muted">
            This working day on {m.code}: {formatQty(d.today.good)} good, {formatQty(d.today.reject)} reject
          </p>
        </div>
      </div>

      {(shown.length > 0 || (cur && canWork)) && (
        <Actions>
          {cur && canWork && (
            <>
              <Button size="xl" className="min-w-0 flex-1 px-2" onClick={() => open("output")} icon={<ClipboardList className="size-5 max-[359px]:hidden" />}>
                Output
              </Button>
              <Button size="xl" variant="primary" className="min-w-0 flex-1 px-2" onClick={() => open("checkout")} icon={<Square className="size-5 max-[359px]:hidden" />}>
                Check Out
              </Button>
            </>
          )}
          {shown.length > 0 && (
            <Button size="xl" className={cn("px-4", !(cur && canWork) && "flex-1")} onClick={() => setMore(true)} icon={<MoreHorizontal className="size-6" />} aria-label="More">
              {!(cur && canWork) && "More"}
            </Button>
          )}
        </Actions>
      )}
      <Dialog open={more} onClose={() => setMore(false)} title={`More on ${m.code}`} size="sm">
        <div className="space-y-2">
          {shown.map((t) => (
            <RowButton key={t.key} icon={t.icon} title={t.label} sub={t.sub} onClick={() => open(t.key)} />
          ))}
        </div>
      </Dialog>
    </div>
  );
}

export function EligibleList({ machineId, onPick }: { machineId: string; onPick: (woNo: string, workOrderId: string) => void }) {
  const list = useQuery({
    queryKey: ["hh", "eligible", machineId],
    queryFn: () =>
      api.get<{ id: string; woNo: string; priority: string; fatherCode: string; labelDescription: string; process: string; available: string; outstanding: string; uom: string; plan: { seq: number; plannedStart: string } | null; moved: boolean; issueFirst: boolean }[]>(
        `/shopfloor/machines/${machineId}/eligible-work-orders`,
      ),
  });
  const [all, setAll] = useState(false);
  if (!list.data) return list.error ? <Alert tone="danger">{(list.error as Error).message}</Alert> : <Spinner />;
  if (!list.data.length) return <Alert tone="info">No released Job Order can start on this machine now. Scan one to see what it waits for.</Alert>;
  const firstPlanned = list.data.find((w) => w.plan);
  const rows = all ? list.data : list.data.slice(0, 3);
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">{firstPlanned ? "Or choose one, in the order of the production schedule:" : "Or choose one:"}</p>
      {rows.map((w) => (
        <RowButton
          key={w.id}
          highlight={w === firstPlanned}
          onClick={() => onPick(w.woNo, w.id)}
          title={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {w.woNo}
              {w.plan ? <Badge tone={w === firstPlanned ? "primary" : "neutral"}>{w === firstPlanned ? "Do this next" : `Plan ${w.plan.seq}`}</Badge> : w.moved ? <Badge tone="info">Moved here</Badge> : firstPlanned && <Badge tone="warning">Not planned here</Badge>}
              {w.issueFirst && <Badge tone="warning">Material not issued</Badge>}
              <StatusBadge kind="priority" value={w.priority} />
            </span>
          }
          sub={
            <>
              <span className="block text-text">
                {w.process}, {w.fatherCode}
              </span>
              <span className="line-clamp-1">{w.labelDescription}</span>
              <span className="block">
                {formatQty(w.available)} {w.uom} ready to run, {formatQty(w.outstanding)} still to make
              </span>
            </>
          }
        />
      ))}
      {list.data.length > 3 && (
        <Button size="lg" className="w-full" onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all ${list.data.length}`}
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Job Order preview and Check In
// ---------------------------------------------------------------------------

export function HandheldWorkOrder() {
  const { can } = useAuth();
  const { machineId = "", woNo = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scan = useQuery({
    queryKey: ["hh", "wo", woNo, machineId],
    queryFn: () => api.get<WoView & { material: JobMaterialLine[]; eligibility: { canStart: boolean; issueFirst: boolean; woProcessId: string | null; process: string | null; blockers: Blocker[]; warnings?: Blocker[]; change: { woProcessId: string; process: string } | null } }>(`/shopfloor/work-orders/by-number/${encodeURIComponent(woNo)}?machineId=${machineId}`),
    retry: false,
  });
  const tx = useTransaction();
  const [result, setResult] = useState<{ title: string; lines: string[]; notice?: Notice } | null>(null);
  const [early, setEarly] = useState(false);
  const steps = useSteps();
  const [issued, setIssued] = useState<{ text: string; warnings: string[] } | null>(null);

  if (result) return <ResultPanel ok {...result} onDone={() => (void qc.invalidateQueries({ queryKey: ["hh"] }), navigate(`/hh/m/${machineId}`, { replace: true }))} />;
  if (!scan.data) return scan.error ? <ErrorPanel message={(scan.error as Error).message} onRetry={() => navigate(`/hh/m/${machineId}`, { replace: true })} retryLabel="Back to machine" /> : <Loading />;
  const wo = scan.data;
  const e = wo.eligibility;
  const step = wo.processes.find((p) => p.id === e.woProcessId) ?? wo.processes.find((p) => p.seq === wo.currentSeq) ?? null;

  const issuing = wo.material.find((l) => l.lineId === steps.params.get("issue"));
  if (issuing)
    return (
      <IssueJobMaterial
        key={issuing.lineId}
        line={issuing}
        startLot={steps.params.get("lot") ?? ""}
        epcNo={steps.params.get("epc")}
        onBack={() => steps.back("issue", "lot", "epc")}
        onSaved={(text, warnings) => {
          allowLeave();
          setIssued({ text, warnings });
          void qc.invalidateQueries({ queryKey: ["hh"] });
          void qc.invalidateQueries({ queryKey: ["planning"] });
          steps.back("issue", "lot", "epc");
        }}
      />
    );

  const checkIn = () =>
    tx.run("/shopfloor/check-in", { machineId, workOrderId: wo.id }, (r: { sessionNo: string; process: string; available: string; warnings?: string[] }) =>
      setResult({
        title: "Production started",
        lines: [`${wo.woNo}, ${r.process}`, `Session ${r.sessionNo}`, `Available to produce: ${formatQty(r.available)} ${wo.uom}`],
        notice: r.warnings?.length ? { tone: "warning", text: `${r.warnings.join(" ")} Tell the material controller.` } : undefined,
      }),
    );

  return (
    <div className="flex flex-1 flex-col gap-4">
      <ScreenTitle icon={ClipboardList} title="Job Order" onBack={() => navigate(`/hh/m/${machineId}`)} />
      <div className="grid items-start gap-4 md:grid-cols-2">
        <Panel>
          <WoHeader pjo={wo.pjo} woNo={wo.woNo} process={step ? `${step.seq}/${wo.processes.length} ${step.process.name}` : "—"} />
          {step && (
            <div className="grid grid-cols-2 gap-2">
              <Big label="Ready to run now" value={step.quantities.available} unit={wo.uom} strong />
              <Big label="Still to make" value={step.quantities.outstanding} unit={wo.uom} strong />
              <Big label="Good so far" value={step.quantities.good} unit={wo.uom} />
              <Big label="Target" value={step.quantities.target} unit={wo.uom} />
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <StatusBadge kind="wo" value={wo.status} />
          </div>
        </Panel>
        <div className="min-w-0 space-y-4">
          {e.canStart ? (
            e.warnings?.map((w, i) => (
              <Alert key={i} tone="warning">
                {w.message} You can still start.
              </Alert>
            ))
          ) : (
            <>
              {e.blockers.map((b, i) => (
                <Alert key={i} tone="danger">
                  {b.message}
                </Alert>
              ))}
              {e.change && can("shopfloor.machine.change") && <RunHere key={e.change.woProcessId} woNo={wo.woNo} woProcessId={e.change.woProcessId} machineId={machineId} onDone={() => void scan.refetch()} />}
              {can("shopfloor.machine.change") && e.blockers.some((b) => b.code === "CHANGE_PENDING") && (
                <Button size="xl" className="w-full" onClick={() => navigate("/hh/changes")}>
                  {can("shopfloor.machine.change.approve") ? "Approve or reject it" : "See the request"}
                </Button>
              )}
              {can("shopfloor.start.early") && e.blockers.some((b) => b.code === "NOT_PLANNED_YET") && (
                <Button size="xl" className="w-full" onClick={() => setEarly(true)}>
                  Allow early start (supervisor)
                </Button>
              )}
              {early && <EarlyStartDialog wo={wo} onClose={() => (setEarly(false), void scan.refetch())} />}
              {can("shopfloor.process.authorize") && e.blockers.some((b) => b.code === "PREVIOUS_NOT_DONE" || b.code === "ALREADY_RUNNING") && (
                <Button size="xl" className="w-full" onClick={() => navigate(`/flows/authorise?wo=${wo.id}`)}>
                  Authorise on the web page
                </Button>
              )}
            </>
          )}
          {issued && <Alert tone={issued.warnings.length ? "warning" : "success"}>{[issued.text, ...issued.warnings].join(" ")}</Alert>}
          {(e.canStart || e.issueFirst) && <JobMaterialList lines={wo.material} onPick={(lineId, lot, epc) => (setIssued(null), steps.open({ issue: lineId, lot: lot || null, epc: epc ?? null }))} />}
          <Section title="Route">
            <ol className="divide-y divide-line overflow-hidden rounded-box border border-edge bg-base-100">
              {wo.processes.map((p) => (
                <li key={p.id} className={cn("flex min-h-12 items-center justify-between gap-2 px-3 py-2", p.id === step?.id && "bg-action/8")}>
                  <span className={cn("min-w-0", p.id === step?.id && "font-semibold")}>
                    {p.seq}. {p.process.name}
                    {(p.assignedMachine ?? p.plannedMachine) && <span className="font-normal text-muted"> on {(p.assignedMachine ?? p.plannedMachine)!.code}</span>}
                  </span>
                  <StatusBadge kind="process" value={p.status} />
                </li>
              ))}
            </ol>
          </Section>
          <TxError tx={tx} onRetry={checkIn} />
        </div>
      </div>
      {e.canStart && (
        <Actions>
          <TxButton tx={tx} size="xl" variant="primary" className="flex-1" icon={<Play className="size-6" />} onClick={checkIn}>
            Check In (start work)
          </TxButton>
        </Actions>
      )}
    </div>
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
  const approver = can("shopfloor.machine.change.approve");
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
    <FormScreen title={`Move ${woNo} to another machine`} subtitle={approver ? "Applies at once" : "Needs supervisor approval"} onCancel={() => navigate(back)} dirty={!!to || !!reason}>
      {alts.error ? <Alert tone="danger">{(alts.error as Error).message}</Alert> : <MachineTiles machines={alts.data} value={to} onChange={setTo} />}
      <ReasonCodeSelect large reasons={changeReasons} value={reasonCodeId} onPick={(r) => (setReasonCodeId(r?.id ?? ""), r && !reason.trim() && setReason(r.description))} />
      <TextInput label="Reason" value={reason} onChange={setReason} />
      <TxError tx={tx} onRetry={submit} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!to || !reason.trim()} onClick={submit}>
          {approver ? "Change machine" : "Request change"}
        </TxButton>
      </Actions>
    </FormScreen>
  );
}

function WoHeader({ pjo, woNo, process }: { pjo: WoView["pjo"]; woNo: string; process: string }) {
  return (
    <div className="flex gap-3">
      <ArtworkThumb file={pjo.artworkFile} className="size-20" />
      <div className="min-w-0">
        <p className="font-display text-2xl font-semibold tracking-tight break-words">{woNo}</p>
        <p className="text-base font-medium">{process}</p>
        <p className="text-sm text-muted">
          {pjo.fatherCode}, Artwork Rev {String(pjo.artworkRevision).padStart(2, "0")}
        </p>
        <p className="line-clamp-2 text-sm">{pjo.labelDescription}</p>
      </div>
    </div>
  );
}
