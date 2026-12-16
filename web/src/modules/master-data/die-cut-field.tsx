import { useQuery } from "@tanstack/react-query";
import { LookupField, type Picked } from "@/components/forms";
import { Field, Input } from "@/components/ui";
import { api, qs } from "@/lib/api";
import type { DieCut } from "./api";

/** One die by id (for the chosen value of a die field). */
export const useDieCut = (id: string | null | undefined) =>
  useQuery({ queryKey: ["die-cuts", "one", id], queryFn: () => api.get<DieCut>(`/die-cuts/${id}`), enabled: !!id, staleTime: 60_000 });

const picked = (d: DieCut): Picked => ({
  id: d.id,
  label: `${d.code} – ${d.description}`,
  hint: `${d.labelWidthMm} × ${d.labelHeightMm} mm, ${d.across} × ${d.around}${d.location ? ` · ${d.location}` : ""}`,
});

/**
 * Die Cut Code picker: search the whole Die Cut Master (active dies) by number,
 * description or location, instead of a fixed-length dropdown.
 */
export function DieCutField({
  value,
  onChange,
  label = "Die Cut Code",
  hint,
  error,
  disabled,
  className,
}: {
  value: string;
  onChange: (id: string) => void;
  label?: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  className?: string;
}) {
  const die = useDieCut(value);
  const current = value ? (die.data ? picked(die.data) : { id: value, label: die.isPending ? "Loading…" : "Unknown die" }) : null;
  if (disabled) {
    return (
      <Field label={label} hint={hint} error={error} className={className}>
        {(p) => <Input {...p} value={current ? current.label : "No die"} disabled />}
      </Field>
    );
  }
  return (
    <LookupField
      label={label}
      hint={hint}
      error={error}
      className={className}
      placeholder="Search die no., description or location"
      value={current}
      onChange={(v) => onChange(v?.id ?? "")}
      queryKey="die-cut"
      search={async (q) => (await api.list<DieCut>(`/die-cuts${qs({ page: 1, pageSize: 15, q, status: "ACTIVE" })}`)).data.map(picked)}
    />
  );
}
