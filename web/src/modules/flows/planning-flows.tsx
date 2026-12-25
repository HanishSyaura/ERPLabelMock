import { Link, useNavigate } from "react-router";
import { ErrorState, LoadingState } from "@/components/common";
import { Badge, Button, Card } from "@/components/ui";
import type { SystemFlow } from "@/config/user-flows";
import { NewPjoJourneyPage } from "@/modules/planning/new-pjo-journey";
import { PjoListPage } from "@/modules/planning/order-pages";
import { useScheduleBoard, useScheduleRun } from "@/modules/planning/schedule-api";
import { AutoDialog, ReviewDialog, RunStrip, UnscheduledList, UrgentDialog } from "@/modules/planning/schedule-page";
import { EmbeddedStep, FlowEnd, FlowShell, InlineStep, StepNav, StepResult, useFlowParams, type Carry } from "./shell";

/**
 * Schedule review as a step: the real review dialog in place. When the run is
 * applied or discarded, `onDecided` moves the flow on.
 */
export function ReviewRunStep({ runId, onDecided }: { runId: string; onDecided: () => void }) {
  const run = useScheduleRun(runId);
  return (
    <InlineStep>
      <ReviewDialog id={runId} onClose={() => void run.refetch().then((r) => r.data && r.data.status !== "DRAFT" && onDecided())} />
    </InlineStep>
  );
}

/** Calculate + review + result of one auto-schedule run, inside a step (breakdown / maintenance flows). */
export function RescheduleInline({ flow, carry, runId, setRun, onCancel }: { flow: SystemFlow; carry?: Carry; runId: string; setRun: (id: string | null) => void; onCancel: () => void }) {
  const run = useScheduleRun(runId || null);
  if (!runId)
    return (
      <InlineStep>
        <AutoDialog onClose={onCancel} onDone={setRun} />
      </InlineStep>
    );
  if (run.data && run.data.status !== "DRAFT") return <RunDecided flow={flow} carry={carry} status={run.data.status} runNo={run.data.runNo} onAgain={() => setRun(null)} />;
  return <ReviewRunStep runId={runId} onDecided={() => void run.refetch()} />;
}

/** Applied = the end of the flow; anything else = try again or leave it. */
function RunDecided({ flow, carry, status, runNo, onAgain, againLabel = "Calculate again" }: { flow: SystemFlow; carry?: Carry; status: string; runNo: string; onAgain: () => void; againLabel?: string }) {
  const schedule = (
    <Link to="/planning/machine-schedule">
      <Button>Open machine schedule</Button>
    </Link>
  );
  if (status === "APPLIED")
    return (
      <FlowEnd
        flow={flow}
        carry={carry}
        title={`${runNo} applied`}
        actions={
          <>
            {schedule}
            <Button onClick={onAgain}>{againLabel}</Button>
          </>
        }
      >
        Handhelds now list the Job Orders in this order; the dashboard follows the new planned finish.
      </FlowEnd>
    );
  return (
    <StepResult
      title={`${runNo} ${status.toLowerCase()}`}
      actions={
        <>
          <Button variant="primary" onClick={onAgain}>
            {againLabel}
          </Button>
          {schedule}
          <Link to="/flows">
            <Button variant="ghost">All user journeys</Button>
          </Link>
        </>
      }
    >
      This plan is not in use. The machine schedule shows the plan that is.
    </StepResult>
  );
}

// ----- Planner flow -----------------------------------------------------------

