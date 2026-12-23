import {
  AlertTriangle, ArrowDown, ArrowDownAZ, ArrowUp, ArrowUpAZ, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, Columns3, Download, Eye, EyeOff,
  Group, Inbox, ListFilter, Maximize2, Minimize2, Pin, PinOff, Search,
} from "lucide-react";
import { useQueryClient, type Query } from "@tanstack/react-query";
import { Fragment, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation } from "react-router";
import { groupTabs } from "@/config/navigation";
import { ApiError, getPageSize, onPageSize, PAGE_SIZES, setPageSize } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { EmbeddedPage } from "./embed";
import { PopItem, PopLabel, PopMenu } from "./pop-menu";
import { compareText, domText, downloadCsv, nodeText, readPrefs, savePrefs, splitToolbar, type GridPrefs } from "./table-tools";
import { Button, Dialog, Input, Select, Spinner } from "./ui";

/* ---------- Page header (every page) ---------- */
export function PageHeader(props: { title: string; description?: string; actions?: ReactNode; crumbs?: { label: string; to?: string }[] }) {
  if (useContext(EmbeddedPage))
    return (
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{props.title}</h2>
          {props.description && <p className="text-sm text-muted">{props.description}</p>}
        </div>
        {props.actions && <div className="flex flex-wrap gap-2">{props.actions}</div>}
      </div>
    );
  return (
    <>
      <FullPageHeader {...props} />
      <GroupTabs />
    </>
  );
}

/** Pages that share one sidebar item (e.g. Parts, Groups, Categories). */
function GroupTabs() {
  const { pathname } = useLocation();
  const { can } = useAuth();
  const pages = groupTabs(pathname, can);
  if (pages.length < 2) return null;
  return (
    <nav aria-label={pages[0]!.group} role="tablist" className="tabs tabs-box mb-4 w-fit max-w-full flex-nowrap overflow-x-auto">
      {pages.map((p) => (
        <Link
          key={p.id}
          to={p.path}
          aria-current={p.path === pathname ? "page" : undefined}
          role="tab"
          className={cn("tab shrink-0 font-medium whitespace-nowrap", p.path === pathname && "tab-active")}
        >
          {p.tab ?? p.label}
        </Link>
      ))}
    </nav>
  );
}

function FullPageHeader({
  title,
  description,
  actions,
  crumbs,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  crumbs?: { label: string; to?: string }[];
}) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {crumbs && crumbs.length > 0 && (
          <nav aria-label="Breadcrumb" className="mb-1 flex flex-wrap items-center gap-1 text-xs text-muted">
            {crumbs.map((c, i) => (
              <span key={i} className="flex items-center gap-1">
                {i > 0 && <span className="px-0.5 opacity-60" aria-hidden>/</span>}
                {c.to ? (
                  <Link to={c.to} className="hover:text-text hover:underline">
                    {c.label}
                  </Link>
                ) : (
                  <span>{c.label}</span>
                )}
              </span>
            ))}
          </nav>
        )}
        <h1 className="font-display text-2xl leading-tight font-semibold tracking-[-0.03em] sm:text-[1.875rem]">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/* ---------- Tabs (state kept by the caller, usually in the URL) ---------- */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div role="tablist" className="tabs tabs-box mb-4 w-fit max-w-full flex-nowrap overflow-x-auto">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn("tab shrink-0 font-medium whitespace-nowrap max-sm:min-h-11", value === t.id && "tab-active")}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/* ---------- States ---------- */
export function EmptyState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
      <Inbox className="size-8 text-muted" />
      <p className="font-medium">{title}</p>
      {description && <p className="max-w-md text-sm text-muted">{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof ApiError || error instanceof Error ? error.message : "Something went wrong.";
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-10 text-center">
      <AlertTriangle className="size-8 text-danger" />
      <p className="max-w-md text-sm">{message}</p>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export const LoadingState = ({ label = "Loading…" }: { label?: string }) => (
  <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
    <Spinner /> {label}
  </div>
);

/* ---------- Confirm dialog ---------- */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  tone = "primary",
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  tone?: "primary" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={tone === "danger" ? "danger" : "primary"} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-sm">{message}</div>
    </Dialog>
  );
}

