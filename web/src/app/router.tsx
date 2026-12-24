import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { createBrowserRouter, Navigate, Outlet, useLocation, useParams, type RouteObject } from "react-router";
import { LoadingState } from "@/components/common";
import { AppShell } from "@/components/layout";
import { MODULES_PATH, NAV_MODULES } from "@/config/navigation";
import { ChangePasswordPage, LoginPage } from "@/pages/auth-pages";
import { ForbiddenPage, NotBuiltPage, NotFoundPage } from "@/pages/general-pages";
import { ConfigurationDashboardPage, CoreDashboardPage, SalesDashboardPage, WmsDashboardPage } from "@/modules/dashboards/area-dashboard-page";
import { DashboardPage } from "@/pages/dashboard";
import { ModulesPage } from "@/pages/modules-page";
import { useAuth } from "@/stores/auth";

/** Code-split page: each module's pages load when first opened. */
function lazyNamed<M extends Record<string, unknown>>(load: () => Promise<M>, name: keyof M): ComponentType {
  const Lazy = lazy(async () => ({ default: (await load())[name] as ComponentType }));
  return function LazyPage() {
    return (
      <Suspense fallback={<LoadingState />}>
        <Lazy />
      </Suspense>
    );
  };
}

import { SHOW_CUSTOMER_APPROVAL, SHOW_SAMPLE } from "@/config/features";

const bom = () => import("@/modules/bom/bom-page");
const bomDetail = () => import("@/modules/bom/bom-detail-page");
const masters = () => import("@/modules/planning/masters-pages");
const orders = () => import("@/modules/planning/order-pages");
const material = () => import("@/modules/planning/material-pages");
const completion = () => import("@/modules/planning/completion-pages");
const monitor = () => import("@/modules/shopfloor/monitor-pages");
const routines = () => import("@/modules/shopfloor/routine-pages");
const handheld = () => import("@/modules/handheld/handheld-app");
const audit = () => import("@/modules/system/audit-page");
const roles = () => import("@/modules/system/roles-pages");
const users = () => import("@/modules/system/users-page");

