import { ClipboardCheck, Clock, FileText, History, KeyRound, LayoutTemplate, Package, PackageCheck, PackageSearch, ShoppingCart, Truck, UserCheck, Users, Warehouse } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { FigureCards, type Figure } from "@/components/dashboard";
import { StatusBadge } from "@/components/status";
import { Badge, Card, type Tone } from "@/components/ui";
import { formatDate, formatDateTime, formatQty, humanize } from "@/lib/utils";

/** Sections of the Sales, WMS and Configuration dashboards; data and rules: documents/area-dashboards.routes.ts. */
const List = ({ title, to, all, empty, children }: { title: string; to: string; all: string; empty: string; children: ReactNode[] }) => (
  <Card title={title} actions={<Link to={to} className="shrink-0 text-sm text-primary hover:underline">{all}</Link>}>
    {children.length ? <ul className="-my-2 divide-y divide-line text-sm">{children}</ul> : <p className="text-sm text-muted">{empty}</p>}
  </Card>
);
const Row = ({ to, title, text, badge }: { to: string; title: ReactNode; text: ReactNode; badge?: ReactNode }) => (
  <li>
    <Link to={to} className="group flex items-center gap-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium group-hover:text-primary">{title}</span>
        <span className="block truncate text-xs text-muted">{text}</span>
      </span>
      {badge}
    </Link>
  </li>
);

// ----- Sales ------------------------------------------------------------------
export interface SalesDash {
  generatedAt: string;
  quotations?: { draft: number; issued: number };
  orders?: {
    draft: number; open: number; overdue: number; late: number; notSent: number;
    rows: { id: string; orderId: string; soNo: string; customer: string; partCode: string; quantity: string; uom: string; deliveryDate: string; urgent: boolean; pjoNo: string | null; estimatedEnd: string | null; state: keyof typeof LINE_STATE }[];
  };
  deliveries?: { draft: number; issuedToday: number; rows: { id: string; doNo: string; customerName: string | null; deliveryDate: string | null; cartons: number }[] };
}
const LINE_STATE = { OVERDUE: ["Overdue", "danger"], LATE: ["Ready too late", "warning"], NOT_SENT: ["Not in production", "warning"], ON_TIME: ["On time", "success"] } as const satisfies Record<string, readonly [string, Tone]>;

export function SalesFigures({ d }: { d: SalesDash }) {
  const { quotations: q, orders: o, deliveries: x } = d;
  const figures: (Figure | false | undefined)[] = [
    q && { icon: FileText, label: "Draft quotations", value: q.draft, hint: `${formatQty(q.issued)} issued`, to: "/sales/quotation?status=DRAFT" },
    o && { icon: Clock, label: "Sales orders not sent", value: o.draft, hint: "Drafts, not in production yet", to: "/sales/order?status=DRAFT", tone: "warning" },
    o && { icon: Package, label: "Deliveries in production", value: o.open, hint: `${formatQty(o.overdue)} overdue, ${formatQty(o.late)} ready too late`, to: "/sales/order?status=CONFIRMED", tone: o.overdue ? "danger" : undefined },
    x && { icon: Truck, label: "Delivery orders to issue", value: x.draft, hint: `${formatQty(x.issuedToday)} issued today`, to: "/sales/delivery-order?status=DRAFT", tone: "warning" },
  ];
  return <FigureCards figures={figures.filter((f): f is Figure => !!f)} />;
}
export const SalesDeliveries = ({ o }: { o: NonNullable<SalesDash["orders"]> }) => (
  <List title="Next deliveries" to="/sales/order?status=CONFIRMED" all="All sales orders" empty="No sales order in production.">
    {o.rows.map((r) => (
      <Row
        key={r.id}
        to={`/sales/order/${r.orderId}`}
        title={`${r.partCode}, ${r.customer}`}
        text={`${r.soNo}, ${formatQty(r.quantity)} ${r.uom}, deliver ${formatDate(r.deliveryDate)}${r.pjoNo ? `, ${r.pjoNo} ${r.estimatedEnd ? `ready ${formatDate(r.estimatedEnd)}` : "without an estimate"}` : ""}`}
        badge={<span className="flex shrink-0 gap-1">{r.urgent && <Badge tone="danger">Urgent</Badge>}<Badge tone={LINE_STATE[r.state][1]}>{LINE_STATE[r.state][0]}</Badge></span>}
      />
    ))}
  </List>
);
export const SalesToIssue = ({ x }: { x: NonNullable<SalesDash["deliveries"]> }) => (
  <List title="Delivery orders to issue" to="/sales/delivery-order?status=DRAFT" all="All drafts" empty="No draft delivery order.">
    {x.rows.map((r) => <Row key={r.id} to={`/sales/delivery-order/${r.id}`} title={`${r.doNo}${r.customerName ? `, ${r.customerName}` : ""}`} text={r.deliveryDate ? `Deliver ${formatDate(r.deliveryDate)}` : "No delivery date yet"} badge={<span className="shrink-0 text-xs tabular-nums">{r.cartons} {r.cartons === 1 ? "carton" : "cartons"}</span>} />)}
  </List>
);