export function PlannerFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const asked = p.get("step") || "order";
  const step = asked === "daily" ? "follow" : asked; // its name until 2026-12-24
  const runId = p.get("run");
  const go = (s: string, extra: Record<string, string | null> = {}) => p.set({ step: s, ...extra });
  const run = useScheduleRun(runId || null);
  if (step === "end")
    return (
      <FlowShell flow={flow} current="follow" finished onSelect={(s) => go(s)} locked={(s) => s === "review" && !runId}>
        <FlowEnd flow={flow} title="Planning finished" actions={<Button onClick={() => p.set({ step: null, run: null })}>Plan another order</Button>}>
          {run.data?.status === "APPLIED" ? `${run.data.runNo} is applied. ` : "No new schedule was applied in this flow. "}
          The store issues the material, then operators Check In on the machines.
        </FlowEnd>
      </FlowShell>
    );
  return (
    <FlowShell flow={flow} current={step} onSelect={(s) => go(s)} locked={(s) => s === "review" && !runId}>
      {step === "order" && (
        <>
          <EmbeddedStep>
            <NewPjoJourneyPage />
          </EmbeddedStep>
          <StepNav onNext={() => go("schedule")} nextLabel="Order released – schedule it" />
        </>
      )}
      {step === "schedule" && (
        <InlineStep>
          <AutoDialog onClose={() => go("order")} onDone={(id) => go("review", { run: id })} />
        </InlineStep>
      )}
      {step === "review" && runId && <ReviewRunStep runId={runId} onDecided={() => go("follow")} />}
      {step === "follow" && (
        <>
          <EmbeddedStep>
            <PjoListPage />
          </EmbeddedStep>
          <StepNav onBack={() => go(runId ? "review" : "schedule")} onNext={() => go("end")} nextLabel="Finish" />
        </>
      )}
    </FlowShell>
  );
}

// ----- Cut queue (urgent insert) ------------------------------------------------

export function CutQueueFlow({ flow }: { flow: SystemFlow }) {
  const navigate = useNavigate();
  const p = useFlowParams();
  const runId = p.get("run");
  const run = useScheduleRun(runId || null);
  const step = p.get("step") || "choose";
  return (
    <FlowShell flow={flow} current={step} finished={step === "done" && run.data?.status === "APPLIED"} onSelect={(s) => p.set({ step: s })} locked={(s) => (s !== "choose" && !runId) || (s === "done" && (!run.data || run.data.status === "DRAFT"))}>
      {step === "choose" && (
        <InlineStep>
          <UrgentDialog onClose={() => navigate("/flows")} onDone={(id) => p.set({ step: "review", run: id })} />
        </InlineStep>
      )}
      {step === "review" && runId && <ReviewRunStep runId={runId} onDecided={() => p.set({ step: "done" })} />}
      {step === "done" &&
        (run.isPending ? (
          <LoadingState />
        ) : run.error ? (
          <ErrorState error={run.error} onRetry={() => void run.refetch()} />
        ) : (
          <RunDecided flow={flow} status={run.data.status} runNo={run.data.runNo} onAgain={() => p.set({ step: "choose", run: null })} againLabel="Another urgent job" />
        ))}
    </FlowShell>
  );
}

// ----- Reschedule ---------------------------------------------------------------

export function RescheduleFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const runId = p.get("run");
  const run = useScheduleRun(runId || null);
  const step = p.get("step") || "check";
  const board = useScheduleBoard(undefined, 1);
  return (
    <FlowShell flow={flow} current={step} finished={step === "done" && run.data?.status === "APPLIED"} onSelect={(s) => p.set({ step: s })} locked={(s) => ((s === "review" || s === "done") && !runId) || (s === "done" && (!run.data || run.data.status === "DRAFT"))}>
      {step === "check" &&
        (board.isPending ? (
          <LoadingState />
        ) : board.error ? (
          <ErrorState error={board.error} onRetry={() => void board.refetch()} />
        ) : (
          <div className="space-y-4">
            {board.data.drafts.length > 0 && (
              <Card>
                <p className="text-sm">
                  <Badge tone="warning">{board.data.drafts.length} draft{board.data.drafts.length > 1 ? "s" : ""}</Badge> waiting for a decision. A new calculation is based on the applied plan; apply or discard old drafts on the machine schedule.
                </p>
              </Card>
            )}
            <RunStrip run={board.data.run} />
            {board.data.run && board.data.run.summary.unscheduled.length > 0 && <UnscheduledList run={board.data.run} />}
            <StepNav onNext={() => p.set({ step: "calculate" })} nextLabel="Calculate a new plan" />
          </div>
        ))}
      {step === "calculate" && (
        <InlineStep>
          <AutoDialog onClose={() => p.set({ step: "check" })} onDone={(id) => p.set({ step: "review", run: id })} />
        </InlineStep>
      )}
      {step === "review" && runId && <ReviewRunStep runId={runId} onDecided={() => p.set({ step: "done" })} />}
      {step === "done" && run.data && <RunDecided flow={flow} status={run.data.status} runNo={run.data.runNo} onAgain={() => p.set({ step: "calculate", run: null })} />}
    </FlowShell>
  );
}
