import {
  BarChart3,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Database,
  Factory,
  FileImage,
  FileText,
  FlaskConical,
  LayoutDashboard,
  PackageCheck,
  PackageOpen,
  QrCode,
  Route,
  Cog,
  LayoutTemplate,
  Package,
  Stamp,
  ScrollText,
  Users,
  Settings,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  TrendingUp,
  Truck,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import { SHOW_CUSTOMER_APPROVAL, SHOW_SAMPLE } from "./features";

/**
 * Menu structure in the order of the work (user request, 2026-12-07):
 * Master Card -> Planning -> Material -> Shopfloor -> QC, then Master Data
 * and System. Pages of one module with the same `group` are one sidebar item;
 * each stays its own route with its own permission and PageHeader shows its
 * siblings as tabs.
 * Routes, breadcrumbs and the sidebar are generated from this list.
 *
 * `phase` = the development phase that builds the page. Until that phase is
 * done the page says plainly that it isn't built yet (no fake screens).
 * `permission` = the key needed to see the menu item.
 */
export interface NavPage {
  id: string;
  label: string;
  path: string;
  permission: string;
  /** Visible with any of these keys (overrides `permission` when set). */
  anyPermission?: string[];
  phase: number;
  /** Built and working in this release. */
  built?: boolean;
  summary: string;
  /** Sidebar item this page shares with its siblings, and its name on that item's tabs. */
  group?: string;
  tab?: string;
  /** Only this path, not the paths below it (a home page above other pages). */
  exact?: boolean;
}

export interface NavModule {
  id: string;
  label: string;
  icon: LucideIcon;
  pages: NavPage[];
  /** Supporting area, shown under the business modules. */
  supporting?: boolean;
  /** One page only: the sidebar shows a plain link instead of a group. */
  single?: boolean;
}

/** First page of Core: open to everybody who may view at least one master. */
export const CORE_HOME: NavPage = {
  id: "core-home", label: "Dashboard", path: "/master-data", exact: true, permission: "bom.view", phase: 2, built: true,
  anyPermission: ["bom.view", "planning.master.view", "shopfloor.routine.view", "qc.defect.view", "qc.iqc.view", "planning.mrs.view", "planning.epc.view", "qc.colour.view"],
  summary: "How much master data there is, what is missing and what changed last.",
};

const ALL_MODULES: NavModule[] = [
  {
    id: "bom",
    label: "Master Card",
    icon: FileImage,
    pages: [
      { id: "master-card", label: "Master Card", path: "/bom", permission: "bom.view", phase: 2, built: true, summary: "Every label: Part Code (artwork + label description) with its materials, and the finished-good part's Master Card (header, AFRF-CS, specification, material spec with QPA, process detail), revisioned and released for production." },
      ...(SHOW_CUSTOMER_APPROVAL
        ? [{ id: "customer-approval", label: "Customer Approval", path: "/bom/customer-approval", permission: "bom.view", phase: 2, built: true, summary: "Proofs and colours sent to the customer, and their answer per artwork or colour revision." }]
        : []),
    ],
  },
  {
    id: "planning",
    label: "Planning",
    icon: Boxes,
    pages: [
      { id: "production-job-order", label: "Production Job Order", path: "/planning/production-job-order", permission: "planning.pjo.view", phase: 3, built: true, summary: "Create, release and track Production Job Orders: progress, output today, hold, machine change and barcode of the job, and orders waiting to be finished." },
      { id: "machine-schedule", label: "Machine Schedule", path: "/planning/machine-schedule", permission: "planning.schedule.view", phase: 3, built: true, summary: "The applied production plan per machine: auto scheduling, urgent insert (cut queue) and its impact." },
    ],
  },
  {
    id: "material",
    label: "Material",
    icon: PackageOpen,
    pages: [
      { id: "material-requisition-sheet", label: "Material Requisition Sheet", path: "/planning/material-requisition-sheet", permission: "planning.mrs.view", phase: 3, built: true, summary: "Material issued to production jobs, with lot / roll references and balances." },
      { id: "material-movement", label: "Material Movement", path: "/planning/material-movement", permission: "planning.mrs.view", anyPermission: ["planning.mrs.view", "shopfloor.mrs.return", "shopfloor.mrs.reject", "shopfloor.scrap.record"], phase: 3, built: true, summary: "MRS Additional Issued, MRS Return, MRS Reject and Scrap Bad Material in one register (tabs)." },
      { id: "ink-batch", label: "Ink Batch", path: "/planning/ink-batch", permission: "planning.ink.view", phase: 5, built: true, summary: "Mixed ink with its components and lots, ΔE against the colour standard, and the Job Orders it went to; ink formulas as a tab." },
    ],
  },
  {
    id: "shopfloor",
    label: "Shopfloor",
    icon: Factory,
    pages: [
      { id: "machine-output-control", label: "Machine Output Control", path: "/shopfloor/machine-output-control", permission: "shopfloor.output.view", anyPermission: ["shopfloor.output.view", "shopfloor.wip.view", "shopfloor.machine.change"], phase: 4, built: true, summary: "Machine dashboards, machine-wise / Job Order-wise output, utilisation, breakdowns, machine changes and the WIP Check In / Check Out history (tab)." },
      { id: "machine-maintenance", label: "Machine Maintenance", path: "/shopfloor/maintenance", permission: "shopfloor.maintenance.view", phase: 4, built: true, summary: "Maintenance plans per machine and their work orders; a machine can be taken out of production while it is worked on." },
      { id: "shift-handover", label: "Shift Handover", path: "/shopfloor/shift-handover", permission: "shopfloor.handover.view", phase: 4, built: true, summary: "Notes from one shift to the next, with the running jobs and machines that were down." },
      { id: "roll-tracking", label: "Roll Tracking", path: "/shopfloor/roll-tracking", permission: "shopfloor.roll.view", phase: 4, built: true, summary: "Rolls a process made: location, hold, split, join and use, with a roll label." },
    ],
  },
  {
    id: "qc",
    label: "QC",
    icon: ClipboardCheck,
    pages: [
      { id: "iqc-check-in-out", label: "IQC Check In/Check Out", path: "/qc/iqc-check-in-out", permission: "qc.iqc.view", phase: 5, built: true, summary: "Incoming part lots on QC hold, inspected with templates and defects, released or held for a disposition." },
      { id: "oqc-check-in-out", label: "OQC Check In/Check Out", path: "/qc/oqc-check-in-out", permission: "qc.oqc.view", phase: 5, built: true, summary: "Finished output inspection, sampling or full, with dispositions and reinspection after rework." },
      { id: "shipping-label", label: "Shipping Label", path: "/qc/shipping-label", permission: "qc.label.view", phase: 5, built: true, summary: "Carton labels from released OQC lots: print, audited reprint and void." },
      { id: "in-process-inspection", label: "In-Process Inspection", path: "/qc/in-process-inspection", permission: "qc.ipqc.view", phase: 5, built: true, summary: "First article and checks on the running machine, with colour readings against the standard." },
      { id: "ncr", label: "NCR / CAPA", path: "/qc/ncr", permission: "qc.ncr.view", phase: 5, built: true, summary: "Non-conformances and customer complaints with root cause and corrective / preventive actions." },
    ],
  },
  {
    id: "sample",
    label: "Sample",
    icon: FlaskConical,
    single: true,
    pages: [
      { id: "sample-request", label: "Sample Request", path: "/sample/sample-request", permission: "sample.view", phase: 7, built: true, summary: "Samples asked for by customers or inside: accepted, made as a sample Job Order from a frozen Master Card revision, approved inside, sent, answered by the customer; the approved one is the golden sample." },
    ],
  },
  // Demo windows in place of the real Sales module (user request 2026-12-23).
  {
    id: "sales",
    label: "Sales (demo)",
    icon: TrendingUp,
    pages: [
      { id: "sales-dashboard", label: "Dashboard", path: "/sales", exact: true, permission: "sales.order.view", anyPermission: ["sales.quotation.view", "sales.order.view", "sales.delivery.view"], phase: 7, built: true, summary: "Drafts to finish, deliveries by date and delivery orders to issue." },
      { id: "quotation", label: "Quotation", path: "/sales/quotation", permission: "sales.quotation.view", phase: 7, built: true, summary: "Demo: price list by MOQ for a customer's Part Codes, transferred to draft Master Cards." },
      { id: "sales-order", label: "Sales order", path: "/sales/order", permission: "sales.order.view", phase: 7, built: true, summary: "Demo: customer orders from released Master Cards, sent to production as Production Job Orders." },
      { id: "delivery-order", label: "Delivery order", path: "/sales/delivery-order", permission: "sales.delivery.view", phase: 7, built: true, summary: "Demo: cartons labelled for direct delivery, on a draft that Sales checks and issues." },
    ],
  },
  // Demo windows in place of the real WMS and Purchase modules (user request 2026-12-23).
  {
    id: "wms",
    label: "WMS (demo)",
    icon: Warehouse,
    pages: [
      { id: "wms-dashboard", label: "Dashboard", path: "/wms", exact: true, permission: "wms.view", phase: 7, built: true, summary: "Material requests to act on, lots waiting for IQC and what suppliers still owe." },
      { id: "material-request", label: "Material request", path: "/wms/material-request", permission: "wms.view", phase: 7, built: true, summary: "Demo: material the MES asks for at the release of an order; stock is checked and booked, and what is short goes on a purchase request." },
      { id: "wms-stock", label: "Stock", path: "/wms/stock", permission: "wms.view", phase: 7, built: true, summary: "Demo: material per lot, what is booked and what is free." },
      { id: "finished-goods", label: "Finished goods", path: "/wms/finished-goods", permission: "wms.view", phase: 7, built: true, summary: "Demo: labelled cartons kept in stock, per OQC lot." },
      { id: "purchase-request", label: "Purchase request", path: "/wms/purchase-request", permission: "wms.view", phase: 7, built: true, summary: "Demo: material that was short, received into stock when the supplier delivers." },
    ],
  },
  {
    id: "reports",
    label: "Reports",
    icon: BarChart3,
    supporting: true,
    pages: [
      { id: "reports", label: "Reports", path: "/reports", permission: "reports.view", phase: 6, built: true, summary: "Output, Job Order achievement, machine performance, OEE, downtime, reject causes, material, ink and WIP ageing, with CSV." },
      { id: "traceability", label: "Traceability", path: "/reports/traceability", permission: "reports.view", phase: 6, built: true, summary: "Material lot, ink batch, roll or shipping label to its Job Orders, and back." },
    ],
  },
  {
    id: "master-data",
    label: "Master Data",
    icon: Database,
    supporting: true,
    pages: [
      CORE_HOME,
      { id: "product-master", label: "Product Master", group: "Product Master", tab: "Products", path: "/master-data/product-master", permission: "bom.view", phase: 2, built: true, summary: "Material Codes tracked in the WMS: raw material (label stock, film, ink, core…) and finished goods. A label's materials are picked from here." },
      { id: "part-group-master", label: "Product Group Master", group: "Product Master", tab: "Groups", path: "/master-data/part-group-master", permission: "bom.view", phase: 2, built: true, summary: "Groups inside a product category, e.g. PP white gloss under Label stock." },
      { id: "part-category-master", label: "Product Category Master", group: "Product Master", tab: "Categories", path: "/master-data/part-category-master", permission: "bom.view", phase: 2, built: true, summary: "Product categories and their kind, which decides the specification fields." },
      { id: "epc", label: "EPC", path: "/master-data/epc", permission: "planning.epc.view", phase: 3, built: true, summary: "Label ID of every received unit, with a running number per product and a barcode or QR code that is scanned at material issue." },
      { id: "print-tool-master", label: "Print Tooling Master", path: "/master-data/print-tool-master", permission: "planning.master.view", phase: 3, built: true, summary: "Plates, cylinders, screens and anilox rollers, checked against the artwork they were made from." },
      { id: "process", label: "Process", group: "Process & Routine", tab: "Process", path: "/master-data/process", permission: "planning.master.view", phase: 3, built: true, summary: "Process master (printing, lamination, die cutting, slitting...)." },
      { id: "routine-master", label: "Routine Master", group: "Process & Routine", tab: "Routine Master", path: "/master-data/routine-master", permission: "shopfloor.routine.view", phase: 4, built: true, summary: "Standard process routes. Each product's Master Card picks its routine from here." },
      { id: "machine", label: "Machine", group: "Machine", tab: "Machines", path: "/master-data/machine", permission: "planning.master.view", phase: 3, built: true, summary: "Machine master, speeds & setup per process." },
      { id: "machine-category", label: "Machine Category", group: "Machine", tab: "Machine Category", path: "/master-data/machine-category", permission: "planning.master.view", phase: 3, built: true, summary: "Machine category master and the processes each category can do." },
      { id: "handheld-device", label: "Handheld Device", group: "Machine", tab: "Handheld devices", path: "/master-data/handheld-device", permission: "planning.master.view", phase: 3, built: true, summary: "Handhelds seen by the system; pin one to a machine." },
      { id: "shift-calendar", label: "Shift Calendar", path: "/master-data/shift-calendar", permission: "planning.master.view", phase: 3, built: true, summary: "Plant shifts, holidays and overtime days: the working time auto scheduling plans in." },
      { id: "defect-master", label: "Defect Master", group: "QC & Reason Codes", tab: "Defect Master", path: "/master-data/defect-master", permission: "qc.defect.view", phase: 5, built: true, summary: "Central defect codes shared by Shopfloor and QC." },
      { id: "inspection-template", label: "Inspection Template", group: "QC & Reason Codes", tab: "Inspection Template", path: "/master-data/inspection-template", permission: "qc.iqc.view", phase: 5, built: true, summary: "IQC / OQC checks: pass / fail and measurements with limits; IQC defaults per product category." },
      { id: "reason-code", label: "Reason Code", group: "QC & Reason Codes", tab: "Reason Code", path: "/master-data/reason-code", permission: "planning.mrs.view", phase: 3, built: true, summary: "Reasons for additional issue, material reject, scrap and machine stops." },
      { id: "colour-standard-master", label: "Colour Standard Master", group: "QC & Reason Codes", tab: "Colour Standards", path: "/master-data/colour-standard-master", permission: "qc.colour.view", phase: 5, built: true, summary: "Agreed colours: L*a*b* target, measurement conditions, substrate and ΔE2000 tolerance." },
      { id: "unit-of-measure", label: "Unit of Measure", path: "/master-data/unit-of-measure", permission: "bom.view", phase: 2, built: true, summary: "Units used by products, materials, conversions and orders (pieces, rolls, m², kg…)." },
      { id: "customer-master", label: "Customer Master", path: "/master-data/customer-master", permission: "bom.view", phase: 2, built: true, summary: "Customers: the Master Card customer code, the name on parts and shipping labels, packing requirements." },
      { id: "end-user-master", label: "End User Master", path: "/master-data/end-user-master", permission: "bom.view", phase: 2, built: true, summary: "End users of the labelled products (Master Card header), optionally under a customer, with their label requirements." },
      { id: "supplier-master", label: "Supplier Master", path: "/master-data/supplier-master", permission: "bom.view", phase: 2, built: true, summary: "Suppliers of label stock, inks and tooling, picked by Product Master, Die Cut Master and IQC receiving." },
      { id: "warehouse-master", label: "Warehouse Master", path: "/master-data/warehouse-master", permission: "bom.view", phase: 3, built: true, summary: "Warehouses and storage locations for dies, print tools, ink and rolls (stock stays in the WMS)." },
    ],
  },
  {
    id: "system",
    label: "System",
    icon: ShieldCheck,
    supporting: true,
    pages: [
      { id: "configuration-dashboard", label: "Dashboard", path: "/system", exact: true, permission: "system.users.view", anyPermission: ["system.users.view", "system.roles.view", "system.audit.view", "system.documents.manage", "qc.label.view"], phase: 1, built: true, summary: "Users, roles, templates, failed sign-ins and the latest changes." },
      { id: "users", label: "Users", group: "Users & Roles", tab: "Users", path: "/system/users", permission: "system.users.view", phase: 1, built: true, summary: "User accounts, role assignment and password resets." },
      { id: "roles", label: "Roles & Permissions", group: "Users & Roles", tab: "Roles & Permissions", path: "/system/roles", permission: "system.roles.view", phase: 1, built: true, summary: "Role templates and configurable permissions." },
      { id: "document-templates", label: "Document Templates", group: "Templates", tab: "Documents", path: "/system/document-templates", permission: "system.documents.manage", phase: 1, built: true, summary: "Design every printed document (Job Order, MRS, Master Card, QC reports…): letterhead, header, content sections, footer and signatures; print or PDF." },
      { id: "label-templates", label: "Label Templates", group: "Templates", tab: "Labels", path: "/system/label-templates", permission: "qc.label.view", phase: 5, built: true, summary: "Shipping, machine and Job Order labels: size, what they print, how large, and the barcode." },
      { id: "audit", label: "Audit Trail", path: "/system/audit", permission: "system.audit.view", phase: 1, built: true, summary: "Append-only record of sensitive actions." },
    ],
  },
];

/** The menu, without what is hidden for now. */
export const NAV_MODULES = ALL_MODULES.filter((m) => SHOW_SAMPLE || m.id !== "sample");

/** Whether a page is visible to someone with these checks. */
export const canSeePage = (page: NavPage, can: (key: string) => boolean) => (page.anyPermission ? page.anyPermission.some(can) : can(page.permission));

/**
 * What the Modules page (/modules) offers. Each area has one colour (index.css)
 * and its own sidebar: the menu modules listed here. `comingSoon` areas are
 * shown but can't be opened: they are not part of this system yet.
 */
export type AreaId = "core" | "purchase" | "sales" | "mes" | "wms" | "configuration";
export interface Area {
  id: AreaId;
  label: string;
  summary: string;
  icon: LucideIcon;
  modules: string[];
  comingSoon?: boolean;
  /** Sidebar entries made of pages instead of modules (page ids); a page in none of them gets its own entry. */
  sections?: { id: string; label: string; icon: LucideIcon; pages: string[] }[];
}
export const AREAS: Area[] = [
  { id: "core", label: "Core", summary: "Products, customers, suppliers, machines and other master data.", icon: Database, modules: ["master-data"], sections: [
    { id: "home", label: "Dashboard", icon: LayoutDashboard, pages: ["core-home"] },
    { id: "parts", label: "Products & Units", icon: Package, pages: ["product-master", "part-group-master", "part-category-master", "unit-of-measure"] },
    { id: "epc", label: "EPC", icon: QrCode, pages: ["epc"] },
    { id: "tooling", label: "Print Tooling", icon: Stamp, pages: ["print-tool-master"] },
    { id: "machines", label: "Machines & Process", icon: Cog, pages: ["process", "routine-master", "machine", "machine-category", "handheld-device", "shift-calendar"] },
    { id: "quality", label: "QC & Reason Codes", icon: ClipboardCheck, pages: ["defect-master", "inspection-template", "reason-code", "colour-standard-master"] },
    { id: "partners", label: "Customers & Suppliers", icon: Users, pages: ["customer-master", "end-user-master", "supplier-master"] },
    { id: "warehouses", label: "Warehouses", icon: Warehouse, pages: ["warehouse-master"] },
  ] },
  { id: "purchase", label: "Purchase", summary: "", icon: ShoppingCart, modules: [], comingSoon: true },
  { id: "sales", label: "Sales", summary: "Demo: quotation, sales order and delivery order.", icon: TrendingUp, modules: ["sales"], sections: [
    { id: "home", label: "Dashboard", icon: LayoutDashboard, pages: ["sales-dashboard"] },
    { id: "quotation", label: "Quotation", icon: FileText, pages: ["quotation"] },
    { id: "sales-order", label: "Sales order", icon: ShoppingBag, pages: ["sales-order"] },
    { id: "delivery-order", label: "Delivery order", icon: Truck, pages: ["delivery-order"] },
  ] },
  { id: "mes", label: "MES", summary: "Master Card, planning, material, shopfloor and QC.", icon: Factory, modules: ["bom", "planning", "material", "shopfloor", "qc", "sample", "reports"] },
  { id: "wms", label: "WMS", summary: "Demo: material requests, stock, finished goods and purchase requests.", icon: Warehouse, modules: ["wms"], sections: [
    { id: "home", label: "Dashboard", icon: LayoutDashboard, pages: ["wms-dashboard"] },
    { id: "material-request", label: "Material request", icon: ClipboardList, pages: ["material-request"] },
    { id: "wms-stock", label: "Stock", icon: Boxes, pages: ["wms-stock"] },
    { id: "finished-goods", label: "Finished goods", icon: PackageCheck, pages: ["finished-goods"] },
    { id: "purchase-request", label: "Purchase request", icon: ShoppingCart, pages: ["purchase-request"] },
  ] },
  { id: "configuration", label: "Configuration", summary: "Users, roles, templates and audit trail.", icon: Settings, modules: ["system"], sections: [
    { id: "home", label: "Dashboard", icon: LayoutDashboard, pages: ["configuration-dashboard"] },
    { id: "users", label: "Users & Roles", icon: Users, pages: ["users", "roles"] },
    { id: "templates", label: "Templates", icon: LayoutTemplate, pages: ["document-templates", "label-templates"] },
    { id: "audit", label: "Audit Trail", icon: ScrollText, pages: ["audit"] },
  ] },
];
export const MODULES_PATH = "/modules";
export const areaOfModule = (moduleId: string) => AREAS.find((a) => a.modules.includes(moduleId));

/** Area of the page on screen; a master data page that is not in the menu (Die Cut Master) is still Core. */
export const areaOfPath = (pathname: string) => areaOfModule(locateNav(pathname)?.module.id ?? (pathname.startsWith("/master-data/") ? "master-data" : ""));

/** The dashboard of MES. Every other area calls its own "Dashboard" (user request 2026-12-24). */
export const DASHBOARD = { label: "Production Whiteboard", path: "/", icon: LayoutDashboard };
export const JOURNEYS = { label: "User Journeys", path: "/flows", icon: Route };

/** Tabs of the grouped menu item this list page belongs to (none on detail pages). */
export function groupTabs(pathname: string, can: (key: string) => boolean): NavPage[] {
  const loc = locateNav(pathname);
  if (!loc?.page.group || loc.page.path !== pathname) return [];
  return loc.module.pages.filter((p) => p.group === loc.page.group && canSeePage(p, can));
}

export const PHASE_NAMES: Record<number, string> = {
  1: "Phase 1 – System Foundation",
  2: "Phase 2 – BOM",
  3: "Phase 3 – Planning",
  4: "Phase 4 – Shopfloor",
  5: "Phase 5 – QC",
  6: "Phase 6 – Integration and Reporting",
};

/** Module + page for a pathname (most specific match). */
export function locateNav(pathname: string) {
  let best: { module: NavModule; page: NavPage } | null = null;
  for (const module of NAV_MODULES) {
    for (const page of module.pages) {
      if (pathname === page.path || (!page.exact && pathname.startsWith(page.path + "/"))) {
        if (!best || page.path.length > best.page.path.length) best = { module, page };
      }
    }
  }
  return best;
}
