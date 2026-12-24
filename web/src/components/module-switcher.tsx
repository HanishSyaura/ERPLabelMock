import { Check, House, LayoutGrid, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { AREAS, areaOfPath, canSeePage, DASHBOARD, MODULES_PATH, NAV_MODULES, type Area, type NavModule } from "@/config/navigation";
import { cn } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { PopLabel, PopMenu } from "./pop-menu";

/** Modules and pages the signed-in user may see. */
export function useVisibleModules(): NavModule[] {
  const { can } = useAuth();
  return NAV_MODULES.map((m) => ({ ...m, pages: m.pages.filter((p) => canSeePage(p, can)) })).filter((m) => m.pages.length > 0);
}

/** First page of an area the user may open; that is its dashboard (the Production Whiteboard for MES, open to everybody). */
export const areaEntry = (a: Area, modules: NavModule[]) =>
  a.comingSoon ? null : a.id === "mes" ? DASHBOARD.path : (modules.find((m) => a.modules.includes(m.id))?.pages[0]?.path ?? null);

/** An area's icon on its own colour. */
export function AreaTile({ area }: { area: Pick<Area, "id" | "icon"> }) {
  return (
    <span data-area={area.id} className="mesh mesh-tile" aria-hidden>
      <area.icon className="size-4" />
    </span>
  );
}

/** Round button in the header: go to another module from any page. */
export function ModuleSwitcher() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { pathname } = useLocation();
  const modules = useVisibleModules();
  const home = pathname === MODULES_PATH;
  const here = home ? null : (areaOfPath(pathname)?.id ?? (pathname === DASHBOARD.path ? "mes" : null));
  const close = () => setAnchor(null);
  const Icon = home ? House : LayoutGrid;

  const row = (key: string, to: string, tile: { id: Area["id"]; icon: LucideIcon }, label: string, text: string, on: boolean) => (
    <Link key={key} to={to} onClick={close} aria-current={on ? "true" : undefined} className={cn("flex items-center gap-3 rounded-lg p-2 hover:bg-neutral-soft", on && "bg-base-200")}>
      <AreaTile area={tile} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8125rem] font-semibold">{label}</span>
        <span className="block truncate text-xs text-muted">{text}</span>
      </span>
      {on && <Check className="size-4 shrink-0 text-primary" />}
    </Link>
  );

  return (
    <>
      <button type="button" className="btn btn-circle border-0 bg-neutral-soft shadow-none" aria-label="Modules" aria-haspopup="dialog" aria-expanded={!!anchor} title="Go to another module" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <Icon className="size-4" />
      </button>
      {anchor && (
        <PopMenu anchor={anchor} onClose={close} label="Go to" className="w-76">
          <PopLabel>Go to</PopLabel>
          {row("home", MODULES_PATH, { id: "configuration", icon: LayoutGrid }, "Home", "All modules and your dashboard", home)}
          <div className="my-1 border-t border-line" />
          {AREAS.map((a) => {
            const to = areaEntry(a, modules);
            return to && row(a.id, to, a, a.label, a.summary, here === a.id);
          })}
        </PopMenu>
      )}
    </>
  );
}
