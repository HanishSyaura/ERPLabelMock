import { Check, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/** Floating panel under the control that opened it; closes on Esc, a click outside or scrolling the page behind. */
export function PopMenu({ anchor, onClose, align = "left", className, label, children }: { anchor: HTMLElement; onClose: () => void; align?: "left" | "right"; className?: string; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect();
    const p = ref.current!.getBoundingClientRect();
    const left = align === "right" ? a.right - p.width : a.left;
    const below = a.bottom + 6;
    setPos({
      left: Math.max(8, Math.min(left, window.innerWidth - p.width - 8)),
      top: below + p.height > window.innerHeight - 8 ? Math.max(8, window.innerHeight - p.height - 8) : below,
    });
  }, [anchor, align]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Only this panel closes, not the full-screen table or dialog around it.
      e.stopPropagation();
      e.preventDefault();
      close.current();
      anchor.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("scroll", outside, true);
    document.addEventListener("keydown", key, true);
    ref.current?.querySelector<HTMLElement>("button, a, input")?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("scroll", outside, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor]);
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? undefined : "hidden" }}
      className={cn("fixed z-50 max-h-[calc(100vh-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-line bg-base-100 p-1.5 text-base-content shadow-xl", className)}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    // A modal dialog sits above the page, so its menus must be inside it.
    anchor.closest("dialog") ?? document.body,
  );
}

export const PopLabel = ({ children }: { children: ReactNode }) => <p className="px-2 pt-1 pb-1.5 text-[0.6875rem] font-semibold text-muted">{children}</p>;

export function PopItem({ icon: Icon, on, onClick, children }: { icon?: LucideIcon; on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={cn("flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[0.8125rem] hover:bg-neutral-soft", on && "font-semibold")}>
      {Icon && <Icon className="size-4 shrink-0 text-muted" />}
      <span className="min-w-0 flex-1">{children}</span>
      {on && <Check className="size-4 shrink-0" />}
    </button>
  );
}
