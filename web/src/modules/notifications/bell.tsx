import { Bell } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { groupByType, useNotifications, type LinkFor } from "./api";

const NotificationPane = lazy(() => import("./pane"));

const readSeen = (key: string): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
};

/** Bell in the header: how many things wait, red while some are unread (kept in this browser). */
export function NotificationBell({ linkFor }: { linkFor?: LinkFor }) {
  const { session } = useAuth();
  const store = `mes.seenNotifications.${session?.user.username ?? ""}`;
  const [seen, setSeen] = useState(() => readSeen(store));
  const [open, setOpen] = useState(false);
  const list = useNotifications().data ?? [];
  const keys = list.map((n) => n.key);
  const rows = groupByType(list).length;
  const fresh = keys.filter((k) => !seen.includes(k)).length;

  const markRead = (read: string[]) => {
    // Only what still waits is remembered.
    const next = keys.filter((k) => seen.includes(k) || read.includes(k));
    setSeen(next);
    try {
      localStorage.setItem(store, JSON.stringify(next));
    } catch {
      /* storage unavailable: remembered until the page is reloaded */
    }
  };

  return (
    <>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className={cn("relative rounded-full hover:bg-neutral-soft", linkFor ? "p-3" : "p-2")} aria-haspopup="dialog" aria-label={`Notifications: ${rows} open, ${fresh} unread`}>
        <Bell className="size-5" />
        {keys.length > 0 && (
          <span className={cn("absolute -top-0.5 -right-0.5 min-w-5 rounded-full border-[1.5px] border-edge px-1 text-center text-[11px] leading-4 font-bold tabular-nums", fresh ? "bg-danger-fill text-on-fill" : "bg-surface text-text")}>
            {rows > 99 ? "99+" : rows}
          </span>
        )}
      </button>
      {open && (
        <Suspense fallback={null}>
          <NotificationPane isNew={(k) => !seen.includes(k)} onRead={markRead} onClose={() => setOpen(false)} linkFor={linkFor} />
        </Suspense>
      )}
    </>
  );
}
