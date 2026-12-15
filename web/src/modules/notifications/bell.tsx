import { Bell } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { groupByType, useNotifications } from "./api";

const NotificationPane = lazy(() => import("./pane"));

const readSeen = (key: string): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
};

/** Bell in the header: how many things wait, red while some have not been seen in this browser. */
export function NotificationBell() {
  const { session } = useAuth();
  const store = `mes.seenNotifications.${session?.user.username ?? ""}`;
  const [seen, setSeen] = useState(() => readSeen(store));
  /** What had been seen when the pane was opened; null = closed. */
  const [openedWith, setOpenedWith] = useState<string[] | null>(null);
  const list = useNotifications().data ?? [];
  const keys = list.map((n) => n.key);
  const rows = groupByType(list).length;
  const fresh = keys.filter((k) => !seen.includes(k)).length;

  const markSeen = () => {
    if (!keys.length) return;
    setSeen(keys);
    try {
      localStorage.setItem(store, JSON.stringify(keys));
    } catch {
      /* storage unavailable: remembered until the page is reloaded */
    }
  };
  const close = () => {
    markSeen();
    setOpenedWith(null);
  };

  return (
    <>
      <button onClick={() => setOpenedWith(seen)} className="relative rounded-md p-2 hover:bg-neutral-soft" aria-haspopup="dialog" aria-label={`Notifications: ${rows} open, ${fresh} new`}>
        <Bell className="size-5" />
        {keys.length > 0 && (
          <span className={cn("absolute -top-0.5 -right-0.5 min-w-5 rounded-full border-[1.5px] border-edge px-1 text-center text-[11px] leading-4 font-bold tabular-nums", fresh ? "bg-danger-fill text-on-fill" : "bg-surface text-text")}>
            {rows > 99 ? "99+" : rows}
          </span>
        )}
      </button>
      {openedWith && (
        <Suspense fallback={null}>
          <NotificationPane isNew={(k) => openedWith.length > 0 && !openedWith.includes(k)} onClose={close} />
        </Suspense>
      )}
    </>
  );
}
