import {
  ArrowLeftRight,
  BadgeCheck,
  CalendarCog,
  CalendarClock,
  Disc3,
  FileCheck2,
  FlaskConical,
  Palette,
  PauseCircle,
  PencilLine,
  ScanSearch,
  ShieldAlert,
  TriangleAlert,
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
import { SHOW_CUSTOMER_APPROVAL, SHOW_SAMPLE } from "./features";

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

export type FlowGroup = "Setup" | "Sample" | "Planning" | "Production" | "Machine" | "Quality" | "Finish";
const ALL_GROUPS: FlowGroup[] = ["Setup", "Sample", "Planning", "Production", "Machine", "Quality", "Finish"];
export const FLOW_GROUPS = ALL_GROUPS.filter((g) => SHOW_SAMPLE || g !== "Sample");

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

const ALL_FLOWS: SystemFlow[] = [
  // ----- Setup ---------------------------------------------------------------
  {
    id: "system-setup",
    next: ["master-data"],
    group: "Setup",
    label: "System setup",
    summary: "Roles, users, the printed-document letterhead and label templates before anyone starts work.",
    who: "Administrator",
    icon: Settings2,
    keywords: ["user", "role", "permission", "akaun", "pengguna", "letterhead", "template", "admin", "label"],
    steps: [
      { id: "roles", title: "Roles & permissions", permission: "system.roles.view", keyIn: ["Role name", "Permissions ticked per module"], result: "Roles decide what each user can see and do." },
      { id: "users", title: "Users", permission: "system.users.view", keyIn: ["Username / employee no.", "Full name", "Role(s)", "Temporary password (changed at first sign-in)"], result: "The user can sign in on desktop or the handheld." },
      { id: "documents", title: "Letterhead & document templates", permission: "system.documents.manage", keyIn: ["Company name, address, logo", "Per document: page, sections, columns, notes, signatures, footer"], result: "PJO, Job Order, MRS, Master Card and QC reports print with this layout." },
      { id: "labels", title: "Label templates", permission: "system.documents.manage", keyIn: ["Per type (shipping, machine, Job Order): size, fields and order, barcode, logo, title, bottom line", "One default per type"], result: "Carton, machine and Job Order labels print with this layout." },
    ],
  },
  {
    id: "master-data",
    next: ["new-product"],
    group: "Setup",
    label: "Master data setup",
    summary: "Units, customers, suppliers and places, parts, processes, machines, shifts, routines, dies, colours and QC codes – in setup order.",
    who: "Planner / engineering / QC lead",
    icon: Database,
    keywords: ["master", "part", "machine", "process", "shift", "break", "rehat", "routine", "die", "defect", "speed", "kelajuan", "customer", "pelanggan", "supplier", "uom", "unit", "warehouse", "colour", "warna"],
    steps: [
      { id: "uom", title: "Units of measure", permission: "bom.view", keyIn: ["Unit code and name (PCS, M, M2, ROLL, KG …)"], result: "Every quantity field picks its unit from this list." },
      { id: "customers", title: "Customers", permission: "bom.view", keyIn: ["Customer code and name", "Quality requirements: over / under delivery %, AQL, CoA, labels per roll, core, winding, splices"], result: "Master Cards, orders and samples suggest these customers; requirements show on the Job Order and traveller." },
      { id: "suppliers", title: "Suppliers", permission: "bom.view", keyIn: ["Supplier code and name"], result: "IQC lots and parts suggest them." },
      { id: "end-users", title: "End users", permission: "bom.view", keyIn: ["End user name (who uses the customer's product)"], result: "Master Cards suggest them." },
      { id: "warehouses", title: "Warehouses & locations", permission: "bom.view", keyIn: ["Warehouse and its locations (racks, shelves)"], result: "Die, print tool, ink and roll locations are picked from here. Stock itself stays in the WMS." },
      { id: "part-categories", title: "Product categories", permission: "bom.view", keyIn: ["Category code & name", "Kind (decides the spec fields)"], result: "Parts can be classified." },
      { id: "part-groups", title: "Product groups", permission: "bom.view", keyIn: ["Group code & name under a category"], result: "Finer grouping, e.g. PP white gloss under Label stock." },
      { id: "parts", title: "Products", permission: "bom.view", keyIn: ["Type, Material Code, description, unit", "Category / group and its specification", "Shipping & IQC requirement"], result: "Labels and MRS lines pick from these materials." },
      { id: "processes", title: "Processes", permission: "planning.master.view", keyIn: ["Process code & name (Printing, Lamination, Die cutting…)", "First article required, uses a die", "Reject warn / approval %, warn % when quantity is not accounted for", "Set-up sheet and process parameters templates"], result: "Steps a route is made of, with the checks each one needs." },
      { id: "machine-categories", title: "Machine categories", permission: "planning.master.view", keyIn: ["Category code & name", "Processes the category can do"], result: "Machines know which work they cover." },
      { id: "machines", title: "Machines & speeds", permission: "planning.master.view", keyIn: ["Machine code, name, category", "Speeds button: per process speed, unit, per minute / hour, setup minutes, efficiency %", "Capacity: largest web width, colour stations, repeat range (blank = not checked)"], result: "Auto scheduling can calculate run times; Check In warns when a job does not fit the machine." },
      { id: "shifts", title: "Shifts, breaks & calendar", permission: "planning.master.view", keyIn: ["Shift code, start, end, working days", "Breaks: name, from, to, machine runs", "Holidays / shutdowns / overtime days"], result: "Working time the schedule plans in; breaks are not downtime." },
      { id: "routines", title: "Routines", permission: "shopfloor.routine.view", keyIn: ["Routine code & name", "Process steps in order"], result: "The Master Card picks its route from here." },
      { id: "dies", title: "Die cuts", permission: "planning.master.view", keyIn: ["Size, shape, across × around, repeat, condition, location"], result: "The Master Card's die and the PCS → metre conversion." },
      { id: "reasons", title: "Reason codes", permission: "planning.mrs.view", keyIn: ["Codes per category: additional issue, reject, scrap, stop (downtime), breakdown, machine change, hold"], result: "Material movements, stops, breakdowns, machine changes and holds pick their reason here." },
      { id: "defects", title: "Defect codes", permission: "qc.defect.view", keyIn: ["Code, category, severity"], result: "Shared by Shopfloor and QC." },
      { id: "colours", title: "Colour standards", permission: "qc.colour.view", keyIn: ["Colour code and name", "L*a*b* target, measurement conditions, substrate, ΔE tolerance (a change = new revision with a reason)"], result: "Master Cards, in-process checks and ink batches are judged against the frozen revision." },
      { id: "inspection-templates", title: "Inspection templates", permission: "qc.iqc.view", keyIn: ["Type: IQC, OQC, in-process, set-up sheet or process parameters", "Checks: pass-fail or measurement with limits (or from the Master Card)"], result: "Inspections copy these checks; set-up sheets and parameters are recorded on the running job." },
    ],
  },
  {
    id: "new-product",
    next: ["planner", "customer-approval", "sample"],
    group: "Setup",
    label: "New Master Card (from Part Code to release)",
    summary: "The Part Code first, then its materials, part details and Master Card in one form.",
    who: "Engineering / planner",
    icon: Sparkles,
    keywords: ["product", "artwork", "part code", "component code", "father code", "son code", "bom", "master card", "kad"],
    steps: [
      { id: "artwork", title: "Part Code", permission: "bom.product.manage", keyIn: ["Choose a Part Code without a Master Card", "None yet: New Part Code (artwork, customer, description, materials, colors, measurement)"], result: "The Part Code the Master Card belongs to." },
      { id: "sons", title: "Materials", keyIn: ["Material Code from Product Master", "Quantity basis per material"], result: "BOM revision 01." },
      { id: "part", title: "Part details", keyIn: ["Description, unit", "Customer and customer part no."], result: "The label's part code, added to Product Master for you." },
      { id: "card", title: "Master Card", keyIn: ["Header (measurement, customer, end user) and AFRF-CS", "Material spec: Manual QPA and die cut spec", "Process detail: routine, machines, setup time, output, speed"], result: "A draft Master Card; QPA is calculated by the server." },
      { id: "release", title: "Release", keyIn: ["Confirm release (and the reason for a new revision)"], result: "Production Job Orders can be created from it." },
    ],
  },

  {
    id: "customer-approval",
    next: ["planner"],
    group: "Setup",
    label: "Customer approval of artwork and colours",
    summary: "Send the proof or colour to the customer, record the answer per revision, then release the Master Card.",
    who: "Sales / customer service / engineering",
    icon: BadgeCheck,
    keywords: ["approval", "kelulusan", "proof", "customer", "pelanggan", "artwork", "colour", "warna"],
    steps: [
      { id: "send", title: "Send and answer", permission: "bom.view", keyIn: ["Artwork or colour revision", "Sent date, to whom", "Customer answer: approved or rejected, with remarks"], result: "Each artwork and colour revision has its approval state." },
      { id: "release", title: "Release the Master Card", permission: "bom.view", keyIn: ["Master Card draft → Review & release"], result: "Released; blocked only when the label needs approval and the revision isn't approved." },
    ],
  },

  // ----- Sample --------------------------------------------------------------
  {
    id: "sample",
    next: ["customer-approval", "planner"],
    group: "Sample",
    label: "Sample request (request to golden sample)",
    summary: "A customer or internal sample: accept, prepare the label, make it through the normal floor and QC, check, send and record the customer's answer.",
    who: "Sales / CS → planner → production → QC",
    icon: FlaskConical,
    keywords: ["sample", "sampel", "contoh", "golden", "trial", "proof", "customer", "variant"],
    steps: [
      { id: "request", title: "Request", permission: "sample.manage", keyIn: ["Customer (or internal), sample type", "What the sample is, quantity, required date", "Customer artwork or sample files"], result: "The request waits to be accepted." },
      { id: "accept", title: "Accept", permission: "sample.accept", keyIn: ["Accept or decline, with a reason"], result: "An accepted request can get its label and rounds." },
      { id: "label", title: "Label & Master Card", permission: "bom.product.manage", keyIn: ["New label: set up Part Code, part and first draft", "Complete the draft Master Card"], result: "A complete draft (or a released card) to make the sample from." },
      { id: "round", title: "Make the sample", permission: "sample.manage", keyIn: ["Round: freeze the draft or use a released revision", "Planned colour variants (usually 3)"], result: "A sample PJO, Job Order and MRS; it runs through the normal shop floor and QC." },
      { id: "check", title: "Inside check", permission: "sample.approve", keyIn: ["Internal pass (a reason when fewer were made than planned)", "Evidence files"], result: "Refused while the sample Job Order still runs on a machine." },
      { id: "customer", title: "Send & customer answer", permission: "sample.manage", keyIn: ["Sent date", "Answer by the customer (name) or sales on their behalf", "Approved, or not OK with feedback", "Chosen colour variant"], result: "Approved = golden sample: the request closes and customer approvals are written. Not OK = a new round." },
    ],
  },

  // ----- Planning ------------------------------------------------------------
  {
    id: "receive-material",
    next: ["issue-material"],
    group: "Planning",
    label: "Receive material (IQC)",
    summary: "Delivered lot to an inspected, released lot. Where it is stored stays in the WMS.",
    who: "Store / QC inspector",
    icon: ClipboardCheck,
    keywords: ["iqc", "incoming", "lot", "roll", "terima", "barang", "supplier", "grn"],
    steps: [
      { id: "lot", title: "Lot", permission: "qc.iqc.inspect", keyIn: ["Part", "Supplier, delivery order / GRN, purchase order no. (keyed in from Purchase)", "Lot / roll no., quantity"], result: "The lot is on QC hold." },
      { id: "inspect", title: "Inspect", keyIn: ["Template checks", "Sample size (accept number is frozen)", "Defects with quantity, photos"], result: "PASS or FAIL by the rules." },
      { id: "decide", title: "Decide", keyIn: ["Failed lot: use as is, reject or return to supplier (with reason)"], result: "A passed lot can be issued to production; a held or rejected lot can't. A lot found bad after issue is a notification." },
    ],
  },
  {
    id: "planner",
    next: ["issue-material", "production"],
    group: "Planning",
    label: "Planner flow (order to schedule)",
    summary: "Create and release the order with its MRS, then schedule the machines.",
    who: "Production planner",
    icon: PackageCheck,
    keywords: ["planner", "pjo", "order", "job order", "plan", "release", "schedule", "jadual", "perancang"],
    steps: [
      { id: "order", title: "Production Job Order", permission: "planning.pjo.create", keyIn: ["Product, sales order no. and customer PO no. (keyed in from Sales), order quantity, required date, priority", "Release order (tick)"], result: "Released order with its barcode; its MRS is made and sent to the WMS. An order from Sales is already there as a draft: release it from its page." },
      { id: "schedule", title: "Auto schedule", permission: "planning.schedule.manage", keyIn: ["Plan ahead (days)", "Frozen window (hours)"], result: "A draft plan for every open step." },
      { id: "review", title: "Review & apply", permission: "planning.schedule.manage", keyIn: ["Check late and not-planned steps", "Apply (or discard)"], result: "Handhelds follow the applied plan." },
      { id: "follow", title: "Follow the orders", permission: "planning.pjo.view", keyIn: ["Tab: planned, in progress, to finish or completed"], result: "What runs now, on which machine, and the output of today." },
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
      { id: "choose", title: "Job Order & reason", permission: "planning.schedule.urgent", keyIn: ["Job Order", "Reason (why it is urgent)", "Plan ahead / frozen window"], result: "A draft with this Job Order right after the one running now." },
      { id: "review", title: "Impact & apply", permission: "planning.schedule.urgent", keyIn: ["Check which Job Orders move or become late", "Apply (or discard)"], result: "The Job Order becomes URGENT; it starts when the running job is finished." },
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
      { id: "mrs", title: "MRS", permission: "planning.mrs.issue", keyIn: ["MRS (or scan its barcode, or the EPC of a unit)"], result: "Open lines with their requested quantity." },
      { id: "qty", title: "Quantity & lot", keyIn: ["Issued quantity per line (≤ requested)", "Lot / roll no. (passed IQC when required; a held lot never, an unknown lot warns)", "WMS document no. (keyed in)"], result: "Material is out to production." },
      { id: "done", title: "Done", keyIn: [], result: "The MRS is partially / fully issued." },
    ],
  },

  // ----- Production ----------------------------------------------------------
  {
    id: "production",
    next: ["oqc", "first-article", "stops", "material-movement"],
    group: "Production",
    label: "Production flow (Check In to Check Out)",
    summary: "Run a Job Order step on a machine: Check In, output, Check Out.",
    who: "Machine operator",
    icon: Factory,
    keywords: ["production", "operator", "check in", "check out", "handheld", "scan", "mesin", "pengeluaran"],
    steps: [
      { id: "machine", title: "Machine", permission: "shopfloor.handheld", keyIn: ["Choose the machine"], result: "Its planned queue and current session." },
      { id: "check-in", title: "Check In", permission: "shopfloor.handheld", keyIn: ["Job Order (planned ones first)", "Lot of every material not issued yet (first Check In only)"], result: "A session starts; the step is in progress. Every material on the MRS must have a lot issued before the first Check In; a quantity still short, machine capacity and overdue maintenance are warnings." },
      { id: "output", title: "Output", permission: "shopfloor.handheld", keyIn: ["First article first where the process needs it", "Set-up sheet and process parameters when the process has them", "Good quantity (add)", "Waste: type, quantity and defect", "A stop (machine stands still) or finished rolls on the handheld"], result: "Output rows are added; good output counts only after a passed first article." },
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
      { id: "output", title: "Record output", permission: "shopfloor.handheld", keyIn: ["Good quantity", "Waste: type, quantity and defect"], result: "Append-only output rows; a wrong entry is corrected with a reason (Correct an output entry)." },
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
      { id: "record", title: "Record", keyIn: ["MRS and material line", "Lot / roll, quantity (≤ out on the line)", "Reason code, remarks", "WMS document no. (keyed in)"], result: "An append-only material transaction; the Job Order's yield & reconciliation uses it." },
    ],
  },

  {
    id: "first-article",
    next: ["production", "ncr"],
    group: "Production",
    label: "First article & in-process check",
    summary: "Check the first good labels of a running job (and later checks): template checks, measurements and colour readings.",
    who: "QC inspector / operator",
    icon: ScanSearch,
    keywords: ["first article", "fai", "ipqc", "in-process", "colour", "warna", "delta e", "periksa", "semak"],
    steps: [
      { id: "job", title: "Running job", permission: "qc.ipqc.view", keyIn: ["A running job (waiting for a first article first)"], result: "The job, its machine and its colour standards." },
      { id: "inspect", title: "Inspect", permission: "qc.ipqc.inspect", keyIn: ["First article or in-process", "Template checks (targets from the job's Master Card)", "Colour readings L*a*b*", "Remarks"], result: "PASS or FAIL; colours are judged on the revision frozen on the job." },
      { id: "result", title: "Result", keyIn: [], result: "Passed first article: good output counts from now. Failed: fix and check again, or raise an NCR." },
    ],
  },
  {
    id: "stops",
    next: ["production", "breakdown"],
    group: "Production",
    label: "Machine stop (job stays checked in)",
    summary: "The machine stands still for a short while (no material, waiting for QC, clean-up …) but the job stays on it.",
    who: "Machine operator",
    icon: PauseCircle,
    keywords: ["stop", "henti", "downtime", "idle", "tunggu", "pause"],
    steps: [
      { id: "machine", title: "Running machine", permission: "shopfloor.handheld", keyIn: ["Choose the machine with the job"], result: "Its session and any open stop." },
      { id: "stop", title: "Record the stop", permission: "shopfloor.handheld", keyIn: ["Stop reason (Reason Code, category stop)", "Remarks"], result: "One open stop per machine; the session keeps running." },
      { id: "resume", title: "Running again", permission: "shopfloor.handheld", keyIn: ["Running again"], result: "The stop ends; Check Out or a breakdown also ends it. The time shows in utilisation and OEE." },
    ],
  },
  {
    id: "correct-output",
    next: ["output"],
    group: "Production",
    label: "Correct an output entry",
    summary: "A wrong good or waste quantity is never edited: it is reversed and replaced, with a reason.",
    who: "Production supervisor",
    icon: PencilLine,
    keywords: ["correct", "betulkan", "salah", "output", "edit", "pembetulan", "reverse"],
    steps: [
      { id: "job-order", title: "Job Order", permission: "shopfloor.output.correct", keyIn: ["The Job Order with the wrong entry"], result: "Its sessions and every output entry." },
      { id: "correct", title: "Correct the entry", permission: "shopfloor.output.correct", keyIn: ["Entry: right good quantity and waste lines", "Reason"], result: "A reversal and a correction row at the entry's own machine, operator and time. Refused below what the next process used." },
    ],
  },
  {
    id: "reject-approval",
    next: ["production"],
    group: "Production",
    label: "Approve a reject above the limit",
    summary: "A step whose reject passed the process's approval limit is on hold until a supervisor lets it continue.",
    who: "Production supervisor / QC lead",
    icon: ShieldAlert,
    keywords: ["reject", "limit", "had", "approve", "lulus", "hold", "waste", "rosak"],
    steps: [
      { id: "job-order", title: "Job Order", permission: "shopfloor.reject.approve", keyIn: ["The Job Order on reject hold (from the notification)"], result: "Its steps with their reject %." },
      { id: "approve", title: "Approve", permission: "shopfloor.reject.approve", keyIn: ["Step on hold", "Highest reject % allowed", "Reason"], result: "Check In on the step and the next one, and Job Order completion, are allowed again up to that %." },
    ],
  },
  {
    id: "handover",
    next: ["production"],
    group: "Production",
    label: "Shift handover",
    summary: "Look at the floor, then hand the shift over; the next shift receives it. Usually done on the handheld.",
    who: "Shift leader / supervisor (operators read)",
    icon: ArrowLeftRight,
    keywords: ["handover", "serah", "shift", "syif", "tugas"],
    steps: [
      { id: "floor", title: "The floor now", permission: "shopfloor.output.view", keyIn: ["Running jobs, machines down, stops"], result: "What the next shift needs to know." },
      { id: "handover", title: "Hand over & receive", permission: "shopfloor.handover.view", keyIn: ["Area, notes (running jobs, machines down, shift summary, open items, rolls on hold and the next shift's plan are added for you)", "Next shift: receive"], result: "Kept as it was; received once by somebody else." },
    ],
  },
  {
    id: "rolls",
    next: ["oqc"],
    group: "Production",
    label: "Rolls and traceability",
    summary: "Name the rolls a process made, follow them through split, join and use, and trace a lot, roll or label back.",
    who: "Operator / store / QC",
    icon: Disc3,
    keywords: ["roll", "gulung", "trace", "jejak", "lot", "split", "join"],
    steps: [
      { id: "rolls", title: "Rolls", permission: "shopfloor.roll.view", keyIn: ["Rolls from recorded good output (handheld: after output)", "Location, hold, split, join, roll label"], result: "Rolls never change quantities; a failed OQC lot puts them on QC hold." },
      { id: "trace", title: "Trace", permission: "reports.view", keyIn: ["Material lot, ink batch, roll or shipping label"], result: "Its Job Orders, and back." },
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
      { id: "report", title: "Report", permission: "shopfloor.breakdown.report", keyIn: ["Reason from the Reason Code master (category breakdown)", "What happened", "Latest good / reject when a job is running"], result: "Machine BREAKDOWN; the running session ends." },
      { id: "maintenance", title: "Start maintenance", permission: "shopfloor.breakdown.release", keyIn: ["Maintenance note"], result: "Machine MAINTENANCE." },
      { id: "release", title: "Release", permission: "shopfloor.breakdown.release", keyIn: ["Expected ready time while it is repaired (auto schedule plans from then)", "Repair / inspection done", "Safety confirmed"], result: "Machine AVAILABLE; downtime recorded." },
      { id: "reschedule", title: "Reschedule", permission: "planning.schedule.manage", keyIn: ["Plan ahead / frozen window", "Apply the new plan"], result: "Waiting steps move to other machines or later times." },
    ],
  },
  {
    id: "maintenance",
    next: ["production"],
    group: "Machine",
    label: "Take a machine out of use",
    summary: "Set a machine to maintenance or offline by hand, put it back and replan. Planned maintenance by date or running hours is Preventive maintenance.",
    who: "Maintenance / supervisor",
    icon: ShieldCheck,
    keywords: ["maintenance", "penyelenggaraan", "offline", "status"],
    steps: [
      { id: "machine", title: "Machine", keyIn: ["Choose an available machine (not running)"], result: "Its status." },
      { id: "maintenance", title: "Set to maintenance", permission: "shopfloor.breakdown.release", keyIn: ["Status: Maintenance (or Offline)", "Reason"], result: "No Check In; auto scheduling skips it." },
      { id: "available", title: "Back to available", permission: "shopfloor.breakdown.release", keyIn: ["Status: Available", "Note", "Safety confirmed"], result: "The machine can run again." },
      { id: "reschedule", title: "Reschedule", permission: "planning.schedule.manage", keyIn: ["Plan ahead / frozen window", "Apply the new plan"], result: "The machine is used again in the plan." },
    ],
  },

  {
    id: "preventive-maintenance",
    next: ["reschedule"],
    group: "Machine",
    label: "Preventive maintenance",
    summary: "Plans per machine by date or running hours, their work orders, and the schedule without the machine.",
    who: "Maintenance / supervisor",
    icon: CalendarCog,
    keywords: ["maintenance", "penyelenggaraan", "servis", "service", "pm", "preventive", "running hours"],
    steps: [
      { id: "plans", title: "Plans & work orders", permission: "shopfloor.maintenance.view", keyIn: ["Plan: machine, every N days or running hours, checklist", "Work order: start (takes the machine out), finish (puts it back)"], result: "Next date = finish day + interval; overdue maintenance warns at Check In." },
      { id: "schedule", title: "Schedule", permission: "planning.schedule.view", keyIn: ["Check the plan while the machine is out; recalculate when needed"], result: "Auto schedule doesn't use a machine under maintenance." },
    ],
  },
  {
    id: "tools-ink",
    next: ["production"],
    group: "Machine",
    label: "Print tools and ink",
    summary: "Plates, cylinders, screens and anilox checked against the artwork; mixed ink batches and formulas checked against the colour standard.",
    who: "Pre-press / ink room",
    icon: Palette,
    keywords: ["plate", "cylinder", "anilox", "screen", "tool", "ink", "dakwat", "formula", "pre-press"],
    steps: [
      { id: "tools", title: "Print tools", permission: "planning.master.view", keyIn: ["Tool, type, artwork revision it was made from, location", "Pre-press check, life (impressions)"], result: "A Job Order shows whether its tools fit its frozen artwork (never blocks); a new artwork or colour clears the check." },
      { id: "ink", title: "Ink batches", permission: "planning.ink.view", keyIn: ["Formula and components with lots", "Colour reading against the standard", "Issue to Job Orders"], result: "Balance only by transactions; no issue when expired or off colour." },
    ],
  },

  // ----- Quality -------------------------------------------------------------
  {
    id: "oqc",
    next: ["finish", "ncr", "deviation"],
    group: "Quality",
    label: "QC flow (OQC to label)",
    summary: "Inspect finished output, decide, then generate and print the carton labels.",
    who: "QC inspector / QC lead",
    icon: ClipboardCheck,
    keywords: ["qc", "oqc", "quality", "kualiti", "inspect", "periksa", "rework", "defect", "label"],
    steps: [
      { id: "check-in", title: "Check In", permission: "qc.oqc.inspect", keyIn: ["Job Order", "Quantity (≤ good output of the last step)", "Template, sample size, remarks"], result: "The lot is on QC hold." },
      { id: "results", title: "Results", permission: "qc.oqc.inspect", keyIn: ["Each check: pass / fail or measurement", "Reject quantity, defects, remarks, photos"], result: "PASS or FAIL by the rules. A FAIL puts the Job Order's finished rolls on QC hold." },
      { id: "disposition", title: "Disposition", permission: "qc.oqc.disposition", keyIn: ["Failed lot: use as is, reject or rework", "Use as is: the approved deviation it relies on (optional)", "Reason"], result: "Skipped when the lot passed; rework gets one reinspection. Pass or use as is releases the rolls." },
      { id: "labels", title: "Generate labels", permission: "qc.label.generate", keyIn: ["Label template", "Total quantity, quantity per carton", "Keep in stock or direct delivery"], result: "Carton labels with frozen values; the cartons go to the WMS stock or on a draft delivery order in Sales." },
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
      { id: "generate", title: "Generate", permission: "qc.label.generate", keyIn: ["Label template", "Total quantity, quantity per carton", "Keep in stock or direct delivery"], result: "Labels with frozen values; the cartons go to the WMS stock or on a draft delivery order in Sales." },
      { id: "print", title: "Print", permission: "qc.label.generate", keyIn: ["Print"], result: "Printed; reprint and void are audited." },
    ],
  },

  {
    id: "ncr",
    next: ["deviation"],
    group: "Quality",
    label: "NCR / CAPA",
    summary: "Something went wrong: record it, find the cause, give actions and close it once they are done.",
    who: "QC / production supervisor (action owners)",
    icon: TriangleAlert,
    keywords: ["ncr", "capa", "non-conformance", "complaint", "aduan", "root cause", "punca", "action"],
    steps: [
      { id: "raise", title: "Raise", permission: "qc.ncr.manage", keyIn: ["What is wrong, where it was found, severity", "Job Order / inspection, customer", "Photos"], result: "An open NCR. It never releases or rejects a lot." },
      { id: "cause", title: "Cause", permission: "qc.ncr.manage", keyIn: ["Root cause", "Containment"], result: "The cause is recorded." },
      { id: "actions", title: "Actions", permission: "qc.ncr.view", keyIn: ["Corrective / preventive actions with owner and due date", "Owner: mark done with a note"], result: "Overdue actions show on the list." },
      { id: "close", title: "Close", permission: "qc.ncr.close", keyIn: ["Close (needs a root cause and every action done)"], result: "Closed and audited." },
    ],
  },
  {
    id: "deviation",
    next: ["oqc"],
    group: "Quality",
    label: "Deviation / customer concession",
    summary: "Permission to make or ship something that differs from the Master Card, approved by somebody else in QC.",
    who: "Requester → QC supervisor",
    icon: FileCheck2,
    keywords: ["deviation", "concession", "waiver", "kelonggaran", "use as is", "customer agreed"],
    steps: [
      { id: "ask", title: "Ask", permission: "qc.deviation.request", keyIn: ["What differs and why it is acceptable", "Customer concession ref. (keyed in from Sales)", "Up to quantity, last day (optional)"], result: "Sent to QC; a notification for the approvers." },
      { id: "decide", title: "Decide", permission: "qc.deviation.approve", keyIn: ["Approve or reject, with a reason (not by the person who asked)"], result: "Decided once." },
      { id: "use", title: "Use", permission: "qc.oqc.disposition", keyIn: ["OQC disposition use as is: pick the approved deviation"], result: "The lot's decision records the deviation it relied on." },
    ],
  },

  // ----- Finish --------------------------------------------------------------
  {
    id: "finish",
    next: ["planner"],
    group: "Finish",
    label: "Finish an order",
    summary: "Check production, OQC and labels, then close the order.",
    who: "Production planner",
    icon: Flag,
    keywords: ["finish", "close", "complete", "siap", "tutup", "order"],
    steps: [
      { id: "order", title: "Order", permission: "planning.pjo.view", keyIn: ["Order in progress"], result: "Its blockers and warnings." },
      { id: "finish", title: "Production, OQC, labels, close", keyIn: ["Check yield & reconciliation", "Reason when the quantity is short", "WMS receipt no. (keyed in)", "Override reason for warnings, if any"], result: "Order closed; open MRS closed; audited. Blocked while a reject is above its approval limit or an OQC lot is on hold." },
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
      { id: "action", title: "Hold / release / cancel", keyIn: ["Action", "Reason code (optional) and reason"], result: "No Check In while on hold; cancel also cancels MRS that never moved material." },
    ],
  },
];

export const SYSTEM_FLOWS = ALL_FLOWS.filter((f) => (SHOW_CUSTOMER_APPROVAL || f.id !== "customer-approval") && (SHOW_SAMPLE || f.id !== "sample"));

/** Flows matching a search text (label, summary, who, keywords, step titles). */
export function searchFlows(text: string) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return SYSTEM_FLOWS.filter((f) => {
    const hay = [f.label, f.summary, f.who, f.group, ...f.keywords, ...f.steps.map((s) => s.title)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
