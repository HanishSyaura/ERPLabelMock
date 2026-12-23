import { ArrowRight, KeyRound, ScanLine } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { DataTable, EmptyState } from "@/components/common";
import { areaEntry, AreaTile, useVisibleModules } from "@/components/module-switcher";
import { AREAS, areaOfModule, DASHBOARD, JOURNEYS, type Area, type NavPage } from "@/config/navigation";
import { recentPages } from "@/lib/recent-pages";
import { cn, formatDateTime } from "@/lib/utils";
import { useAuth } from "@/stores/auth";

/** "Just now", "5 min ago", then the date and time. */
const ago = (at: number) => {
  const min = Math.floor((Date.now() - at) / 60_000);
  return min < 1 ? "Just now" : min < 60 ? `${min} min ago` : formatDateTime(new Date(at));
};
const greeting = (hour: number) => (hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");

function AreaCard({ area, to }: { area: Area; to: string | null }) {
  const body = (
    <>
      <span className="area-icon"><area.icon className="size-5" /></span>
      <span>
        <span className="block font-display text-lg leading-tight font-semibold tracking-tight">{area.label}</span>
        <span className={cn("mt-0.5 line-clamp-2 block text-xs", !to && "text-muted")}>{area.comingSoon ? "Coming soon" : to ? area.summary : "No access. Ask an administrator."}</span>
      </span>
    </>
  );
  if (!to)
    return (
      <div data-area={area.id} aria-disabled="true" className="area-card is-off">
        {body}
      </div>
    );
  return (
    <Link to={to} data-area={area.id} className="area-card mesh">
      {body}
    </Link>
  );
}

/** Choose a module: Core, Purchase, Sales, MES, WMS, Configuration. */
export function ModulesPage() {
  const { session, can } = useAuth();
  const navigate = useNavigate();
  const modules = useVisibleModules();
  const now = new Date();
  const [recent] = useState(() => recentPages(session?.user.id ?? ""));
  const pages = new Map(modules.flatMap((m) => m.pages.map((p) => [p.id, { page: p, area: areaOfModule(m.id) }] as const)));
  const rows = recent.flatMap((r) => {
    const hit = pages.get(r.id);
    return hit ? [{ ...hit, at: r.at }] : [];
  });
  const pill = "btn btn-sm h-9 rounded-full border-edge bg-base-100 px-4 font-medium shadow-none";

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-2xl leading-tight font-semibold tracking-[-0.03em] sm:text-[1.875rem]">
          {greeting(now.getHours())}, {session?.user.fullName}
        </h1>
        <p className="mt-1 text-sm text-muted">{now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
      </div>

      <section aria-labelledby="modules-title">
        <h2 id="modules-title" className="mb-3 font-display text-xl font-semibold tracking-tight">Modules</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
          {AREAS.map((a) => <AreaCard key={a.id} area={a} to={areaEntry(a, modules)} />)}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link to={JOURNEYS.path} className={pill}><JOURNEYS.icon className="size-4" /> {JOURNEYS.label}</Link>
          {can("shopfloor.handheld") && <a href="/hh" target="_blank" rel="noreferrer" className={pill}><ScanLine className="size-4" /> Handheld app</a>}
          <Link to="/account/password" className={pill}><KeyRound className="size-4" /> Change password</Link>
        </div>
      </section>

      <section aria-labelledby="dashboards-title">
        <h2 id="dashboards-title" className="mb-3 font-display text-xl font-semibold tracking-tight">Dashboards</h2>
        <Link to={DASHBOARD.path} className="card card-border flex-row items-center gap-4 border-edge bg-base-100 p-4 shadow-xs hover:bg-base-200 md:max-w-xl">
          <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-neutral-soft text-muted"><DASHBOARD.icon className="size-7" /></span>
          <span className="min-w-0">
            <span className="block font-semibold">{DASHBOARD.label}</span>
            <span className="block text-sm text-muted">Job Orders, machines, material and quality, live</span>
            <span className="mt-1 flex items-center gap-1 text-sm font-medium text-primary">Open dashboard <ArrowRight className="size-4" /></span>
          </span>
        </Link>
      </section>

      <section aria-labelledby="recent-title">
        <h2 id="recent-title" className="mb-3 font-display text-xl font-semibold tracking-tight">Recently opened</h2>
        <DataTable<{ page: NavPage; area: Area | undefined; at: number }>
          rows={rows}
          rowKey={(r) => r.page.id}
          onRowClick={(r) => navigate(r.page.path)}
          empty={<EmptyState title="Nothing opened yet" description="Pages you open are listed here, in this browser." />}
          columns={[
            { key: "page", header: "Page", cell: (r) => <span className="flex items-center gap-3 font-medium">{r.area && <AreaTile area={r.area} />}{r.page.label}</span> },
            { key: "area", header: "Module", cell: (r) => r.area?.label ?? "" },
            { key: "at", header: "Last opened", cell: (r) => <span title={formatDateTime(new Date(r.at))}>{ago(r.at)}</span> },
          ]}
        />
      </section>
    </div>
  );
}
