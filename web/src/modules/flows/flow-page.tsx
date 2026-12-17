import type { ComponentType } from "react";
import { Link, useParams } from "react-router";
import { EmptyState } from "@/components/common";
import { Button } from "@/components/ui";
import { SYSTEM_FLOWS, type SystemFlow } from "@/config/user-flows";
import { BreakdownFlow, MaintenanceFlow } from "./machine-flows";
import { FinishFlow, HoldCancelFlow, IssueMaterialFlow, MasterDataFlow, NewProductFlow, ReceiveMaterialFlow, SystemSetupFlow } from "./other-flows";
import { CutQueueFlow, PlannerFlow, RescheduleFlow } from "./planning-flows";
import { AuthoriseFlow, MachineChangeFlow, MaterialMovementFlow, OutputFlow, ProductionFlow } from "./production-flows";
import { OqcFlow, ShippingLabelFlow } from "./quality-flows";
import { CorrectOutputFlow, CustomerApprovalFlow, DeviationFlow, FirstArticleFlow, HandoverFlow, NcrFlow, PreventiveMaintenanceFlow, RejectApprovalFlow, RollsFlow, SampleFlow, StopFlow, ToolsInkFlow } from "./more-flows";

/** Connected form of each flow (steps and words in config/user-flows.ts). */
const FLOW_FORMS: Record<string, ComponentType<{ flow: SystemFlow }>> = {
  "system-setup": SystemSetupFlow,
  "master-data": MasterDataFlow,
  "new-product": NewProductFlow,
  "receive-material": ReceiveMaterialFlow,
  planner: PlannerFlow,
  "cut-queue": CutQueueFlow,
  reschedule: RescheduleFlow,
  "issue-material": IssueMaterialFlow,
  production: ProductionFlow,
  output: OutputFlow,
  authorise: AuthoriseFlow,
  "machine-change": MachineChangeFlow,
  "material-movement": MaterialMovementFlow,
  breakdown: BreakdownFlow,
  maintenance: MaintenanceFlow,
  oqc: OqcFlow,
  "shipping-label": ShippingLabelFlow,
  finish: FinishFlow,
  cancel: HoldCancelFlow,
  "customer-approval": CustomerApprovalFlow,
  sample: SampleFlow,
  "first-article": FirstArticleFlow,
  stops: StopFlow,
  "correct-output": CorrectOutputFlow,
  "reject-approval": RejectApprovalFlow,
  handover: HandoverFlow,
  rolls: RollsFlow,
  "preventive-maintenance": PreventiveMaintenanceFlow,
  "tools-ink": ToolsInkFlow,
  ncr: NcrFlow,
  deviation: DeviationFlow,
};

export function FlowPage() {
  const { id = "" } = useParams();
  const flow = SYSTEM_FLOWS.find((f) => f.id === id);
  const Form = flow && FLOW_FORMS[flow.id];
  if (!flow || !Form)
    return (
      <EmptyState
        title="Flow not found"
        description="It may have been renamed."
        action={
          <Link to="/flows">
            <Button>All user journeys</Button>
          </Link>
        }
      />
    );
  // key: a new flow starts with fresh step state.
  return <Form key={flow.id} flow={flow} />;
}
