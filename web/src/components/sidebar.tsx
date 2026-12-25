import { AlignJustify, ChevronDown, LayoutGrid, LayoutList, PanelLeftClose, PanelLeftOpen, ScanLine, Search, X, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { AREAS, areaOfPath, DASHBOARD, locateNav, type Area, type NavModule, type NavPage } from "@/config/navigation";
import { recentPages } from "@/lib/recent-pages";
import { cn } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useVisibleModules } from "./module-switcher";
import { PopItem, PopLabel, PopMenu } from "./pop-menu";

const SORTS = { menu: "Menu order", recent: "Recents", alpha: "Alphabetical" } as const;
const VIEWS = { list: ["List", LayoutList], compact: ["Compact", AlignJustify], grid: ["Grid", LayoutGrid] } as const satisfies Record<string, readonly [string, LucideIcon]>;
type Sort = keyof typeof SORTS;
type View = keyof typeof VIEWS;

/** A choice kept in this browser. */
function useKept<T extends string>(key: string, allowed: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key) as T | null;
      return v && allowed.includes(v) ? v : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      /* storage unavailable: kept until the page is reloaded */
    }
  };
  return [value, set] as const;
}

export function useSidebarCollapsed() {
  const [v, set] = useKept<"0" | "1">("mes.menu.collapsed", ["0", "1"], "0");
  return [v === "1", () => set(v === "1" ? "0" : "1")] as const;
}

/** One row of the sidebar: a page, or a group of pages that opens. */
interface Entry {
  id: string;
  label: string;
  icon: LucideIcon;
  pages: { id: string; label: string; path: string; ids: string[] }[];
}

/** Pages that share tabs are one item: it opens the first one the user may see. */
const itemsOf = (pages: NavPage[]): Entry["pages"] =>
  pages.filter((p, i, all) => !p.group || all.findIndex((x) => x.group === p.group) === i).map((p) => ({ id: p.id, label: p.group ?? p.label, path: p.path, ids: p.group ? pages.filter((x) => x.group === p.group).map((x) => x.id) : [p.id] }));

function entriesOf(area: Area, visible: NavModule[]): Entry[] {
  const modules = visible.filter((m) => area.modules.includes(m.id));
  if (area.sections) {
    const pages = modules.flatMap((m) => m.pages);
    const placed = new Set(area.sections.flatMap((s) => s.pages));
    return [
      ...area.sections.map((s) => ({ id: s.id, label: s.label, icon: s.icon, pages: itemsOf(pages.filter((p) => s.pages.includes(p.id))) })),
      ...itemsOf(pages.filter((p) => !placed.has(p.id))).map((p) => ({ id: p.id, label: p.label, icon: area.icon, pages: [p] })),
    ].filter((e) => e.pages.length);
  }
  // Only MES has no sections: the Production Whiteboard is its dashboard.
  return [
    { id: DASHBOARD.path, label: DASHBOARD.label, icon: DASHBOARD.icon, pages: [{ id: DASHBOARD.path, label: DASHBOARD.label, path: DASHBOARD.path, ids: [DASHBOARD.path] }] },
    ...modules.map((m) => ({ id: m.id, label: m.single ? m.pages[0]!.label : m.label, icon: m.icon, pages: itemsOf(m.pages) })),
  ];
}

