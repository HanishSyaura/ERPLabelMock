import { formatQty } from "@/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorState, LoadingState } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Field, Input } from "@/components/ui";
import type { SystemFlow } from "@/config/user-flows";
import { api, qs } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { CheckOutForm, OutputForm } from "@/modules/handheld/forms";
import { CutQueueNotice, EligibleList } from "@/modules/handheld/handheld-app";
import { IssueJobMaterial, JobMaterialList, type JobMaterialLine } from "@/modules/handheld/job-material";
import type { Dashboard } from "@/modules/handheld/types";
import type { Notice } from "@/modules/handheld/ui";
import { usePlanningMutation, type WoProcess, type WoView } from "@/modules/planning/api";
import { MovementDialog } from "@/modules/planning/material-pages";
import { AuthorizedWork, AuthorizeDialog, ChangeMachineDialog } from "@/modules/planning/order-dialogs";
import { MOVEMENT_LABEL, MOVEMENT_PERMISSION, type MovementType } from "@/modules/planning/ops-api";
import { OutputSummary, type Change } from "@/modules/shopfloor/monitor-pages";
import { useMachineDash } from "./machine-flows";
import { EmbeddedStep, FlowEnd, FlowNext, FlowShell, InlineStep, JobOrderPicker, MachinePicker, Picked, StepNav, StepResult, useFlowParams } from "./shell";

const machineValue = (d: Dashboard) => (
  <span className="inline-flex flex-wrap items-center gap-2">
    {d.machine.code} – {d.machine.name} <StatusBadge kind="machine" value={d.machine.status} />
    {d.current && (
      <span className="text-xs font-normal text-muted">
        {d.current.workOrder.woNo} · {d.current.process.name} · {formatQty(d.current.machineGood)} good / {formatQty(d.current.machineReject)} reject
      </span>
    )}
  </span>
);
const unavailable = (status: string) => status === "BREAKDOWN" || status === "MAINTENANCE" || status === "OFFLINE";

