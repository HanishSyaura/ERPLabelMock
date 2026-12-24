import { ArrowRight } from "lucide-react";
import { ErrorState, LoadingState } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Button, Dialog, LinkButton } from "@/components/ui";
import { cn, formatQty } from "@/lib/utils";
import { useJourney, useWorkOrder, type Journey, type WoProcess, type WoView } from "./api";
import { DeliveryOf } from "./delivery-check";
import { useScheduleRun, type BoardInterruption, type ScheduleOp } from "./schedule-api";
import { LOOK, ms, when } from "./schedule-timeline";

/** Where a Job Order stands (WIP per process), without leaving the schedule. */
export function WipDialog({
  workOrderId,
  runId,
  interruptions,
  onOpen,
  onClose,
}: {
  workOrderId: string;
  runId: string | null;
  interruptions: BoardInterruption[];
  onOpen: (workOrderId: string) => void;
  onClose: () => void;
}) {
  const wo = useWorkOrder(workOrderId);
  const journey = useJourney(workOrderId);
  // The whole applied plan: later steps may be outside the days on screen.
  const run = useScheduleRun(runId);
  const w = wo.data;
  const ops = run.data?.operations ?? [];
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={w?.woNo ?? "Job Order"}
      description={w ? [w.pjo.labelDescription, w.pjo.customerRef].filter(Boolean).join(", ") : undefined}
      footer={
        <>
          <LinkButton to={`/planning/job-order/${workOrderId}`}>Open Production Job Order</LinkButton>
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {wo.error ? (
        <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />
      ) : !w ? (
        <LoadingState />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="max-w-prose min-w-56 flex-1 font-medium">{nowText(w, interruptions)}</p>
            <StatusBadge kind="wo" value={w.status} />
          </div>
          {interruptions
            .filter((i) => i.workOrderId === workOrderId || i.urgentWorkOrderId === workOrderId)
            .map((i) => (
              <CutStory key={i.id} cut={i} self={workOrderId} ops={ops} onOpen={onOpen} />
            ))}
          <DeliveryOf workOrderId={workOrderId} />
          <section>
            <h3 className="mb-2 text-sm font-semibold">Progress by process</h3>
            <ol className="divide-y divide-line rounded-md border border-line">
              {w.processes.map((p) => (
                <StepRow key={p.id} step={p} uom={w.uom} ops={ops.filter((o) => o.woProcessId === p.id)} sessions={(journey.data?.sessions ?? []).filter((s) => s.woProcessId === p.id)} />
              ))}
            </ol>
          </section>
        </div>
      )}
    </Dialog>
  );
}

/** One sentence: what is happening with this Job Order now. */
function nowText(w: WoView, cuts: BoardInterruption[]) {
  if (w.status === "ON_HOLD") return `On hold${w.holdReason ? `: ${w.holdReason}` : "."}`;
  const p = w.processes.find((x) => x.status === "RUNNING") ?? w.processes.find((x) => x.status === "PAUSED") ?? w.processes.find((x) => x.status === "PENDING");
  if (!p) return "Every process is finished.";
  const on = p.assignedMachine ? ` on ${p.assignedMachine.code}` : "";
  const made = `${formatQty(p.quantities.good)} of ${formatQty(p.quantities.target)} ${w.uom}`;
  if (w.startBlockers.length) return w.startBlockers.map((b) => b.message).join(" ");
  if (p.status === "PENDING") return `Waiting to start ${p.process.name}${on}.`;
  if (p.status === "RUNNING") return `${p.process.name} is running${on}: ${made} made so far.`;
  if (!p.cutQueue) return `${p.process.name} is paused at ${made}.`;
  const cut = cuts.find((c) => c.open && c.workOrderId === w.id);
  return `${p.process.name} stopped at ${made} because ${p.cutQueue.urgentWoNo} goes first. The remaining ${formatQty(p.quantities.outstanding)} ${w.uom} continue${cut ? ` on ${cut.resumeMachine.code}` : ""} after it.`;
}

