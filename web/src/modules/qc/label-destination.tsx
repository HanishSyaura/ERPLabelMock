import { PackageCheck, Truck } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LabelDestination } from "./api";

const CHOICES = [
  { id: "STOCK", label: "Keep in stock", icon: PackageCheck, hint: () => "Sent to Finished goods in the WMS." },
  { id: "DELIVERY", label: "Direct delivery", icon: Truck, hint: (order: string | null) => `Goes on the draft delivery order of ${order ?? "this order"} in Sales.` },
] as const;

/** Where the cartons go once they have their labels. Never chosen beforehand: it sends them. */
export function DestinationChoice({ value, onChange, order, name, error }: { value: LabelDestination | null; onChange: (v: LabelDestination) => void; order: string | null; name: string; error?: string }) {
  return (
    <fieldset className="min-w-0 sm:col-span-2" aria-describedby={error ? `${name}-error` : undefined}>
      <legend className="mb-1 text-sm font-medium">
        Where do these cartons go? <span className="text-danger" aria-hidden>*</span>
      </legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {CHOICES.map(({ id, label, icon: Icon, hint }) => (
          <label key={id} className={cn("flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm", value === id ? "border-primary bg-surface-2" : "border-line")}>
            <input type="radio" name={name} className="mt-0.5" checked={value === id} onChange={() => onChange(id)} />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 font-medium">
                <Icon className="size-4 text-muted" aria-hidden /> {label}
              </span>
              <span className="text-xs text-muted">{hint(order)}</span>
            </span>
          </label>
        ))}
      </div>
      {error && <p id={`${name}-error`} className="mt-1 text-xs text-danger">{error}</p>}
    </fieldset>
  );
}