/* ---------- Search box with debounce ---------- */
export function SearchInput({ value, onChange, placeholder = "Search…" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    const t = setTimeout(() => text !== value && onChange(text), 300);
    return () => clearTimeout(t);
  }, [text, value, onChange]);
  return (
    <div className="relative w-full sm:w-72">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-4 -translate-y-1/2 text-muted" />
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} className="pl-8" aria-label={placeholder} />
    </div>
  );
}

/* ---------- Data table (server-side paging & sorting) ---------- */
export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Server sort field; omit for unsortable columns. */
  sortKey?: string;
  className?: string;
  /** Hide below the sm breakpoint. */
  hideOnMobile?: boolean;
  /**
   * Place in the phone card layout. Defaults: key "art" = media, key "status" =
   * aside, first other column = title, hideOnMobile = hide, empty header =
   * footer (actions), everything else = a label/value row.
   */
  mobile?: "title" | "aside" | "media" | "row" | "footer" | "hide";
}

function mobilePlace<T>(c: Column<T>, i: number, firstTitle: number): NonNullable<Column<T>["mobile"]> {
  if (c.mobile) return c.mobile;
  if (c.key === "art") return "media";
  if (c.key === "status") return "aside";
  if (c.hideOnMobile) return "hide";
  if (i === firstTitle) return "title";
  if (!c.header) return "footer";
  return "row";
}