/** The cut queue in order: made before the stop, the urgent job, the balance. */
function CutStory({ cut, self, ops, onOpen }: { cut: BoardInterruption; self: string; ops: ScheduleOp[]; onOpen: (workOrderId: string) => void }) {
  const rest = ops.find((o) => o.workOrderId === cut.workOrderId && o.queue === "RESUME");
  const waiting = cut.status === "REQUESTED" || cut.status === "WAITING";
  const steps = [
    {
      id: cut.workOrderId,
      no: cut.woNo,
      look: LOOK.MADE.bar,
      big: `${formatQty(cut.sessionGood)} ${cut.uom} made`,
      small: cut.status === "REQUESTED" ? `Still running on ${cut.machine.code}, waiting for Check Out` : `Stopped ${when(ms(cut.segmentEnd))}`,
    },
    { id: cut.urgentWorkOrderId, no: cut.urgentWoNo, look: LOOK.CUT_QUEUE.bar, big: "Cuts the queue", small: cut.reason ?? `${cut.urgentProcess} on ${cut.machine.code}` },
    {
      id: cut.workOrderId,
      no: cut.woNo,
      look: LOOK.RESUME.bar,
      big: waiting ? `${formatQty(cut.remaining)} ${cut.uom} left` : "Continued",
      small: waiting && rest ? `Continues on ${cut.resumeMachine.code}, planned ${when(ms(rest.plannedStart))}` : `On ${cut.resumeMachine.code}`,
    },
  ];
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">Cut queue on {cut.machine.code}</h3>
      <ol className="flex flex-col gap-2 sm:flex-row">
        {steps.map((s, i) => (
          <li key={i} className="flex min-w-0 flex-1 items-center gap-2">
            {i > 0 && <ArrowRight className="hidden size-4 shrink-0 sm:block" aria-hidden />}
            <div className={cn("h-full min-w-0 flex-1 rounded-md border-[1.5px] border-edge p-2.5 text-sm", s.look)}>
              {s.id === self ? (
                <p className="text-xs font-medium">{s.no}</p>
              ) : (
                <button type="button" className="text-xs font-medium underline" onClick={() => onOpen(s.id)}>
                  {s.no}
                </button>
              )}
              <p className="font-semibold tabular-nums">{s.big}</p>
              <p className="text-xs break-words">{s.small}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function StepRow({ step: p, uom, ops, sessions }: { step: WoProcess; uom: string; ops: ScheduleOp[]; sessions: Journey["sessions"] }) {
  const planStart = Math.min(...ops.map((o) => ms(o.plannedStart)));
  const planEnd = Math.max(...ops.map((o) => ms(o.plannedEnd)));
  const { good, target, outstanding, reject } = p.quantities;
  const ends = sessions.flatMap((s) => (s.checkOutAt ? [ms(s.checkOutAt)] : []));
  const notes: string[] = [];
  if (p.status === "COMPLETED") notes.push(ends.length ? `Finished ${when(Math.max(...ends))}` : "Finished");
  else {
    if (Number(good) > 0) notes.push(`${formatQty(outstanding)} ${uom} still to make`);
    if (!ops.length) notes.push("Not in the schedule yet");
    else if (p.status === "RUNNING") notes.push(`Planned end ${when(planEnd)}`);
    else notes.push(`Planned ${when(planStart)} to ${when(planEnd)}`);
    if (ops.length > 1) notes.push(`Split: ${ops.map((o) => `${formatQty(o.qty)} on ${o.machineCode}`).join(", ")}`);
  }
  // Machines that worked on it; otherwise the assigned or planned one.
  const worked = [...new Set(sessions.map((s) => s.machine.code))].join(", ");
  return (
    <li className="grid gap-x-4 gap-y-1 p-3 text-sm sm:grid-cols-[12rem_1fr]">
      <div className="min-w-0">
        <p className="font-semibold">
          {p.seq}. {p.process.name}
        </p>
        <p className="text-muted">{worked ? `On ${worked}` : p.assignedMachine ? `On ${p.assignedMachine.code}` : ops.length ? `Planned on ${ops.map((o) => o.machineCode).join(" and ")}` : "Machine not decided yet"}</p>
      </div>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="tabular-nums">
            <b>{formatQty(good)}</b> of {formatQty(target)} {uom}
            {Number(reject) > 0 && <span className="text-muted">, {formatQty(reject)} rejected</span>}
          </span>
          <StatusBadge kind="process" value={p.status} />
        </div>
        <div className="h-3 overflow-hidden rounded-sm border-[1.5px] border-edge bg-surface" aria-hidden>
          <div className="h-full bg-success-fill" style={{ width: `${Number(target) ? Math.min(100, (Number(good) / Number(target)) * 100) : 0}%` }} />
        </div>
        <p className="text-muted tabular-nums">{notes.join(". ")}</p>
      </div>
    </li>
  );
}
