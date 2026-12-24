/**
 * Permission catalog - the single list of capabilities. Every route checks a
 * key from here; nothing checks role names. The seed mirrors this list into
 * the `permissions` table and creates the suggested role templates, which
 * administrators may then change (except the Administrator role, which always
 * holds every key).
 *
 * Keys are added per phase. A key for a function that is not built yet is
 * still listed so roles can be prepared, and its menu says "not built yet".
 */
export type ModuleKey = "system" | "bom" | "planning" | "shopfloor" | "qc" | "sample" | "sales" | "wms" | "reports";

export interface PermissionDef {
  key: string;
  module: ModuleKey;
  area: string;
  description: string;
}

const p = (module: ModuleKey, area: string, key: string, description: string): PermissionDef => ({
  key,
  module,
  area,
  description,
});

export const PERMISSIONS: readonly PermissionDef[] = [
  // System administration (supporting function, not a business module)
  p("system", "Users", "system.users.view", "View user accounts"),
  p("system", "Users", "system.users.manage", "Create, edit, deactivate users and reset passwords"),
  p("system", "Roles", "system.roles.view", "View roles and their permissions"),
  p("system", "Roles", "system.roles.manage", "Create and edit roles and assign permissions"),
  p("system", "Audit", "system.audit.view", "View the audit trail"),
  p("system", "Documents", "system.documents.manage", "Design printed document templates (header, content, footer) and the company letterhead"),

  // A. BOM (Part Code -> Component Codes)
  p("bom", "Part Code", "bom.view", "View Part Codes, artwork, materials and revision history"),
  p("bom", "Part Code", "bom.create", "Create Part Codes"),
  p("bom", "Part Code", "bom.edit", "Edit the label description (creates an artwork revision)"),
  p("bom", "Part Code", "bom.status", "Activate / deactivate Part Codes"),
  p("bom", "Artwork", "bom.artwork.upload", "Upload and replace artwork (creates an artwork revision)"),
  p("bom", "Artwork", "bom.artwork.revise", "Manage artwork revisions (restore a previous artwork revision)"),
  p("bom", "Material (BOM)", "bom.son.add", "Add materials to a Part Code"),
  p("bom", "Material (BOM)", "bom.son.edit", "Edit materials of a Part Code"),
  p("bom", "Material (BOM)", "bom.son.remove", "Remove materials from a Part Code"),
  p("bom", "Material (BOM)", "bom.revision.manage", "Manage BOM revisions (restore a previous material list)"),
  p("bom", "Product", "bom.product.manage", "Create and edit products and Master Card drafts"),
  p("bom", "Product", "bom.mastercard.release", "Release Master Card revisions (production uses them)"),
  p("bom", "Customer Approval", "bom.approval.manage", "Send proofs and colours to the customer and record the answer"),
  p("bom", "Material", "bom.material.manage", "Maintain Product Master and its references: units of measure, customers, suppliers, warehouses and locations"),

  // B. Planning
  p("planning", "Production Job Order", "planning.pjo.view", "View Production Job Orders"),
  p("planning", "Production Job Order", "planning.pjo.create", "Create and edit Production Job Orders"),
  p("planning", "Production Job Order", "planning.pjo.release", "Release Production Job Orders"),
  p("planning", "Job Order", "planning.jo.view", "View Job Orders"),
  p("planning", "Job Order", "planning.jo.create", "Create and edit Job Orders"),
  p("planning", "Job Order", "planning.jo.release", "Release, prioritise and cancel Job Orders"),
  p("planning", "Job Order", "planning.jo.hold", "Put a Job Order on hold and release the hold (production or quality reasons)"),
  p("planning", "Job Order", "planning.jo.complete", "Confirm Job Order (Work Order) completion"),
  p("planning", "Production Schedule", "planning.schedule.view", "View the production schedule (machine timeline)"),
  p("planning", "Production Schedule", "planning.schedule.manage", "Run auto scheduling and apply the schedule"),
  p("planning", "Production Schedule", "planning.schedule.urgent", "Insert urgent Job Orders ahead of the queue (reschedule)"),
  p("planning", "Material Requisition Sheet", "planning.mrs.view", "View Material Requisition Sheets"),
  p("planning", "Material Requisition Sheet", "planning.mrs.issue", "Create MRS and issue material"),
  p("planning", "MRS Additional Issued", "planning.mrs.additional", "Issue additional material"),
  p("planning", "EPC", "planning.epc.view", "View EPC labels: the serial number of each received unit and where it went"),
  p("planning", "EPC", "planning.epc.manage", "Create, print and void EPC labels for received material"),
  p("planning", "Production Order Complete Utility", "planning.completion.complete", "Complete production orders"),
  p("planning", "Production Order Complete Utility", "planning.completion.override", "Complete with authorised exceptions (override)"),
  p("planning", "Ink", "planning.ink.view", "View ink batches, their colour readings and where they were used"),
  p("planning", "Ink", "planning.ink.manage", "Mix ink batches, read their colour, issue, return and scrap ink"),
  p("planning", "Reason Codes", "planning.reason.manage", "Maintain reasons for additional issue, reject, scrap and downtime"),
  p("planning", "Masters", "planning.master.view", "View Machine, Machine Category, Process, machine speeds and the shift calendar"),
  p("planning", "Masters", "planning.master.manage", "Maintain Machine, Machine Category, Process, machine speeds and the shift calendar"),

  // C. Shopfloor
  p("shopfloor", "Routines", "shopfloor.routine.view", "View Routine and Production Routine Masters"),
  p("shopfloor", "Routines", "shopfloor.routine.manage", "Maintain Routine and Production Routine Masters"),
  p("shopfloor", "Machine Output Control", "shopfloor.output.view", "View machine dashboards, output, utilisation and downtime"),
  p("shopfloor", "Check In / Check Out", "shopfloor.output.record", "Check In (start work), record output and Check Out (end work)"),
  p("shopfloor", "Check In / Check Out", "shopfloor.wip.view", "View Check In / Check Out history and Work Order journeys"),
  p("shopfloor", "Check In / Check Out", "shopfloor.session.supervise", "Record output or Check Out on another operator's session"),
  p("shopfloor", "Check In / Check Out", "shopfloor.output.correct", "Correct recorded output and waste (the original entry is kept)"),
  p("shopfloor", "Check In / Check Out", "shopfloor.reject.approve", "Approve work to continue above a process's reject limit"),
  p("shopfloor", "Check In / Check Out", "shopfloor.machine.any", "Operate any machine without a category qualification"),
  p("shopfloor", "Check In / Check Out", "shopfloor.process.authorize", "Authorise partial transfer, split production and extra quantity"),
  p("shopfloor", "Machine Breakdown", "shopfloor.breakdown.report", "Report machine breakdown"),
  p("shopfloor", "Machine Breakdown", "shopfloor.breakdown.release", "Set maintenance / release machines after breakdown or maintenance"),
  p("shopfloor", "Maintenance", "shopfloor.maintenance.view", "View maintenance plans and work orders"),
  p("shopfloor", "Maintenance", "shopfloor.maintenance.manage", "Maintain maintenance plans; create and cancel work orders"),
  p("shopfloor", "Maintenance", "shopfloor.maintenance.perform", "Start and finish maintenance work orders (takes machines out of production and back)"),
  p("shopfloor", "Shift Handover", "shopfloor.handover.view", "View shift handovers"),
  p("shopfloor", "Shift Handover", "shopfloor.handover.record", "Write a shift handover and receive one"),
  p("shopfloor", "Roll Tracking", "shopfloor.roll.view", "View rolls, where they are and what they came from"),
  p("shopfloor", "Roll Tracking", "shopfloor.roll.manage", "Register, split, join, move, hold and use rolls"),
  p("shopfloor", "Check In / Check Out", "shopfloor.start.early", "Allow a Job Order to start before its planned day"),
  p("shopfloor", "Machine Change", "shopfloor.machine.change", "Request a machine change"),
  p("shopfloor", "Machine Change", "shopfloor.machine.change.approve", "Approve machine changes (own requests apply immediately)"),
  p("shopfloor", "Handheld", "shopfloor.device.manage", "Assign handheld devices to machines"),
  p("shopfloor", "Material", "shopfloor.mrs.return", "MRS Return"),
  p("shopfloor", "Material", "shopfloor.mrs.reject", "MRS Reject"),
  p("shopfloor", "Material", "shopfloor.material.issue", "Scan and issue the MRS material of a Job Order on the handheld"),
  p("shopfloor", "Material", "shopfloor.scrap.record", "Scrap Bad Material"),
  p("shopfloor", "Handheld", "shopfloor.handheld", "Use the handheld scanning screens"),

  // D. QC
  p("qc", "IQC", "qc.iqc.view", "View IQC inspections"),
  p("qc", "IQC", "qc.iqc.inspect", "Record IQC inspections"),
  p("qc", "IQC", "qc.iqc.disposition", "Approve IQC dispositions (release held / rejected material)"),
  p("qc", "OQC", "qc.oqc.view", "View OQC inspections"),
  p("qc", "OQC", "qc.oqc.inspect", "Record OQC inspections"),
  p("qc", "OQC", "qc.oqc.disposition", "Approve OQC dispositions"),
  p("qc", "In-Process Inspection", "qc.ipqc.view", "View first article and in-process inspections"),
  p("qc", "In-Process Inspection", "qc.ipqc.inspect", "Record first article and in-process inspections"),
  p("qc", "NCR / CAPA", "qc.ncr.view", "View non-conformance reports and complete actions given to you"),
  p("qc", "NCR / CAPA", "qc.ncr.manage", "Raise non-conformance reports, record causes and give actions"),
  p("qc", "NCR / CAPA", "qc.ncr.close", "Close and cancel non-conformance reports"),
  p("qc", "Deviation", "qc.deviation.request", "Ask for a deviation or customer concession"),
  p("qc", "Deviation", "qc.deviation.approve", "Approve or reject a deviation"),
  p("qc", "Inspection Templates", "qc.template.manage", "Maintain inspection templates"),
  p("qc", "Shipping Label", "qc.label.view", "View labels and label templates"),
  p("qc", "Shipping Label", "qc.label.generate", "Generate and print labels"),
  p("qc", "Shipping Label", "qc.label.reprint", "Reprint labels"),
  p("qc", "Shipping Label", "qc.label.template.manage", "Maintain label templates"),
  p("qc", "Defect Master", "qc.defect.view", "View the Defect Master"),
  p("qc", "Defect Master", "qc.defect.manage", "Maintain the Defect Master"),
  p("qc", "Colour Standard Master", "qc.colour.view", "View the Colour Standard Master and check a colour reading"),
  p("qc", "Colour Standard Master", "qc.colour.manage", "Maintain the Colour Standard Master (targets and tolerances)"),

  // E. Sample management
  p("sample", "Sample Request", "sample.view", "View sample requests, their rounds and approved samples"),
  p("sample", "Sample Request", "sample.manage", "Register sample requests, make sample rounds (freezes the Master Card draft and makes the sample Job Order), send samples and record the customer's answer"),
  p("sample", "Sample Request", "sample.accept", "Accept or decline sample requests from customers"),
  p("sample", "Sample Request", "sample.approve", "Approve or fail a sample before it leaves"),

  // F. Demo Sales (stands in for the real Sales module)
  p("sales", "Quotation (demo)", "sales.quotation.view", "View quotations and their prices"),
  p("sales", "Quotation (demo)", "sales.quotation.manage", "Make, issue and revise quotations, and transfer them to the Master Card"),
  p("sales", "Sales Order (demo)", "sales.order.view", "View sales orders and their prices"),
  p("sales", "Sales Order (demo)", "sales.order.manage", "Make sales orders and send them to production (makes the draft Production Job Orders)"),
  p("sales", "Delivery Order (demo)", "sales.delivery.view", "View delivery orders"),
  p("sales", "Delivery Order (demo)", "sales.delivery.manage", "Complete, issue and cancel the draft delivery orders made by direct delivery labels"),

  // G. Demo WMS (stands in for the real WMS and Purchase modules)
  p("wms", "Material request (demo)", "wms.view", "View material requests, stock and purchase requests of the demo WMS"),
  p("wms", "Material request (demo)", "wms.stock.manage", "Check and book stock, add stock and receive purchase requests"),
  p("wms", "Purchase request (demo)", "wms.pr.manage", "Raise and cancel purchase requests for material that is short"),

  // Reports & dashboards (Phase 6)
  p("reports", "Reports", "reports.view", "View dashboards and reports"),
  p("reports", "Reports", "reports.export", "Export reports (Excel / CSV / PDF)"),
];

