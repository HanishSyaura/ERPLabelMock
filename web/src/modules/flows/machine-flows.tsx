import { useQuery } from "@tanstack/react-query";
import { ErrorState, LoadingState } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Button } from "@/components/ui";
import type { SystemFlow } from "@/config/user-flows";
import { api, qs } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { BreakdownForm } from "@/modules/handheld/forms";
import type { Dashboard } from "@/modules/handheld/types";
import { BreakdownActionDialog, MachineStatusDialog, type BoardMachine, type Breakdown } from "@/modules/shopfloor/monitor-pages";
import { useScheduleRun } from "@/modules/planning/schedule-api";
import { RescheduleInline } from "./planning-flows";
import { FlowEnd, FlowShell, InlineStep, MachinePicker, Picked, StepNav, useFlowParams } from "./shell";

/** Live view of one machine (status, session, open breakdown) – the same endpoint the handheld uses. */
export const useMachineDash = (id: string) =>
  useQuery({ queryKey: ["hh", "dash", id], queryFn: () => api.get<Dashboard>(`/shopfloor/machines/${id}/dashboard`), enabled: !!id, refetchInterval: 15_000 });

const machineLine = (d: Dashboard) => (
  <span className="inline-flex flex-wrap items-center gap-2">
    {d.machine.code} – {d.machine.name} <StatusBadge kind="machine" value={d.machine.status} />
  </span>
);

/** Reschedule as the last step of a machine flow (plan, review, apply). */
function RescheduleStep({ flow, d, p, onBack }: { flow: SystemFlow; d: Dashboard; p: ReturnType<typeof useFlowParams>; onBack: () => void }) {
  const { can } = useAuth();
  const carry = { production: { machine: d.machine.id } };
  const up = d.machine.status === "AVAILABLE" || d.machine.status === "RUNNING";
  if (!can("planning.schedule.manage"))
    return up ? (
      <FlowEnd flow={flow} carry={carry} title={`${d.machine.code} is back`}>
        Ask the planner to run Auto schedule so waiting steps use it again.
      </FlowEnd>
    ) : (
      <>
        <p className="rounded-md edge bg-surface p-4 text-sm">
          {d.machine.code} is still {d.machine.status.toLowerCase()}. Ask the planner to run Auto schedule so its waiting steps move.
        </p>
        <StepNav onBack={onBack} />
      </>
    );
  // While the machine is down the new plan moves its work away: nothing to run on it yet.
  return <RescheduleInline flow={flow} carry={up ? carry : undefined} runId={p.get("run")} setRun={(id) => p.set({ run: id })} onCancel={onBack} />;
}

// ----- Breakdown ----------------------------------------------------------------