// ----- WMS --------------------------------------------------------------------
export interface WmsDash {
  generatedAt: string;
  requests: { requested: number; short: number; waiting: number; ready: number; rows: { id: string; mrsNo: string; status: string; pjoNo: string; partCode: string; requiredDate: string | null }[] };
  stock: { available: number; qcHold: number; cartons: number };
  purchaseRequests: { open: number; partlyReceived: number; rows: { id: string; prNo: string; status: string; mrsNo: string; createdAt: string; waiting: { material: string; qty: string; uom: string }[] }[] };
}
export const WmsFigures = ({ d }: { d: WmsDash }) => (
  <FigureCards
    figures={[
      { icon: ClipboardCheck, label: "Requests to check", value: d.requests.requested, hint: "Stock not checked yet", to: "/wms/material-request?status=REQUESTED", tone: "warning" },
      { icon: PackageSearch, label: "Short of material", value: d.requests.short, hint: "No purchase request for the rest", to: "/wms/material-request?status=SHORT", tone: "danger" },
      { icon: Clock, label: "Waiting for material", value: d.requests.waiting, hint: "At the supplier or at IQC", to: "/wms/material-request?status=WAITING" },
      { icon: PackageCheck, label: "Material ready", value: d.requests.ready, hint: "Booked for the order", to: "/wms/material-request?status=READY", tone: "success" },
      { icon: Warehouse, label: "Lots in stock", value: d.stock.available, hint: "Available material lots", to: "/wms/stock?status=AVAILABLE" },
      { icon: ClipboardCheck, label: "Lots waiting for IQC", value: d.stock.qcHold, hint: "Can't be booked yet", to: "/wms/stock?status=QC_HOLD", tone: "warning" },
      { icon: ShoppingCart, label: "Purchase requests open", value: d.purchaseRequests.open, hint: `${formatQty(d.purchaseRequests.partlyReceived)} partly received`, to: "/wms/purchase-request?status=OPEN" },
      { icon: Package, label: "Cartons in stock", value: d.stock.cartons, hint: "Finished goods", to: "/wms/finished-goods" },
    ]}
  />
);
export const WmsRequests = ({ r }: { r: WmsDash["requests"] }) => (
  <List title="Material requests to act on" to="/wms/material-request?status=REQUESTED,SHORT,WAITING" all="All open requests" empty="No material request to act on.">
    {r.rows.map((m) => <Row key={m.id} to={`/wms/material-request/${m.id}`} title={`${m.mrsNo}, ${m.partCode}`} text={`${m.pjoNo}, ${m.requiredDate ? `required ${formatDate(m.requiredDate)}` : "no required date"}`} badge={<StatusBadge kind="wms" value={m.status} />} />)}
  </List>
);
export const WmsPurchases = ({ p }: { p: WmsDash["purchaseRequests"] }) => (
  <List title="Waiting for the supplier" to="/wms/purchase-request?status=OPEN,PARTIALLY_RECEIVED" all="All open requests" empty="Nothing on order.">
    {p.rows.map((x) => <Row key={x.id} to={`/wms/purchase-request/${x.id}`} title={`${x.prNo}, for ${x.mrsNo}`} text={x.waiting.map((l) => `${l.material} ${formatQty(l.qty)} ${l.uom}`).join(", ")} badge={<StatusBadge kind="purchaseRequest" value={x.status} />} />)}
  </List>
);