const QuotationListPage = lazyNamed(() => import("@/modules/sales/quotation-pages"), "QuotationListPage");
const QuotationDetailPage = lazyNamed(() => import("@/modules/sales/quotation-pages"), "QuotationDetailPage");
const QuotationFormPage = lazyNamed(() => import("@/modules/sales/quotation-form"), "QuotationFormPage");
const SalesOrderListPage = lazyNamed(() => import("@/modules/sales/order-pages"), "SalesOrderListPage");
const SalesOrderDetailPage = lazyNamed(() => import("@/modules/sales/order-pages"), "SalesOrderDetailPage");
const SalesOrderFormPage = lazyNamed(() => import("@/modules/sales/order-form"), "SalesOrderFormPage");
const DeliveryListPage = lazyNamed(() => import("@/modules/sales/delivery-pages"), "DeliveryListPage");
const DeliveryDetailPage = lazyNamed(() => import("@/modules/sales/delivery-pages"), "DeliveryDetailPage");
const FinishedGoodsPage = lazyNamed(() => import("@/modules/wms/finished-page"), "FinishedGoodsPage");
const MaterialRequestListPage = lazyNamed(() => import("@/modules/wms/request-pages"), "MaterialRequestListPage");
const MaterialRequestDetailPage = lazyNamed(() => import("@/modules/wms/request-pages"), "MaterialRequestDetailPage");
const StockPage = lazyNamed(() => import("@/modules/wms/stock-page"), "StockPage");
const PurchaseRequestListPage = lazyNamed(() => import("@/modules/wms/pr-pages"), "PurchaseRequestListPage");
const PurchaseRequestDetailPage = lazyNamed(() => import("@/modules/wms/pr-pages"), "PurchaseRequestDetailPage");
const MasterCardHomePage = lazyNamed(bom, "MasterCardHomePage");
const BomDetailPage = lazyNamed(bomDetail, "BomDetailPage");
const ProductDetailPage = lazyNamed(() => import("@/modules/bom/product-detail-page"), "ProductDetailPage");
const MasterCardPage = lazyNamed(() => import("@/modules/bom/master-card-pages"), "MasterCardPage");
const ProductOnboardingPage = lazyNamed(() => import("@/modules/bom/onboarding-journey"), "ProductOnboardingPage");
const MachinePage = lazyNamed(masters, "MachinePage");
const MachineCategoryPage = lazyNamed(masters, "MachineCategoryPage");
const ProcessPage = lazyNamed(masters, "ProcessPage");
const ShiftCalendarPage = lazyNamed(() => import("@/modules/planning/capacity-pages"), "ShiftCalendarPage");
const PjoListPage = lazyNamed(orders, "PjoListPage");
const PjoDetailPage = lazyNamed(orders, "PjoDetailPage");
const FinishOrderJourney = lazyNamed(() => import("@/modules/planning/finish-journey"), "FinishOrderJourney");
const IssueMaterialJourney = lazyNamed(() => import("@/modules/planning/issue-journey"), "IssueMaterialJourney");
const IqcReceivingJourney = lazyNamed(() => import("@/modules/qc/iqc-journey"), "IqcReceivingJourney");
const NewPjoJourneyPage = lazyNamed(() => import("@/modules/planning/new-pjo-journey"), "NewPjoJourneyPage");
const MachineSchedulePage = lazyNamed(() => import("@/modules/planning/schedule-page"), "MachineSchedulePage");
const HandheldDevicePage = lazyNamed(masters, "HandheldDevicePage");
const LabelTemplatesPage = lazyNamed(() => import("@/modules/labels/templates-page"), "LabelTemplatesPage");
const JobOrderDetailPage = lazyNamed(orders, "JobOrderDetailPage");
const MrsListPage = lazyNamed(material, "MrsListPage");
const MrsDetailPage = lazyNamed(material, "MrsDetailPage");
const MaterialMovementPage = lazyNamed(material, "MaterialMovementPage");
const CompletionDetailPage = lazyNamed(completion, "CompletionDetailPage");
const MachineOutputControlPage = lazyNamed(monitor, "MachineOutputControlPage");
const RoutineMasterPage = lazyNamed(routines, "RoutineMasterPage");
const HandheldShell = lazyNamed(() => import("@/modules/handheld/shell"), "HandheldShell");
const HandheldHome = lazyNamed(() => import("@/modules/handheld/handheld-home"), "HandheldHome");
const HandheldModule = lazyNamed(() => import("@/modules/handheld/handheld-home"), "HandheldModule");
const HandheldIqc = lazyNamed(() => import("@/modules/handheld/handheld-quality"), "HandheldIqc");
const HandheldOqc = lazyNamed(() => import("@/modules/handheld/handheld-quality"), "HandheldOqc");
const HandheldMachine = lazyNamed(handheld, "HandheldMachine");
const HandheldWorkOrder = lazyNamed(handheld, "HandheldWorkOrder");
const HandheldChangeMachine = lazyNamed(handheld, "HandheldChangeMachine");
const HandheldChanges = lazyNamed(() => import("@/modules/handheld/handheld-changes"), "HandheldChanges");
const HandheldRolls = lazyNamed(() => import("@/modules/handheld/handheld-floor"), "HandheldRolls");
const HandheldHandover = lazyNamed(() => import("@/modules/handheld/handheld-handover"), "HandheldHandover");
const HandheldMaterial = lazyNamed(() => import("@/modules/handheld/handheld-material"), "HandheldMaterial");
const AuditPage = lazyNamed(audit, "AuditPage");
const DocumentTemplatesPage = lazyNamed(() => import("@/modules/documents/templates-page"), "DocumentTemplatesPage");
const RolesPage = lazyNamed(roles, "RolesPage");
const RoleDetailPage = lazyNamed(roles, "RoleDetailPage");
const UsersPage = lazyNamed(users, "UsersPage");
const partPages = () => import("@/modules/master-data/part-pages");
const ProductMasterPage = lazyNamed(partPages, "ProductMasterPage");
const PartGroupPage = lazyNamed(partPages, "PartGroupPage");
const PartCategoryPage = lazyNamed(partPages, "PartCategoryPage");
const PartDetailPage = lazyNamed(partPages, "PartDetailPage");
const NewPartJourney = lazyNamed(() => import("@/modules/master-data/part-journey"), "NewPartJourney");
const qcInsp = () => import("@/modules/qc/inspection-pages");
const qcMasters = () => import("@/modules/qc/master-pages");
const IqcPage = lazyNamed(qcInsp, "IqcPage");
const OqcPage = lazyNamed(qcInsp, "OqcPage");
const IqcDetailPage = lazyNamed(qcInsp, "IqcDetailPage");
const OqcDetailPage = lazyNamed(qcInsp, "OqcDetailPage");
const DefectMasterPage = lazyNamed(qcMasters, "DefectMasterPage");
const InspectionTemplatePage = lazyNamed(qcMasters, "InspectionTemplatePage");
const ShippingLabelPage = lazyNamed(() => import("@/modules/qc/label-pages"), "ShippingLabelPage");
const DieCutPage = lazyNamed(() => import("@/modules/master-data/die-cut-page"), "DieCutPage");
const PrintToolPage = lazyNamed(() => import("@/modules/master-data/print-tool-page"), "PrintToolPage");
const EpcPage = lazyNamed(() => import("@/modules/planning/epc-page"), "EpcPage");
const inkPages = () => import("@/modules/planning/ink-pages");
const InkBatchPage = lazyNamed(inkPages, "InkBatchPage");
const InkBatchDetailPage = lazyNamed(inkPages, "InkBatchDetailPage");
const CustomerApprovalPage = lazyNamed(() => import("@/modules/bom/approval-page"), "CustomerApprovalPage");
const SampleRequestPage = lazyNamed(() => import("@/modules/sample/sample-page"), "SampleRequestPage");
const SampleDetailPage = lazyNamed(() => import("@/modules/sample/sample-page"), "SampleDetailPage");
const ShiftHandoverPage = lazyNamed(() => import("@/modules/shopfloor/handover-page"), "ShiftHandoverPage");
const RollPage = lazyNamed(() => import("@/modules/shopfloor/roll-page"), "RollPage");
const MaintenancePage = lazyNamed(() => import("@/modules/shopfloor/maintenance-page"), "MaintenancePage");
const ipqcPages = () => import("@/modules/qc/process-inspection-pages");
const ProcessInspectionPage = lazyNamed(ipqcPages, "ProcessInspectionPage");
const ProcessInspectionDetailPage = lazyNamed(ipqcPages, "ProcessInspectionDetailPage");
const ncrPages = () => import("@/modules/qc/ncr-pages");
const NcrListPage = lazyNamed(ncrPages, "NcrListPage");
const NcrDetailPage = lazyNamed(ncrPages, "NcrDetailPage");
const reportPages = () => import("@/modules/reports/report-pages");
const ReportsPage = lazyNamed(reportPages, "ReportsPage");
const TraceabilityPage = lazyNamed(reportPages, "TraceabilityPage");
const colourPages = () => import("@/modules/master-data/colour-standard-pages");
const ColourStandardListPage = lazyNamed(colourPages, "ColourStandardListPage");
const ColourStandardDetailPage = lazyNamed(colourPages, "ColourStandardDetailPage");
const ReasonCodePage = lazyNamed(() => import("@/modules/master-data/master-data-pages"), "ReasonCodePage");
const refPages = () => import("@/modules/master-data/reference-pages");
const UnitOfMeasurePage = lazyNamed(refPages, "UnitOfMeasurePage");
const CustomerMasterPage = lazyNamed(refPages, "CustomerMasterPage");
const SupplierMasterPage = lazyNamed(refPages, "SupplierMasterPage");
const EndUserMasterPage = lazyNamed(refPages, "EndUserMasterPage");
const WarehouseMasterPage = lazyNamed(refPages, "WarehouseMasterPage");

