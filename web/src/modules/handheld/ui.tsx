import { AlertOctagon, AlertTriangle, ArrowLeft, Check, CheckCircle2, ChevronRight, Info, X, XCircle, type LucideIcon } from "lucide-react";
import { useContext, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { useBlocker } from "react-router";
import { Button, Dialog, Spinner } from "@/components/ui";
import { cn, formatQty } from "@/lib/utils";
import type { rejectNotice } from "@/modules/shopfloor/reject";
import { InHandheld } from "./context";

/**
 * Building blocks of the handheld screens: the look of the web app (cards, pills,
 * area colour, status badges) with 56 px touch targets. Every handheld screen uses
 * these; no screen draws its own box, tile or button.
 */
export type Notice = ReturnType<typeof rejectNotice>;

export const Centered = ({ children }: { children: ReactNode }) => <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">{children}</div>;
export const Loading = () => (
  <Centered>
    <Spinner className="size-8" />
  </Centered>
);

export const Panel = ({ children, className }: { children: ReactNode; className?: string }) => <section className={cn("card card-border min-w-0 space-y-3 border-edge bg-base-100 p-4 shadow-xs", className)}>{children}</section>;

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-base font-semibold tracking-tight">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Icon on the area colour, as on the web sidebar and Modules page. */
export const IconTile = ({ icon: Icon, className }: { icon: LucideIcon; className?: string }) => (
  <span className={cn("mesh mesh-tile size-12!", className)}>
    <Icon className="size-6" />
  </span>
);

/** A row that opens something. */
export function RowButton({ icon, title, sub, aside, highlight, className, ...rest }: { icon?: LucideIcon; title: ReactNode; sub?: ReactNode; aside?: ReactNode; highlight?: boolean } & Omit<ComponentProps<"button">, "title">) {
  return (
    <button
      type="button"
      {...rest}
      className={cn("flex min-h-16 w-full items-center gap-3 rounded-box border p-3 text-left shadow-xs transition-colors active:bg-base-200 disabled:opacity-50", highlight ? "border-action bg-action/8" : "border-edge bg-base-100", className)}
    >
      {icon && <IconTile icon={icon} />}
      <span className="min-w-0 flex-1">
        <span className="block text-lg leading-snug font-semibold break-words">{title}</span>
        {sub && <span className="block text-sm text-muted">{sub}</span>}
      </span>
      {aside}
      <ChevronRight className="size-5 shrink-0 text-muted" aria-hidden />
    </button>
  );
}

/** One of several answers. */
export function Tile({ on, tone, className, children, ...rest }: { on: boolean; tone?: "success" | "danger" } & ComponentProps<"button">) {
  const chosen = tone === "success" ? "border-success bg-success text-success-content" : tone === "danger" ? "border-error bg-error text-error-content" : "border-action bg-action/10 ring-1 ring-action";
  return (
    <button type="button" aria-pressed={on} {...rest} className={cn("min-h-14 min-w-0 rounded-field border px-3 py-2 text-left text-base font-medium transition-colors disabled:opacity-50", on ? chosen : "border-edge bg-base-100 active:bg-base-200", className)}>
      {children}
    </button>
  );
}

export function PassTiles({ label, value, onChange }: { label: string; value?: boolean | null; onChange: (v: boolean) => void }) {
  return (
    <div className="mt-2 grid grid-cols-2 gap-2">
      {[true, false].map((v) => (
        <Tile key={String(v)} on={value === v} tone={v ? "success" : "danger"} aria-label={`${label}: ${v ? "OK" : "not OK"}`} onClick={() => onChange(v)} className="flex items-center justify-center gap-2 text-lg font-semibold">
          {v ? <Check className="size-5" /> : <X className="size-5" />} {v ? "OK" : "Not OK"}
        </Tile>
      ))}
    </div>
  );
}

/** Main buttons of a screen: always in reach at the bottom of the handheld. */
export function Actions({ children, className }: { children: ReactNode; className?: string }) {
  const inApp = useContext(InHandheld);
  return <div className={cn("flex gap-2", inApp && "sticky bottom-0 mt-auto z-10 -mx-4 -mb-4 border-t border-line bg-base-100 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]", className)}>{children}</div>;
}

export const Big = ({ label, value, unit, strong }: { label: string; value: string; unit?: string; strong?: boolean }) => (
  <div className={cn("min-w-0 rounded-field px-3 py-2", strong ? "bg-action/10" : "bg-surface-2")}>
    <p className="text-xs text-muted">{label}</p>
    <p className="font-display text-2xl font-semibold break-words tabular-nums">
      {formatQty(value)} <span className="inline-block font-sans text-sm font-normal whitespace-nowrap text-muted">{unit}</span>
    </p>
  </div>
);

export function Progress({ good, target }: { good: string; target: string }) {
  const pct = Number(target) ? Math.min(100, Math.floor((Number(good) / Number(target)) * 100)) : 0;
  return (
    <div className="flex items-center gap-3">
      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-neutral-soft" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Process progress">
        <div className="h-full rounded-full bg-action" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-sm font-medium tabular-nums">{pct}%</span>
    </div>
  );
}

export function StepBar({ steps, current }: { steps: string[]; current: number }) {
  return (
    <div>
      <div className="flex gap-1" aria-hidden>
        {steps.map((s, i) => (
          <span key={s} className={cn("h-1.5 flex-1 rounded-full", i <= current ? "bg-action" : "bg-neutral-soft")} />
        ))}
      </div>
      <p className="mt-1.5 text-sm text-muted">
        Step {Math.min(current + 1, steps.length)} of {steps.length}: <span className="font-semibold text-text">{steps[Math.min(current, steps.length - 1)]}</span>
      </p>
    </div>
  );
}

/** Digits with one decimal point; a comma counts as the point. */
export const cleanNumber = (v: string, negative = false) => {
  const minus = negative && v.trim().startsWith("-") ? "-" : "";
  const [whole = "", ...rest] = v.replace(/,/g, ".").replace(/[^\d.]/g, "").split(".");
  return minus + whole.replace(/^0+(?=\d)/, "") + (rest.length ? `.${rest.join("")}` : "");
};

export function NumberInput({ value, onChange, unit, negative, className, ...rest }: { value: string; onChange: (v: string) => void; unit?: string | null; negative?: boolean } & Omit<ComponentProps<"input">, "value" | "onChange">) {
  return (
    <span className="flex items-center gap-2">
      <input
        value={value}
        onChange={(e) => onChange(cleanNumber(e.target.value, negative))}
        // Select the figure so a new count replaces it instead of adding digits.
        onFocus={(e) => e.currentTarget.select()}
        // Phone keypads for decimals have no minus sign.
        inputMode={negative ? "text" : "decimal"}
        autoComplete="off"
        {...rest}
        className={cn("input h-14 min-w-0 flex-1 text-2xl font-semibold tabular-nums", className)}
      />
      {unit && <span className="min-w-12 text-base text-muted">{unit}</span>}
    </span>
  );
}

export function QtyInput({ label, value, onChange, unit, autoFocus, hint }: { label: string; value: string; onChange: (v: string) => void; unit: string; autoFocus?: boolean; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-base font-medium">{label}</span>
      <NumberInput value={value} onChange={onChange} unit={unit} autoFocus={autoFocus} />
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function TextInput({ label, value, onChange, list, hint }: { label: string; value: string; onChange: (v: string) => void; list?: string; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-base font-medium">{label}</span>
      <input value={value} list={list} onChange={(e) => onChange(e.target.value)} maxLength={500} className="input h-14 w-full text-lg" />
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

const TONES = { danger: ["bg-danger-soft border-error/30", "text-danger", AlertOctagon], warning: ["bg-warning-soft border-warning/30", "text-warning", AlertTriangle], info: ["bg-info-soft border-info/30", "text-info", Info], success: ["bg-success-soft border-success/30", "text-success", CheckCircle2] } as const;
export function Alert({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  const [box, ink, Icon] = TONES[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("flex gap-3 rounded-field border p-3 text-base", box)}>
      <Icon className={cn("mt-0.5 size-5 shrink-0", ink)} aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export const BackLink = ({ onClick, label = "Back" }: { onClick: () => void; label?: string }) => (
  <button type="button" onClick={onClick} className="btn btn-ghost -ml-3 h-11 gap-1.5 px-3 text-base font-medium">
    <ArrowLeft className="size-5" /> {label}
  </button>
);

// ---------------------------------------------------------------------------
// Leaving a form
// ---------------------------------------------------------------------------
let letGo = false;
/** The next move is ours (a save that worked opens the next screen): don't ask. */
export const allowLeave = () => {
  letGo = true;
  setTimeout(() => (letGo = false), 300);
};

/** Asks before Back (button or phone) throws away what was entered. */
function LeaveGuard() {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !letGo && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  const blocked = blocker.state === "blocked";
  return (
    <Dialog
      open={blocked}
      onClose={() => blocker.reset?.()}
      title="Leave without saving?"
      size="sm"
      footer={
        <>
          <Button size="lg" onClick={() => blocker.proceed?.()}>
            Leave
          </Button>
          <Button size="lg" variant="primary" onClick={() => blocker.reset?.()}>
            Stay
          </Button>
        </>
      }
    >
      <p className="text-base">What you entered here is not saved yet.</p>
    </Dialog>
  );
}
export function GuardForm({ dirty }: { dirty: boolean }) {
  return useContext(InHandheld) && dirty ? <LeaveGuard /> : null;
}

export function FormScreen({ title, subtitle, onCancel, cancelLabel = "Cancel", dirty = false, children }: { title: string; subtitle?: string; onCancel: () => void; cancelLabel?: string; dirty?: boolean; children: ReactNode }) {
  const inApp = useContext(InHandheld);
  useEffect(() => {
    if (inApp) window.scrollTo(0, 0);
  }, [inApp]);
  return (
    <div className={cn("mx-auto flex w-full max-w-xl flex-col gap-4", inApp && "flex-1")}>
      <GuardForm dirty={dirty} />
      <div>
        <BackLink onClick={onCancel} label={cancelLabel} />
        <h2 className="font-display text-xl font-semibold tracking-tight">{title}</h2>
        {subtitle && <p className="text-base text-muted">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

export function ResultPanel({ ok, title, lines, notice, onDone, doneLabel = "OK", children }: { ok: boolean; title: string; lines: string[]; notice?: Notice; onDone: () => void; doneLabel?: string; children?: ReactNode }) {
  // A tap meant for the save button must not close the result at once.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 400);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="mx-auto w-full max-w-xl space-y-3">
      <Panel className="items-center gap-3 py-8 text-center">
        <span className={cn("grid size-20 place-items-center rounded-full", ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}>{ok ? <CheckCircle2 className="size-11" /> : <XCircle className="size-11" />}</span>
        <p role="status" className="font-display text-2xl font-semibold tracking-tight">{title}</p>
        <div className="max-w-full space-y-1 text-base break-words">
          {lines.map((l, i) => (
            <p key={i}>{l}</p>
          ))}
        </div>
      </Panel>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Button size="xl" variant="primary" className="w-full" onClick={() => ready && onDone()}>
        {doneLabel}
      </Button>
      {children}
    </div>
  );
}

export function ErrorPanel({ message, onRetry, retryLabel = "Try again" }: { message: string; onRetry: () => void; retryLabel?: string }) {
  return (
    <Panel className="mx-auto w-full max-w-xl items-center gap-3 py-8 text-center">
      <span className="grid size-16 place-items-center rounded-full bg-danger-soft text-danger">
        <XCircle className="size-9" />
      </span>
      <p className="text-lg">{message}</p>
      <Button size="xl" className="w-full" onClick={onRetry}>
        {retryLabel}
      </Button>
    </Panel>
  );
}

/** One check of a set-up sheet, parameter sheet or inspection. */
export function CheckCard({ label, required, limits, last, children }: { label: string; required?: boolean; limits?: string | null; last?: string | null; children: ReactNode }) {
  return (
    <li className="rounded-box border border-edge bg-base-100 p-3">
      <p className="text-lg font-semibold">
        {label}
        {required && <span className="ml-1 text-danger" title="Required">*</span>}
      </p>
      {limits && <p className="text-base text-muted first-letter:uppercase">{limits}</p>}
      {last && (
        <p className="text-base">
          Last time <span className="font-semibold">{last}</span>
        </p>
      )}
      {children}
    </li>
  );
}
