import { useState } from "react";
import { useToast } from "@/stores/toast";
import { ApiError } from "./api";

/** Bring the first field the server flagged into view (in the open dialog first). */
function showFirstInvalid() {
  // Twice: the field gets aria-invalid on the render after setError.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('[role="dialog"] [aria-invalid="true"], dialog[open] [aria-invalid="true"]') ?? document.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.focus({ preventScroll: true });
    }),
  );
}

/**
 * Field errors go to the form; anything else to a toast. A refused save also says
 * so in a toast and scrolls to the first flagged field: in a long form the field can
 * be out of view, and a save must never look as if nothing happened.
 */
export function useFormError() {
  const toast = useToast();
  const [error, setError] = useState<ApiError | null>(null);
  const handle = (e: unknown) => {
    if (e instanceof ApiError && e.issues.length) {
      setError(e);
      const [first, ...rest] = e.issues;
      toast.error(`Not saved: ${first!.message}${rest.length ? ` (and ${rest.length} more)` : ""}.`);
      showFirstInvalid();
    } else toast.error(e);
  };
  return { error, setError, handle, field: (path: string) => error?.field(path) };
}

/** Random id for idempotent shopfloor requests (one per user action, reused on retry). */
export const newTxnId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
