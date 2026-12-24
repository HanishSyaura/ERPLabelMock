import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/** The planned step that was dropped at the front of a machine's queue. */
export interface CutDrop {
  workOrderId: string;
  woNo: string;
  woProcessId: string;
  process: string;
  /** Where it was dropped. */
  machineId: string;
  machineCode: string;
  /** The machine it leaves, when it was dropped on another one: it moves there and stays there. */
  fromCode?: string;
}

/** Pixels the pointer moves before a click becomes a drag. */
const DRAG_PX = 6;

interface Drag<T> {
  item: T;
  x: number;
  y: number;
  /** Machine whose place it is over (null = letting go does nothing). */
  over: string | null;
}

/**
 * Dragging a planned job with a mouse or pen to the front of a machine's queue,
 * on the timeline and in the list of a machine (touch scrolls). It listens on
 * the window, so a refresh in the middle of a drag doesn't lose the pointer.
 * `zone(machineId)` goes on every place it can be dropped, its own machine's first.
 */
export function useQueueDrag<T>(onDrop: (item: T, machineId: string) => void) {
  const [active, setActive] = useState<Drag<T> | null>(null);
  const zones = useRef(new Map<string, HTMLElement>());
  const zone = (machineId: string) => (el: HTMLElement | null) => {
    if (el) zones.current.set(machineId, el);
    else zones.current.delete(machineId);
  };
  const own = useRef("");
  const dragged = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const dragging = !!active;
  // On a long period the front of the queue can be scrolled out of view.
  useEffect(() => {
    if (dragging) zones.current.get(own.current)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [dragging]);

  const overAt = (x: number, y: number) => {
    for (const [machineId, el] of zones.current) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return machineId;
    }
    return null;
  };
  const start = (e: ReactPointerEvent, item: T, machineId: string) => {
    own.current = machineId;
    dragged.current = false;
    if (e.button !== 0 || e.pointerType === "touch") return;
    stop.current?.();
    const from = { x: e.clientX, y: e.clientY };
    const listeners = new AbortController();
    const end = () => {
      listeners.abort();
      stop.current = null;
      setActive(null);
    };
    stop.current = end;
    const on = { signal: listeners.signal };
    window.addEventListener(
      "pointermove",
      (m) => {
        if (!dragged.current && Math.hypot(m.clientX - from.x, m.clientY - from.y) < DRAG_PX) return;
        dragged.current = true;
        setActive({ item, x: m.clientX, y: m.clientY, over: overAt(m.clientX, m.clientY) });
      },
      on,
    );
    window.addEventListener(
      "pointerup",
      (u) => {
        const machineId = dragged.current ? overAt(u.clientX, u.clientY) : null;
        end();
        if (machineId) onDrop(item, machineId);
      },
      on,
    );
    window.addEventListener("pointercancel", () => ((dragged.current = false), end()), on);
    // Also after Escape: the click of this release comes first, then clicks are normal again.
    window.addEventListener("pointerup", () => setTimeout(() => (dragged.current = false)), { once: true });
    window.addEventListener(
      "keydown",
      (k) => {
        if (k.key !== "Escape" || !dragged.current) return;
        // Only the drag ends, not the window it is in.
        k.preventDefault();
        end();
      },
      on,
    );
  };
  /** The click that follows a drag is not a click. */
  const justDragged = () => dragged.current;
  return { active, zone, start, justDragged };
}

/** Next to the pointer. A popover, so it is on top of a window too. */
export function DragLabel({ x, y, title, hint }: { x: number; y: number; title: string; hint: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.showPopover(), []);
  return (
    <div ref={box} popover="manual" className="pointer-events-none fixed m-0 rounded-md edge lift bg-surface px-3 py-2 text-sm text-text" style={{ inset: "auto", left: Math.min(x + 14, window.innerWidth - 270), top: y + 14 }}>
      <p className="font-semibold">{title}</p>
      <p className="text-xs text-muted">{hint}</p>
    </div>
  );
}
