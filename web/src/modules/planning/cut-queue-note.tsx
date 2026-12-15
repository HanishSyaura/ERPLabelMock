import { useState } from "react";
import { ConfirmDialog } from "@/components/common";
import { Button } from "@/components/ui";
import { api } from "@/lib/api";
import { formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { usePlanningMutation } from "./api";
import type { Interruption } from "./schedule-api";

/** Notification: a running job that makes way for an urgent one – where it stands, and cancel. */
export function CutQueueNote({ cut }: { cut: Interruption }) {
  const { can } = useAuth();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const cancel = usePlanningMutation(() => api.post(`/planning/schedule/interruptions/${cut.id}/cancel`));
  const after = cut.resumeMachine.id === cut.machine.id ? `on ${cut.machine.code} after ${cut.urgentWoNo}` : `on ${cut.resumeMachine.code}`;
  return (
    <>
      <p>
        {cut.status === "REQUESTED" ? (
          <>
            Waiting for the operator on {cut.machine.code} to check out <b>{cut.woNo}</b>. It then continues {after}.
          </>
        ) : (
          <>
            <b>{cut.woNo}</b> was stopped on {cut.machine.code} with {formatQty(cut.sessionGood)} {cut.uom} made. The remaining {formatQty(cut.remaining)} {cut.uom} {cut.held ? `continue ${after}` : `can continue on ${cut.resumeMachine.code} now`}.
          </>
        )}
      </p>
      {can("planning.schedule.urgent") && (
        <Button size="sm" onClick={() => setAsking(true)}>
          Cancel cut queue
        </Button>
      )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Cancel this cut queue?"
        message={cut.status === "REQUESTED" ? `${cut.woNo} keeps running; ${cut.urgentWoNo} waits for it.` : `${cut.woNo} no longer waits for ${cut.urgentWoNo} and can continue now.`}
        confirmLabel="Cancel cut queue"
        tone="danger"
        busy={cancel.isPending}
        onConfirm={() => cancel.mutate(undefined, { onSuccess: () => toast.success("Cut queue cancelled. Calculate the schedule again to update the plan."), onError: (e) => (setAsking(false), toast.error(e)) })}
      />
    </>
  );
}
