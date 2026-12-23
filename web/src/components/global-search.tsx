import { useQuery } from "@tanstack/react-query";
import { Route, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { searchFlows } from "@/config/user-flows";
import { SHOW_SAMPLE } from "@/config/features";
import { api, qs } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Spinner } from "./ui";

interface Hit {
  type: string;
  label: string;
  detail: string;
  path: string;
}

/**
 * Top bar search: user journeys (flows, matched here from the flow guide) and
 * records (JO, PJO, MRS, part, lot… from GET /dashboard/find, which only
 * returns what the user may view). Ctrl/⌘ K focuses it.
 */
export function GlobalSearch() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 220);
    return () => clearTimeout(t);
  }, [q]);
  const records = useQuery({ queryKey: ["dashboard", "find", debounced], queryFn: () => api.get<Hit[]>(`/dashboard/find${qs({ q: debounced })}`), select: (hits) => hits.filter((h) => SHOW_SAMPLE || h.type !== "Sample request"), enabled: debounced.length >= 2 });
  const flows = useMemo(() => searchFlows(q.trim()).slice(0, 5), [q]);
  const list: Hit[] = useMemo(
    () => [...flows.map((f) => ({ type: "Flow", label: f.label, detail: f.summary, path: `/flows/${f.id}` })), ...(debounced.length >= 2 ? (records.data ?? []) : [])],
    [flows, records.data, debounced],
  );
  useEffect(() => setActive(0), [list.length]);
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") (e.preventDefault(), input.current?.focus(), setOpen(true));
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => (document.removeEventListener("mousedown", close), document.removeEventListener("keydown", key));
  }, []);
  const go = (h: Hit) => (setOpen(false), setQ(""), navigate(h.path));
  const showing = open && q.trim().length > 0;
  return (
    <div ref={ref} className="relative mx-auto w-full max-w-lg min-w-0">
      <label className="input search-pill h-10 w-full gap-2 px-4">
        <Search className="size-4 shrink-0 text-muted" />
        <input
          ref={input}
          value={q}
          onChange={(e) => (setQ(e.target.value), setOpen(true))}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.min(a + 1, list.length - 1)));
            if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(a - 1, 0)));
            if (e.key === "Enter" && list[active]) go(list[active]);
            if (e.key === "Escape") (setOpen(false), input.current?.blur());
          }}
          placeholder="Search JO, PJO, MRS, part, lot, flow…"
          className="h-full min-w-0 flex-1 truncate bg-transparent text-sm outline-none placeholder:text-muted"
          aria-label="Search"
          role="combobox"
          aria-expanded={showing}
          aria-controls="global-search-list"
        />
        {records.isFetching ? <Spinner className="size-4" /> : <kbd className="kbd kbd-xs hidden sm:inline-flex">Ctrl K</kbd>}
      </label>
      {showing && (
        <ul id="global-search-list" role="listbox" className="absolute top-11 left-0 z-40 max-h-[70vh] w-[min(28rem,calc(100vw-1rem))] overflow-auto rounded-box border border-line bg-base-100 p-1 shadow-lg">
          {!records.isFetching && !list.length && <li className="px-3 py-2 text-sm text-muted">{debounced.length < 2 ? "Keep typing…" : `Nothing matches “${q.trim()}”.`}</li>}
          {list.map((h, i) => (
            <li key={`${h.type}-${h.path}`} role="option" aria-selected={i === active}>
              <button onMouseEnter={() => setActive(i)} onClick={() => go(h)} className={cn("flex w-full items-center gap-3 rounded-md px-3 py-2 text-left", i === active && "bg-primary-soft")}>
                {h.type === "Flow" && <Route className="size-4 shrink-0 text-primary" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{h.label}</span>
                  <span className="block truncate text-xs text-muted">{h.detail}</span>
                </span>
                <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[11px]", h.type === "Flow" ? "bg-primary-soft text-primary" : "bg-surface-2 text-muted")}>{h.type}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
