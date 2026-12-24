import { useQuery } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import type { MachineStatus, Priority, RecordStatus, WoStatus } from "./api";

// ----- Capacity masters ------------------------------------------------------

export type RatePer = "MINUTE" | "HOUR";
export interface MachineRate {
  rate: string;
  rateUom: string;
  ratePer: RatePer;
  setupMinutes: number;
  efficiencyPct: number;
  updatedAt: string;
}
export interface MachineRates {
  machine: { id: string; code: string; name: string; category: { id: string; code: string; name: string } };
  processes: { process: { id: string; code: string; name: string; status: RecordStatus }; rate: MachineRate | null }[];
}
export const useMachineRates = (id: string) => useQuery({ queryKey: ["planning", "machines", id, "rates"], queryFn: () => api.get<MachineRates>(`/planning/machines/${id}/rates`) });

export interface ShiftBreak {
  name: string;
  start: string;
  end: string;
  /** The machine keeps running (operators relieve each other). */
  machineRuns: boolean;
}
export interface Shift {
  id: string;
  code: string;
  name: string;
  startTime: string;
  endTime: string;
  /** Breaks in clock order inside the shift. */
  breaks: ShiftBreak[];
  /** Minutes the machines stop for breaks. */
  breakMinutes: number;
  weekdays: number[];
  status: RecordStatus;
  grossMinutes: number;
  netMinutes: number;
}
export const useShifts = () => useQuery({ queryKey: ["planning", "shifts"], queryFn: () => api.get<Shift[]>("/planning/shifts") });

export interface CalendarDay {
  id: string;
  day: string;
  kind: "CLOSED" | "WORKING";
  shiftIds: string[];
  note: string | null;
}
export const useCalendarDays = (from: string, to: string) =>
  useQuery({ queryKey: ["planning", "calendar", "days", from, to], queryFn: () => api.get<CalendarDay[]>(`/planning/calendar/days${qs({ from, to })}`) });

export interface CapacityDay {
  day: string;
  exception: "CLOSED" | "WORKING" | null;
  netMinutes: number;
  windows: { shiftCode: string; start: string; end: string; netMinutes: number }[];
}
export const useCapacity = (from: string, to: string) =>
  useQuery({ queryKey: ["planning", "calendar", "capacity", from, to], queryFn: () => api.get<{ today: string; days: CapacityDay[] }>(`/planning/calendar/capacity${qs({ from, to })}`) });

export const WEEKDAYS = [
  { n: 1, short: "Mon" },
  { n: 2, short: "Tue" },
  { n: 3, short: "Wed" },
  { n: 4, short: "Thu" },
  { n: 5, short: "Fri" },
  { n: 6, short: "Sat" },
  { n: 7, short: "Sun" },
];

export const hours = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return !h ? `${m}m` : m ? `${h}h ${m}m` : `${h}h`;
};

// ----- Schedule ----------------------------------------------------------------

export type RunKind = "AUTO" | "URGENT_INSERT";
export type RunStatus = "DRAFT" | "APPLIED" | "SUPERSEDED" | "DISCARDED";
export type UnscheduledReason = "NO_MACHINE" | "NO_RATE" | "UNIT_MISMATCH" | "BEYOND_HORIZON" | "PREVIOUS_STEP";

export interface ScheduleOp {
  id: string;
  workOrderId: string;
  woNo: string;
  woStatus: WoStatus;
  priority: Priority;
  pjoNo: string;
  fatherCode: string;
  customerRef: string | null;
  requiredDate: string | null;
  woProcessId: string;
  stepSeq: number;
  stepStatus: string;
  process: string;
  machineId: string;
  machineCode: string;
  seq: number;
  plannedStart: string;
  plannedEnd: string;
  setupMinutes: number;
  runMinutes: number;
  qty: string;
  uom: string;
  frozen: boolean;
  /** NORMAL = planned in turn; CUT_QUEUE = put at the front by an urgent insert; RESUME = rest of a job stopped for it; PUSHED = moved later by this urgent run. */
  queue: "NORMAL" | "CUT_QUEUE" | "RESUME" | "PUSHED";
  cutQueue: { runNo: string; reason: string | null } | null;
  /** Started and stopped before it was finished (whole step). */
  stopped: { at: string; breakdown: boolean; madeQty: string; leftQty: string } | null;
  /** Board only: when it runs if the plan goes on from now. */
  expected: Expected | null;
  /** Board only: still to do, but it can't run on its planned machine now. */
  waiting: boolean;
}

export interface Span {
  start: string;
  end: string;
}
/** Working parts: no breaks, downtime or time outside the shifts. */
export interface Expected extends Span {
  machineId: string;
  parts: Span[];
}

export interface JobImpact {
  workOrderId: string;
  woNo: string;
  priority: Priority;
  requiredDate: string | null;
  before: string | null;
  after: string | null;
  shiftMinutes: number | null;
  lateBefore: number | null;
  lateAfter: number | null;
  becomesLate: boolean;
}

export interface RunSummary {
  operationCount: number;
  jobCount: number;
  frozenCount: number;
  machinesUsed: string[];
  late: { workOrderId: string; woNo: string; requiredDate: string | null; plannedEnd: string | null; lateMinutes: number | null }[];
  unscheduled: { workOrderId: string; woNo: string; woProcessId: string; process: string; reason: UnscheduledReason; detail: string }[];
  horizonDays: number;
  frozenHours: number;
  finishHours?: number;
  basedOnRunId: string | null;
  impact?: JobImpact[];
}