/**
 * Page id -> component for built menu pages. Every other menu page renders
 * NotBuiltPage until its phase is delivered.
 */
export const PAGE_REGISTRY: Record<string, ComponentType> = {
  "master-card": MasterCardHomePage,
  "production-job-order": PjoListPage,
  "machine-schedule": MachineSchedulePage,
  "handheld-device": HandheldDevicePage,
  "label-templates": LabelTemplatesPage,
  "material-requisition-sheet": MrsListPage,
  "material-movement": MaterialMovementPage,
  "core-home": CoreDashboardPage,
  "sales-dashboard": SalesDashboardPage,
  "wms-dashboard": WmsDashboardPage,
  "configuration-dashboard": ConfigurationDashboardPage,
  "product-master": ProductMasterPage,
  "part-group-master": PartGroupPage,
  "part-category-master": PartCategoryPage,
  "die-cut-master": DieCutPage,
  "colour-standard-master": ColourStandardListPage,
  "defect-master": DefectMasterPage,
  "inspection-template": InspectionTemplatePage,
  "iqc-check-in-out": IqcPage,
  "oqc-check-in-out": OqcPage,
  "shipping-label": ShippingLabelPage,
  "reason-code": ReasonCodePage,
  "unit-of-measure": UnitOfMeasurePage,
  "customer-master": CustomerMasterPage,
  "supplier-master": SupplierMasterPage,
  "end-user-master": EndUserMasterPage,
  "warehouse-master": WarehouseMasterPage,
  machine: MachinePage,
  "shift-calendar": ShiftCalendarPage,
  "machine-category": MachineCategoryPage,
  process: ProcessPage,
  "routine-master": RoutineMasterPage,
  "machine-output-control": MachineOutputControlPage,
  "print-tool-master": PrintToolPage,
  "ink-batch": InkBatchPage,
  "machine-maintenance": MaintenancePage,
  "customer-approval": CustomerApprovalPage,
  "sample-request": SampleRequestPage,
  "shift-handover": ShiftHandoverPage,
  "roll-tracking": RollPage,
  epc: EpcPage,
  "in-process-inspection": ProcessInspectionPage,
  ncr: NcrListPage,
  reports: ReportsPage,
  traceability: TraceabilityPage,
  quotation: QuotationListPage,
  "sales-order": SalesOrderListPage,
  "delivery-order": DeliveryListPage,
  "material-request": MaterialRequestListPage,
  "wms-stock": StockPage,
  "finished-goods": FinishedGoodsPage,
  "purchase-request": PurchaseRequestListPage,
  users: UsersPage,
  roles: RolesPage,
  audit: AuditPage,
  "document-templates": DocumentTemplatesPage,
};

