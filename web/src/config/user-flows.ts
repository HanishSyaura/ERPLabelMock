import {
  CalendarClock,
  ClipboardCheck,
  Cog,
  Database,
  Factory,
  Flag,
  Gauge,
  PackageCheck,
  Printer,
  Repeat,
  Settings2,
  ShieldCheck,
  Sparkles,
  Truck,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";

/**
 * User journeys of the whole system. Each flow is one connected form at
 * /flows/:id (web/src/modules/flows): the steps below are its steps, in
 * order, each built from the real forms and pages – nothing is saved except
 * through the normal API. This file holds the words (titles, what to key in,
 * what happens) used by the stepper, the top bar search and the Dashboard.
 */
export interface FlowStep {
  id: string;
  title: string;
  /** Needed to do the step (a hint – the server decides). */
  permission?: string;
  /** What the user keys in on this step. */
  keyIn: string[];
  /** What the system does after the step. */
  result: string;
}

export type FlowGroup = "Setup" | "Planning" | "Production" | "Machine" | "Quality" | "Finish";
export const FLOW_GROUPS: FlowGroup[] = ["Setup", "Planning", "Production", "Machine", "Quality", "Finish"];

export interface SystemFlow {
  id: string;
  group: FlowGroup;
  label: string;
  summary: string;
  who: string;
  icon: LucideIcon;
  /** Extra search words (Malay and common terms). */
  keywords: string[];
  /** Flows that normally follow, main one first (shown when this flow ends). */
  next: string[];
  steps: FlowStep[];
}

export const SYSTEM_FLOWS: SystemFlow[] = [
  // ----- Setup ---------------------------------------------------------------
  {
    id: "system-setup",
    next: ["master-data"],
    group: "Setup",
    label: "System setup",
    summary: "Roles, users and the printed-document letterhead before anyone starts work.",
    who: "Administrator",
    icon: Settings2,
    keywords: ["user", "role", "permission", "akaun", "pengguna", "letterhead", "template", "admin"],
    steps: [
      { id: "roles", title: "Roles & permissions", permission: "system.roles.view", keyIn: ["Role name", "Permissions ticked per module"], result: "Roles decide what each user can see and do." },
      { id: "users", title: "Users", permission: "system.users.view", keyIn: ["Username / employee no.", "Full name", "Role(s)", "Temporary password (changed at first sign-in)"], result: "The user can sign in on desktop or the handheld." },
      { id: "documents", title: "Letterhead & document templates", permission: "system.documents.manage", keyIn: ["Company name, address, logo", "Per document: page, sections, columns, notes, signatures, footer"], result: "PJO, Job Order, MRS, Master Card and QC reports print with this layout." },
    ],
  },
  {
    id: "master-data",
    next: ["new-product"],
    group: "Setup",
    label: "Master data setup",
    summary: "Parts, processes, machines with speeds, shifts and breaks, routines, dies and QC codes – in setup order.",
    who: "Planner / engineering / QC lead",
    icon: Database,
    keywords: ["master", "part", "machine", "process", "shift", "break", "rehat", "routine", "die", "defect", "speed", "kelajuan"],
    steps: [
      { id: "part-categories", title: "Part categories", permission: "bom.view", keyIn: ["Category code & name", "Kind (decides the spec fields)"], result: "Parts can be classified." },
      { id: "part-groups", title: "Part groups", permission: "bom.view", keyIn: ["Group code & name under a category"], result: "Finer grouping, e.g. PP white gloss under Label stock." },
      { id: "parts", title: "Parts", permission: "bom.view", keyIn: ["Part type, code, description, unit", "Category / group and its specification", "Shipping & IQC requirement"], result: "Component Codes and MRS lines pick from these parts." },
      { id: "processes", title: "Processes", permission: "planning.master.view", keyIn: ["Process code & name (Printing, Lamination, Die cutting…)"], result: "Steps a route is made of." },
      { id: "machine-categories", title: "Machine categories", permission: "planning.master.view", keyIn: ["Category code & name", "Processes the category can do"], result: "Machines know which work they cover." },
      { id: "machines", title: "Machines & speeds", permission: "planning.master.view", keyIn: ["Machine code, name, category", "Speeds button: per process speed, unit, per minute / hour, setup minutes, efficiency %"], result: "Auto scheduling can calculate run times on the machine." },
      { id: "shifts", title: "Shifts, breaks & calendar", permission: "planning.master.view", keyIn: ["Shift code, start, end, working days", "Breaks: name, from, to, machine runs", "Holidays / shutdowns / overtime days"], result: "Working time the schedule plans in; breaks are not downtime." },
      { id: "routines", title: "Routines", permission: "shopfloor.routine.view", keyIn: ["Routine code & name", "Process steps in order"], result: "The Master Card picks its route from here." },
      { id: "dies", title: "Die cuts", permission: "planning.master.view", keyIn: ["Size, shape, across × around, repeat, condition, location"], result: "The Master Card's die and the PCS → metre conversion." },
      { id: "reasons", title: "Reason codes", permission: "planning.mrs.view", keyIn: ["Codes for additional issue, reject and scrap"], result: "Material movements need a reason." },
      { id: "defects", title: "Defect codes", permission: "qc.defect.view", keyIn: ["Code, category, severity"], result: "Shared by Shopfloor and QC." },
      { id: "inspection-templates", title: "Inspection templates", permission: "qc.iqc.view", keyIn: ["IQC / OQC checks: pass-fail or measurement with limits"], result: "Inspections copy these checks at Check In." },
    ],
  },
  {
    id: "new-product",
    next: ["planner", "receive-material"],
    group: "Setup",
    label: "New product (artwork to Master Card)",
    summary: "Parent Code with artwork and Component Codes, the finished-good part, and a released Master Card.",
    who: "Engineering / planner",
    icon: Sparkles,
    keywords: ["product", "artwork", "parent code", "component code", "father code", "son code", "bom", "master card", "kad"],
    steps: [
      { id: "artwork", title: "Artwork", permission: "bom.product.manage", keyIn: ["Artwork file (PDF / image)", "Label description"], result: "A Parent Code (artwork revision 01)." },
      { id: "sons", title: "Component Codes", keyIn: ["Part from Part Master", "Quantity basis per component"], result: "BOM revision 01." },
      { id: "part", title: "Finished-good part", keyIn: ["Part code, description, NMI No., unit", "Customer and customer part no."], result: "The part owns the Master Card." },
      { id: "card", title: "Master Card", keyIn: ["Header, AFRF-CS, label & delivery", "Die cut code, material spec, routine", "Machine category per process"], result: "A draft Master Card; QPA is calculated by the server." },
      { id: "release", title: "Release", keyIn: ["Confirm release"], result: "Production Job Orders can be created from it." },
    ],
  },

  // ----- Planning ------------------------------------------------------------
  {
    id: "receive-material",
    next: ["issue-material"],
    group: "Planning",
    label: "Receive material (IQC)",
    summary: "Delivered lot to an inspected, released lot in its location.",
    who: "Store / QC inspector",
    icon: ClipboardCheck,
    keywords: ["iqc", "incoming", "lot", "roll", "terima", "barang", "supplier", "grn"],
    steps: [
      { id: "lot", title: "Lot", permission: "qc.iqc.inspect", keyIn: ["Part", "Supplier, delivery order / GRN", "Lot / roll no., quantity"], result: "The lot is on QC hold." },
      { id: "inspect", title: "Inspect", keyIn: ["Template checks", "Sample size", "Defects with quantity"], result: "PASS or FAIL by the rules." },
      { id: "decide", title: "Decide & store", keyIn: ["Failed lot: use as is, reject or return to supplier (with reason)", "Warehouse, location, shelf"], result: "A passed lot can be issued to production." },
    ],
  },
  {
    id: "planner",
    next: ["issue-material", "production"],
    group: "Planning",
    label: "Planner flow (order to schedule)",
    summary: "Create and release the order with its Job Orders and MRS, then schedule the machines.",
    who: "Production planner",
    icon: PackageCheck,
    keywords: ["planner", "pjo", "order", "job order", "plan", "release", "schedule", "jadual", "perancang"],
    steps: [
      { id: "order", title: "Production Job Order", permission: "planning.pjo.create", keyIn: ["Product, customer PO, order quantity, required date, priority", "Job Orders: quantity and planned date", "Raise MRS, release order and Job Orders (ticks)"], result: "Released order; Job Orders have barcodes; MRS raised." },
      { id: "schedule", title: "Auto schedule", permission: "planning.schedule.manage", keyIn: ["Plan ahead (days)", "Frozen window (hours)"], result: "A draft plan for every open step." },
      { id: "review", title: "Review & apply", permission: "planning.schedule.manage", keyIn: ["Check late and not-planned steps", "Apply (or discard)"], result: "Handhelds follow the applied plan." },
      { id: "daily", title: "Daily jobs", permission: "planning.daily.view", keyIn: ["Day to follow"], result: "Planned, in progress and completed Job Orders for the day." },
    ],
  },
  {
    id: "cut-queue",
    next: ["production"],
    group: "Planning",
    label: "Cut queue (urgent job)",
    summary: "Put one Job Order at the front of the machine queue and see who is pushed back.",
    who: "Planner / production supervisor",
    icon: Zap,
    keywords: ["urgent", "cut queue", "potong", "barisan", "priority", "rush", "segera", "insert"],
    steps: [
      { id: "choose", title: "Job Order & reason", permission: "planning.schedule.urgent", keyIn: ["Job Order", "Job running now: wait, pause and continue, or move to another machine", "Reason (why it is urgent)", "Plan ahead / frozen window"], result: "A draft with this Job Order first; you compare the finish times before choosing." },
      { id: "review", title: "Impact & apply", permission: "planning.schedule.urgent", keyIn: ["Check which Job Orders move or become late", "Apply (or discard)"], result: "The Job Order becomes URGENT; the handheld tells the operator what to stop, start and continue." },
      { id: "done", title: "Done", keyIn: [], result: "The applied plan is on Planning › Machine Schedule." },
    ],
  },
  {
    id: "reschedule",
    next: ["production"],
    group: "Planning",
    label: "Reschedule",
    summary: "Re-plan after a breakdown, a new order, a shift change or late output.",
    who: "Production planner",
    icon: Repeat,
    keywords: ["reschedule", "replan", "jadual semula", "late", "lewat", "frozen"],
    steps: [
      { id: "check", title: "What changed", permission: "planning.schedule.view", keyIn: ["Look at late Job Orders and steps not planned (with the reason)"], result: "You know why a new plan is needed (fix missing speeds or shifts first)." },
      { id: "calculate", title: "Calculate", permission: "planning.schedule.manage", keyIn: ["Plan ahead (days)", "Frozen window (hours) to keep the next hours as they are"], result: "A new draft plan." },
      { id: "review", title: "Review & apply", permission: "planning.schedule.manage", keyIn: ["Apply (or discard)"], result: "The new plan replaces the previous one." },
      { id: "done", title: "Done", keyIn: [], result: "Handhelds follow the new order." },
    ],
  },
  {
    id: "issue-material",
    next: ["production"],
    group: "Planning",
    label: "Issue material (MRS)",
    summary: "Hand the requested material to production by lot / roll.",
    who: "Store keeper",
    icon: Truck,
    keywords: ["mrs", "issue", "material", "keluarkan", "bahan", "store", "stor"],
    steps: [
      { id: "mrs", title: "MRS", permission: "planning.mrs.issue", keyIn: ["MRS (or scan its barcode)"], result: "Open lines with their requested quantity." },
      { id: "qty", title: "Quantity & lot", keyIn: ["Issued quantity per line (≤ requested)", "Lot / roll no. (passed IQC when required)"], result: "Material is out to production." },
      { id: "done", title: "Done", keyIn: [], result: "The MRS is partially / fully issued." },
    ],
  },

  // ----- Production ----------------------------------------------------------
  {
    id: "production",
    next: ["oqc", "material-movement"],
    group: "Production",
    label: "Production flow (Check In to Check Out)",
    summary: "Run a Job Order step on a machine: Check In, output, Check Out.",
    who: "Machine operator",
    icon: Factory,
    keywords: ["production", "operator", "check in", "check out", "handheld", "scan", "mesin", "pengeluaran"],
    steps: [
      { id: "machine", title: "Machine", permission: "shopfloor.handheld", keyIn: ["Choose the machine"], result: "Its planned queue and current session." },
      { id: "check-in", title: "Check In", permission: "shopfloor.handheld", keyIn: ["Job Order (planned ones first)"], result: "A session starts; the step is in progress." },
      { id: "output", title: "Output", permission: "shopfloor.handheld", keyIn: ["Good quantity (add)", "Waste: type, quantity and defect"], result: "Output rows are added." },
      { id: "check-out", title: "Check Out", permission: "shopfloor.handheld", keyIn: ["Completed, Partial / Pause, Shift End, Machine Change or Machine Breakdown", "Total good this session, waste not recorded yet", "Reason when completing short"], result: "The session ends; the next step can start." },
    ],
  },
  {
    id: "output",
    next: ["production", "oqc"],
    group: "Production",
    label: "Output flow",
    summary: "Record good / reject on a running machine and see output per machine and Job Order.",
    who: "Operator / supervisor / planner",
    icon: Gauge,
    keywords: ["output", "good", "reject", "hasil", "utilisation", "wip", "progress"],
    steps: [
      { id: "machine", title: "Running machine", permission: "shopfloor.handheld", keyIn: ["Choose a machine with a running Job Order"], result: "Its session and quantities." },
      { id: "output", title: "Record output", permission: "shopfloor.handheld", keyIn: ["Good quantity", "Waste: type, quantity and defect"], result: "Append-only output rows." },
      { id: "summary", title: "Output summary", permission: "shopfloor.output.view", keyIn: ["Date range"], result: "Machine-wise and Job Order-wise totals." },
    ],
  },
  {
    id: "authorise",
    next: ["reschedule", "production"],
    group: "Production",
    label: "Authorise a step (partial, split, extra)",
    summary: "Let a step start early, run on more than one machine, or make extra quantity.",
    who: "Production supervisor",
    icon: ShieldCheck,
    keywords: ["authorise", "authorize", "partial transfer", "split", "extra", "overrun", "kebenaran", "lulus", "dua mesin", "pecah", "lebih", "block"],
    steps: [
      { id: "job-order", title: "Job Order & step", permission: "shopfloor.process.authorize", keyIn: ["Job Order", "The step the operator can't start or finish"], result: "Where each step stands and what can be allowed." },
      { id: "allow", title: "Allow", permission: "shopfloor.process.authorize", keyIn: ["Partial transfer, split production or extra quantity", "Reason"], result: "Saved on the step, in the audit trail." },
      { id: "work", title: "Operators continue", keyIn: [], result: "They scan the Job Order again and Check In; Auto schedule follows the authorisation." },
    ],
  },
  {
    id: "machine-change",
    next: ["production", "reschedule"],
    group: "Production",
    label: "Machine change",
    summary: "Move the remaining work of a step to another machine of the same process.",
    who: "Anyone on the floor asks, a supervisor approves",
    icon: Cog,
    keywords: ["machine change", "tukar mesin", "transfer", "alternative"],
    steps: [
      { id: "job-order", title: "Job Order & step", permission: "planning.jo.view", keyIn: ["Job Order", "Process step to move"], result: "Machines that can take the step." },
      { id: "request", title: "New machine", permission: "shopfloor.machine.change", keyIn: ["New machine", "Reason"], result: "Approved at once when you may approve, otherwise pending." },
      { id: "decision", title: "Approval", permission: "shopfloor.machine.change.approve", keyIn: ["Approve or reject", "Note"], result: "Operators Check In on the new machine; history stays on the old one." },
    ],
  },
  {
    id: "material-movement",
    next: ["production"],
    group: "Production",
    label: "Material return, reject and scrap",
    summary: "Additional issue, return to store, reject bad material or scrap.",
    who: "Operator / store keeper",
    icon: Truck,
    keywords: ["return", "reject", "scrap", "additional", "pulang", "buang", "material movement"],
    steps: [
      { id: "type", title: "Movement type", permission: "planning.mrs.view", keyIn: ["Additional issue, return, reject or scrap"], result: "The right form and limits." },
      { id: "record", title: "Record", keyIn: ["MRS and material line", "Lot / roll, quantity (≤ out on the line)", "Reason code, remarks"], result: "An append-only material transaction." },
    ],
  },

  // ----- Machine -------------------------------------------------------------
  {
    id: "breakdown",
    next: ["production"],
    group: "Machine",
    label: "Machine breakdown",
    summary: "Report the stop, repair it, release the machine and replan.",
    who: "Operator → maintenance → supervisor",
    icon: Wrench,
    keywords: ["breakdown", "rosak", "kerosakan", "repair", "baiki", "downtime", "stop"],
    steps: [
      { id: "machine", title: "Machine", keyIn: ["Choose the machine"], result: "Its status and any open breakdown." },
      { id: "report", title: "Report", permission: "shopfloor.breakdown.report", keyIn: ["Reason: mechanical, electrical, sensor / control, material jam, setup issue, other", "What happened", "Latest good / reject when a job is running"], result: "Machine BREAKDOWN; the running session ends." },
      { id: "maintenance", title: "Start maintenance", permission: "shopfloor.breakdown.release", keyIn: ["Maintenance note"], result: "Machine MAINTENANCE." },
      { id: "release", title: "Release", permission: "shopfloor.breakdown.release", keyIn: ["Repair / inspection done", "Safety confirmed"], result: "Machine AVAILABLE; downtime recorded." },
      { id: "reschedule", title: "Reschedule", permission: "planning.schedule.manage", keyIn: ["Plan ahead / frozen window", "Apply the new plan"], result: "Waiting steps move to other machines or later times." },
    ],
  },
  {
    id: "maintenance",
    next: ["production"],
    group: "Machine",
    label: "Planned machine maintenance",
    summary: "Take a machine out for planned maintenance, put it back and replan.",
    who: "Maintenance / supervisor",
    icon: ShieldCheck,
    keywords: ["maintenance", "penyelenggaraan", "servis", "service", "pm", "offline"],
    steps: [
      { id: "machine", title: "Machine", keyIn: ["Choose an available machine (not running)"], result: "Its status." },
      { id: "maintenance", title: "Set to maintenance", permission: "shopfloor.breakdown.release", keyIn: ["Status: Maintenance (or Offline)", "Reason"], result: "No Check In; auto scheduling skips it." },
      { id: "available", title: "Back to available", permission: "shopfloor.breakdown.release", keyIn: ["Status: Available", "Note", "Safety confirmed"], result: "The machine can run again." },
      { id: "reschedule", title: "Reschedule", permission: "planning.schedule.manage", keyIn: ["Plan ahead / frozen window", "Apply the new plan"], result: "The machine is used again in the plan." },
    ],
  },

  // ----- Quality -------------------------------------------------------------
  {
    id: "oqc",
    next: ["finish"],
    group: "Quality",
    label: "QC flow (OQC to label)",
    summary: "Inspect finished output, decide, then generate and print the carton labels.",
    who: "QC inspector / QC lead",
    icon: ClipboardCheck,
    keywords: ["qc", "oqc", "quality", "kualiti", "inspect", "periksa", "rework", "defect", "label"],
    steps: [
      { id: "check-in", title: "Check In", permission: "qc.oqc.inspect", keyIn: ["Job Order", "Quantity (≤ good output of the last step)", "Template, sample size, remarks"], result: "The lot is on QC hold." },
      { id: "results", title: "Results", permission: "qc.oqc.inspect", keyIn: ["Each check: pass / fail or measurement", "Reject quantity, defects, remarks"], result: "PASS or FAIL by the rules." },
      { id: "disposition", title: "Disposition", permission: "qc.oqc.disposition", keyIn: ["Failed lot: use as is, reject or rework", "Reason"], result: "Skipped when the lot passed; rework gets one reinspection." },
      { id: "labels", title: "Generate labels", permission: "qc.label.generate", keyIn: ["Label template", "Total quantity, quantity per carton"], result: "Carton labels with frozen values." },
      { id: "print", title: "Print", permission: "qc.label.generate", keyIn: ["Print"], result: "Labels printed; reprints need a reason." },
    ],
  },
  {
    id: "shipping-label",
    next: ["finish"],
    group: "Quality",
    label: "Shipping label",
    summary: "Carton labels for a passed OQC lot: generate and print.",
    who: "QC / packing",
    icon: Printer,
    keywords: ["label", "carton", "shipping", "print", "cetak", "reprint"],
    steps: [
      { id: "lot", title: "OQC lot", permission: "qc.label.generate", keyIn: ["Lot ready for labels"], result: "Quantity still to label." },
      { id: "generate", title: "Generate", permission: "qc.label.generate", keyIn: ["Label template", "Total quantity, quantity per carton"], result: "Labels with frozen values." },
      { id: "print", title: "Print", permission: "qc.label.generate", keyIn: ["Print"], result: "Printed; reprint and void are audited." },
    ],
  },

  // ----- Finish --------------------------------------------------------------
  {
    id: "finish",
    next: ["planner"],
    group: "Finish",
    label: "Finish an order",
    summary: "Check Job Orders, OQC and labels, then close the order.",
    who: "Production planner",
    icon: Flag,
    keywords: ["finish", "close", "complete", "siap", "tutup", "order"],
    steps: [
      { id: "order", title: "Order", permission: "planning.pjo.view", keyIn: ["Order in progress"], result: "Its blockers and warnings." },
      { id: "finish", title: "Job Orders, OQC, labels, close", keyIn: ["Complete each Job Order (reason when short)", "Override reason for warnings, if any"], result: "Order closed; open MRS closed; audited." },
    ],
  },
  {
    id: "cancel",
    next: ["reschedule"],
    group: "Finish",
    label: "Hold or cancel a Job Order",
    summary: "Stop a Job Order for now, release the hold, or cancel it.",
    who: "Production planner",
    icon: CalendarClock,
    keywords: ["hold", "cancel", "batal", "tahan", "stop"],
    steps: [
      { id: "job-order", title: "Job Order", permission: "planning.jo.view", keyIn: ["Open Job Order"], result: "What can be done to it now." },
      { id: "action", title: "Hold / release / cancel", keyIn: ["Action", "Reason"], result: "No Check In while on hold; cancel also cancels MRS that never moved material." },
    ],
  },
];

/** Flows matching a search text (label, summary, who, keywords, step titles). */
export function searchFlows(text: string) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return SYSTEM_FLOWS.filter((f) => {
    const hay = [f.label, f.summary, f.who, f.group, ...f.keywords, ...f.steps.map((s) => s.title)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
