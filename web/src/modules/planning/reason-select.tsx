import { Field, Select } from "@/components/ui";
import { cn } from "@/lib/utils";

export interface ReasonOption {
  id: string;
  code: string;
  description: string;
}

/**
 * Optional pick from the Reason Code master (machine change, hold). Choosing one
 * keeps its id for reports and gives the words to the reason text when that is
 * still empty. Renders nothing when the category has no reasons yet.
 */
export function ReasonCodeSelect({
  reasons,
  value,
  onPick,
  large,
  error,
}: {
  reasons: ReasonOption[] | undefined;
  value: string;
  onPick: (reason: ReasonOption | null) => void;
  large?: boolean;
  error?: string;
}) {
  if (!reasons?.length) return null;
  return (
    <Field label="Reason code" error={error} hint="From Master Data › Reason Code">
      {(p) => (
        <Select {...p} className={cn(large && "h-14 rounded-xl text-lg")} value={value} onChange={(e) => onPick(reasons.find((r) => r.id === e.target.value) ?? null)}>
          <option value="">No reason code</option>
          {reasons.map((r) => (
            <option key={r.id} value={r.id}>
              {r.code} · {r.description}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}
