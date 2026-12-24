import { useCallback } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";

/**
 * Steps of a handheld screen live in the address (?do=, ?insp= …), so the phone's
 * Back goes back one step instead of leaving the screen, and a reload stays on it.
 */
export function useSteps() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { key } = useLocation();
  /** Open a step (null removes a value). `replace` when Back must not return to the step left. */
  const open = useCallback(
    (next: Record<string, string | null>, replace = false) => {
      const p = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(next)) v === null ? p.delete(k) : p.set(k, v);
      void navigate({ search: p.toString() }, { replace });
    },
    [navigate],
  );
  /** Back to the step before; the values named are dropped when this was the first page opened. */
  const back = useCallback((...names: string[]) => (key === "default" ? open(Object.fromEntries(names.map((n) => [n, null])), true) : void navigate(-1)), [key, navigate, open]);
  return { params, open, back };
}
