import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui";
import { formatQty } from "@/lib/utils";
import { BreakdownActionDialog } from "@/modules/shopfloor/monitor-pages";
import { useAuth } from "@/stores/auth";
import { useWorkOrder } from "./api";
import type { DownMachine } from "./delivery-check";
import { ChangeMachineDialog } from "./order-dialogs";
import { downReason, ms, when } from "./schedule-timeline";

/**
 * Notification of a machine that is down: which jobs stopped, whether to wait
 * for the repair or move (both worked out by the server), and the buttons to do it.
 */

export function MachineDownNote({ m, onLeave }: { m: DownMachine; onLeave: () => void }) {
  const { can } = useAuth();
  const [estimate, setEstimate] = useState(false);
  const [moving, setMoving] = useState<DownMachine["stuck"][number] | null>(null);
  const known = m.expectedReadyAt && !m.estimatePassed;
  return (
    <div className="space-y-2">
      <p>
        {m.status === "BREAKDOWN" ? "Broke down" : m.status === "OFFLINE" ? "Offline" : "In maintenance"}
        {m.breakdown && `: ${downReason(m.breakdown.reason)}`}.{" "}
          {known ? `Expected back ${when(ms(m.expectedReadyAt!))}.` : m.estimatePassed ? `It was expected back ${when(ms(m.expectedReadyAt!))}; enter a new time.` : m.breakdown ? "No repair time entered, so Auto schedule does not use this machine." : "Auto schedule does not use this machine."}
      </p>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {m.breakdown && can("shopfloor.breakdown.release") && (
          <Button size="sm" onClick={() => setEstimate(true)}>
            {m.expectedReadyAt ? "Change repair time" : "Enter repair time"}
          </Button>
        )}
        {(m.stuck.length > 0 || m.waiting.length > 0) && can("planning.schedule.manage") && (
          <Link to="/planning/machine-schedule?open=auto" onClick={onLeave} className="inline-flex h-10 items-center rounded-md border-(length:--edge-w) border-edge bg-surface px-3 font-medium press hover:bg-surface-2 sm:h-8">
            Auto schedule
          </Link>
        )}
      </div>
      {m.stuck.length > 0 && (
        <ul className="divide-y divide-line rounded-md border border-line">
          {m.stuck.map((s) => (
            <li key={s.woProcessId} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-56 flex-1">
                <p>
                  <Link to={`/planning/machine-schedule?wo=${s.workOrderId}`} className="font-semibold text-primary hover:underline" onClick={onLeave}>
                    {s.woNo}
                  </Link>{" "}
                  {s.process}: {formatQty(s.made)} {s.uom} made, <b>{formatQty(s.left)} left</b>
                </p>
                <p className="text-muted">
                  Wait for the repair: {s.waitEnd ? `ends ${when(ms(s.waitEnd))}` : "end not known"}. {!s.best ? "No other machine can take it now." : s.best.move ? `Move to ${s.best.code}: ends ${when(ms(s.best.end))}.` : "Waiting is quicker than moving."}
                </p>
              </div>
              {s.changePending ? (
                <span>Machine change waits for approval</span>
              ) : (
                can("shopfloor.machine.change") &&
                can("planning.jo.view") && (
                  <Button size="sm" variant={s.best?.move ? "primary" : "secondary"} onClick={() => setMoving(s)}>
                    Change machine
                  </Button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      {m.waiting.length > 0 && (
        <p>
          {m.waiting.length === 1 ? "1 more step is" : `${m.waiting.length} more steps are`} planned here:{" "}
          {m.waiting.slice(0, 6).map((w, i) => (
            <span key={w.woProcessId}>
              {i > 0 && ", "}
              <Link to={`/planning/machine-schedule?wo=${w.workOrderId}`} className="text-primary hover:underline" onClick={onLeave}>
                {w.woNo}
              </Link>
            </span>
          ))}
          {m.waiting.length > 6 && ` and ${m.waiting.length - 6} more`}. Run Auto schedule to find the best machine again.
        </p>
      )}
      {estimate && m.breakdown && <BreakdownActionDialog kind="estimate" b={{ ...m.breakdown, machine: { code: m.machineCode }, expectedReadyAt: m.expectedReadyAt }} onClose={() => setEstimate(false)} />}
      {moving && <MoveStep stuck={moving} from={m} onClose={() => setMoving(null)} />}
    </div>
  );
}

function MoveStep({ stuck, from, onClose }: { stuck: DownMachine["stuck"][number]; from: DownMachine; onClose: () => void }) {
  const { can } = useAuth();
  const step = useWorkOrder(stuck.workOrderId).data?.processes.find((p) => p.id === stuck.woProcessId);
  if (!step) return null;
  return <ChangeMachineDialog step={step} canApprove={can("shopfloor.machine.change.approve")} suggested={stuck.best?.move ? stuck.best.machineId : undefined} why={`${from.machineCode} is down${from.breakdown ? ` (${from.breakdown.breakdownNo})` : ""}`} onClose={onClose} />;
}
