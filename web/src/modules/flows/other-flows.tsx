import { formatQty } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { PAGE_REGISTRY } from "@/app/router";
import { ErrorState, LoadingState, PageHeader, SearchInput } from "@/components/common";
import { JourneyEnd } from "@/components/embed";
import { StatusBadge } from "@/components/status";
import { Button, Card } from "@/components/ui";
import type { SystemFlow } from "@/config/user-flows";
import { api } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { NoteConfirmDialog } from "@/modules/bom/bom-dialogs";
import { ProductOnboardingPage } from "@/modules/bom/onboarding-journey";
import { usePjos, type WoView } from "@/modules/planning/api";
import { FinishOrderJourney } from "@/modules/planning/finish-journey";
import { IssueMaterialJourney } from "@/modules/planning/issue-journey";
import { IqcReceivingJourney } from "@/modules/qc/iqc-journey";
import { EmbeddedStep, FlowEnd, FlowNext, FlowShell, InlineStep, JobOrderPicker, Picked, StepNav, useFlowParams } from "./shell";

// ----- Walk-through of real pages (setup) ------------------------------------------

/** Each step shows the real page of that menu item; Back / Next walk through them in setup order. */
export function PagesFlow({ flow, pages }: { flow: SystemFlow; pages: Record<string, string> }) {
  const { can } = useAuth();
  const p = useFlowParams();
  const ids = flow.steps.map((s) => s.id);
  const step = ids.includes(p.get("step")) ? p.get("step") : ids[0]!;
  const i = ids.indexOf(step);
  const meta = flow.steps[i]!;
  const Page = PAGE_REGISTRY[pages[step]!];
  const go = (n: number) => p.set({ step: ids[n] ?? null });
  if (p.get("step") === "end")
    return (
      <FlowShell flow={flow} current={step} finished onSelect={(s) => p.set({ step: s })}>
        <FlowEnd flow={flow} title={`${flow.label}: end of the steps`} actions={<Button onClick={() => go(0)}>Go through it again</Button>}>
          Everything you saved on the way is in use already. Click a step above to change something.
        </FlowEnd>
      </FlowShell>
    );
  return (
    <FlowShell flow={flow} current={step} done={ids.slice(0, i)} onSelect={(s) => p.set({ step: s })}>
      {meta.permission && !can(meta.permission) ? (
        <p className="rounded-md edge bg-surface p-4 text-sm text-muted">You can't open this page.</p>
      ) : Page ? (
        <EmbeddedStep>
          <Page />
        </EmbeddedStep>
      ) : null}
      <StepNav onBack={i > 0 ? () => go(i - 1) : undefined} onNext={() => (i < ids.length - 1 ? go(i + 1) : p.set({ step: "end" }))} nextLabel={i < ids.length - 1 ? `Next: ${flow.steps[i + 1]!.title}` : "Finish"} />
    </FlowShell>
  );
}

export const SystemSetupFlow = ({ flow }: { flow: SystemFlow }) => <PagesFlow flow={flow} pages={{ roles: "roles", users: "users", documents: "document-templates", labels: "label-templates" }} />;

export const MasterDataFlow = ({ flow }: { flow: SystemFlow }) => (
  <PagesFlow
    flow={flow}
    pages={{
      uom: "unit-of-measure",
      customers: "customer-master",
      suppliers: "supplier-master",
      "end-users": "end-user-master",
      warehouses: "warehouse-master",
      "part-categories": "part-category-master",
      "part-groups": "part-group-master",
      parts: "product-master",
      processes: "process",
      "machine-categories": "machine-category",
      machines: "machine",
      shifts: "shift-calendar",
      routines: "routine-master",
      dies: "die-cut-master",
      reasons: "reason-code",
      defects: "defect-master",
      colours: "colour-standard-master",
      "inspection-templates": "inspection-template",
    }}
  />
);

// ----- Flows that already are one guided form -----------------------------------------