// ----- Configuration ----------------------------------------------------------
type Person = { id: string; username: string; fullName: string };
export interface ConfigurationDash {
  generatedAt: string;
  users?: { active: number; inactive: number; signedIn: number; noRole: Person[]; locked: Person[] };
  roles?: { id: string; name: string; users: number }[];
  failedSignIns?: number;
  templates?: { documents?: number; labels?: number };
  changes?: { id: string; page: keyof typeof CONFIG_PAGE; action: string; recordRef: string | null; occurredAt: string; userName: string | null }[];
}
const CONFIG_PAGE = {
  users: { label: "Users", path: "/system/users" },
  roles: { label: "Roles & Permissions", path: "/system/roles" },
  "document-templates": { label: "Document Templates", path: "/system/document-templates" },
  "label-templates": { label: "Label Templates", path: "/system/label-templates" },
};

export function ConfigurationFigures({ d }: { d: ConfigurationDash }) {
  const { users: u, templates: t } = d;
  const figures: (Figure | false | undefined)[] = [
    u && { icon: Users, label: "Active users", value: u.active, hint: `${formatQty(u.inactive)} inactive`, to: "/system/users?status=ACTIVE" },
    u && { icon: UserCheck, label: "Signed in now", value: u.signedIn, to: "/system/users" },
    d.failedSignIns !== undefined && { icon: KeyRound, label: "Failed sign-ins today", value: d.failedSignIns, to: `/system/audit?module=auth&result=DENIED&from=${new Date(d.generatedAt).toLocaleDateString("en-CA")}`, hint: "Refused or locked" },
    t?.documents !== undefined && { icon: LayoutTemplate, label: "Document templates", value: t.documents, hint: "Active", to: "/system/document-templates" },
    t?.labels !== undefined && { icon: LayoutTemplate, label: "Label templates", value: t.labels, hint: "Active", to: "/system/label-templates" },
  ];
  return <FigureCards figures={figures.filter((f): f is Figure => !!f)} />;
}
export function ConfigurationAttention({ u }: { u: NonNullable<ConfigurationDash["users"]> }) {
  const rows = [...u.locked.map((p) => ({ p, text: "Too many failed sign-ins: wait, or reset the password.", badge: "Locked", tone: "danger" as const })), ...u.noRole.map((p) => ({ p, text: "Can sign in but open nothing: assign an active role.", badge: "No role", tone: "warning" as const }))];
  return (
    <List title="Users who can't work" to="/system/users" all="All users" empty="Every active user has a role and can sign in.">
      {rows.map(({ p, text, badge, tone }) => <Row key={`${badge}${p.id}`} to={`/system/users?q=${encodeURIComponent(p.username)}`} title={`${p.fullName} (${p.username})`} text={text} badge={<Badge tone={tone}>{badge}</Badge>} />)}
    </List>
  );
}
export const ConfigurationRoles = ({ roles }: { roles: NonNullable<ConfigurationDash["roles"]> }) => (
  <List title="Users per role" to="/system/roles" all="All roles" empty="No active role.">
    {roles.map((r) => (
      <li key={r.id}>
        <Link to={`/system/roles/${r.id}`} className="group flex items-baseline gap-3 py-1.5">
          <span className="min-w-0 flex-1 truncate group-hover:text-primary">{r.name}</span>
          <span className="font-display font-semibold tabular-nums">{formatQty(r.users)}</span>
        </Link>
      </li>
    ))}
  </List>
);
export const ConfigurationChanges = ({ rows }: { rows: NonNullable<ConfigurationDash["changes"]> }) => (
  <Card title="Latest changes">
    {!rows.length ? <p className="text-sm text-muted">No changes yet.</p> : (
      <ol className="-my-2 divide-y divide-line">
        {rows.map((c) => (
          <li key={c.id}>
            <Link to={CONFIG_PAGE[c.page].path} className="group flex items-start gap-3 py-2">
              <History className="mt-0.5 size-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm"><span className="font-medium group-hover:text-primary">{c.recordRef ?? CONFIG_PAGE[c.page].label}</span> {humanize(c.action)}</span>
                <span className="block text-xs text-muted">{CONFIG_PAGE[c.page].label}, {c.userName ?? "System"}, {formatDateTime(c.occurredAt)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    )}
  </Card>
);
