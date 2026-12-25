import type { ReactNode } from "react";
import type { Section } from "@/components/dashboard";
import { canSeePage, CORE_HOME, DASHBOARD, NAV_MODULES, type AreaId } from "@/config/navigation";
import { CoreChanges, CoreCounts, CoreNeedsAction, type Overview } from "@/pages/core-home";
import { SECTIONS as WHITEBOARD, type Dash } from "@/pages/dashboard";
import {
  ConfigurationAttention, ConfigurationChanges, ConfigurationFigures, ConfigurationRoles, SalesDeliveries, SalesFigures, SalesToIssue, WmsFigures, WmsPurchases, WmsRequests,
  type ConfigurationDash, type SalesDash, type WmsDash,
} from "./area-sections";

/**
 * One dashboard per module (user request 2026-12-24): MES has the Production
 * Whiteboard, the others a page called Dashboard. The Home page shows any of
 * these sections, so a section added here can be chosen there too.
 */
export interface DashSection extends Section {
  /** On the Home page until the user chooses. */
  onHome?: boolean;
  /** Null = the server sent nothing for it (no permission) or there is nothing in it. */
  render: (data: never) => ReactNode | null;
}
export interface DashSource {
  id: AreaId;
  name: string;
  path: string;
  about: string;
  /** API path of its data. */
  url: string;
  queryKey: string[];
  visible: (can: (key: string) => boolean) => boolean;
  sections: DashSection[];
}
interface SectionOf<T> extends Omit<DashSection, "render"> {
  render: (data: T) => ReactNode | null;
}
/** Ties the sections of a dashboard to the data its API path answers with. */
const source = <T,>(x: Omit<DashSource, "sections"> & { sections: SectionOf<T>[] }): DashSource => x as DashSource;
const page = (id: string) => NAV_MODULES.flatMap((m) => m.pages).find((p) => p.id === id)!;
const onPage = (id: string) => ({ path: page(id).path, visible: (can: (key: string) => boolean) => canSeePage(page(id), can) });

export const DASHBOARDS: DashSource[] = [
  source<Overview>({
    id: "core", name: "Core Dashboard", about: "All master data: how much there is, what is missing and what changed last.", ...onPage(CORE_HOME.id), url: "/master-data/overview", queryKey: ["master-data", "overview"],
    sections: [
      { id: "counts", title: "Records", about: "How many records each master has", render: (d) => <CoreCounts masters={d.masters} /> },
      { id: "attention", title: "Needs action", about: "Master data that is missing and stops other work", half: true, onHome: true, render: (d) => <CoreNeedsAction items={d.attention} /> },
      { id: "changes", title: "Latest changes", about: "Master data added or changed last", half: true, render: (d) => <CoreChanges rows={d.changes} /> },
    ],
  }),
  source<SalesDash>({
    id: "sales", name: "Sales Dashboard", about: "Drafts to finish, deliveries by date and delivery orders to issue.", ...onPage("sales-dashboard"), url: "/dashboard/sales", queryKey: ["dashboard", "sales"],
    sections: [
      { id: "figures", title: "Key figures", about: "Drafts, deliveries in production, delivery orders", onHome: true, render: (d) => <SalesFigures d={d} /> },
      { id: "deliveries", title: "Next deliveries", about: "Sales order lines in production by delivery date", half: true, render: (d) => (d.orders ? <SalesDeliveries o={d.orders} /> : null) },
      { id: "to-issue", title: "Delivery orders to issue", about: "Drafts made by direct delivery labels", half: true, render: (d) => (d.deliveries ? <SalesToIssue x={d.deliveries} /> : null) },
    ],
  }),
  source<Dash>({
    id: "mes", name: DASHBOARD.label, about: "Orders, machines, material and quality, live.", path: DASHBOARD.path, visible: () => true, url: "/dashboard?period=today", queryKey: ["dashboard", "today", ""],
    sections: WHITEBOARD.map(({ render, ...x }) => ({ ...x, onHome: x.id === "kpis", render: (d) => render({ d, period: "today", filtered: false }) })),
  }),
  source<WmsDash>({
    id: "wms", name: "WMS Dashboard", about: "Material requests to act on, lots waiting for IQC and what suppliers still owe.", ...onPage("wms-dashboard"), url: "/dashboard/wms", queryKey: ["dashboard", "wms"],
    sections: [
      { id: "figures", title: "Key figures", about: "Requests by status, lots, purchase requests, cartons", onHome: true, render: (d) => <WmsFigures d={d} /> },
      { id: "requests", title: "Material requests to act on", about: "Not ready yet, the order needed first on top", half: true, render: (d) => <WmsRequests r={d.requests} /> },
      { id: "purchases", title: "Waiting for the supplier", about: "Purchase requests not fully received", half: true, render: (d) => <WmsPurchases p={d.purchaseRequests} /> },
    ],
  }),
  source<ConfigurationDash>({
    id: "configuration", name: "Configuration Dashboard", about: "Users, roles, templates, failed sign-ins and the latest changes.", ...onPage("configuration-dashboard"), url: "/dashboard/configuration", queryKey: ["dashboard", "configuration"],
    sections: [
      { id: "figures", title: "Key figures", about: "Users, sign-ins and templates", render: (d) => <ConfigurationFigures d={d} /> },
      { id: "attention", title: "Users who can't work", about: "Locked, or without an active role", half: true, onHome: true, render: (d) => (d.users ? <ConfigurationAttention u={d.users} /> : null) },
      { id: "roles", title: "Users per role", about: "Active users of each role", half: true, render: (d) => (d.roles ? <ConfigurationRoles roles={d.roles} /> : null) },
      { id: "changes", title: "Latest changes", about: "Users, roles and templates changed last", half: true, render: (d) => (d.changes ? <ConfigurationChanges rows={d.changes} /> : null) },
    ],
  }),
];
export const dashboardOf = (id: AreaId) => DASHBOARDS.find((x) => x.id === id)!;
