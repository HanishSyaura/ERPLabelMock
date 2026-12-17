import { formatQty } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { ErrorState, LoadingState } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Button, Card, Input } from "@/components/ui";
import type { SystemFlow } from "@/config/user-flows";
import { api } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { useReadyLots, type InspectionDetail, type ReadyLot } from "@/modules/qc/api";
import { CheckOutCard, DispositionDialog, OqcCheckInDialog } from "@/modules/qc/inspection-pages";
import { GenerateDialog, PrintDialog } from "@/modules/qc/label-pages";
import { FlowEnd, FlowNext, FlowShell, InlineStep, Picked, StepNav, StepResult, useFlowParams } from "./shell";

const lotValue = (i: InspectionDetail) => (
  <span className="inline-flex flex-wrap items-center gap-2">
    {i.inspNo} · {i.workOrder?.woNo} · {i.workOrder?.fatherCode} <StatusBadge kind="qc" value={i.status} />
  </span>
);

/** Generate the labels of one ready lot, then print them (shared by both QC flows). */
function LabelSteps({
  flow,
  lot,
  lotNo,
  step,
  ids,
  setIds,
  printed,
  setPrinted,
  onBack,
  onAnother,
}: {
  flow: SystemFlow;
  lot: ReadyLot | null;
  lotNo: string;
  step: "labels" | "print";
  ids: string[];
  setIds: (ids: string[] | null) => void;
  printed: boolean;
  setPrinted: (v: boolean) => void;
  onBack: () => void;
  onAnother: () => void;
}) {
  const another = <Button onClick={onAnother}>Another lot</Button>;
  if (step === "labels" && !lot) return (
      <FlowEnd flow={flow} title={`${lotNo} is fully labelled`} actions={another}>
        Every released piece of this lot has a label.
      </FlowEnd>
    );
  if (step === "labels" && lot)
    return (
      <InlineStep>
        <GenerateDialog lot={lot} onClose={onBack} onDone={setIds} />
      </InlineStep>
    );
  if (printed)
    return (
      <FlowEnd
        flow={flow}
        title={`${ids.length} label${ids.length === 1 ? "" : "s"} made for ${lotNo}`}
        actions={
          <>
            {lot && (
              <Button onClick={() => (setPrinted(false), setIds(null))}>
                Label the remaining {formatQty(lot.remainingQty)} {lot.uom}
              </Button>
            )}
            <Button onClick={() => setPrinted(false)}>Back to print</Button>
            {another}
          </>
        }
      >
        Reprints need a reason (QC › Shipping Label). The order can be finished once its Job Orders and lots are done.
      </FlowEnd>
    );
  return (
    <InlineStep>
      <PrintDialog ids={ids} onClose={() => setPrinted(true)} />
    </InlineStep>
  );
}

// ----- OQC → labels -----------------------------------------------------------------

