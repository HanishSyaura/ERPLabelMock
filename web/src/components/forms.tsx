import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { api, qs } from "@/lib/api";
import { useFormError } from "@/lib/use-form-error";
import { useToast } from "@/stores/toast";
import { Button, Dialog, Field, Input, Spinner } from "./ui";

/**
 * Change some URL values and keep the rest (a user journey keeps its step in the
 * same URL, so a page shown inside it must never replace the whole query). Empty
 * or null removes a value; the list page goes back to 1.
 */
export const withParams = (patch: Record<string, string | null | undefined>) => (prev: URLSearchParams) => {
  const next = new URLSearchParams(prev);
  for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
  next.delete("page");
  return next;
};

/** List filters kept in the URL; changing one goes back to page 1. */
export function useUrlFilters() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const set = (patch: Record<string, string>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
      if (!("page" in patch)) next.delete("page");
      return next;
    });
  return { get, set, page: Number(get("page") || 1) };
}

/** Dialog with one form: field errors next to the fields, anything else as a toast. */
export function FormDialog<R = unknown>({
  title,
  description,
  size,
  confirmLabel = "Save",
  tone = "primary",
  disabled,
  onSave,
  onDone,
  onClose,
  done,
  refresh,
  children,
}: {
  title: string;
  description?: string;
  size?: "sm" | "md" | "lg" | "xl";
  confirmLabel?: string;
  tone?: "primary" | "danger";
  disabled?: boolean;
  onSave: () => Promise<R>;
  onDone?: (r: R) => void;
  onClose: () => void;
  /** Toast after saving. */
  done: string | ((r: R) => string);
  /** Query keys (first part) to load again. */
  refresh: string[];
  children: (field: (path: string) => string | undefined) => ReactNode;
}) {
  const id = useId();
  const toast = useToast();
  const qc = useQueryClient();
  const { field, handle, setError } = useFormError();
  const save = useMutation({ mutationFn: onSave, onSettled: () => Promise.all([...refresh, "notifications"].map((k) => qc.invalidateQueries({ queryKey: [k] }))) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Opened from inside another form (Master Card draft): that one must not save too.
    e.stopPropagation();
    setError(null);
    // A lookup with text typed but nothing picked would be saved empty without a word.
    const unpicked = (e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>("[data-unpicked]");
    if (unpicked) {
      unpicked.focus();
      toast.error("A field has text that was not picked from its list. Pick it, or clear the text.");
      return;
    }
    save.mutate(undefined, {
      onSuccess: (r) => {
        toast.success(typeof done === "string" ? done : done(r));
        onClose();
        onDone?.(r);
      },
      onError: handle,
    });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size={size}
      title={title}
      description={description}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={tone} type="submit" form={id} loading={save.isPending} disabled={disabled}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        {children(field)}
      </form>
    </Dialog>
  );
}

export interface Picked {
  id: string;
  label: string;
  hint?: string | null;
}

/** Type to search, choose from the matches. Keeps the chosen record, not free text. */
export function LookupField({
  label,
  required,
  error,
  hint,
  placeholder,
  value,
  onChange,
  queryKey,
  search,
  className,
}: {
  label: string;
  required?: boolean;
  error?: string;
  hint?: string;
  placeholder?: string;
  value: Picked | null;
  onChange: (v: Picked | null) => void;
  queryKey: string;
  search: (q: string) => Promise<Picked[]>;
  className?: string;
}) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const found = useQuery({ queryKey: ["lookup", queryKey, q], queryFn: () => search(q), enabled: (open || text.trim() !== "") && !value, staleTime: 15_000 });
  const typed = text.trim().toLowerCase();
  // The record whose code is exactly what was typed or scanned comes first.
  const rows = [...(found.data ?? [])].sort((a, b) => Number(b.label.toLowerCase() === typed) - Number(a.label.toLowerCase() === typed));
  const exact = q.toLowerCase() === typed ? rows.find((r) => r.label.toLowerCase() === typed) : undefined;
  const pick = (r: Picked) => (onChange(r), setOpen(false), setText(""));
  // Typed but never picked: saving would silently leave it out, so say so (FormDialog refuses to save).
  const unpicked = !value && typed !== "" && !open;
  return (
    <Field label={label} required={required} error={error ?? (unpicked ? "Not chosen: pick it from the list, or clear the text" : undefined)} hint={hint} className={className}>
      {(p) =>
        value ? (
          <div className="flex min-h-9 items-center justify-between gap-2 rounded-md edge bg-surface px-3 py-1.5 text-sm">
            <span className="min-w-0">
              <span className="font-medium">{value.label}</span>
              {value.hint && <span className="block truncate text-xs text-muted">{value.hint}</span>}
            </span>
            <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
              Change
            </Button>
          </div>
        ) : (
          <div
            className="relative"
            onBlur={(e) => {
              if (e.currentTarget.contains(e.relatedTarget)) return;
              if (exact) pick(exact);
              else setOpen(false);
            }}
          >
            <Input
              {...p}
              value={text}
              placeholder={placeholder}
              autoComplete="off"
              data-unpicked={unpicked || undefined}
              onFocus={() => setOpen(true)}
              onChange={(e) => (setText(e.target.value), setOpen(true))}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                // Enter (or a scanner's Enter) picks the match instead of saving the form without it.
                e.preventDefault();
                const only = q.toLowerCase() === typed && rows.length === 1 ? rows[0] : undefined;
                if (exact ?? only) pick((exact ?? only)!);
              }}
            />
            {open && (
              <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-56 overflow-y-auto rounded-box border border-line bg-base-100 shadow-lg">
                {found.isPending ? (
                  <div className="p-3">
                    <Spinner />
                  </div>
                ) : found.error ? (
                  <p className="p-3 text-sm text-danger">{(found.error as Error).message}</p>
                ) : rows.length ? (
                  rows.map((r) => (
                    <button key={r.id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-surface-2 focus:bg-surface-2" onClick={() => pick(r)}>
                      <span className="font-medium">{r.label}</span>
                      {r.hint && <span className="block truncate text-xs text-muted">{r.hint}</span>}
                    </button>
                  ))
                ) : (
                  <p className="p-3 text-sm text-muted">Nothing found.</p>
                )}
              </div>
            )}
          </div>
        )
      }
    </Field>
  );
}

type Wrapped = Omit<Parameters<typeof LookupField>[0], "label" | "queryKey" | "search"> & { label?: string };

export const JobOrderField = ({ status, ...p }: Wrapped & { status?: string }) => (
  <LookupField
    label="Job Order"
    placeholder="Job Order no."
    {...p}
    queryKey={`wo-${status ?? ""}`}
    search={async (q) => (await api.list<{ id: string; woNo: string; fatherCode: string; labelDescription: string }>(`/planning/work-orders${qs({ page: 1, pageSize: 10, q, status })}`)).data.map((w) => ({ id: w.id, label: w.woNo, hint: `${w.fatherCode} · ${w.labelDescription}` }))}
  />
);

export const ColourField = (p: Wrapped) => (
  <LookupField
    label="Colour standard"
    placeholder="Code or name"
    {...p}
    queryKey="colour"
    search={async (q) =>
      (await api.list<{ id: string; code: string; name: string; current: { tolerance: string | null } }>(`/colour-standards${qs({ page: 1, pageSize: 10, q, status: "ACTIVE" })}`)).data.map((c) => ({ id: c.id, label: `${c.code} – ${c.name}`, hint: c.current.tolerance ? `Tolerance ΔE ${c.current.tolerance}` : "No tolerance: ΔE without pass / fail" }))
    }
  />
);