/** Check In on a machine: the schedule's queue for it, then one confirmation. */
function CheckInStep({ d, onDone }: { d: Dashboard; onDone: () => void }) {
  const [pick, setPick] = useState<{ woNo: string; id: string; txn: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  // The same scan as on the handheld: its material is issued before the first Check In.
  const [issue, setIssue] = useState<{ lineId: string; lot: string; epcNo?: string } | null>(null);
  const job = useQuery({
    queryKey: ["hh", "wo", pick?.woNo, d.machine.id],
    queryFn: () => api.get<{ material: JobMaterialLine[]; eligibility: { issueFirst: boolean; blockers: { message: string }[] } }>(`/shopfloor/work-orders/by-number/${encodeURIComponent(pick!.woNo)}?machineId=${d.machine.id}`),
    enabled: !!pick,
  });
  if (unavailable(d.machine.status)) return <p className="rounded-md edge bg-surface p-4 text-sm">The machine is {d.machine.status.toLowerCase()}; no Check In until it is released.</p>;
  if (d.blockers.length)
    return (
      <Card title="Can't Check In now">
        <ul className="list-disc pl-5 text-sm">
          {d.blockers.map((b) => (
            <li key={b.code}>{b.message}</li>
          ))}
        </ul>
      </Card>
    );
  const issueLine = pick && issue && job.data?.material.find((l) => l.lineId === issue.lineId);
  if (issueLine)
    return (
      <IssueJobMaterial
        key={issueLine.lineId}
        line={issueLine}
        startLot={issue.lot}
        epcNo={issue.epcNo}
        onBack={() => setIssue(null)}
        onSaved={(text, warnings) => {
          setIssue(null);
          toast.success([text, ...warnings].join(" "));
          void job.refetch();
        }}
      />
    );
  if (pick && !job.data) return job.error ? <ErrorState error={job.error} onRetry={() => void job.refetch()} /> : <LoadingState />;
  if (pick && job.data?.eligibility.issueFirst)
    return (
      <Card title={`Material of ${pick.woNo}`}>
        <p className="mb-3 text-sm">{job.data.eligibility.blockers[0]?.message}</p>
        <JobMaterialList lines={job.data.material} onPick={(lineId, lot, epcNo) => setIssue({ lineId, lot, epcNo })} />
        <StepNav onBack={() => setPick(null)} />
      </Card>
    );
  if (pick)
    return (
      <Card title={`Check In ${pick.woNo} on ${d.machine.code}?`}>
        <p className="text-sm text-muted">The session starts now under your name. Record output while it runs, then Check Out.</p>
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
        <StepNav
          onBack={() => (setPick(null), setError(null))}
          nextLabel="Check In"
          nextDisabled={busy}
          onNext={() => {
            setBusy(true);
            setError(null);
            // Same idempotency key on a retry, like the handheld.
            api
              .post<{ sessionNo: string; process: string; warnings?: string[] }>("/shopfloor/check-in", { machineId: d.machine.id, workOrderId: pick.id, clientTxnId: pick.txn })
              .then(
                (r) => {
                  toast.success(`${pick.woNo} – ${r.process} started (${r.sessionNo}).`);
                  // Started anyway; the material controller is told through the notification pane.
                  if (r.warnings?.length) toast.error(r.warnings.join(" "));
                  onDone();
                },
                (e: Error) => setError(e.message),
              )
              .finally(() => setBusy(false));
          }}
        />
      </Card>
    );
  return (
    <div className="space-y-4">
      <CutQueueNotice d={d} onStart={(woNo, id) => setPick({ woNo, id, txn: newTxnId() })} />
      <Card title={`Job Orders that can start on ${d.machine.code}`}>
        <EligibleList machineId={d.machine.id} onPick={(woNo, id) => setPick({ woNo, id, txn: newTxnId() })} />
      </Card>
    </div>
  );
}

// ----- Production (Check In → output → Check Out) ----------------------------------

export function ProductionFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const machineId = p.get("machine");
  const dash = useMachineDash(machineId);
  const qc = useQueryClient();
  const [result, setResult] = useState<{ title: string; lines: string[]; ended?: string; notice?: Notice } | null>(null);
  const d = dash.data;
  const explicit = p.get("step");
  const step = !machineId || explicit === "machine" ? "machine" : !d ? "check-in" : !d.current ? "check-in" : explicit === "check-out" ? "check-out" : "output";
  const refresh = () => (void qc.invalidateQueries({ queryKey: ["hh"] }), void dash.refetch());
  const pick = () => (setResult(null), p.set({ step: "machine" }));
  return (
    <FlowShell flow={flow} current={step} finished={step !== "machine" && !!result?.ended} onSelect={(s) => (setResult(null), p.set({ step: s }))} locked={(s) => (s === "output" || s === "check-out" ? !d?.current : s === "check-in" ? !machineId || !!d?.current : false)}>
      {step === "machine" && <MachinePicker onPick={(id) => (setResult(null), p.set({ machine: id, step: null }))} why={(m) => (unavailable(m.status) ? `${m.status.toLowerCase()} – not available` : null)} />}
      {step !== "machine" && dash.isPending && <LoadingState />}
      {step !== "machine" && dash.error && <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />}
      {step !== "machine" && d && (
        <>
          <Picked label="Machine" value={machineValue(d)} onChange={pick} />
          {result?.ended ? (
            <FlowEnd
              flow={flow}
              title={result.title}
              next={result.ended === "MACHINE_BREAKDOWN" ? ["breakdown"] : result.ended === "COMPLETED" ? flow.next : []}
              carry={{ breakdown: { machine: d.machine.id } }}
              actions={
                <>
                  {!unavailable(d.machine.status) && result.ended !== "MACHINE_BREAKDOWN" && <Button onClick={() => setResult(null)}>Next job on {d.machine.code}</Button>}
                  <Button onClick={pick}>Another machine</Button>
                </>
              }
            >
              {result.lines.map((l) => (
                <p key={l}>{l}</p>
              ))}
              <RejectNotice notice={result.notice} />
              {result.ended === "COMPLETED" && <p className="mt-2">Another process left on this Job Order? Check In on its machine. After the last process it goes to QC.</p>}
            </FlowEnd>
          ) : result ? (
            <StepResult
              title={result.title}
              actions={
                <>
                  {d.current && (
                    <Button variant="primary" onClick={() => setResult(null)}>
                      Record more output
                    </Button>
                  )}
                  {d.current && <Button onClick={() => (setResult(null), p.set({ step: "check-out" }))}>Check Out</Button>}
                  <Button onClick={pick}>Another machine</Button>
                </>
              }
            >
              {result.lines.map((l) => (
                <p key={l}>{l}</p>
              ))}
              <RejectNotice notice={result.notice} />
            </StepResult>
          ) : (
            <>
              {step === "check-in" && <CheckInStep d={d} onDone={refresh} />}
              {step === "output" && <CutQueueNotice d={d} onStop={() => p.set({ step: "check-out" })} />}
              {step === "output" && d.current && (
                <Card>
                  <OutputForm session={d.current} onCancel={() => p.set({ step: "check-out" })} onDone={(lines, notice) => (setResult({ title: "Output saved", lines, notice }), refresh())} />
                </Card>
              )}
              {step === "check-out" && d.current && (
                <Card>
                  <CheckOutForm session={d.current} cut={d.cutQueue.stop} onCancel={() => p.set({ step: null })} onDone={(title, lines, type, notice) => (setResult({ title, lines, notice, ended: type ?? "PARTIAL" }), p.set({ step: null }), refresh())} />
                </Card>
              )}
            </>
          )}
        </>
      )}
    </FlowShell>
  );
}

