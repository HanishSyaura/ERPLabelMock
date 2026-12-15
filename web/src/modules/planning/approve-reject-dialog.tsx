import { useState, type FormEvent } from "react";
import { Button, Dialog, Field, Input, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { newTxnId, useFormError } from "@/lib/use-form-error";
import { useToast } from "@/stores/toast";
import { usePlanningMutation, type WoProcess } from "./api";

/** Supervisor lets a held step continue, up to a reject percentage. */
export function ApproveRejectDialog({ step, uom, onClose }: { step: WoProcess; uom: string; onClose: () => void }) {
  const toast = useToast();
  const [maxPct, setMaxPct] = useState(step.rejectLimit.pct);
  const [reason, setReason] = useState("");
  const [txn] = useState(newTxnId);
  const { field, handle } = useFormError();
  const save = usePlanningMutation(() => api.post<{ approvedPct: string }>(`/shopfloor/work-order-processes/${step.id}/reject-approvals`, { maxPct, reason, clientTxnId: txn }));
  // Same base as the server: the target while the process is open, unless it already made more.
  const made = Number(step.quantities.good) + Number(step.quantities.reject);
  const base = step.status === "COMPLETED" || made > Number(step.quantities.target) ? `the ${made} ${uom} made` : `the ${step.quantities.target} ${uom} target`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: (r) => (toast.success(`Reject of ${step.process.name} approved up to ${r.approvedPct}%.`), onClose()), onError: handle });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Approve reject – ${step.process.name}`}
      description={`${step.quantities.reject} ${uom} reject is ${step.rejectLimit.pct}% of ${base}. The limit is ${step.rejectLimit.approvalPct}%.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="approve-reject-form" loading={save.isPending}>
            Approve
          </Button>
        </>
      }
    >
      <form id="approve-reject-form" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Approve up to (%)" required error={field("maxPct")} hint="The process is held again if the reject goes above this." className="sm:max-w-64">
          {(p) => <Input {...p} inputMode="decimal" value={maxPct} onChange={(e) => setMaxPct(e.target.value)} />}
        </Field>
        <Field label="Reason" required error={field("reason")}>
          {(p) => <Textarea {...p} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}