/** Non-menu routes (detail, create, edit): [path, required permission, component]. */
const FlowsPage = lazyNamed(() => import("@/pages/flows-page"), "FlowsPage");
const FlowPage = lazyNamed(() => import("@/modules/flows/flow-page"), "FlowPage");

const MODULE_ROUTES: [string, string, ComponentType][] = [
  ["/bom/:id", "bom.view", BomDetailPage],
  ["/bom/products/:id", "bom.view", ProductDetailPage],
  ["/bom/master-card/:id", "bom.view", MasterCardPage],
  ...(SHOW_SAMPLE ? ([["/sample/sample-request/:id", "sample.view", SampleDetailPage]] as [string, string, ComponentType][]) : []),
  ["/bom/new-product", "bom.product.manage", ProductOnboardingPage],
  ["/master-data/product-master/new", "bom.material.manage", NewPartJourney],
  ["/master-data/product-master/:id", "bom.view", PartDetailPage],
  // Not in the menu (user request 2026-12-23): dies are kept from the Master data setup journey.
  ["/master-data/die-cut-master", "planning.master.view", DieCutPage],
  ["/master-data/colour-standard-master/:id", "qc.colour.view", ColourStandardDetailPage],
  ["/planning/production-job-order/new", "planning.pjo.create", NewPjoJourneyPage],
  ["/planning/production-job-order/:id/finish", "planning.pjo.view", FinishOrderJourney],
  ["/planning/material-requisition-sheet/issue", "planning.mrs.issue", IssueMaterialJourney],
  ["/qc/iqc-check-in-out/receive", "qc.iqc.inspect", IqcReceivingJourney],
  ["/planning/production-job-order/:id", "planning.pjo.view", PjoDetailPage],
  ["/planning/job-order/:id", "planning.jo.view", JobOrderDetailPage],
  ["/planning/material-requisition-sheet/:id", "planning.mrs.view", MrsDetailPage],
  ["/planning/production-order-complete-utility/:id", "planning.pjo.view", CompletionDetailPage],
  ["/qc/iqc-check-in-out/:id", "qc.iqc.view", IqcDetailPage],
  ["/qc/oqc-check-in-out/:id", "qc.oqc.view", OqcDetailPage],
  ["/qc/in-process-inspection/:id", "qc.ipqc.view", ProcessInspectionDetailPage],
  ["/qc/ncr/:id", "qc.ncr.view", NcrDetailPage],
  ["/planning/ink-batch/:id", "planning.ink.view", InkBatchDetailPage],
  ["/sales/quotation/new", "sales.quotation.manage", QuotationFormPage],
  ["/sales/quotation/:id/edit", "sales.quotation.manage", QuotationFormPage],
  ["/sales/quotation/:id", "sales.quotation.view", QuotationDetailPage],
  ["/sales/order/new", "sales.order.manage", SalesOrderFormPage],
  ["/sales/order/:id/edit", "sales.order.manage", SalesOrderFormPage],
  ["/sales/order/:id", "sales.order.view", SalesOrderDetailPage],
  ["/sales/delivery-order/:id", "sales.delivery.view", DeliveryDetailPage],
  ["/wms/material-request/:id", "wms.view", MaterialRequestDetailPage],
  ["/wms/purchase-request/:id", "wms.view", PurchaseRequestDetailPage],
  ["/system/roles/:id", "system.roles.view", RoleDetailPage],
];