/** Reject above the limit of the process, after output is saved. */
function RejectNotice({ notice }: { notice?: Notice }) {
  if (!notice) return null;
  return <p className={`rounded-md px-3 py-2 text-sm ${notice.tone === "danger" ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning"}`}>{notice.text}</p>;
}

// ----- Output ----------------------------------------------------------------------

export function OutputFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const { can } = useAuth();
  const machineId = p.get("machine");
  const dash = useMachineDash(machineId);
  const [saved, setSaved] = useState<{ lines: string[]; notice: Notice } | null>(null);
  const d = dash.data;
  const ended = p.get("step") === "end";
  const step = ended || p.get("step") === "summary" ? "summary" : !machineId || p.get("step") === "machine" ? "machine" : "output";
  return (
    <FlowShell flow={flow} current={step} finished={ended} onSelect={(s) => p.set({ step: s })} locked={(s) => s === "output" && !machineId}>
      {step === "machine" && <MachinePicker onPick={(id) => (setSaved(null), p.set({ machine: id, step: null }))} why={(m) => (m.session ? null : "No running Job Order")} />}
      {step === "output" && dash.isPending && <LoadingState />}
      {step === "output" && dash.error && <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />}
      {step === "output" && d && (
        <>
          <Picked label="Machine" value={machineValue(d)} onChange={() => p.set({ step: "machine" })} />
          {saved ? (
            <StepResult
              title="Output saved"
              actions={
                <>
                  <Button variant="primary" onClick={() => setSaved(null)}>
                    Record more
                  </Button>
                  {can("shopfloor.output.view") && <Button onClick={() => p.set({ step: "summary" })}>See the output summary</Button>}
                  <Button onClick={() => p.set({ step: "end" })}>Finish</Button>
                </>
              }
            >
              {saved.lines.map((l) => (
                <p key={l}>{l}</p>
              ))}
              <RejectNotice notice={saved.notice} />
            </StepResult>
          ) : !d.current ? (
            <p className="rounded-md edge bg-surface p-4 text-sm">No Job Order is running on {d.machine.code}. Check In first (Production flow).</p>
          ) : (
            <Card>
              <OutputForm session={d.current} onCancel={() => p.set({ step: "machine" })} onDone={(lines, notice) => (setSaved({ lines, notice }), void dash.refetch())} />
            </Card>
          )}
        </>
      )}
      {ended && (
        <FlowEnd flow={flow} title="Output flow finished" carry={machineId ? { production: { machine: machineId } } : undefined} actions={<Button onClick={() => (setSaved(null), p.set({ step: null, machine: null }))}>Another machine</Button>}>
          When the job is done, Check Out in the Production flow. After the last process it goes to QC.
        </FlowEnd>
      )}
      {step === "summary" && !ended && (
        <>
          <EmbeddedStep>
            <OutputSummary />
          </EmbeddedStep>
          <StepNav onBack={() => p.set({ step: machineId ? null : "machine" })} onNext={() => p.set({ step: "end" })} nextLabel="Finish" />
        </>
      )}
    </FlowShell>
  );
}