function WizardFlow({ flow, permission, children }: { flow: SystemFlow; permission: string; children: ReactNode }) {
  const { can } = useAuth();
  return (
    <>
      <PageHeader title={flow.label} description={`${flow.summary} · ${flow.who}`} crumbs={[{ label: "User journeys", to: "/flows" }, { label: flow.label }]} />
      {can(permission) ? (
        <JourneyEnd.Provider value={<FlowNext flow={flow} />}>
          <EmbeddedStep>{children}</EmbeddedStep>
        </JourneyEnd.Provider>
      ) : <p className="rounded-md edge bg-surface p-4 text-sm text-muted">Your role can't start this flow.</p>}
    </>
  );
}

export const NewProductFlow = ({ flow }: { flow: SystemFlow }) => (
  <WizardFlow flow={flow} permission="bom.product.manage">
    <ProductOnboardingPage />
  </WizardFlow>
);
export const ReceiveMaterialFlow = ({ flow }: { flow: SystemFlow }) => (
  <WizardFlow flow={flow} permission="qc.iqc.inspect">
    <IqcReceivingJourney />
  </WizardFlow>
);
export const IssueMaterialFlow = ({ flow }: { flow: SystemFlow }) => (
  <WizardFlow flow={flow} permission="planning.mrs.issue">
    <IssueMaterialJourney />
  </WizardFlow>
);

// ----- Finish an order -------------------------------------------------------------------

export function FinishFlow({ flow }: { flow: SystemFlow }) {
  const p = useFlowParams();
  const [q, setQ] = useState("");
  const pjoId = p.get("pjo");
  const list = usePjos({ page: 1, pageSize: 25, q, stage: "in_progress" });
  const step = pjoId ? "finish" : "order";
  return (
    <FlowShell flow={flow} current={step} onSelect={(s) => s === "order" && p.set({ pjo: null })} locked={(s) => s === "finish" && !pjoId}>
      {step === "order" && (
        <Card title="Orders in production">
          <SearchInput value={q} onChange={setQ} placeholder="Order, customer PO, Part Code" />
          <div className="mt-3">
            {list.isPending ? (
              <LoadingState />
            ) : list.error ? (
              <ErrorState error={list.error} onRetry={() => void list.refetch()} />
            ) : !list.data.data.length ? (
              <p className="py-6 text-center text-sm text-muted">No order is in production.</p>
            ) : (
              <ul className="divide-y divide-line">
                {list.data.data.map((o) => (
                  <li key={o.id}>
                    <button onClick={() => p.set({ pjo: o.id })} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-primary-soft">
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{o.pjoNo}</span>
                        <span className="block truncate text-xs text-muted">
                          {o.fatherCode} · {formatQty(o.orderQty)} {o.uom} · {o.jobOrderCount} Job Orders
                        </span>
                      </span>
                      <StatusBadge kind="pjo" value={o.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}
      {step === "finish" && (
        <JourneyEnd.Provider
          value={
            <FlowNext flow={flow}>
              <Button onClick={() => p.set({ pjo: null })}>Finish another order</Button>
            </FlowNext>
          }
        >
          <EmbeddedStep>
            <FinishOrderJourney pjoId={pjoId} />
          </EmbeddedStep>
        </JourneyEnd.Provider>
      )}
    </FlowShell>
  );
}

// ----- Hold / release / cancel ----------------------------------------------------------------

type Action = "hold" | "unhold" | "cancel";
const ACTION: Record<Action, { label: string; message: string; tone: "primary" | "danger" }> = {
  hold: { label: "Put on hold", message: "No new Check In is accepted while it is on hold. All machines must be checked out first.", tone: "danger" },
  unhold: { label: "Release hold", message: "Operators can Check In again.", tone: "primary" },
  cancel: { label: "Cancel Job Order", message: "Only possible before production starts. Its MRS that never moved material are cancelled too; an MRS with material out stays open so the unused material can be returned.", tone: "danger" },
};

export function HoldCancelFlow({ flow }: { flow: SystemFlow }) {
  const { can } = useAuth();
  const p = useFlowParams();
  const woId = p.get("wo");
  const action = (["hold", "unhold", "cancel"] as Action[]).find((a) => a === p.get("action")) ?? null;
  const wo = useQuery({ queryKey: ["planning", "wos", "detail", woId], queryFn: () => api.get<WoView>(`/planning/work-orders/${woId}`), enabled: !!woId });
  const [doneText, setDoneText] = useState<string | null>(null);
  const step = woId ? "action" : "job-order";
  return (
    <FlowShell flow={flow} current={step} finished={step === "action" && !!doneText} onSelect={(s) => s === "job-order" && (setDoneText(null), p.set({ wo: null, action: null }))} locked={(s) => s === "action" && !woId}>
      {step === "job-order" && <JobOrderPicker status="PLANNED,RELEASED,IN_PROGRESS,PARTIALLY_COMPLETED,ON_HOLD" onPick={(w) => (setDoneText(null), p.set({ wo: w.id, action: null }))} />}
      {step === "action" && wo.isPending && <LoadingState />}
      {step === "action" && wo.error && <ErrorState error={wo.error} onRetry={() => void wo.refetch()} />}
      {step === "action" && wo.data && (
        <>
          <Picked label="Job Order" value={<span className="inline-flex items-center gap-2">{wo.data.woNo} <StatusBadge kind="wo" value={wo.data.status} /></span>} onChange={() => p.set({ wo: null, action: null })} />
          {doneText ? (
            <FlowEnd
              flow={flow}
              title={doneText}
              next={wo.data.status === "ON_HOLD" || wo.data.status === "CANCELLED" ? flow.next : ["production", ...flow.next]}
              actions={<Button onClick={() => (setDoneText(null), p.set({ wo: null, action: null }))}>Another Job Order</Button>}
            >
              Calculate the schedule again so the machines' queue follows this change.
            </FlowEnd>
          ) : action ? (
            <InlineStep>
              <NoteConfirmDialog
                title={`${ACTION[action].label} – ${wo.data.woNo}`}
                message={ACTION[action].message}
                confirmLabel={ACTION[action].label}
                tone={ACTION[action].tone}
                run={(reason) => api.post(`/planning/work-orders/${wo.data.id}/${action}`, { reason })}
                success={`${wo.data.woNo}: ${ACTION[action].label.toLowerCase()} done.`}
                onClose={() =>
                  void wo.refetch().then((r) => {
                    if (r.data && r.data.status !== wo.data.status) setDoneText(`${r.data.woNo} is now ${r.data.status.toLowerCase().replace(/_/g, " ")}`);
                    p.set({ action: null });
                  })
                }
              />
            </InlineStep>
          ) : (
            <Card title="What do you want to do?">
              {!can("planning.jo.hold") && <p className="mb-3 text-sm text-muted">Your role can't hold Job Orders.</p>}
              <div className="flex flex-wrap gap-2">
                {wo.data.status === "ON_HOLD" ? (
                  <Button variant="primary" disabled={!can("planning.jo.hold")} onClick={() => p.set({ action: "unhold" })}>
                    Release hold
                  </Button>
                ) : (
                  <Button disabled={!can("planning.jo.hold") || !["RELEASED", "IN_PROGRESS", "PARTIALLY_COMPLETED"].includes(wo.data.status)} onClick={() => p.set({ action: "hold" })}>
                    Put on hold
                  </Button>
                )}
                <Button variant="danger" disabled={!can("planning.jo.release") || !["PLANNED", "RELEASED"].includes(wo.data.status)} onClick={() => p.set({ action: "cancel" })}>
                  Cancel Job Order
                </Button>
              </div>
              <p className="mt-3 text-xs text-muted">Hold: released or in production. Cancel: only before production starts.</p>
              <StepNav onBack={() => p.set({ wo: null })} />
            </Card>
          )}
        </>
      )}
    </FlowShell>
  );
}