function OldPartRedirect() {
  const { id } = useParams();
  return <Navigate to={`/master-data/product-master/${id}${useLocation().search}`} replace />;
}
/** The Job Order list and Daily Job Information (its day and section, see `dailyTarget`) are part of Production Job Order; the old schedule tab is Machine Schedule. */
function JobOrderListRedirect({ tab }: { tab?: string }) {
  const next = new URLSearchParams(useLocation().search);
  if (next.get("tab") === "schedule") return <Navigate to="/planning/machine-schedule" replace />;
  if (tab) next.set("tab", tab);
  const status = next.get("status");
  if (status) (next.set("jobStatus", status), next.delete("status"));
  return <Navigate to={`/planning/production-job-order?${next.toString()}`} replace />;
}

function RequireAuth() {
  const { session, loading, signedOut } = useAuth();
  const location = useLocation();
  if (loading) return <LoadingState label="Checking your session…" />;
  if (!session) return <Navigate to="/login" replace state={signedOut ? null : { from: location.pathname + location.search }} />;
  // Forced change: full-screen page, nothing else reachable until done.
  if (session.user.mustChangePassword) return <ChangePasswordPage />;
  return <Outlet />;
}

function RequirePermission({ permission, any, children }: { permission: string; any?: string[]; children: ReactNode }) {
  const { can } = useAuth();
  return (any ? any.some(can) : can(permission)) ? children : <ForbiddenPage />;
}

const menuRoutes: RouteObject[] = NAV_MODULES.flatMap((m) =>
  m.pages.map((page) => {
    const Page = PAGE_REGISTRY[page.id];
    return {
      path: page.path,
      element: <RequirePermission permission={page.permission} any={page.anyPermission}>{Page && page.built ? <Page /> : <NotBuiltPage page={page} />}</RequirePermission>,
    };
  }),
);

