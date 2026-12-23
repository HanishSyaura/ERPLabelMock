import { ChevronDown, KeyRound, LogOut, Menu, Moon, Sun, X } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { Logo, LogoIcon } from "@/components/logo";
import { areaOfPath, locateNav, MODULES_PATH } from "@/config/navigation";
import { recordRecentPage } from "@/lib/recent-pages";
import { cn } from "@/lib/utils";
import { NotificationBell } from "@/modules/notifications/bell";
import { useAuth } from "@/stores/auth";
import { GlobalSearch } from "./global-search";
import { HelpButton } from "./help";
import { ModuleSwitcher } from "./module-switcher";
import { Sidebar, useSidebarCollapsed } from "./sidebar";
import { Badge } from "./ui";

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


function UserMenu({ theme }: { theme: ReturnType<typeof useTheme> }) {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  // Forget the page on screen: the next sign-in, maybe by somebody else, starts on the Modules page.
  const leave = () => signOut().finally(() => navigate("/login", { replace: true, state: null }));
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
      <button onClick={() => setOpen((o) => !o)} className="btn btn-ghost h-auto gap-2 px-2 py-1 font-normal max-sm:px-1" aria-haspopup="menu" aria-expanded={open}>
        <span className="avatar avatar-placeholder">
          <span className="w-8 rounded-full bg-neutral text-xs font-bold text-neutral-content">{initials}</span>
        </span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block text-sm font-medium">{session.user.fullName}</span>
          <span className="block text-xs text-muted">{session.user.username}</span>
        </span>
        <ChevronDown className="size-4 text-muted max-sm:hidden" />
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
            <button role="menuitem" onClick={theme.toggle} className="flex w-full items-center gap-2 rounded-field px-3 py-2 text-sm hover:bg-base-200 sm:hidden">
              {theme.isDark ? <Sun className="size-4" /> : <Moon className="size-4" />} {theme.isDark ? "Light mode" : "Dark mode"}
            </button>
            <button role="menuitem" onClick={() => void leave()} className="flex w-full items-center gap-2 rounded-field px-3 py-2 text-sm text-error hover:bg-danger-soft">
              <LogOut className="size-4" /> Sign out
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Date and time of this device, on wide screens. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 10_000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="hidden pr-2 text-right text-xs leading-tight text-muted tabular-nums xl:block">
      {now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
      <br />
      {now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
    </span>
  );
}

export function AppShell() {
  const [drawer, setDrawer] = useState(false);
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const { pathname } = useLocation();
  const theme = useTheme();
  useEffect(() => setDrawer(false), [pathname]);
  const { session } = useAuth();
  const nav = locateNav(pathname);
  const launcher = pathname === MODULES_PATH;
  const userId = session?.user.id;
  const pageId = nav?.page.id;
  useEffect(() => {
    if (userId && pageId) recordRecentPage(userId, pageId);
  }, [userId, pageId]);
  // The area on screen gives the app its colour (index.css): the colour of the menu shown, so one
  // for all of MES with the Whiteboard and journeys. Neutral on the Modules page; none outside the shell (sign-in, handheld).
  const moduleId = launcher ? "home" : (areaOfPath(pathname)?.id ?? "mes");
  useLayoutEffect(() => {
    document.documentElement.dataset.module = moduleId;
    return () => void delete document.documentElement.dataset.module;
  }, [moduleId]);

  return (
    <div className="shell flex h-full flex-col">
      <header className="flex h-16 shrink-0 items-center gap-2 px-2 sm:px-4">
        <button className={cn("btn btn-ghost btn-circle lg:hidden", launcher && "hidden")} onClick={() => setDrawer(true)} aria-label="Open menu">
          <Menu className="size-5" />
        </button>
        <Link to={MODULES_PATH} className="hidden shrink-0 items-center gap-2.5 sm:flex lg:w-64">
          <LogoIcon className="size-9 md:hidden" />
          <span className="max-md:hidden"><Logo className="h-9" /></span>
        </Link>
        <div className="mx-auto flex max-w-xl min-w-0 flex-1 items-center gap-2">
          <ModuleSwitcher />
          <GlobalSearch />
        </div>
        <div className="flex shrink-0 items-center justify-end gap-1 lg:min-w-64">
          <Clock />
          <button onClick={theme.toggle} className="btn btn-ghost btn-circle btn-sm text-muted max-sm:hidden" aria-label="Toggle dark mode">
            {theme.isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
          <NotificationBell />
          <HelpButton />
          <UserMenu theme={theme} />
        </div>
      </header>
      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-2 left-2 w-72 max-w-[80vw]">
            <Sidebar onNavigate={() => setDrawer(false)} />
            <button className="btn btn-circle btn-sm absolute top-2 -right-10" onClick={() => setDrawer(false)} aria-label="Close menu">
              <X className="size-5" />
            </button>
          </aside>
        </div>
      )}
      <div className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
        {!launcher && (
          <aside className={cn("hidden shrink-0 transition-[width] duration-200 motion-reduce:transition-none lg:block", collapsed ? "w-18" : "w-64")}>
            <Sidebar collapsed={collapsed} onCollapse={toggleCollapsed} />
          </aside>
        )}
        <main className="shell-page min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-screen-2xl px-3 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-6">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