export function OqcFlow({ flow }: { flow: SystemFlow }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const p = useFlowParams();
  const inspId = p.get("insp");
  const insp = useQuery({ queryKey: ["qc", "inspection", inspId], queryFn: () => api.get<InspectionDetail>(`/qc/inspections/${inspId}`), enabled: !!inspId });
  const ready = useReadyLots(!!inspId);
  const ids = p.get("labels") ? p.get("labels").split(",") : [];
  const i = inspId ? insp.data : undefined;
  const released = i && (i.status === "PASSED" || i.status === "ACCEPTED");
  const derived = !i ? "check-in" : i.status === "IN_INSPECTION" ? "results" : i.status === "PENDING_DISPOSITION" ? "disposition" : released ? (ids.length ? "print" : "labels") : "disposition";
  const step = !inspId ? "check-in" : derived;
  const lot = ready.data?.find((l) => l.id === inspId) ?? null;
  const [busy, setBusy] = useState(false);
  const [printed, setPrinted] = useState(false);
  /** Quantity back from rework (sorted good); empty = the whole lot. */
  const [reworkQty, setReworkQty] = useState("");
  const another = () => (setPrinted(false), p.set({ insp: null, labels: null }));
  const labelled = step === "labels" && ready.isSuccess && !ready.isFetching && !lot;
  return (
    <FlowShell flow={flow} current={step} finished={labelled || (step === "print" && printed)} skipped={i?.status === "PASSED" ? ["disposition"] : []} onSelect={(s) => s === "check-in" && another()} locked={(s) => s !== "check-in"}>
      {step === "check-in" && (
        <InlineStep>
          <OqcCheckInDialog onClose={() => navigate("/flows")} onCreated={(id) => p.set({ insp: id, labels: null })} />
        </InlineStep>
      )}
      {inspId && insp.isPending && <LoadingState />}
      {inspId && insp.error && <ErrorState error={insp.error} onRetry={() => void insp.refetch()} />}
      {i && (
        <>
          <Picked label="OQC lot" value={lotValue(i)} onChange={another} />
          {step === "results" && (can("qc.oqc.inspect") ? <CheckOutCard i={i} /> : <p className="rounded-md edge bg-surface p-4 text-sm">Waiting for an inspector to enter the results.</p>)}
          {step === "disposition" && i.status === "PENDING_DISPOSITION" && (
            <InlineStep>
              <DispositionDialog i={i} onClose={() => void insp.refetch()} />
            </InlineStep>
          )}
          {step === "disposition" && i.status === "REJECTED" && (
            <StepResult
              title={`${i.inspNo} rejected`}
              actions={
                <FlowNext flow={flow} next={["production", "finish"]}>
                  <Button onClick={another}>Another lot</Button>
                </FlowNext>
              }
            >
              No labels for a rejected lot. Its quantity can't be shipped.
            </StepResult>
          )}
          {step === "disposition" && i.status === "REWORK" && (
            <Card title="Rework, then reinspect">
              <p className="text-sm">The lot goes back for rework. When it is ready, check it in again for its one reinspection.</p>
              {can("qc.oqc.inspect") && !i.reinspection && (
                <label className="mt-3 block max-w-xs text-sm">
                  <span className="mb-1 block font-medium">Quantity back from rework ({i.uom})</span>
                  <Input inputMode="decimal" value={reworkQty} onChange={(e) => setReworkQty(e.target.value)} placeholder={`${formatQty(i.qty)} (whole lot)`} />
                  <span className="mt-1 block text-xs text-muted">What was sorted out or scrapped during rework is left out. At most {formatQty(i.qty)}.</span>
                </label>
              )}
              {can("qc.oqc.inspect") && !i.reinspection && (
                <StepNav
                  nextLabel="Check in for reinspection"
                  nextDisabled={busy}
                  onNext={() => {
                    setBusy(true);
                    api
                      .post<{ id: string; inspNo: string }>(`/qc/inspections/${i.id}/reinspect`, { qty: reworkQty.trim() || null })
                      .then((r) => (toast.success(`${r.inspNo} checked in for reinspection.`), p.set({ insp: r.id, labels: null })), toast.error)
                      .finally(() => setBusy(false));
                  }}
                />
              )}
              <div className="mt-4">
                <FlowNext flow={flow} next={[]}>
                  {i.reinspection && (
                    <Button variant="primary" onClick={() => p.set({ insp: i.reinspection!.id, labels: null })}>
                      Open the reinspection
                    </Button>
                  )}
                  <Button onClick={another}>Another lot</Button>
                </FlowNext>
              </div>
            </Card>
          )}
          {(step === "labels" || step === "print") &&
            (step === "labels" && (ready.isPending || (!lot && ready.isFetching)) ? (
              <LoadingState />
            ) : (
              <LabelSteps flow={flow} printed={printed} setPrinted={setPrinted} onAnother={another} lot={lot} lotNo={i.inspNo} step={step} ids={ids} setIds={(x) => p.set({ labels: x ? x.join(",") : null })} onBack={() => p.set({ insp: null })} />
            ))}
        </>
      )}
    </FlowShell>
  );
}

// ----- Shipping label -------------------------------------------------------------------

export function ShippingLabelFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const ready = useReadyLots();
  const lotId = p.get("lot");
  const ids = p.get("labels") ? p.get("labels").split(",") : [];
  const lot = ready.data?.find((l) => l.id === lotId) ?? null;
  const step = lotId && ids.length ? "print" : !lot ? "lot" : "generate";
  const [printed, setPrinted] = useState(false);
  const another = () => (setPrinted(false), p.set({ lot: null, labels: null }));
  return (
    <FlowShell flow={flow} current={step} finished={step === "print" && printed} onSelect={(s) => s === "lot" && another()} locked={(s) => s !== "lot"}>
      {step === "lot" &&
        (ready.isPending ? (
          <LoadingState />
        ) : ready.error ? (
          <ErrorState error={ready.error} onRetry={() => void ready.refetch()} />
        ) : !ready.data.length ? (
          <Card>
            <p className="mb-4 text-sm">No passed OQC lot is waiting for labels.</p>
            <FlowNext flow={flow} next={["oqc", "finish"]} />
          </Card>
        ) : (
          <Card title="Lots ready for labels">
            <ul className="divide-y divide-line">
              {ready.data.map((l) => (
                <li key={l.id}>
                  <button onClick={() => p.set({ lot: l.id, labels: null })} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-primary-soft">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{l.inspNo}</span>
                      <span className="block truncate text-xs text-muted">
                        {l.woNo} · {l.fatherCode} · {formatQty(l.remainingQty)} of {formatQty(l.releasedQty)} {l.uom} to label
                      </span>
                    </span>
                    <StatusBadge kind="qc" value={l.status} />
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      {step !== "lot" && (
        <>
          {lot && <Picked label="OQC lot" value={`${lot.inspNo} · ${lot.woNo} · ${lot.remainingQty} ${lot.uom} to label`} onChange={another} />}
          <LabelSteps flow={flow} printed={printed} setPrinted={setPrinted} onAnother={another} lot={lot} lotNo={lot?.inspNo ?? "this lot"} step={step === "print" ? "print" : "labels"} ids={ids} setIds={(x) => p.set({ labels: x ? x.join(",") : null })} onBack={() => p.set({ lot: null })} />
        </>
      )}
    </FlowShell>
  );
}