// ----- Authorise (partial transfer, split production, extra quantity) -------------------

/** Where a step stands, in words a supervisor can decide on. */
function situation(x: WoProcess, previous: WoProcess | undefined, uom: string) {
  const { good, target, available } = x.quantities;
  if (x.status === "COMPLETED") return "Finished.";
  if (x.cutQueue?.status === "WAITING") return `Stopped at ${formatQty(good)} ${uom}: ${x.cutQueue.urgentWoNo} goes first.`;
  if (x.status === "RUNNING") return `Running${x.assignedMachine ? ` on ${x.assignedMachine.code}` : ""}: ${formatQty(good)} of ${formatQty(target)} ${uom}. ${x.allowSplit ? "A second machine may join." : "No other machine may join yet."}`;
  if (previous && previous.status !== "COMPLETED") {
    if (!x.allowPartialTransfer) return `Can't start: ${previous.process.name} is not finished (${formatQty(previous.quantities.good)} ${uom} made).`;
    return Number(available) > 0 ? `May start on the ${formatQty(available)} ${uom} already made.` : `May start when ${previous.process.name} has output.`;
  }
  return Number(available) > 0 ? `Ready to run: ${formatQty(available)} ${uom}.` : "Reached its limit. More needs extra quantity.";
}

export function AuthoriseFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const woId = p.get("wo");
  const wo = useQuery({ queryKey: ["planning", "wos", "detail", woId], queryFn: () => api.get<WoView>(`/planning/work-orders/${woId}`), enabled: !!woId });
  const proc = wo.data?.processes.find((x) => x.id === p.get("proc")) ?? null;
  const before = (x: WoProcess) => [...(wo.data?.processes ?? [])].reverse().find((y) => y.seq < x.seq);
  const step = proc ? p.get("step") || "job-order" : "job-order";
  const done = step === "work";
  return (
    <FlowShell flow={flow} current={step} finished={done} onSelect={(s) => p.set({ step: s })} locked={(s) => s !== "job-order" && (!proc || s === "work")}>
      {step === "job-order" &&
        (!woId ? (
          <JobOrderPicker status="RELEASED,IN_PROGRESS,PARTIALLY_COMPLETED" onPick={(w) => p.set({ wo: w.id, proc: null })} />
        ) : wo.isPending ? (
          <LoadingState />
        ) : wo.error ? (
          <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />
        ) : (
          <>
            <Picked label="Job Order" value={`${wo.data.woNo}, ${formatQty(wo.data.quantity)} ${wo.data.uom}`} onChange={() => p.set({ wo: null, proc: null })} />
            <Card title="Which step needs it?">
              <ul className="divide-y divide-line">
                {wo.data.processes.map((x) => (
                  <li key={x.id}>
                    <button
                      disabled={x.status === "COMPLETED"}
                      onClick={() => p.set({ proc: x.id, step: "allow" })}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-3 text-left hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">
                          {x.seq}. {x.process.name}
                        </span>
                        <span className="block text-sm text-muted">{situation(x, before(x), wo.data.uom)}</span>
                      </span>
                      <StatusBadge kind="process" value={x.status} />
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        ))}
      {step === "allow" && proc && (
        <InlineStep>
          <AuthorizeDialog key={proc.id} wo={wo.data!} step={proc} onClose={() => p.set({ step: "job-order" })} onDone={() => void wo.refetch().then(() => p.set({ step: "work" }))} />
        </InlineStep>
      )}
      {done && proc && (
        <FlowEnd
          flow={flow}
          title={`${wo.data!.woNo}: ${proc.process.name} authorisation saved`}
          actions={<Button onClick={() => p.set({ step: null, wo: null, proc: null })}>Another Job Order</Button>}
        >
          <p className="mb-3">{situation(proc, before(proc), wo.data!.uom)} Run the schedule again so the plan shows it.</p>
          {(proc.allowPartialTransfer || proc.allowSplit || Number(proc.extraAllowedQty) > 0) && (
            <div className="text-text">
              <AuthorizedWork step={proc} previous={before(proc)} />
            </div>
          )}
        </FlowEnd>
      )}
    </FlowShell>
  );
}

// ----- Machine change ----------------------------------------------------------------

function Decision({ flow, woId, onDone, onAgain }: { flow: SystemFlow; woId: string; onDone: (outcome: "approved" | "rejected") => void; onAgain: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const [note, setNote] = useState("");
  const list = useQuery({ queryKey: ["shopfloor", "changes", "PENDING"], queryFn: () => api.get<Change[]>(`/shopfloor/machine-changes${qs({ status: "PENDING" })}`) });
  const decide = usePlanningMutation((v: { id: string; approve: boolean }) => api.post(`/shopfloor/machine-changes/${v.id}/decision`, { approve: v.approve, note: note || null }));
  if (list.isPending) return <LoadingState />;
  if (list.error) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  const mine = list.data.filter((c) => c.workOrderId === woId);
  if (!mine.length) return (
      <StepResult
        title="Nothing waiting for approval"
        actions={
          <FlowNext flow={flow}>
            <Button onClick={onAgain}>Another Job Order</Button>
          </FlowNext>
        }
      >
        No machine change of this Job Order is waiting for a decision.
      </StepResult>
    );
  return (
    <div className="space-y-3">
      {mine.map((c) => (
        <Card key={c.id} title={`${c.woNo} · ${c.process}: ${c.from?.code ?? "—"} → ${c.to?.code ?? "—"}`}>
          <p className="text-sm">{c.reason}</p>
          <p className="text-xs text-muted">
            Outstanding {formatQty(c.outstandingQty)} · previous machine {formatQty(c.prevMachineGood)} good / {formatQty(c.prevMachineReject)} reject · {c.requestedBy}
          </p>
          {can("shopfloor.machine.change.approve") ? (
            <>
              <Field label="Note" className="mt-3">
                {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
              </Field>
              <StepNav
                extra={
                  <Button onClick={() => decide.mutate({ id: c.id, approve: false }, { onSuccess: () => (toast.success("Request rejected."), onDone("rejected")), onError: toast.error })} loading={decide.isPending}>
                    Reject
                  </Button>
                }
                nextLabel="Approve"
                nextDisabled={decide.isPending}
                onNext={() => decide.mutate({ id: c.id, approve: true }, { onSuccess: () => (toast.success(`Approved. ${c.woNo} can start on ${c.to?.code}.`), onDone("approved")), onError: toast.error })}
              />
            </>
          ) : (
            <>
              <Badge tone="warning">Waiting for a supervisor</Badge>
              <p className="mt-2 mb-4 text-sm text-muted">Your part is done. Nobody can Check In on the new machine until a supervisor approves.</p>
              <FlowNext flow={flow} next={[]}>
                <Button onClick={onAgain}>Another Job Order</Button>
              </FlowNext>
            </>
          )}
        </Card>
      ))}
    </div>
  );
}

export function MachineChangeFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const { can } = useAuth();
  const woId = p.get("wo");
  const procId = p.get("proc");
  const wo = useQuery({ queryKey: ["planning", "wos", "detail", woId], queryFn: () => api.get<WoView>(`/planning/work-orders/${woId}`), enabled: !!woId });
  const step = p.get("step") || "job-order";
  const outcome = step === "decision" ? p.get("outcome") : "";
  const again = () => p.set({ step: null, wo: null, proc: null, outcome: null });
  const decided = (o: string) => (void wo.refetch(), p.set({ step: "decision", outcome: o }));
  const proc = wo.data?.processes.find((x) => x.id === procId) ?? null;
  return (
    <FlowShell flow={flow} current={step} finished={!!outcome} onSelect={(s) => p.set({ step: s, outcome: null })} locked={(s) => (s === "request" ? !proc : s === "decision" ? !woId : false)}>
      {step === "job-order" &&
        (!woId ? (
          <JobOrderPicker status="RELEASED,IN_PROGRESS,PARTIALLY_COMPLETED" onPick={(w) => p.set({ wo: w.id, proc: null })} />
        ) : wo.isPending ? (
          <LoadingState />
        ) : wo.error ? (
          <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />
        ) : (
          <>
            <Picked label="Job Order" value={`${wo.data.woNo} · ${wo.data.uom}`} onChange={() => p.set({ wo: null, proc: null })} />
            <Card title="Process step to move">
              <ul className="divide-y divide-line">
                {wo.data.processes.map((x) => (
                  <li key={x.id}>
                    <button
                      disabled={x.status === "COMPLETED"}
                      onClick={() => p.set({ proc: x.id, step: "request" })}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">
                          {x.seq}. {x.process.name}
                        </span>
                        <span className="block text-xs text-muted">
                          {x.assignedMachine ? `On ${x.assignedMachine.code}` : x.plannedMachine ? `Planned on ${x.plannedMachine.code}` : "No machine yet"} · outstanding {formatQty(x.quantities.outstanding)}
                          {x.pendingMachineChange ? " · change waiting for approval" : ""}
                        </span>
                      </span>
                      <StatusBadge kind="process" value={x.status} />
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        ))}
      {step === "request" && proc && (
        <InlineStep>
          <ChangeMachineDialog step={proc} canApprove={can("shopfloor.machine.change.approve")} onClose={() => p.set({ step: "job-order" })} onDone={(status) => (status === "APPROVED" ? decided("approved") : (void wo.refetch(), p.set({ step: "decision", outcome: null })))} />
        </InlineStep>
      )}
      {step === "decision" && woId && !outcome && <Decision flow={flow} woId={woId} onDone={decided} onAgain={again} />}
      {outcome && (
        <FlowEnd
          flow={flow}
          title={`${wo.data?.woNo ?? "Job Order"}: machine change ${outcome === "approved" ? "approved" : "rejected"}`}
          carry={outcome === "approved" && proc?.assignedMachine ? { production: { machine: proc.assignedMachine.id } } : undefined}
          actions={<Button onClick={again}>Another Job Order</Button>}
        >
          {outcome === "approved" ? `Operators Check In on ${proc?.assignedMachine?.code ?? "the new machine"}. Output so far stays with the old machine.` : "The step stays on its current machine."}
        </FlowEnd>
      )}
    </FlowShell>
  );
}

// ----- Material movement -----------------------------------------------------------------

const MOVE_TYPES: MovementType[] = ["ADDITIONAL_ISSUE", "RETURN", "REJECT", "SCRAP"];

export function MaterialMovementFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const { can } = useAuth();
  const type = MOVE_TYPES.find((t) => t === p.get("type")) ?? null;
  const [saved, setSaved] = useState<string | null>(null);
  const step = type && p.get("step") !== "type" ? "record" : "type";
  return (
    <FlowShell flow={flow} current={step} finished={step === "record" && !!saved} onSelect={(s) => (setSaved(null), p.set({ step: s }))} locked={(s) => s === "record" && !type}>
      {step === "type" && (
        <div className="grid gap-2 sm:grid-cols-2">
          {MOVE_TYPES.map((t) => {
            const ok = can(MOVEMENT_PERMISSION[t]);
            return (
              <button key={t} disabled={!ok} onClick={() => (setSaved(null), p.set({ type: t, step: null }))} className="rounded-md edge bg-surface p-4 text-left hover:border-primary hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-50">
                <span className="block font-semibold">{MOVEMENT_LABEL[t]}</span>
                <span className="block text-sm text-muted">
                  {t === "ADDITIONAL_ISSUE"
                    ? "More material after the line is fully issued (reason needed)."
                    : t === "RETURN"
                      ? "Unused material back to the store."
                      : t === "REJECT"
                        ? "Bad material found on the floor."
                        : "Material written off as scrap."}
                </span>
                {!ok && <span className="mt-1 block text-xs text-muted">Your role can't record this.</span>}
              </button>
            );
          })}
        </div>
      )}
      {step === "record" && type && saved && (
        <FlowEnd
          flow={flow}
          title={`${MOVEMENT_LABEL[type]} ${saved} recorded`}
          actions={
            <>
              <Button onClick={() => setSaved(null)}>Record another</Button>
              <Button onClick={() => (setSaved(null), p.set({ step: "type" }))}>Other movement type</Button>
            </>
          }
        >
          It is in Material › Material Movement and on the MRS.
        </FlowEnd>
      )}
      {step === "record" && type && !saved && (
        <InlineStep>
          <MovementDialog key={type} type={type} onClose={() => p.set({ step: "type" })} onDone={setSaved} />
        </InlineStep>
      )}
    </FlowShell>
  );
}