export const PERMISSION_KEYS = new Set(PERMISSIONS.map((x) => x.key));

const all = (prefix: string) => PERMISSIONS.filter((x) => x.key.startsWith(prefix)).map((x) => x.key);
/** Prices are for Sales and Management only, so the sales views are not in every role. */
const views = PERMISSIONS.filter((x) => /\.view$/.test(x.key) && x.module !== "system" && x.module !== "sales").map((x) => x.key);

export interface RoleTemplate {
  code: string;
  name: string;
  description: string;
  permissions: string[];
}

export const ADMIN_ROLE_CODE = "ADMINISTRATOR";

/**
 * Suggested role templates from the brief (section 12). Granted once when the
 * role is first created; after that administrators own the grants.
 */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    code: ADMIN_ROLE_CODE,
    name: "Administrator",
    description: "Full access, including users, roles and audit.",
    permissions: PERMISSIONS.map((x) => x.key),
  },
  {
    code: "PRODUCTION_PLANNER",
    name: "Production Planner",
    description: "BOM and Planning: job orders, MRS, planning masters.",
    permissions: [...views, ...all("bom."), ...all("planning."), "sample.manage", "reports.export"].filter(
      (k) => k !== "planning.completion.override",
    ),
  },
  {
    code: "PRODUCTION_SUPERVISOR",
    name: "Production Supervisor",
    description: "Shopfloor supervision, routines, exceptions and order completion.",
    permissions: [
      ...views,
      ...all("shopfloor."),
      "planning.jo.release",
      "planning.jo.hold",
      "planning.jo.complete",
      "planning.reason.manage",
      "planning.completion.complete",
      "planning.completion.override",
      "planning.schedule.urgent",
      "reports.export",
      "qc.ipqc.inspect",
      "qc.ncr.manage",
      "qc.deviation.request",
    ],
  },
  {
    code: "PRODUCTION_OPERATOR",
    name: "Production Operator",
    description: "Handheld shopfloor transactions only.",
    permissions: [
      "shopfloor.handheld",
      "shopfloor.output.record",
      "shopfloor.breakdown.report",
      "shopfloor.machine.change",
      "shopfloor.material.issue",
      "shopfloor.scrap.record",
      "shopfloor.handover.view",
      "planning.jo.view",
      "bom.view",
    ],
  },
  {
    code: "MATERIAL_CONTROLLER",
    name: "Material Controller",
    description: "Material issue, additional issue, returns and rejects.",
    permissions: [
      "shopfloor.handheld",
      "shopfloor.machine.change",
      "planning.jo.view",
      "planning.pjo.view",
      "planning.mrs.view",
      "planning.mrs.issue",
      "planning.mrs.additional",
      ...all("wms."),
      "planning.epc.view",
      "planning.epc.manage",
      "shopfloor.material.issue",
      "shopfloor.mrs.return",
      "shopfloor.mrs.reject",
      "qc.iqc.view",
      "qc.defect.view",
      "bom.view",
      "bom.material.manage",
      "planning.ink.view",
      "planning.ink.manage",
      "shopfloor.roll.view",
      "shopfloor.roll.manage",
      "qc.colour.view",
    ],
  },
  {
    code: "QC_INSPECTOR",
    name: "QC Inspector",
    description: "Records IQC and OQC inspections and prints labels.",
    permissions: [
      "shopfloor.handheld",
      "shopfloor.machine.change",
      "bom.view",
      "planning.jo.view",
      "planning.pjo.view",
      "shopfloor.wip.view",
      "qc.iqc.view",
      "qc.iqc.inspect",
      "qc.oqc.view",
      "qc.oqc.inspect",
      "qc.label.view",
      "qc.label.generate",
      "qc.defect.view",
      "qc.colour.view",
      "qc.ipqc.view",
      "qc.ipqc.inspect",
      "qc.ncr.view",
      "qc.ncr.manage",
      "qc.deviation.request",
      "planning.ink.view",
    ],
  },
  {
    code: "QC_SUPERVISOR",
    name: "QC Supervisor",
    description: "All QC functions including dispositions, templates and the Defect Master.",
    permissions: [...views, ...all("qc."), "sample.accept", "sample.approve", "planning.jo.hold", "shopfloor.handheld", "shopfloor.machine.change", "reports.export"],
  },
  {
    code: "SALES_CS",
    name: "Sales / Customer Service",
    description: "Customer requests: sample requests (accept, send, customer answer), customer approvals and order follow-up.",
    permissions: [
      "bom.view",
      "bom.create",
      "planning.pjo.view",
      "planning.jo.view",
      "planning.schedule.view",
      "sample.view",
      "sample.manage",
      "sample.accept",
      ...all("sales."),
      "bom.approval.manage",
      "qc.oqc.view",
      "qc.ncr.view",
      "qc.ncr.manage",
      "qc.deviation.request",
      "reports.view",
      "reports.export",
    ],
  },
  {
    code: "MANAGEMENT",
    name: "Management",
    description: "Read-only access to every module, dashboards and reports.",
    permissions: [...views, "sales.quotation.view", "sales.order.view", "sales.delivery.view", "reports.export"],
  },
].map((r) => ({ ...r, permissions: [...new Set(r.permissions)] }));
