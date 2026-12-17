import { ChevronDown, KeyRound, LogOut, Menu, Moon, ScanLine, Sun, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { DASHBOARD, JOURNEYS, NAV_MODULES, canSeePage, type NavModule, locateNav } from "@/config/navigation";
import { cn } from "@/lib/utils";
import { NotificationBell } from "@/modules/notifications/bell";
import { useAuth } from "@/stores/auth";
import { GlobalSearch } from "./global-search";
import { Badge } from "./ui";

/** Modules and pages the signed-in user may see. */
export function useVisibleModules(): NavModule[] {
  const { can } = useAuth();
  return NAV_MODULES.map((m) => ({ ...m, pages: m.pages.filter((p) => canSeePage(p, can)) })).filter((m) => m.pages.length > 0);
}

const THEME_KEY = "mes.theme";
function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark" | null>(() => {
    try {
      return (localStorage.getItem(THEME_KEY) as "light" | "dark" | null) ?? null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme) root.dataset.theme = theme;
    else delete root.dataset.theme;
    try {
      if (theme) localStorage.setItem(THEME_KEY, theme);
      else localStorage.removeItem(THEME_KEY);
    } catch {
      /* storage unavailable: keep the in-memory choice */
    }
  }, [theme]);
  const isDark = theme ? theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  return { isDark, toggle: () => setTheme(isDark ? "light" : "dark") };
}