/** Menu of the area on screen. Pages of no area (Whiteboard, journeys, account) show the MES menu. */
export function Sidebar({ collapsed, onCollapse, onNavigate }: { collapsed?: boolean; onCollapse?: () => void; onNavigate?: () => void }) {
  const visible = useVisibleModules();
  const { can, session } = useAuth();
  const { pathname } = useLocation();
  const area = areaOfPath(pathname) ?? AREAS.find((a) => a.id === "mes")!;
  const [sort, setSort] = useKept<Sort>("mes.menu.sort", ["menu", "recent", "alpha"], "menu");
  const [view, setView] = useKept<View>("mes.menu.view", ["list", "compact", "grid"], "list");
  const [q, setQ] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  // Only the most specific menu item is active (e.g. /planning/job-order/123 highlights Job Order only).
  const activeId = locateNav(pathname)?.page.id ?? pathname;
  const isHere = (p: Entry["pages"][number]) => p.ids.includes(activeId);
  const all = entriesOf(area, visible);
  const here = all.find((e) => e.pages.some(isHere))?.id ?? null;
  // One group open at a time: the one of the page on screen, until another is opened.
  const [openId, setOpenId] = useState<string | null>(here);
  useEffect(() => setOpenId(here), [here]);
  useEffect(() => setQ(null), [area.id]);

  const term = (q ?? "").trim().toLowerCase();
  const found = !term
    ? all
    : all.flatMap((e) => {
        if (e.label.toLowerCase().includes(term)) return [e];
        const pages = e.pages.filter((p) => p.label.toLowerCase().includes(term) || visible.some((m) => m.pages.some((x) => p.ids.includes(x.id) && x.label.toLowerCase().includes(term))));
        return pages.length ? [{ ...e, pages }] : [];
      });
  const visits = new Map(sort === "recent" ? recentPages(session?.user.id ?? "").map((r) => [r.id, r.at]) : []);
  const last = (e: Entry) => Math.max(0, ...e.pages.flatMap((p) => p.ids.map((id) => visits.get(id) ?? 0)));
  const entries = sort === "alpha" ? [...found].sort((a, b) => a.label.localeCompare(b.label)) : sort === "recent" ? [...found].sort((a, b) => last(b) - last(a)) : found;

  const handheld = area.id === "mes" && can("shopfloor.handheld");
  if (collapsed)
    return (
      <nav className="side mesh flex h-full flex-col items-center gap-2 py-3" aria-label="Main">
        <button type="button" className="side-chip w-10" onClick={onCollapse} aria-label="Expand menu" title="Expand menu"><PanelLeftOpen className="size-4" /></button>
        <ul className="side-scroll flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto px-2 pt-1">
          {entries.map((e) => (
            <li key={e.id} className={cn(e.id === here && "is-active")}>
              <Link to={e.pages[0]!.path} className="side-tile size-10!" aria-label={e.label} title={e.label} aria-current={e.id === here ? "page" : undefined}><e.icon className="size-4" /></Link>
            </li>
          ))}
        </ul>
        {handheld && <a href="/hh" target="_blank" rel="noreferrer" className="side-tile size-10!" aria-label="Handheld app" title="Handheld app"><ScanLine className="size-4" /></a>}
      </nav>
    );

  const ViewIcon = VIEWS[view][1];
  const row = (e: Entry) => {
    const single = e.pages.length === 1 && !term;
    const on = e.id === here;
    const open = !single && (openId === e.id || !!term);
    const icon = view === "list" ? <span className="side-tile"><e.icon className="size-4" /></span> : <e.icon className="mx-1 size-4 shrink-0 opacity-85" />;
    if (view === "grid")
      return (
        <li key={e.id}>
          <Link to={e.pages[0]!.path} onClick={onNavigate} aria-current={on ? "page" : undefined} className={cn("side-row flex-col gap-2! px-1! py-3! text-center!", on && "is-active")}>
            <span className="side-tile size-14!"><e.icon className="size-6" /></span>
            <span className="line-clamp-2 text-[0.8125rem] leading-snug">{e.label}</span>
          </Link>
        </li>
      );
    return (
      <li key={e.id}>
        {single ? (
          <Link to={e.pages[0]!.path} aria-current={on ? "page" : undefined} className={cn("side-row", on && "is-active")} onClick={onNavigate}>
            {icon}
            <span className="min-w-0 flex-1 truncate">{e.label}</span>
          </Link>
        ) : (
          <button type="button" onClick={() => setOpenId(openId === e.id ? null : e.id)} className={cn("side-row", on && "is-active")} aria-expanded={open}>
            {icon}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{e.label}</span>
              {view === "list" && <span className="block text-xs font-normal opacity-80">{e.pages.length} {e.pages.length === 1 ? "page" : "pages"}</span>}
            </span>
            <ChevronDown className={cn("size-4 shrink-0 opacity-80 transition-transform", open && "rotate-180")} />
          </button>
        )}
        {open && (
          <ul className="side-sub space-y-0.5">
            {e.pages.map((p) => (
              <li key={p.id}>
                {/* Link, not NavLink: a parent path (/bom, /reports) must not light up for its child pages. */}
                <Link to={p.path} aria-current={isHere(p) ? "page" : undefined} className={cn("side-link", isHere(p) && "is-active")} onClick={onNavigate}>
                  {p.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <nav className="side mesh flex h-full flex-col" aria-label="Main">
      <div className="shrink-0 px-3 pt-3 pb-2">
        <div className="flex items-center justify-between gap-2 pl-1">
          <p className="truncate font-display text-lg font-semibold tracking-tight">{area.label}</p>
          {onCollapse && <button type="button" className="grid size-8 place-items-center rounded-full hover:bg-black/20" onClick={onCollapse} aria-label="Collapse menu" title="Collapse menu"><PanelLeftClose className="size-4" /></button>}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          {q === null ? (
            <>
              <button type="button" className="side-chip w-9" onClick={() => setQ("")} aria-label={`Search in ${area.label}`} title={`Search in ${area.label}`}><Search className="size-4" /></button>
              <button type="button" className="side-chip px-3.5" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
                {SORTS[sort]} <ViewIcon className="size-4" />
              </button>
            </>
          ) : (
            <label className="side-chip w-full justify-start! px-3">
              <Search className="size-4 shrink-0" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQ(null)} placeholder={`Search in ${area.label}`} aria-label={`Search in ${area.label}`} className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-white/70" />
              <button type="button" onClick={() => setQ(null)} aria-label="Close search"><X className="size-4" /></button>
            </label>
          )}
        </div>
      </div>
      <div className="side-scroll min-h-0 flex-1 overflow-y-auto p-2.5 pt-1">
        {entries.length ? <ul className={view === "grid" ? "grid grid-cols-2 gap-1" : "space-y-1"}>{entries.map(row)}</ul> : <p className="px-3 py-6 text-center text-xs">Nothing in {area.label} matches “{q}”.</p>}
      </div>
      {handheld && (
        <div className="shrink-0 border-t border-white/20 p-2.5">
          <a href="/hh" target="_blank" rel="noreferrer" className="side-row">
            <span className="side-tile"><ScanLine className="size-4" /></span> Handheld app
          </a>
        </div>
      )}
      {anchor && (
        <PopMenu anchor={anchor} align="right" onClose={() => setAnchor(null)} label="Menu options" className="w-52">
          <PopLabel>Sort by</PopLabel>
          {(Object.keys(SORTS) as Sort[]).map((s) => <PopItem key={s} on={sort === s} onClick={() => (setSort(s), setAnchor(null))}>{SORTS[s]}</PopItem>)}
          <div className="my-1 border-t border-line" />
          <PopLabel>View as</PopLabel>
          {(Object.keys(VIEWS) as View[]).map((v) => <PopItem key={v} icon={VIEWS[v][1]} on={view === v} onClick={() => (setView(v), setAnchor(null))}>{VIEWS[v][0]}</PopItem>)}
        </PopMenu>
      )}
    </nav>
  );
}