export interface ScheduleRun {
  id: string;
  runNo: string;
  kind: RunKind;
  status: RunStatus;
  fromAt: string;
  horizonEnd: string;
  frozenUntil: string;
  urgentWorkOrderId: string | null;
  reason: string | null;
  summary: RunSummary;
  createdAt: string;
  createdByName: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  operations: ScheduleOp[];
}

/** A running Job Order (woNo) stopped for an urgent one (urgentWoNo). */
export interface Interruption {
  id: string;
  runNo: string;
  action: "PAUSE" | "MOVE";
  status: "REQUESTED" | "WAITING" | "RESUMED" | "CLOSED" | "CANCELLED";
  reason: string | null;
  machine: { id: string; code: string };
  resumeMachine: { id: string; code: string };
  moveApproved: boolean;
  workOrderId: string;
  woNo: string;
  process: string;
  uom: string;
  sessionGood: string;
  remaining: string;
  urgentWorkOrderId: string;
  urgentWoNo: string;
  urgentProcess: string;
  held: boolean;
}
/** Adds the part already produced (for the timeline). */
export type BoardInterruption = Interruption & { open: boolean; segmentStart: string; segmentEnd: string };

interface CutOutcome {
  machine: { id: string; code: string } | null;
  stepStart: string | null;
  stepEnd: string | null;
  jobEnd: string | null;
  late: boolean;
  occupiedBy: string | null;
  becomesLate: string[];
}
export interface CutOption extends CutOutcome {
  action: "PAUSE" | "MOVE";
  machine: { id: string; code: string };
  startsEarlier: boolean;
  needsApproval: boolean;
  stopped: {
    workOrderId: string;
    woNo: string;
    process: string;
    remaining: string;
    uom: string;
    resumeMachine: { id: string; code: string };
    resumeStart: string;
    stepEnd: string;
    stepEndIfWaiting: string | null;
    extraSetupMinutes: number;
  };
}
export interface CutOptions {
  wait: CutOutcome;
  options: CutOption[];
}
export const useCutOptions = (input: { workOrderId: string; horizonDays: number; frozenHours: number }) =>
  useQuery({
    queryKey: ["planning", "schedule", "cut-options", input],
    queryFn: () => api.post<CutOptions>("/planning/schedule/urgent/options", input),
    enabled: !!input.workOrderId,
    retry: false,
  });

/** Real work on a machine (Check In to Check Out; no Check Out = running now). */
export interface BoardSession {
  id: string;
  workOrderId: string;
  woNo: string;
  fatherCode: string;
  customerRef: string | null;
  woProcessId: string;
  stepSeq: number;
  process: string;
  machineId: string;
  checkInAt: string;
  checkOutAt: string | null;
  goodQty: string;
  rejectQty: string;
  uom: string;
  /** Job Order that cut the queue here. */
  stoppedFor: string | null;
  /** When it really produced. */
  worked: Span[];
  /** The rest, while it is running. */
  expected: Expected | null;
}

export interface ScheduleBoard {
  range: { from: string; days: number; start: string; end: string };
  machines: { id: string; code: string; name: string; status: MachineStatus; category: { name: string }; processes: { name: string; sequence: number }[]; rateCount: number }[];
  /** Working time in the range (shifts minus breaks). */
  windows: { start: string; end: string }[];
  /** Shifts of the Shift Calendar in the range; a night shift belongs to the day it starts on. */
  shifts: { day: string; code: string; start: string; end: string; netMinutes: number; breaks: { name: string; start: string; end: string }[] }[];
  sessions: BoardSession[];
  /** Times machines were down. Open without `to` = not known when it is back. */
  downtime: { machineId: string; reason: string; from: string; to: string | null; open: boolean; estimated: boolean }[];
  run: ScheduleRun | null;
  drafts: { id: string; runNo: string; kind: RunKind; createdAt: string }[];
  interruptions: BoardInterruption[];
}

/** A Job Order step assigned to a machine, on any day. */
export interface MachineJob {
  id: string;
  workOrderId: string;
  woNo: string;
  woStatus: WoStatus;
  priority: Priority;
  fatherCode: string;
  customerRef: string | null;
  requiredDate: string | null;
  stepSeq: number;
  process: string;
  stepStatus: string;
  qty: string;
  madeQty: string;
  uom: string;
  queue: ScheduleOp["queue"];
  /** Check In of the running session on this machine. */
  startedAt: string | null;
  /** In the applied plan on this machine. */
  planned: boolean;
  plannedStart: string | null;
  plannedEnd: string | null;
  expectedStart: string | null;
  expectedEnd: string | null;
  waiting: boolean;
}
export const useMachineJobs = (machineId: string) =>
  useQuery({ queryKey: ["planning", "schedule", "machine-jobs", machineId], queryFn: () => api.get<{ jobs: MachineJob[] }>(`/planning/schedule/machines/${machineId}/jobs`), refetchInterval: 60_000 });

/** No `from` = the working day of now. */
export const useScheduleBoard = (from: string | undefined, days: number) =>
  useQuery({ queryKey: ["planning", "schedule", from, days], queryFn: () => api.get<ScheduleBoard>(`/planning/schedule${qs({ from, days })}`), refetchInterval: 60_000 });

export const useScheduleRun = (id: string | null) =>
  useQuery({ queryKey: ["planning", "schedule", "run", id], queryFn: () => api.get<ScheduleRun>(`/planning/schedule/runs/${id}`), enabled: !!id });

export const REASON_LABEL: Record<UnscheduledReason, string> = {
  NO_MACHINE: "No machine",
  NO_RATE: "No machine speed",
  UNIT_MISMATCH: "Unit can't be converted",
  BEYOND_HORIZON: "Beyond the horizon",
  PREVIOUS_STEP: "Earlier step not planned",
};
