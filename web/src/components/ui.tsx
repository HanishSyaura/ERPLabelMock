import { Loader2, X } from "lucide-react";
import {
  forwardRef,
  useContext,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { InlineDialog } from "./embed";

/* ---------- Button ---------- */
type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg" | "xl";
/* daisyUI buttons (btn). */
const variants: Record<Variant, string> = {
  primary: "btn-primary",
  secondary: "border-edge bg-base-100 shadow-xs hover:bg-base-200",
  ghost: "btn-ghost",
  danger: "btn-error",
};
const sizes: Record<Size, string> = {
  // Phones get 40–44px touch targets; desktop keeps the compact sizes.
  sm: "btn-sm h-10 sm:h-8 px-3 text-sm gap-1.5",
  md: "h-11 sm:h-9 px-4 text-sm gap-2",
  lg: "btn-lg h-11 px-5 text-base gap-2",
  // Handheld: large touch targets
  xl: "btn-xl h-14 px-6 text-lg gap-3",
};

const buttonBase = "btn shrink-0 font-medium whitespace-nowrap [&>svg]:shrink-0";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading, icon, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        buttonBase,
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
});

/** A link that looks like a button (never a button inside a link). */
export function LinkButton({ to, variant = "secondary", size = "md", className, children }: { to: string; variant?: Variant; size?: Size; className?: string; children: ReactNode }) {
  return (
    <Link to={to} className={cn(buttonBase, variants[variant], sizes[size], className)}>
      {children}
    </Link>
  );
}

/* ---------- Form controls ---------- */
/* daisyUI form controls (input, select, textarea). */
const control = "w-full text-base sm:text-sm placeholder:text-muted/70 aria-[invalid=true]:border-error";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cn("input", control, "h-11 sm:h-9", className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cn("textarea", control, "min-h-20 py-2", className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} className={cn("select", control, "h-11 sm:h-9", className)} {...rest}>
      {children}
    </select>
  );
});

/** Label + control + hint/error. Passes id and aria props to its child via render prop. */
export function Field({
  label,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  className?: string;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby"?: string }) => ReactNode;
}) {
  const id = useId();
  const descId = error || hint ? `${id}-desc` : undefined;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </label>
      {children({ id, "aria-invalid": !!error, "aria-describedby": descId })}
      {(error || hint) && (
        <p id={descId} className={cn("text-xs", error ? "text-danger" : "text-muted")}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

export function Checkbox({ label, description, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; description?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input type="checkbox" className="checkbox checkbox-sm checkbox-primary mt-0.5 shrink-0" {...rest} />
      <span className="min-w-0">
        <span className="block">{label}</span>
        {description && <span className="block text-xs text-muted">{description}</span>}
      </span>
    </label>
  );
}

/* ---------- Display ---------- */
export type Tone = "neutral" | "primary" | "success" | "warning" | "danger" | "info";
/* daisyUI soft badges. */
const tones: Record<Tone, string> = {
  neutral: "badge-neutral",
  primary: "badge-primary",
  success: "badge-success",
  warning: "badge-warning",
  danger: "badge-error",
  info: "badge-info",
};
export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn("badge badge-soft badge-sm h-auto min-h-5 gap-1 py-0.5 font-medium whitespace-nowrap", tones[tone], className)}>{children}</span>;
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("card card-border min-w-0 border-edge bg-base-100 shadow-xs", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 edge-b px-4 py-3">
          <h2 className="font-display text-base font-semibold tracking-tight">{title}</h2>
          {actions}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cn("size-5 animate-spin text-muted", className)} />;

/* ---------- Dialog (native <dialog>: focus trap + Esc for free) ---------- */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
}) {
  const inline = useContext(InlineDialog);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d || inline) return;
    if (open && !d.open) {
      d.showModal();
      // showModal() focuses the first focusable element (the Close button);
      // move focus to the first form field instead, as React's autoFocus intends.
      requestAnimationFrame(() => {
        const field = d.querySelector<HTMLElement>(
          "[data-autofocus], [role='combobox']:not([disabled]), input:not([type='hidden']):not([disabled]), textarea:not([disabled]), select:not([disabled])",
        );
        field?.focus();
      });
    }
    if (!open && d.open) d.close();
  }, [open, inline]);
  if (inline)
    return open ? (
      <section className="card card-border min-w-0 border-edge bg-base-100 shadow-xs">
        <header className="edge-b px-5 py-4">
          <h2 className="font-display text-lg leading-snug font-semibold tracking-tight">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </header>
        <InlineDialog.Provider value={false}>
          <div className="px-5 py-4">{children}</div>
          {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line bg-base-200/60 px-5 py-3 max-sm:[&>*]:flex-1">{footer}</footer>}
        </InlineDialog.Provider>
      </section>
    ) : null;
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className={cn(
        "modal modal-bottom sm:modal-middle",
      )}
    >
      {open && (
        <div
          className={cn(
            "modal-box flex max-h-[92dvh] w-full flex-col p-0 sm:max-h-[85vh] sm:w-[calc(100%-2rem)]",
            size === "sm" ? "sm:max-w-md" : size === "md" ? "sm:max-w-xl" : size === "lg" ? "sm:max-w-3xl" : "sm:max-w-6xl",
          )}
        >
          <header className="flex items-start justify-between gap-4 edge-b px-5 py-4">
            <div className="min-w-0">
              <h2 className="font-display text-lg leading-snug font-semibold tracking-tight">{title}</h2>
              {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
            </div>
            <button onClick={onClose} className="btn btn-sm btn-circle btn-ghost -m-1 text-muted sm:m-0" aria-label="Close">
              <X className="size-4" />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line bg-base-200/60 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-sm:[&>*]:flex-1">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
