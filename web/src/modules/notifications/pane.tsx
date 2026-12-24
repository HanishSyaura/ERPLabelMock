import { AlertOctagon, AlertTriangle, CheckCheck, CheckCircle2, ChevronDown, Info, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "@/lib/api";
import { ErrorState, LoadingState } from "@/components/common";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import { CutQueueNote } from "@/modules/planning/cut-queue-note";
import { MachineDownNote } from "@/modules/planning/machine-down";
import { when } from "@/modules/planning/schedule-timeline";
import { groupByType, useHideNotification, useNotifications, type Area, type LinkFor, type Notification, type Severity } from "./api";

/**
 * Notification pane: everything that waits for somebody, worst first; the same
 * type shares one row that opens. A row stays unread until it is opened or marked read. What can
 * be done at once has its button here; the rest opens the record.
 */

const SEV: Record<Severity, { label: string; icon: LucideIcon; cls: string }> = {
  critical: { label: "Critical", icon: AlertOctagon, cls: "text-danger" },
  high: { label: "High", icon: AlertTriangle, cls: "text-danger" },
  medium: { label: "Medium", icon: AlertTriangle, cls: "text-warning" },
  low: { label: "For your information", icon: Info, cls: "text-info" },
};
const AREAS: Record<Area, string> = { MACHINES: "Machines", SCHEDULE: "Schedule", ORDERS: "Orders", MATERIAL: "Material", QUALITY: "Quality" };

/** The notification without its desktop buttons, for the handheld. */
const plainReason = (n: Notification) =>
  n.detail?.kind === "down"
    ? `${n.detail.down.status === "BREAKDOWN" ? "Broken down" : "Not available"}${n.detail.down.stuck.length ? `; stopped: ${n.detail.down.stuck.map((s) => s.woNo).join(", ")}` : ""}.`
    : n.detail?.kind === "cut"
      ? `${n.detail.cut.woNo} makes way for ${n.detail.cut.urgentWoNo} on ${n.detail.cut.machine.code}.`
      : n.reason;

export default function NotificationPane({ isNew, onRead, onClose, linkFor }: { isNew: (key: string) => boolean; onRead: (keys: string[]) => void; onClose: () => void; linkFor?: LinkFor }) {
  const list = useNotifications();
  const [area, setArea] = useState<Area | null>(null);
  const panel = useRef<HTMLElement>(null);
  const everything = list.data ?? [];
  const unread = everything.filter((n) => isNew(n.key));
  const [unreadOnly, setUnreadOnly] = useState(false);
  const all = unreadOnly ? unread : everything;
  const areas = (Object.keys(AREAS) as Area[]).map((a) => [a, groupByType(all.filter((n) => n.area === a)).length] as const).filter(([, n]) => n);
  const shown = areas.some(([a]) => a === area) ? all.filter((n) => n.area === area) : all;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    // Esc in a dialog closes only that dialog.
    const key = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("dialog[open]") && onClose();
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      before?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 max-sm:bg-black/50" onClick={onClose} />
      <aside ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Notifications" className="absolute inset-0 flex flex-col overflow-hidden bg-surface outline-none sm:inset-auto sm:top-16 sm:right-4 sm:max-h-[min(42rem,calc(100vh-5rem))] sm:w-[28rem] sm:rounded-xl sm:border sm:border-line sm:shadow-xl">
        <header className="flex h-14 shrink-0 items-center justify-between gap-1 pr-2 pl-4">
          <h2 className="font-display text-base font-semibold tracking-tight">Notifications</h2>
          <span className="flex items-center">
            <Button size="sm" variant="ghost" disabled={!unread.length} onClick={() => onRead(unread.map((n) => n.key))} icon={<CheckCheck className="size-4" />}>Mark all read</Button>
            <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close notifications" icon={<X className="size-4" />} />
          </span>
        </header>
        <div className="flex shrink-0 gap-1 edge-b px-4 pb-2.5" role="group" aria-label="Read or unread">
          {[false, true].map((u) => (
            <button key={String(u)} type="button" aria-pressed={unreadOnly === u} onClick={() => setUnreadOnly(u)} className={cn("rounded-full px-3 py-1 text-xs font-medium", unreadOnly === u ? "bg-neutral text-neutral-content" : "bg-neutral-soft text-muted hover:text-base-content")}>
              {u ? <>Unread <span className="tabular-nums opacity-70">{unread.length}</span></> : "All"}
            </button>
          ))}
        </div>
        {areas.length > 1 && (
          <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-line px-4 py-2.5" role="group" aria-label="Show">
            {[[null, groupByType(all).length] as const, ...areas].map(([a, n]) => (
              <button
                key={a ?? "all"}
                type="button"
                aria-pressed={area === a}
                onClick={() => setArea(a)}
                className={cn("min-h-8 rounded-full border px-3 text-xs font-medium", area === a ? "border-transparent bg-action text-on-fill" : "border-line hover:bg-neutral-soft")}
              >
                {a ? AREAS[a] : "All"} {n}
              </button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
          {list.isPending ? (
            <LoadingState />
          ) : list.error && !list.data ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : !all.length ? (
            <p className="flex items-center gap-2 p-4 text-sm">
              <CheckCircle2 className="size-5 shrink-0 text-success" /> {unreadOnly ? "Nothing unread." : "Nothing needs action now."}
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {groupByType(shown).map((g) =>
                g.length === 1 ? <Item key={g[0]!.key} n={g[0]!} fresh={isNew(g[0]!.key)} onRead={onRead} onClose={onClose} linkFor={linkFor} /> : <Group key={g[0]!.type} items={g} isNew={isNew} onRead={onRead} onClose={onClose} linkFor={linkFor} />,
              )}
            </ul>
          )}
        </div>
        <ShowAgain />
      </aside>
    </div>
  );
}

const NewTag = ({ count }: { count?: number }) => <span className="ml-2 rounded-sm border-[1.5px] border-edge bg-action px-1.5 text-xs font-semibold text-on-fill">{count ? `${count} new` : "New"}</span>;

function Group({ items, isNew, onRead, onClose, linkFor }: { items: Notification[]; isNew: (key: string) => boolean; onRead: (keys: string[]) => void; onClose: () => void; linkFor?: LinkFor }) {
  const S = SEV[items[0]!.severity];
  const fresh = items.filter((n) => isNew(n.key)).length;
  return (
    <li>
      <details className="group">
        <summary className={cn("grid cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 px-4 py-3 text-sm hover:bg-surface-2 [&::-webkit-details-marker]:hidden", fresh > 0 && "bg-primary-soft")}>
          <S.icon className={cn("mt-0.5 size-5", S.cls)} aria-label={S.label} />
          <span className="min-w-0">
            <span className="block font-semibold">
              {items[0]!.type} ({items.length})
              {fresh > 0 && <NewTag count={fresh} />}
            </span>
            <span className="block truncate text-muted group-open:hidden">{items.map((n) => n.record).join(", ")}</span>
          </span>
          <ChevronDown className="mt-0.5 size-5 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <ul className="divide-y divide-line border-t border-line bg-surface-2">
          {items.map((n) => (
            <Item key={n.key} n={n} fresh={isNew(n.key)} inGroup onRead={onRead} onClose={onClose} linkFor={linkFor} />
          ))}
        </ul>
      </details>
    </li>
  );
}

function Item({ n, fresh, inGroup, onRead, onClose, linkFor }: { n: Notification; fresh: boolean; inGroup?: boolean; onRead: (keys: string[]) => void; onClose: () => void; linkFor?: LinkFor }) {
  const S = SEV[n.severity];
  const d = linkFor ? undefined : n.detail;
  const path = linkFor ? linkFor(n) : n.path;
  return (
    <li className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-4 py-3 text-sm", fresh && "bg-primary-soft")} onClick={fresh ? () => onRead([n.key]) : undefined}>
      <S.icon className={cn("mt-0.5 size-5", S.cls)} aria-label={S.label} />
      <div className="min-w-0 space-y-1">
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 font-semibold break-words">
            {!inGroup && `${n.type}: `}
            {n.record}
            {fresh && <NewTag />}
          </p>
          {n.at && <span className="shrink-0 text-xs leading-5 text-muted">{when(new Date(n.at).getTime())}</span>}
        </div>
        {d?.kind === "down" ? (
          <MachineDownNote m={d.down} onLeave={onClose} />
        ) : d?.kind === "cut" ? (
          <CutQueueNote cut={d.cut} />
        ) : (
          <>
            <p>{plainReason(n)}</p>
            <p>
              {path ? (
                <Link to={path} onClick={onClose} className={cn("font-medium text-primary hover:underline", linkFor && "inline-flex min-h-11 items-center text-base")}>
                  {n.action}
                </Link>
              ) : (
                <span>{n.action}, on the web</span>
              )}{" "}
              <span className="text-muted">({n.role})</span>
            </p>
          </>
        )}
        {n.severity !== "critical" && <PutAway k={n.key} />}
      </div>
    </li>
  );
}

/** Done with it for now: hide until it changes, or snooze (only for you; critical ones always show). */
function PutAway({ k }: { k: string }) {
  const hide = useHideNotification();
  const btn = "rounded-sm px-1.5 py-0.5 text-xs text-muted hover:bg-neutral-soft hover:text-base-content disabled:opacity-50";
  return (
    <p className="flex flex-wrap gap-1 pt-0.5" aria-label="Put away">
      <button type="button" className={btn} disabled={hide.isPending} onClick={() => hide.mutate({ key: k, hours: null })} title="Hidden until the situation changes">
        Dismiss
      </button>
      <button type="button" className={btn} disabled={hide.isPending} onClick={() => hide.mutate({ key: k, hours: 4 })}>
        Snooze 4 h
      </button>
      <button type="button" className={btn} disabled={hide.isPending} onClick={() => hide.mutate({ key: k, hours: 24 })}>
        Until tomorrow
      </button>
    </p>
  );
}

/** How many are put away, with a way to bring them all back. */
function ShowAgain() {
  const hide = useHideNotification();
  const all = useQuery({ queryKey: ["planning", "notifications", "all"], queryFn: () => api.get<Notification[]>("/dashboard/notifications?all=1") });
  const n = all.data?.filter((x) => x.hidden).length ?? 0;
  if (!n) return null;
  return (
    <p className="flex shrink-0 items-center justify-between border-t border-line px-4 py-2 text-sm text-muted">
      {n} put away
      <button type="button" className="font-medium text-primary hover:underline" disabled={hide.isPending} onClick={() => hide.mutate({ show: null })}>
        Show all again
      </button>
    </p>
  );
}
