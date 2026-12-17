import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { ErrorState, LoadingState, SearchInput } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card } from "@/components/ui";
import type { SystemFlow } from "@/config/user-flows";
import { api, qs } from "@/lib/api";
import { formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { StopForm, StopNotice } from "@/modules/handheld/handheld-app";
import type { WoView } from "@/modules/planning/api";
import { ApproveRejectDialog } from "@/modules/planning/approve-reject-dialog";
import { JourneyView } from "@/modules/planning/order-pages";
import { DeviationBadge, DeviationDialog, DeviationsTab, type Deviation } from "@/modules/qc/deviations";
import { NcrDetailPage, NcrDialog } from "@/modules/qc/ncr-pages";
import { InspectDialog, KIND_LABEL, useRunning, type RunningJob } from "@/modules/qc/process-inspection-pages";
import { RequestDialog, SampleDetailPage } from "@/modules/sample/sample-page";
import { useMachineDash } from "./machine-flows";
import { PagesFlow } from "./other-flows";
import { EmbeddedStep, FlowEnd, FlowShell, InlineStep, JobOrderPicker, MachinePicker, Picked, StepNav, useFlowParams } from "./shell";

/**
 * Journeys added with the end-user review (2026-12-17). Each step is the real
 * page, dialog or handheld form – nothing is saved except through the normal API.
 * Where one record carries the whole journey (sample request, NCR, deviation),
 * the step shown is worked out from the record, so the journey picks up where
 * the work stands.
 */

/** A searchable list of records to continue with, and a button to start a new one. */
function RecordPicker<T extends { id: string }>({ title, path, query, row, empty, onPick, newLabel, onNew }: { title: string; path: string; query?: Record<string, string>; row: (r: T) => ReactNode; empty: string; onPick: (r: T) => void; newLabel?: string; onNew?: () => void }) {
  const [q, setQ] = useState("");
  const list = useQuery({ queryKey: ["flows", "pick", path, query, q], queryFn: () => api.list<T>(`${path}${qs({ ...query, q, page: 1, pageSize: 30 })}`) });
  return (
    <Card title={title} actions={onNew && <Button variant="primary" size="sm" onClick={onNew}>{newLabel}</Button>}>
      <SearchInput value={q} onChange={setQ} placeholder="Search" />
      <div className="mt-3">
        {list.isPending ? (
          <LoadingState />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.data.data.length ? (
          <p className="py-6 text-center text-sm text-muted">{empty}</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.data.data.map((r) => (
              <li key={r.id}>
                <button onClick={() => onPick(r)} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-primary-soft">
                  {row(r)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

const Line = ({ main, sub, badge }: { main: ReactNode; sub?: ReactNode; badge?: ReactNode }) => (
  <>
    <span className="min-w-0 flex-1">
      <span className="block font-medium">{main}</span>
      {sub && <span className="block truncate text-xs text-muted">{sub}</span>}
    </span>
    {badge}
  </>
);

// ----- Sample request ---------------------------------------------------------------

type SampleStage = "WAITING_APPROVAL" | "DEVELOPMENT" | "PRODUCTION" | "INTERNAL_CHECK" | "READY_TO_SEND" | "WITH_CUSTOMER" | "NEW_ROUND" | "APPROVED" | "DECLINED" | "CANCELLED";
interface SampleRow {
  id: string;
  requestNo: string;
  description: string;
  customerName: string | null;
  stage: SampleStage;
  product: { productCode: string } | null;
}
const SAMPLE_STEP: Record<SampleStage, string | null> = {
  WAITING_APPROVAL: "accept",
  DEVELOPMENT: "label",
  PRODUCTION: "round",
  NEW_ROUND: "round",
  INTERNAL_CHECK: "check",
  READY_TO_SEND: "customer",
  WITH_CUSTOMER: "customer",
  APPROVED: null,
  DECLINED: null,
  CANCELLED: null,
};
const SAMPLE_END: Partial<Record<SampleStage, string>> = { APPROVED: "Approved: this is the golden sample", DECLINED: "The request was declined", CANCELLED: "The request was cancelled" };

export function SampleFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const id = p.get("request");
  const [adding, setAdding] = useState(false);
  const r = useQuery({ queryKey: ["samples", "detail", id], queryFn: () => api.get<SampleRow>(`/samples/${id}`), enabled: !!id, refetchInterval: 20_000 });
  const ids = flow.steps.map((s) => s.id);
  // A label chosen means the next thing to do is a round.
  const fromStage = r.data ? (r.data.stage === "DEVELOPMENT" && r.data.product ? "round" : SAMPLE_STEP[r.data.stage]) : null;
  const step = !id ? "request" : (fromStage ?? "customer");
  const finished = !!r.data && !SAMPLE_STEP[r.data.stage];
  const reset = () => (setAdding(false), p.set({ request: null }));
  return (
    <FlowShell flow={flow} current={step} done={ids.slice(0, ids.indexOf(step))} finished={finished} onSelect={(s) => s === "request" && reset()} locked={(s) => s !== "request" && !id}>
      {!id &&
        (adding ? (
          <InlineStep>
            <RequestDialog onClose={() => setAdding(false)} onDone={(newId) => (setAdding(false), p.set({ request: newId }))} />
          </InlineStep>
        ) : (
          <RecordPicker<SampleRow>
            title="Open sample requests"
            path="/samples"
            query={{ status: "OPEN" }}
            empty="No open sample request."
            newLabel="New request"
            onNew={() => setAdding(true)}
            onPick={(x) => p.set({ request: x.id })}
            row={(x) => <Line main={x.requestNo} sub={[x.customerName ?? "Internal", x.description].join(" · ")} />}
          />
        ))}
      {id && r.isPending && <LoadingState />}
      {id && r.error && <ErrorState error={r.error} onRetry={() => void r.refetch()} />}
      {id && r.data && (
        <>
          <Picked label="Sample request" value={`${r.data.requestNo} · ${r.data.description}`} onChange={reset} />
          {finished && (
            <div className="mb-4">
              <FlowEnd flow={flow} title={SAMPLE_END[r.data.stage] ?? "Done"} actions={<Button onClick={reset}>Another request</Button>}>
                Everything about the request stays on its page below.
              </FlowEnd>
            </div>
          )}
          <EmbeddedStep>
            <SampleDetailPage id={id} />
          </EmbeddedStep>
        </>
      )}
    </FlowShell>
  );
}

// ----- First article & in-process check ------------------------------------------------

export function FirstArticleFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const { can } = useAuth();
  const running = useRunning();
  const session = p.get("session");
  const [done, setDone] = useState<string | null>(null);
  const result = useQuery({ queryKey: ["qc", "process-inspections", "detail", done], queryFn: () => api.get<{ inspNo: string; kind: keyof typeof KIND_LABEL; result: string; workOrder: { woNo: string } }>(`/qc/process-inspections/${done}`), enabled: !!done });
  const job = running.data?.find((j) => j.sessionId === session) ?? null;
  const step = done ? "result" : session ? "inspect" : "job";
  const reset = () => (setDone(null), p.set({ session: null }));
  const jobs = [...(running.data ?? [])].sort((a, b) => Number(a.firstArticle.passed || !a.firstArticle.required) - Number(b.firstArticle.passed || !b.firstArticle.required));
  const status = (j: RunningJob) => (!j.firstArticle.required ? <Badge tone="neutral">No first article needed</Badge> : j.firstArticle.passed ? <Badge tone="success">First article passed</Badge> : <Badge tone="warning">Waiting for a first article</Badge>);
  return (
    <FlowShell flow={flow} current={step} done={step === "result" ? ["job", "inspect"] : step === "inspect" ? ["job"] : []} finished={step === "result" && !!result.data} onSelect={(s) => s === "job" && reset()} locked={(s) => (s === "inspect" ? !session : s === "result" ? !done : false)}>
      {step === "job" &&
        (running.isPending ? (
          <LoadingState />
        ) : running.error ? (
          <ErrorState error={running.error} onRetry={() => void running.refetch()} />
        ) : (
          <Card title="Running jobs">
            {!jobs.length ? (
              <p className="py-6 text-center text-sm text-muted">No job is running on a machine.</p>
            ) : (
              <ul className="divide-y divide-line">
                {jobs.map((j) => (
                  <li key={j.sessionId}>
                    <button onClick={() => p.set({ session: j.sessionId })} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-primary-soft">
                      <Line main={`${j.workOrder.woNo} · ${j.process}`} sub={`${j.machine.code} ${j.machine.name} · since ${formatDateTime(j.checkInAt)}`} badge={status(j)} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ))}
      {step === "inspect" && (
        <>
          {job && <Picked label="Job" value={<span className="inline-flex flex-wrap items-center gap-2">{job.workOrder.woNo} · {job.process} on {job.machine.code} {status(job)}</span>} onChange={reset} />}
          {!job && running.data && <p className="mb-3 text-sm text-muted">This job is no longer running. Choose another one.</p>}
          {job && can("qc.ipqc.inspect") && (
            <InlineStep>
              <InspectDialog jobs={running.data ?? []} sessionId={job.sessionId} onClose={reset} onDone={(insp) => (setDone(insp), void running.refetch())} />
            </InlineStep>
          )}
        </>
      )}
      {step === "result" && result.isPending && <LoadingState />}
      {step === "result" && result.data && (
        <FlowEnd
          flow={flow}
          title={`${result.data.inspNo}: ${KIND_LABEL[result.data.kind].toLowerCase()} ${result.data.result === "PASS" ? "passed" : "failed"}`}
          next={result.data.result === "PASS" ? ["production"] : ["ncr", "production"]}
          actions={<Button onClick={reset}>Check another job</Button>}
        >
          {result.data.result === "PASS"
            ? `${result.data.workOrder.woNo} can record good output.`
            : "Fix the cause and check again. Good output waits for a passed first article where the process needs one."}
        </FlowEnd>
      )}
    </FlowShell>
  );
}

// ----- NCR / CAPA -----------------------------------------------------------------------

interface NcrRow {
  id: string;
  ncrNo: string;
  title: string;
  status: "OPEN" | "ACTION" | "CLOSED" | "CANCELLED";
  rootCause: string | null;
  actions: { completedAt: string | null }[];
  workOrder: { woNo: string } | null;
}

export function NcrFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const id = p.get("ncr");
  const [adding, setAdding] = useState(false);
  const n = useQuery({ queryKey: ["qc", "ncrs", "detail", id], queryFn: () => api.get<NcrRow>(`/qc/ncrs/${id}`), enabled: !!id, refetchInterval: 20_000 });
  const d = n.data;
  const step = !id ? "raise" : !d ? "cause" : !d.rootCause ? "cause" : !d.actions.length || d.actions.some((a) => !a.completedAt) ? "actions" : "close";
  const finished = !!d && (d.status === "CLOSED" || d.status === "CANCELLED");
  const ids = flow.steps.map((s) => s.id);
  const reset = () => (setAdding(false), p.set({ ncr: null }));
  return (
    <FlowShell flow={flow} current={step} done={ids.slice(0, ids.indexOf(step))} finished={finished} onSelect={(s) => s === "raise" && reset()} locked={(s) => s !== "raise" && !id}>
      {!id &&
        (adding ? (
          <InlineStep>
            <NcrDialog onClose={() => setAdding(false)} onDone={(newId) => (setAdding(false), p.set({ ncr: newId }))} />
          </InlineStep>
        ) : (
          <RecordPicker<NcrRow>
            title="Open NCRs"
            path="/qc/ncrs"
            query={{ status: "UNFINISHED" }}
            empty="No open NCR."
            newLabel="New NCR"
            onNew={() => setAdding(true)}
            onPick={(x) => p.set({ ncr: x.id })}
            row={(x) => <Line main={`${x.ncrNo} · ${x.title}`} sub={x.workOrder?.woNo} badge={<StatusBadge kind="ncr" value={x.status} />} />}
          />
        ))}
      {id && n.isPending && <LoadingState />}
      {id && n.error && <ErrorState error={n.error} onRetry={() => void n.refetch()} />}
      {id && d && (
        <>
          <Picked label="NCR" value={`${d.ncrNo} · ${d.title}`} onChange={reset} />
          {finished && (
            <div className="mb-4">
              <FlowEnd flow={flow} title={`${d.ncrNo} is ${d.status.toLowerCase()}`} actions={<Button onClick={reset}>Another NCR</Button>} />
            </div>
          )}
          <EmbeddedStep>
            <NcrDetailPage id={id} />
          </EmbeddedStep>
        </>
      )}
    </FlowShell>
  );
}

// ----- Deviation / customer concession ----------------------------------------------------

export function DeviationFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const id = p.get("deviation");
  const d = useQuery({ queryKey: ["qc", "deviations", "detail", id], queryFn: () => api.get<Deviation>(`/qc/deviations/${id}`), enabled: !!id, refetchInterval: 20_000 });
  const asking = !id && p.get("step") === "ask";
  const step = !id ? (asking ? "ask" : "decide") : d.data?.status === "REQUESTED" ? "decide" : "use";
  const finished = d.data?.status === "REJECTED" || (d.data?.status === "APPROVED" && p.get("step") === "end");
  const reset = () => p.set({ deviation: null, step: null, open: null });
  return (
    <FlowShell flow={flow} current={step} done={step === "use" ? ["ask", "decide"] : id ? ["ask"] : []} finished={finished} onSelect={(s) => (s === "ask" ? p.set({ deviation: null, step: "ask", open: null }) : s === "decide" && !id ? reset() : undefined)} locked={(s) => s === "use" && d.data?.status !== "APPROVED"}>
      {asking && (
        <InlineStep>
          <DeviationDialog onClose={reset} onDone={(newId) => p.set({ deviation: newId, step: null })} />
        </InlineStep>
      )}
      {!id && !asking && (
        <>
          <p className="mb-3 text-sm text-muted">
            Open one to decide it, or <button className="link" onClick={() => p.set({ step: "ask" })}>ask for a new deviation</button>.
          </p>
          <EmbeddedStep>
            <DeviationsTab />
          </EmbeddedStep>
        </>
      )}
      {id && d.isPending && <LoadingState />}
      {id && d.error && <ErrorState error={d.error} onRetry={() => void d.refetch()} />}
      {id && d.data && (
        <>
          <Picked label="Deviation" value={<span className="inline-flex flex-wrap items-center gap-2">{d.data.devNo} <DeviationBadge d={d.data} /></span>} onChange={reset} />
          {d.data.status === "REJECTED" ? (
            <FlowEnd flow={flow} next={[]} title={`${d.data.devNo} was rejected`} actions={<Button onClick={reset}>Another deviation</Button>}>
              {d.data.decisionNote}
            </FlowEnd>
          ) : d.data.status === "APPROVED" ? (
            <FlowEnd flow={flow} title={`${d.data.devNo} is approved`} actions={<Button onClick={reset}>Another deviation</Button>}>
              {d.data.validUntil ? `Valid until ${d.data.validUntil}. ` : ""}On a failed OQC lot{d.data.workOrder ? ` of ${d.data.workOrder.woNo}` : ""}, choose it in the use-as-is disposition.
            </FlowEnd>
          ) : (
            <Card title={`${d.data.devNo} waits for QC`}>
              <p className="text-sm">{d.data.description}</p>
              <p className="mt-2 text-sm text-muted">Somebody with the approval permission (not the person who asked) decides it under QC › NCR / CAPA › Deviations.</p>
              <StepNav onBack={reset} nextLabel="To the list of deviations" onNext={reset} />
            </Card>
          )}
        </>
      )}
    </FlowShell>
  );
}

// ----- Machine stop -----------------------------------------------------------------------------

export function StopFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const machineId = p.get("machine");
  const dash = useMachineDash(machineId);
  const [ended, setEnded] = useState(false);
  const cur = dash.data?.current ?? null;
  const step = !machineId ? "machine" : cur?.stop ? "resume" : "stop";
  const canWork = cur ? cur.isMine || can("shopfloor.session.supervise") : false;
  const refresh = () => (void qc.invalidateQueries({ queryKey: ["hh"] }), void dash.refetch());
  const reset = () => (setEnded(false), p.set({ machine: null }));
  return (
    <FlowShell flow={flow} current={ended ? "resume" : step} done={step === "resume" ? ["machine", "stop"] : machineId ? ["machine"] : []} finished={ended} onSelect={(s) => s === "machine" && reset()} locked={(s) => s !== "machine" && !machineId}>
      {step === "machine" && <MachinePicker onPick={(id) => p.set({ machine: id })} why={(m) => (m.session ? null : "no job running")} />}
      {machineId && dash.isPending && <LoadingState />}
      {machineId && dash.error && <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />}
      {machineId && dash.data && (
        <>
          <Picked label="Machine" value={`${dash.data.machine.code} – ${dash.data.machine.name}${cur ? ` · ${cur.workOrder.woNo}, ${cur.process.name}` : ""}`} onChange={reset} />
          {ended ? (
            <FlowEnd flow={flow} title={`${dash.data.machine.code} is running again`} carry={{ production: { machine: dash.data.machine.id } }} actions={<Button onClick={reset}>Another machine</Button>}>
              The stop time is kept with the session and shows in utilisation and OEE.
            </FlowEnd>
          ) : !cur ? (
            <p className="rounded-md edge bg-surface p-4 text-sm">No job is running on this machine. A stop belongs to a running job; when the machine is broken, report a breakdown.</p>
          ) : cur.stop ? (
            <div className="max-w-xl">
              <StopNotice session={cur} canWork={canWork} onDone={() => (setEnded(true), refresh())} />
              {!canWork && <p className="mt-2 text-sm text-muted">The operator of the job or a supervisor marks it running again.</p>}
            </div>
          ) : canWork ? (
            <div className="max-w-xl">
              <StopForm session={cur} onCancel={reset} onDone={refresh} />
            </div>
          ) : (
            <p className="rounded-md edge bg-surface p-4 text-sm">Only the operator of this job or a supervisor records its stops.</p>
          )}
        </>
      )}
    </FlowShell>
  );
}

// ----- Job Order based: correct output, approve reject ----------------------------------------------

function useWo(id: string) {
  return useQuery({ queryKey: ["planning", "wos", "detail", id], queryFn: () => api.get<WoView>(`/planning/work-orders/${id}`), enabled: !!id });
}

export function CorrectOutputFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const woId = p.get("wo");
  const wo = useWo(woId);
  const step = woId ? "correct" : "job-order";
  return (
    <FlowShell flow={flow} current={step} done={woId ? ["job-order"] : []} onSelect={(s) => s === "job-order" && p.set({ wo: null })} locked={(s) => s === "correct" && !woId}>
      {!woId && <JobOrderPicker status="RELEASED,IN_PROGRESS,PARTIALLY_COMPLETED,ON_HOLD" onPick={(w) => p.set({ wo: w.id })} empty="No open Job Order. Output of a completed or cancelled Job Order can't be corrected." />}
      {woId && wo.isPending && <LoadingState />}
      {woId && wo.error && <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />}
      {woId && wo.data && (
        <>
          <Picked label="Job Order" value={<span className="inline-flex items-center gap-2">{wo.data.woNo} <StatusBadge kind="wo" value={wo.data.status} /></span>} onChange={() => p.set({ wo: null })} />
          <p className="mb-3 text-sm text-muted">Open a session and use Correct on the wrong entry. The corrected entry and its replacement stay in the list.</p>
          <JourneyView wo={wo.data} />
          <StepNav onBack={() => p.set({ wo: null })} nextLabel="Another Job Order" onNext={() => p.set({ wo: null })} />
        </>
      )}
    </FlowShell>
  );
}

export function RejectApprovalFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const woId = p.get("wo");
  const wo = useWo(woId);
  const stepId = p.get("process");
  const [approved, setApproved] = useState<string | null>(null);
  const step = woId ? "approve" : "job-order";
  const held = (wo.data?.processes ?? []).filter((x) => x.rejectLimit.level === "HOLD");
  const chosen = wo.data?.processes.find((x) => x.id === stepId) ?? null;
  const reset = () => (setApproved(null), p.set({ wo: null, process: null }));
  return (
    <FlowShell flow={flow} current={step} done={woId ? ["job-order"] : []} finished={!!approved} onSelect={(s) => s === "job-order" && reset()} locked={(s) => s === "approve" && !woId}>
      {!woId && <JobOrderPicker status="RELEASED,IN_PROGRESS,PARTIALLY_COMPLETED,ON_HOLD" onPick={(w) => p.set({ wo: w.id })} />}
      {woId && wo.isPending && <LoadingState />}
      {woId && wo.error && <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />}
      {woId && wo.data && (
        <>
          <Picked label="Job Order" value={wo.data.woNo} onChange={reset} />
          {approved ? (
            <FlowEnd flow={flow} title={approved} carry={{}} actions={<Button onClick={reset}>Another Job Order</Button>}>
              Operators can Check In on the step again.
            </FlowEnd>
          ) : chosen ? (
            <InlineStep>
              <ApproveRejectDialog
                step={chosen}
                uom={wo.data.uom}
                onClose={() =>
                  void wo.refetch().then((r) => {
                    const after = r.data?.processes.find((x) => x.id === chosen.id);
                    if (after && after.rejectLimit.level !== "HOLD") setApproved(`${chosen.process.name}: reject approved`);
                    p.set({ process: null });
                  })
                }
              />
            </InlineStep>
          ) : (
            <Card title="Steps">
              {!held.length && <p className="mb-3 text-sm text-muted">No step of {wo.data.woNo} is on reject hold. You may still raise the allowed % of a step that has an approval limit (Master Data › Process).</p>}
              <ul className="divide-y divide-line">
                {wo.data.processes.map((x) => (
                  <li key={x.id}>
                    <button disabled={!x.rejectLimit.approvalPct} onClick={() => p.set({ process: x.id })} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent">
                      <Line
                        main={`${x.seq}. ${x.process.name}`}
                        sub={`${formatQty(x.quantities.reject)} ${wo.data.uom} reject${x.rejectLimit.pct ? `, ${x.rejectLimit.pct}%` : ""}${x.rejectLimit.approvalPct ? ` (limit ${x.rejectLimit.approvalPct}%)` : ", no approval limit"}`}
                        badge={x.rejectLimit.level === "HOLD" ? <Badge tone="danger">On hold</Badge> : x.rejectLimit.level === "WARN" ? <Badge tone="warning">Above warning</Badge> : undefined}
                      />
                    </button>
                  </li>
                ))}
              </ul>
              <StepNav onBack={reset} />
            </Card>
          )}
        </>
      )}
    </FlowShell>
  );
}

// ----- Walk-throughs of real pages ------------------------------------------------------------------

export const HandoverFlow = ({ flow }: { flow: SystemFlow }) => <PagesFlow flow={flow} pages={{ floor: "machine-output-control", handover: "shift-handover" }} />;
export const RollsFlow = ({ flow }: { flow: SystemFlow }) => <PagesFlow flow={flow} pages={{ rolls: "roll-tracking", trace: "traceability" }} />;
export const CustomerApprovalFlow = ({ flow }: { flow: SystemFlow }) => <PagesFlow flow={flow} pages={{ send: "customer-approval", release: "master-card" }} />;
export const ToolsInkFlow = ({ flow }: { flow: SystemFlow }) => <PagesFlow flow={flow} pages={{ tools: "print-tool-master", ink: "ink-batch" }} />;
export const PreventiveMaintenanceFlow = ({ flow }: { flow: SystemFlow }) => <PagesFlow flow={flow} pages={{ plans: "machine-maintenance", schedule: "machine-schedule" }} />;