function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const modules = useVisibleModules();
  const { can } = useAuth();
  const { pathname } = useLocation();
  const business = modules.filter((m) => !m.supporting);
  const supporting = modules.filter((m) => m.supporting);

  // Only the most specific menu item is active (e.g. /planning/job-order/123 highlights Job Order only).
  const active = locateNav(pathname)?.page;
  const activeId = active?.id;
  // One module open at a time: the one of the page on screen, until another is opened.
  const here = modules.find((m) => m.pages.some((p) => p.id === activeId))?.id ?? null;
  const [openId, setOpenId] = useState<string | null>(here);
  useEffect(() => setOpenId(here), [here]);
  const isOpen = (m: NavModule) => openId === m.id;
  const linkClass = ({ isActive }: { isActive: boolean }) => cn("gap-2", isActive && "menu-active font-semibold");
  // The one menu item of the page on screen (a grouped item stands for its whole group).
  const isHere = (p: { id: string; group?: string }) => p.id === activeId || (!!p.group && p.group === active?.group);

  // daisyUI menu: one <li> per module, its pages in a nested list.
  const group = (m: NavModule) =>
    m.single && m.pages[0] ? (
      <li key={m.id}>
        <Link to={m.pages[0].path} aria-current={m.pages[0].id === activeId ? "page" : undefined} className={cn("gap-2 font-semibold", m.pages[0].id === activeId && "menu-active")} onClick={onNavigate}>
          <m.icon className="size-4 shrink-0" />
          <span className="flex-1 text-left">{m.pages[0].label}</span>
        </Link>
      </li>
    ) : (
      <li key={m.id}>
        <button
          onClick={() => setOpenId(isOpen(m) ? null : m.id)}
          className={cn("menu-dropdown-toggle gap-2 font-semibold", isOpen(m) && "menu-dropdown-show", here === m.id && "text-primary")}
          aria-expanded={isOpen(m)}
        >
          <m.icon className="size-4 shrink-0" />
          <span className="flex-1 text-left">{m.label}</span>
        </button>
        {isOpen(m) && (
          <ul className="menu-dropdown menu-dropdown-show">
            {/* Grouped pages are one item: it opens the first one the user may see. */}
            {m.pages.filter((p, i, all) => !p.group || all.findIndex((x) => x.group === p.group) === i).map((p) => (
              <li key={p.id}>
                {/* Link, not NavLink: a parent path (/bom, /reports) must not light up for its child pages. */}
                <Link to={p.path} aria-current={isHere(p) ? "page" : undefined} className={linkClass({ isActive: isHere(p) })} onClick={onNavigate}>
                  <span className="min-w-0 flex-1 truncate">{p.group ?? p.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </li>
    );

  return (
    <nav className="flex h-full flex-col border-r border-line bg-base-100" aria-label="Main">
      <Link to="/" className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4" onClick={onNavigate}>
        <span className="grid size-8 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-content">L</span>
        <span className="text-base leading-tight font-bold">Label MES</span>
      </Link>
      <div className="flex-1 overflow-y-auto py-2">
        <ul className="menu w-full">
          <li>
            <NavLink to={DASHBOARD.path} end className={linkClass} onClick={onNavigate}>
              <DASHBOARD.icon className="size-4" /> {DASHBOARD.label}
            </NavLink>
          </li>
          <li>
            <NavLink to={JOURNEYS.path} className={linkClass} onClick={onNavigate}>
              <JOURNEYS.icon className="size-4" /> {JOURNEYS.label}
            </NavLink>
          </li>
          <li className="my-1" aria-hidden />
          {business.map(group)}
          {supporting.length > 0 && <li className="my-1" aria-hidden />}
          {supporting.map(group)}
        </ul>
      </div>
      {can("shopfloor.handheld") && (
        <div className="shrink-0 border-t border-line p-3">
          <a href="/hh" target="_blank" rel="noreferrer" className="btn btn-sm btn-block justify-start gap-2 font-semibold">
            <ScanLine className="size-4 shrink-0" /> Handheld app
          </a>
        </div>
      )}
    </nav>
  );
}

function UserMenu() {
  const { session, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  if (!session) return null;
  const initials = session.user.fullName
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="btn btn-ghost h-auto gap-2 px-2 py-1 font-normal" aria-haspopup="menu" aria-expanded={open}>
        <span className="avatar avatar-placeholder">
          <span className="w-8 rounded-full bg-neutral text-xs font-bold text-neutral-content">{initials}</span>
        </span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block text-sm font-medium">{session.user.fullName}</span>
          <span className="block text-xs text-muted">{session.user.username}</span>
        </span>
        <ChevronDown className="size-4 text-muted" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div role="menu" className="absolute right-0 z-40 mt-1 w-64 rounded-box border border-line bg-base-100 p-1 shadow-lg">
            <div className="border-b border-line px-3 py-2">
              <p className="text-sm font-medium">{session.user.fullName}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {session.roles.length ? session.roles.map((r) => <Badge key={r}>{r.replace(/_/g, " ").toLowerCase()}</Badge>) : <span className="text-xs text-muted">No role assigned</span>}
              </div>
            </div>
            <Link role="menuitem" to="/account/password" onClick={() => setOpen(false)} className="flex items-center gap-2 rounded-field px-3 py-2 text-sm hover:bg-base-200">
              <KeyRound className="size-4" /> Change password
            </Link>
            <button role="menuitem" onClick={() => void signOut()} className="flex w-full items-center gap-2 rounded-field px-3 py-2 text-sm text-error hover:bg-danger-soft">
              <LogOut className="size-4" /> Sign out
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function AppShell() {
  const [drawer, setDrawer] = useState(false);
  const { pathname } = useLocation();
  const theme = useTheme();
  useEffect(() => setDrawer(false), [pathname]);

  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 lg:block">
        <Sidebar />
      </aside>
      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw]">
            <Sidebar onNavigate={() => setDrawer(false)} />
            <button className="btn btn-square btn-sm absolute top-3 -right-12" onClick={() => setDrawer(false)} aria-label="Close menu">
              <X className="size-5" />
            </button>
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="navbar min-h-14 shrink-0 gap-2 border-b border-line bg-base-100 px-2 py-0 sm:px-4">
          <button className="btn btn-ghost btn-square lg:hidden" onClick={() => setDrawer(true)} aria-label="Open menu">
            <Menu className="size-5" />
          </button>
          <div className="min-w-0 flex-1">
            <GlobalSearch />
          </div>
          <NotificationBell />
          <button onClick={theme.toggle} className="btn btn-ghost btn-square btn-sm text-muted" aria-label="Toggle dark mode">
            {theme.isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
          <UserMenu />
        </header>
        <main className={"min-h-0 flex-1 overflow-y-auto"}>
          <div className="mx-auto max-w-7xl px-3 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-6">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