/**
 * Every page of the desktop app (menu pages, detail / create pages, old paths).
 * Shared by the app router and the user journeys, which open a record inside the
 * journey (web/src/modules/flows/shell.tsx JourneyFrame) instead of leaving it.
 */
export const PAGE_ROUTES: RouteObject[] = [
  ...menuRoutes,
  ...MODULE_ROUTES.map(([path, permission, Page]) => ({
    path,
    element: (
      <RequirePermission permission={permission}>
        <Page />
      </RequirePermission>
    ),
  })),
  // Old menu paths (before the Master Data module).
  ...[
    ["/planning/machine", "/master-data/machine"],
    ["/planning/machine-category", "/master-data/machine-category"],
    ["/planning/process", "/master-data/process"],
    ["/shopfloor/routine-master", "/master-data/routine-master"],
    ["/shopfloor/production-routine-master", "/master-data/routine-master"],
    ["/master-data/production-routine-master", "/master-data/routine-master"],
    ["/qc/defect-master", "/master-data/defect-master"],
    // Bill of Material + Master Card list became one Master Card page.
    ["/bom/master-card", "/bom"],
    ...(SHOW_CUSTOMER_APPROVAL ? [] : [["/bom/customer-approval", "/bom"]]),
    ...(SHOW_SAMPLE ? [] : [["/sample/*", "/"]]),
    ["/master-data/material", "/master-data/product-master"],
    // Product Master became Product Master (2026-12-23).
    ["/master-data/part-master", "/master-data/product-master"],
    ["/master-data/part-master/new", "/master-data/product-master/new"],
    ["/planning/pre-plan", "/planning/production-job-order?stage=planned"],
    ["/planning/mrs-additional-issued", "/planning/material-movement?type=ADDITIONAL_ISSUE"],
    ["/shopfloor/mrs-return", "/planning/material-movement?type=RETURN"],
    ["/shopfloor/mrs-reject", "/planning/material-movement?type=REJECT"],
    ["/shopfloor/scrap-bad-material", "/planning/material-movement?type=SCRAP"],
    ["/planning/production-order-complete-utility", "/planning/production-job-order?stage=to_finish"],
    ["/shopfloor/wip-check-in-out", "/shopfloor/machine-output-control?tab=history"],
  ].map(([from, to]) => ({ path: from, element: <Navigate to={to!} replace /> })),
  { path: "/master-data/part-master/:id", element: <OldPartRedirect /> },
  { path: "/planning/daily-job-information", element: <JobOrderListRedirect tab="daily" /> },
  // One order, one job (user request 2026-12-24): no Job Order menu any more.
  { path: "/planning/job-order", element: <JobOrderListRedirect /> },
];

export const router = createBrowserRouter([
  { path: "/login", element: <LoginPage /> },
  // Handheld app: own mobile shell and sign-in, same API and rules.
  {
    path: "/hh",
    element: <HandheldShell />,
    children: [
      { index: true, element: <HandheldHome /> },
      { path: "module/:moduleId", element: <HandheldModule /> },
      { path: "qc/iqc", element: <HandheldIqc /> },
      { path: "qc/oqc", element: <HandheldOqc /> },
      { path: "changes", element: <HandheldChanges /> },
      { path: "rolls", element: <HandheldRolls /> },
      { path: "handover", element: <HandheldHandover /> },
      { path: "m/:machineId", element: <HandheldMachine /> },
      { path: "m/:machineId/wo/:woNo", element: <HandheldWorkOrder /> },
      { path: "m/:machineId/change/:woProcessId", element: <HandheldChangeMachine /> },
      { path: "material/:type", element: <HandheldMaterial /> },
    ],
  },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppShell />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: MODULES_PATH, element: <ModulesPage /> },
          { path: "/account/password", element: <ChangePasswordPage /> },
          // User journeys: a guide over the real pages, open to every signed-in user.
          { path: "/flows", element: <FlowsPage /> },
          { path: "/flows/:id", element: <FlowPage /> },
          ...PAGE_ROUTES,
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);