export function BreakdownFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const { can } = useAuth();
  const run = useScheduleRun(p.get("run") || null);
  const machineId = p.get("machine");
  const dash = useMachineDash(machineId);
  const open = useQuery({
    queryKey: ["shopfloor", "breakdowns", "open", machineId],
    queryFn: () => api.get<Breakdown[]>(`/shopfloor/breakdowns${qs({ open: "1" })}`),
    enabled: !!machineId && !!dash.data?.openBreakdown,
  });
  const d = dash.data;
  const bd = d?.openBreakdown ? (open.data?.find((b) => b.id === d.openBreakdown!.id) ?? null) : null;
  const derived = !d ? "machine" : !d.openBreakdown ? "report" : d.openBreakdown.status === "OPEN" ? "maintenance" : "release";
  const explicit = p.get("step");
  const step = !machineId || explicit === "machine" ? "machine" : explicit === "reschedule" ? "reschedule" : derived;
  const refresh = () => Promise.all([dash.refetch(), open.refetch()]);
  const pick = () => p.set({ step: "machine" });

  return (
    <FlowShell flow={flow} current={step} finished={step === "reschedule" && !!d && !d.openBreakdown && run.data?.status === "APPLIED"} onSelect={(s) => (s === "machine" || s === "reschedule") && p.set({ step: s })} locked={(s) => s !== "machine" && s !== "reschedule"}>
      {step === "machine" && <MachinePicker onPick={(id) => p.set({ machine: id, step: null, run: null })} />}
      {step !== "machine" && machineId && dash.isPending && <LoadingState />}
      {step !== "machine" && dash.error && <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />}
      {step !== "machine" && d && (
        <>
          <Picked label="Machine" value={machineLine(d)} onChange={pick} />
          {step === "report" && <BreakdownForm machine={d.machine} session={d.current} onCancel={pick} onDone={() => void refresh()} />}
          {(step === "maintenance" || step === "release") &&
            (!can("shopfloor.breakdown.release") ? (
              <FlowEnd flow={flow} title={`${d.openBreakdown?.breakdownNo ?? "Breakdown"} reported`} next={["production"]} actions={<Button onClick={pick}>Another machine</Button>}>
                Your part is done. Maintenance repairs and releases {d.machine.code}; meanwhile you can work on another machine.
              </FlowEnd>
            ) : open.isPending ? (
              <LoadingState />
            ) : !bd ? (
              <ErrorState error={open.error ?? new Error("This machine's breakdown could not be loaded.")} onRetry={() => void refresh()} />
            ) : (
              <InlineStep>
                <BreakdownActionDialog
                  b={bd}
                  kind={step}
                  onClose={() =>
                    void refresh().then(([r]) => {
                      // Released: go on to reschedule; nothing changed (Cancel): back to the machine list.
                      if (!r.data?.openBreakdown) p.set({ step: "reschedule" });
                      else if (r.data.openBreakdown.status === bd.status) pick();
                    })
                  }
                />
              </InlineStep>
            ))}
          {step === "reschedule" && <RescheduleStep flow={flow} d={d} p={p} onBack={() => p.set({ step: null })} />}
        </>
      )}
    </FlowShell>
  );
}

// ----- Planned maintenance --------------------------------------------------------

export function MaintenanceFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const run = useScheduleRun(p.get("run") || null);
  const machineId = p.get("machine");
  const dash = useMachineDash(machineId);
  const d = dash.data;
  const down = d && (d.machine.status === "MAINTENANCE" || d.machine.status === "OFFLINE");
  const explicit = p.get("step");
  const step = !machineId || explicit === "machine" ? "machine" : explicit === "reschedule" ? "reschedule" : down ? "available" : "maintenance";
  const pick = () => p.set({ step: "machine" });
  const board: BoardMachine | null = d ? { ...d.machine, stop: null, openBreakdown: d.openBreakdown, session: null } : null;

  return (
    <FlowShell flow={flow} current={step} finished={step === "reschedule" && !!d && !down && run.data?.status === "APPLIED"} onSelect={(s) => (s === "machine" || s === "reschedule") && p.set({ step: s })} locked={(s) => s !== "machine" && s !== "reschedule"}>
      {step === "machine" && (
        <MachinePicker
          onPick={(id) => p.set({ machine: id, step: null, run: null })}
          why={(m) => (m.status === "RUNNING" ? "Running – Check Out first" : m.status === "BREAKDOWN" ? "Broken down – use the Machine breakdown flow" : null)}
        />
      )}
      {step !== "machine" && machineId && dash.isPending && <LoadingState />}
      {step !== "machine" && dash.error && <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />}
      {step !== "machine" && d && board && (
        <>
          <Picked label="Machine" value={machineLine(d)} onChange={pick} />
          {(step === "maintenance" || step === "available") &&
            (d.machine.status === "RUNNING" || d.machine.status === "BREAKDOWN" ? (
              <p className="rounded-md edge bg-surface p-4 text-sm">This machine is {d.machine.status.toLowerCase()}; planned maintenance starts from an available machine.</p>
            ) : (
              <InlineStep>
                <MachineStatusDialog
                  key={d.machine.status}
                  machine={board}
                  onClose={() =>
                    void dash.refetch().then((r) => {
                      const now = r.data?.machine.status;
                      if (now === d.machine.status) pick();
                      else if (now === "AVAILABLE") p.set({ step: "reschedule" });
                    })
                  }
                />
              </InlineStep>
            ))}
          {step === "reschedule" && <RescheduleStep flow={flow} d={d} p={p} onBack={() => p.set({ step: null })} />}
        </>
      )}
    </FlowShell>
  );
}
