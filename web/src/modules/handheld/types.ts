import type { MachineStatus, Quantities, WoView } from "@/modules/planning/api";
import type { Interruption } from "@/modules/planning/schedule-api";
import type { OpenStop } from "@/modules/shopfloor/downtime";
import type { RejectLimit } from "@/modules/shopfloor/reject";

export interface Blocker {
  code: string;
  message: string;
}
export interface Dashboard {
  machine: { id: string; code: string; name: string; status: MachineStatus; statusChangedAt: string; isActive: boolean; category: { code: string; name: string } };
  blockers: Blocker[];
  current: {
    sessionId: string;
    sessionNo: string;
    operator: string | null;
    isMine: boolean;
    checkInAt: string;
    machineGood: string;
    machineReject: string;
    /** Standing still with a reason; null = running. */
    stop: OpenStop | null;
    firstArticle: { required: boolean; passed: boolean; inspNo: string | null };
    /** Set-up sheet of the process; null = none. */
    setup: { template: string; recorded: boolean } | null;
    /** Process parameters of the process; null = none. ok = latest record within limits. */
    parameters: { template: string; lastAt: string | null; ok: boolean | null } | null;
    workOrder: { id: string; woNo: string; status: string; quantity: string; uom: string; pjo: WoView["pjo"] };
    process: { id: string; name: string; seq: number; routeLength: number; quantities: Quantities; rejectLimit: RejectLimit; allowSplit: boolean };
  } | null;
  /** Cut queue instructions for this machine. */
  cutQueue: { stop: Interruption | null; next: Interruption | null; resume: (Interruption & { approvalPending: boolean })[] };
  today: { good: string; reject: string };
  pausedWork: { woProcessId: string; workOrderId: string; woNo: string; woStatus: string; process: string; good: string; cutQueueBy: string | null }[];
  openBreakdown: { id: string; breakdownNo: string; reason: string; status: string; reportedAt: string } | null;
}

export type Session = NonNullable<Dashboard["current"]>;