/** Phone layout: one tappable card per row. */
function MobileRows<T>({ columns, rows, rowKey, onRowClick }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; onRowClick?: (row: T) => void }) {
  const firstTitle = columns.findIndex((c) => !c.mobile && c.key !== "art" && c.key !== "status" && !c.hideOnMobile && !!c.header);
  const placed = columns.map((c, i) => ({ c, place: mobilePlace(c, i, firstTitle) }));
  const pick = (p: string) => placed.filter((x) => x.place === p).map((x) => x.c);
  const [media, titles, asides, rowsCols, footers] = [pick("media"), pick("title"), pick("aside"), pick("row"), pick("footer")];
  return (
    <ul className="divide-y divide-line sm:hidden">
      {rows.map((row) => {
        const body = (
          <>
            <div className="flex items-start gap-3">
              {media.map((c) => (
                <div key={c.key} className="shrink-0">
                  {c.cell(row)}
                </div>
              ))}
              <div className="min-w-0 flex-1 space-y-0.5">{titles.map((c) => <div key={c.key} className="min-w-0 break-words [&_*]:!whitespace-normal">{c.cell(row)}</div>)}</div>
              {asides.length > 0 && <div className="flex shrink-0 flex-col items-end gap-1 [&_.badge]:max-w-22 [&_.badge]:text-center [&_.badge]:whitespace-normal [&_.badge]:before:hidden">{asides.map((c) => <div key={c.key}>{c.cell(row)}</div>)}</div>}
              {onRowClick && <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted" />}
            </div>
            {rowsCols.length > 0 && (
              <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                {rowsCols.map((c) => (
                  <div key={c.key} className="contents">
                    <dt className="text-xs text-muted">{c.header}</dt>
                    <dd className="min-w-0 text-right break-words [&_*]:!text-right">{c.cell(row)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        );
        return (
          <li key={rowKey(row)}>
            {onRowClick ? (
              <div role="button" tabIndex={0} onClick={() => onRowClick(row)} onKeyDown={(e) => e.key === "Enter" && onRowClick(row)} className="block w-full cursor-pointer px-3 py-3 text-left active:bg-surface-2">
                {body}
              </div>
            ) : (
              <div className="px-3 py-3">{body}</div>
            )}
            {footers.length > 0 && (
              <div className="flex flex-wrap justify-end gap-2 px-3 pb-3" onClick={(e) => e.stopPropagation()}>
                {footers.map((c) => <div key={c.key}>{c.cell(row)}</div>)}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface SortState {
  field: string;
  dir: "asc" | "desc";
}

/* ---------- Paging ---------- */
const usePageSize = () => useSyncExternalStore(onPageSize, getPageSize);
const isPagedList = (q: Query) => !!(q.state.data as { meta?: { pageSize?: number } } | undefined)?.meta?.pageSize;

/** "Showing 11–20 of 120", rows per page (for every table), "Page 2 of 12" with previous / next. */
function Pager({ page, pageCount, total, onPage, className }: { page: number; pageCount: number; total?: number; onPage: (p: number) => void; className?: string }) {
  const size = usePageSize();
  const qc = useQueryClient();
  const change = (n: number) => {
    setPageSize(n);
    onPage(1);
    // Lists already loaded have the old number of rows.
    qc.removeQueries({ type: "inactive", predicate: isPagedList });
    void qc.invalidateQueries({ predicate: isPagedList });
  };
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm text-muted", className)}>
      <span>{total === undefined ? "" : total === 0 ? "0 records" : `Showing ${((page - 1) * size + 1).toLocaleString()}–${Math.min(page * size, total).toLocaleString()} of ${total.toLocaleString()}`}</span>
      <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-between">
        <label className="flex items-center gap-2 sm:mr-2">
          Rows per page
          <Select value={size} onChange={(e) => change(Number(e.target.value))} className="w-auto sm:h-8">
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </label>
        <div className="flex items-center gap-1 sm:gap-2">
        <span className="whitespace-nowrap max-sm:sr-only">
          Page {page} of {pageCount}
        </span>
        <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page" icon={<ChevronLeft className="size-4" />} />
        <Button size="sm" variant="ghost" disabled={page >= pageCount} onClick={() => onPage(page + 1)} aria-label="Next page" icon={<ChevronRight className="size-4" />} />
        </div>
      </div>
    </div>
  );
}

/** Pages rows already in the browser. The page is clamped when the list shrinks. */
function usePaged<T>(rows: T[] | undefined) {
  const size = usePageSize();
  const [wanted, setPage] = useState(1);
  const total = rows?.length ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const page = Math.min(wanted, pageCount);
  return { rows: rows?.slice((page - 1) * size, page * size), page, pageCount, total, setPage };
}

/** Paging for a hand-written table inside a card; no pager when the rows fit the smallest page. */
export function Paged<T>({ rows, children }: { rows: T[]; children: (rows: T[]) => ReactNode }) {
  const p = usePaged(rows);
  return (
    <>
      {children(p.rows ?? [])}
      {p.total > PAGE_SIZES[0]! && <Pager page={p.page} pageCount={p.pageCount} total={p.total} onPage={p.setPage} className="mt-2 border-t border-line" />}
    </>
  );
}

/**
 * Every list. Pass page / pageCount / onPage for a list paged by the server; without them the rows are paged here.
 * Lists with a toolbar (or `tools`) get the grid tools: filters behind one button, columns to show, download,
 * full screen, row numbers with a tick, and a menu per column (sort, group, pin, hide). Columns shown and pinned
 * are kept in the browser. On a server-paged list the tools work on the rows of the page.
 */
export function DataTable<T>({
  columns,
  rows: allRows,
  rowKey,
  loading,
  error,
  onRetry,
  sort,
  onSort,
  page,
  pageCount,
  total,
  onPage,
  onRowClick,
  empty,
  toolbar,
  tools = !!toolbar,
  selectable = true,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  sort?: SortState;
  onSort?: (s: SortState) => void;
  page?: number;
  pageCount?: number;
  total?: number;
  onPage?: (p: number) => void;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
  toolbar?: ReactNode;
  tools?: boolean;
  /** False when the table has its own tick boxes. */
  selectable?: boolean;
}) {
  const id = columns.map((c) => c.key).join(".");
  const [prefs, setPrefs] = useState(() => readPrefs(id));
  const [localSort, setLocalSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; col: Column<T> | null } | null>(null);
  const [max, setMax] = useState(false);
  const [exporting, setExporting] = useState(false);
  const table = useRef<HTMLTableElement>(null);
  const size = usePageSize();

  const change = (p: Partial<GridPrefs>) => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    savePrefs(id, next);
  };
  const named = columns.filter((c) => c.header && c.key !== "art");
  const visible = tools ? columns.filter((c) => !prefs.hidden.includes(c.key)) : columns;
  const pinned = tools ? visible.find((c) => c.key === prefs.pinned) : undefined;
  const cols = pinned ? [pinned, ...visible.filter((c) => c !== pinned)] : visible;
  const groupCol = tools ? columns.find((c) => c.key === groupKey) : undefined;
  const sortCol = tools ? columns.find((c) => c.key === localSort?.key) : undefined;

  const textOf = (c: Column<T>, row: T) => nodeText(c.cell(row)).replace(/\s+/g, " ").trim();
  const arrange = () => {
    if (!allRows || (!groupCol && !sortCol)) return allRows;
    const keyed = allRows.map((row) => ({ row, g: groupCol ? textOf(groupCol, row) : "", s: sortCol ? textOf(sortCol, row) : "" }));
    keyed.sort((a, b) => (groupCol ? compareText(a.g, b.g, 1) : 0) || (sortCol ? compareText(a.s, b.s, localSort!.dir) : 0));
    return keyed.map((k) => k.row);
  };
  const arranged = arrange();
  const local = usePaged(arranged);
  const rows = exporting || onPage ? arranged : local.rows;
  const first = ((onPage ? (page ?? 1) : local.page) - 1) * size;
  const groupCount = new Map<string, number>();
  if (groupCol) for (const r of arranged ?? []) groupCount.set(textOf(groupCol, r), (groupCount.get(textOf(groupCol, r)) ?? 0) + 1);
  // Only rows still in the list count as ticked.
  const ticked = (arranged ?? []).filter((r) => selected.has(rowKey(r)));
  const allTicked = !!rows?.length && rows.every((r) => selected.has(rowKey(r)));
  const tick = (list: T[], on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      for (const r of list) if (on) next.add(rowKey(r)); else next.delete(rowKey(r));
      return next;
    });

  // The last row of the last page was handled or removed: step back to a page that exists.
  const pastEnd = !loading && !error && !!onPage && page !== undefined && pageCount !== undefined && page > pageCount;
  useEffect(() => {
    if (pastEnd) onPage!(pageCount!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pastEnd, pageCount]);
  useEffect(() => {
    if (!max) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("dialog[open]") && setMax(false);
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [max]);

  const sortBy = (c: Column<T>, dir: 1 | -1) => {
    if (c.sortKey && onSort) {
      setLocalSort(null);
      onSort({ field: c.sortKey, dir: dir === 1 ? "asc" : "desc" });
    } else setLocalSort({ key: c.key, dir });
  };
  const sortDir = (c: Column<T>): 1 | -1 | 0 => (localSort ? (localSort.key === c.key ? localSort.dir : 0) : c.sortKey && sort?.field === c.sortKey ? (sort.dir === "asc" ? 1 : -1) : 0);
  /** As the rows read on screen: the ticked ones, else every row the browser has. */
  const download = () => {
    flushSync(() => setExporting(true));
    const out = cols.filter((c) => named.includes(c));
    const lines = [...(table.current?.querySelectorAll<HTMLElement>("tbody tr[data-row]") ?? [])]
      .filter((tr) => !ticked.length || selected.has(tr.dataset.row!))
      .map((tr) => out.map((c) => domText(tr.querySelector(`td[data-col="${CSS.escape(c.key)}"]`)!)));
    setExporting(false);
    const title = document.querySelector("main h1")?.textContent?.trim() || "List";
    downloadCsv(`${title} ${new Date().toLocaleDateString("en-CA")}`.replace(/[\\/:*?"<>|]/g, "-"), [out.map((c) => c.header), ...lines]);
  };

  const bar = splitToolbar(toolbar);
  const count = onPage ? total : local.total;
  const span = cols.length + (tools ? 1 : 0);
  const toolBtn = "btn btn-ghost btn-sm gap-1.5 px-2.5 font-medium text-muted hover:text-base-content";
  let lastGroup: string | null = null;

  return (
    <div className={cn("card card-border min-w-0 overflow-hidden border-edge bg-base-100 shadow-xs", max && "fixed inset-0 z-40 overflow-y-auto rounded-none")}>
      {!tools && toolbar && <div onChange={() => local.setPage(1)} className="flex flex-col gap-2 edge-b p-3 sm:flex-row sm:flex-wrap sm:items-center">{toolbar}</div>}
      {tools && (
        <div className="edge-b" onChange={() => local.setPage(1)}>
          <div className="flex flex-wrap items-center gap-2 p-3">
            {bar.main}
            {count !== undefined && !loading && <span className="text-[0.8125rem] text-muted tabular-nums max-sm:hidden">{count.toLocaleString()} {count === 1 ? "record" : "records"}</span>}
            <div className="ml-auto flex flex-wrap items-center gap-0.5">
              {bar.filters.length > 0 && (
                <button type="button" className={cn(toolBtn, (filtersOpen || bar.active > 0) && "bg-neutral-soft text-base-content")} aria-expanded={filtersOpen} onClick={() => setFiltersOpen((o) => !o)}>
                  <ListFilter className="size-4" /> Filter
                  {bar.active > 0 && <span className="grid size-5 place-items-center rounded-full bg-action text-[0.6875rem] text-on-fill tabular-nums">{bar.active}</span>}
                </button>
              )}
              <button type="button" className={cn(toolBtn, "max-sm:hidden")} aria-haspopup="dialog" onClick={(e) => setMenu({ anchor: e.currentTarget, col: null })}>
                <Columns3 className="size-4" /> Columns
              </button>
              <button type="button" className={toolBtn} disabled={!arranged?.length || loading} onClick={download} title={onPage && (pageCount ?? 1) > 1 ? "The rows of this page, opens in Excel" : "Opens in Excel"}>
                <Download className="size-4" /> Download
              </button>
              <button type="button" className={cn(toolBtn, "max-sm:hidden")} aria-pressed={max} aria-label={max ? "Leave full screen" : "Full screen"} title={max ? "Leave full screen (Esc)" : "Full screen"} onClick={() => setMax((m) => !m)}>
                {max ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
              </button>
              {bar.actions.length > 0 && <div className="ml-1.5 flex flex-wrap items-center gap-2">{bar.actions}</div>}
            </div>
          </div>
          {filtersOpen && bar.filters.length > 0 && <div className="mx-3 mb-3 flex flex-col gap-2 rounded-lg bg-base-200 p-3 sm:flex-row sm:flex-wrap sm:items-center">{bar.filters}</div>}
          {ticked.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 border-t border-line bg-primary-soft px-3 py-1.5 text-[0.8125rem] max-sm:hidden">
              <span className="mr-2 font-medium tabular-nums">{ticked.length.toLocaleString()} selected</span>
              <button type="button" className={toolBtn} onClick={download}><Download className="size-4" /> Download selected</button>
              <button type="button" className={cn(toolBtn, "ml-auto")} onClick={() => setSelected(new Set())}>Clear selection</button>
            </div>
          )}
        </div>
      )}
      {!loading && !error && rows && rows.length > 0 && <MobileRows columns={columns} rows={rows} rowKey={rowKey} onRowClick={onRowClick} />}
      <div className="relative overflow-x-auto">
        <table ref={table} className="table data-grid hidden w-full text-left text-sm sm:table">
          <thead className="text-[0.8125rem] font-medium text-muted">
            <tr>
              {tools && (
                <th className={cn("grid-gutter", pinned && "sticky left-0 z-[2] bg-base-100")}>
                  {selectable ? (
                    <input type="checkbox" className="checkbox checkbox-xs checkbox-primary align-middle" aria-label="Select all rows" checked={allTicked} ref={(el) => void (el && (el.indeterminate = ticked.length > 0 && !allTicked))} onChange={(e) => (e.stopPropagation(), tick(rows ?? [], e.target.checked))} />
                  ) : (
                    <span className="sr-only">Row</span>
                  )}
                </th>
              )}
              {cols.map((c) => {
                const dir = sortDir(c);
                const can = named.includes(c) && (tools || (!!c.sortKey && !!onSort));
                return (
                  <th key={c.key} scope="col" aria-sort={dir ? (dir === 1 ? "ascending" : "descending") : undefined} className={cn("group/th px-3 py-2.5 whitespace-nowrap", c.hideOnMobile && "hidden sm:table-cell", c.className, c === pinned && "grid-pin")}>
                    {can ? (
                      <span className="inline-flex items-center gap-1">
                        <button type="button" className="inline-flex items-center gap-1 hover:text-text" onClick={() => sortBy(c, dir === 1 ? -1 : 1)} aria-label={`Sort by ${c.header}`}>
                          {c === pinned && <Pin className="size-3" aria-label="Pinned" />}
                          {c.header}
                          {dir ? dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : c.sortKey && onSort ? <ArrowUpDown className="size-3 opacity-50" /> : null}
                        </button>
                        {tools && (
                          <button type="button" className={cn("rounded p-0.5 opacity-0 group-hover/th:opacity-100 hover:bg-neutral-soft focus-visible:opacity-100", menu?.col?.key === c.key && "opacity-100")} aria-haspopup="dialog" aria-label={`${c.header} column options`} onClick={(e) => setMenu({ anchor: e.currentTarget, col: c })}>
                            <ChevronDown className="size-3.5" />
                          </button>
                        )}
                      </span>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {!loading &&
              !error &&
              rows?.map((row, i) => {
                const key = rowKey(row);
                const g = groupCol ? textOf(groupCol, row) : null;
                const heading = g !== null && g !== lastGroup;
                lastGroup = g;
                const on = selected.has(key);
                return (
                  <Fragment key={key}>
                    {heading && (
                      <tr className="bg-base-200">
                        <td colSpan={span} className="px-3 py-2">
                          <span className="inline-flex items-center gap-2 font-semibold">
                            {g ? groupCol!.cell(row) : "Blank"} <span className="font-normal text-muted tabular-nums">{groupCount.get(g)}</span>
                          </span>
                        </td>
                      </tr>
                    )}
                    <tr
                      data-row={key}
                      className={cn("group/row border-line", onRowClick && "cursor-pointer hover:bg-base-200 focus:bg-base-200 focus:outline-none", on && "bg-primary-soft")}
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                      onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(row) : undefined}
                      tabIndex={onRowClick ? 0 : undefined}
                    >
                      {tools && (
                        <td className={cn("grid-gutter", pinned && "sticky left-0 z-[1] bg-base-100")} onClick={selectable ? (e) => e.stopPropagation() : undefined} onKeyDown={(e) => e.stopPropagation()}>
                          <span className={cn("text-xs text-muted tabular-nums", selectable && "group-focus-within/row:hidden group-hover/row:hidden", on && "hidden")}>{first + i + 1}</span>
                          {selectable && <input type="checkbox" className={cn("checkbox checkbox-xs checkbox-primary align-middle", !on && "sr-only group-focus-within/row:not-sr-only group-hover/row:not-sr-only")} aria-label={`Select row ${first + i + 1}`} checked={on} onChange={(e) => tick([row], e.target.checked)} />}
                        </td>
                      )}
                      {cols.map((c) => (
                        <td key={c.key} data-col={c.key} className={cn("px-3 py-2.5 align-middle [&_a]:whitespace-nowrap", c.hideOnMobile && "hidden sm:table-cell", c.className, c === pinned && "grid-pin")}>
                          {c.cell(row)}
                        </td>
                      ))}
                    </tr>
                  </Fragment>
                );
              })}
          </tbody>
        </table>
        {loading && <LoadingState />}
        {!loading && error ? <ErrorState error={error} onRetry={onRetry} /> : null}
        {!loading && !error && rows?.length === 0 && (empty ?? <EmptyState title="No records found" description="Try a different search or filter." />)}
      </div>
      {onPage
        ? page !== undefined && pageCount !== undefined && <Pager page={page} pageCount={pageCount} total={total} onPage={onPage} className="edge-t" />
        : !loading && !error && local.total > 0 && <Pager page={local.page} pageCount={local.pageCount} total={local.total} onPage={local.setPage} className="edge-t" />}
      {menu && !menu.col && (
        <PopMenu anchor={menu.anchor} align="right" onClose={() => setMenu(null)} label="Columns" className="w-56">
          <PopLabel>Show columns</PopLabel>
          {named.map((c) => {
            const shown = !prefs.hidden.includes(c.key);
            return (
              <label key={c.key} className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-[0.8125rem] hover:bg-neutral-soft">
                <input type="checkbox" className="checkbox checkbox-xs checkbox-primary" checked={shown} disabled={shown && named.filter((x) => !prefs.hidden.includes(x.key)).length === 1} onChange={() => change({ hidden: shown ? [...prefs.hidden, c.key] : prefs.hidden.filter((k) => k !== c.key) })} />
                {c.header}
              </label>
            );
          })}
          {prefs.hidden.length > 0 && <PopItem icon={Eye} onClick={() => change({ hidden: [] })}>Show all</PopItem>}
        </PopMenu>
      )}
      {menu?.col && (
        <ColumnMenu
          anchor={menu.anchor}
          name={menu.col.header}
          sorted={sortDir(menu.col)}
          grouped={groupKey === menu.col.key}
          pinned={prefs.pinned === menu.col.key}
          canFilter={bar.filters.length > 0}
          canHide={named.filter((x) => !prefs.hidden.includes(x.key)).length > 1}
          pageOnly={!!onPage && (pageCount ?? 1) > 1}
          onSort={(d) => sortBy(menu.col!, d)}
          onFilter={() => setFiltersOpen(true)}
          onGroup={() => setGroupKey(groupKey === menu.col!.key ? null : menu.col!.key)}
          onPin={() => change({ pinned: prefs.pinned === menu.col!.key ? null : menu.col!.key })}
          onHide={() => change({ hidden: [...prefs.hidden, menu.col!.key] })}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function ColumnMenu(p: {
  anchor: HTMLElement;
  name: string;
  sorted: 1 | -1 | 0;
  grouped: boolean;
  pinned: boolean;
  canFilter: boolean;
  canHide: boolean;
  pageOnly: boolean;
  onSort: (dir: 1 | -1) => void;
  onFilter: () => void;
  onGroup: () => void;
  onPin: () => void;
  onHide: () => void;
  onClose: () => void;
}) {
  const run = (f: () => void) => () => {
    p.onClose();
    f();
  };
  return (
    <PopMenu anchor={p.anchor} onClose={p.onClose} label={`${p.name} column options`} className="w-56">
      <PopLabel>{p.name}</PopLabel>
      <PopItem icon={ArrowDownAZ} on={p.sorted === 1} onClick={run(() => p.onSort(1))}>Sort ascending</PopItem>
      <PopItem icon={ArrowUpAZ} on={p.sorted === -1} onClick={run(() => p.onSort(-1))}>Sort descending</PopItem>
      {p.canFilter && <PopItem icon={ListFilter} onClick={run(p.onFilter)}>Filter</PopItem>}
      <PopItem icon={Group} on={p.grouped} onClick={run(p.onGroup)}>{p.grouped ? "Stop grouping" : "Group by this column"}</PopItem>
      <PopItem icon={p.pinned ? PinOff : Pin} onClick={run(p.onPin)}>{p.pinned ? "Unpin" : "Pin to the left"}</PopItem>
      {p.canHide && <PopItem icon={EyeOff} onClick={run(p.onHide)}>Hide column</PopItem>}
      {p.pageOnly && <p className="mt-1 border-t border-line px-2 pt-1.5 pb-1 text-xs text-muted">Grouping, and sorting a column without arrows, work on the rows of this page.</p>}
    </PopMenu>
  );
}
