import { Checkbox, Field, Input } from "@/components/ui";
import { formatDate, formatDateTime } from "@/lib/utils";
import { todayInput, type DeliverySuggestion } from "./api";

export interface DeliveryValue {
  /** Not urgent: empty = production's date, else the later day the customer chose. */
  deliveryDate: string;
  urgent: boolean;
  urgentReason: string;
}
type FieldError = (path: string) => string | undefined;

const duration = (minutes: number) => `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

/** The delivery date is production's or any later day; an earlier one is for an urgent customer only, with the reason. */
export function DeliveryDateField({ value: v, suggestion: s, working, ready, field, path, onChange }: { value: DeliveryValue; suggestion?: DeliverySuggestion; working: boolean; ready: boolean; field: FieldError; path: string; onChange: (patch: Partial<DeliveryValue>) => void }) {
  const hint = v.urgent ? "The date the customer asks for" : working ? "Asking production…" : s?.date ? (v.deliveryDate > s.date ? `Later than production's ${formatDate(s.date)}` : "Earliest date from production; a later day is fine") : s || ready ? undefined : "Worked out from the Part Code and quantity";
  const early = !v.urgent && !!s?.date && !!v.deliveryDate && v.deliveryDate < s.date ? `Production is ready on ${formatDate(s.date)} at the earliest. For an earlier date, tick that the customer is urgent` : undefined;
  return (
    <Field label="Delivery date" required error={early ?? field(`${path}.deliveryDate`)} hint={hint}>
      {(p) => (v.urgent || s?.date ? <Input {...p} type="date" min={v.urgent ? todayInput() : s!.date!} value={v.deliveryDate || (v.urgent ? "" : s!.date!)} onChange={(e) => onChange({ deliveryDate: e.target.value })} /> : <Input {...p} type="date" readOnly className="bg-base-200" value={v.deliveryDate} />)}
    </Field>
  );
}

export function DeliveryDateFacts({ value: v, suggestion: s, field, path, onChange }: { value: DeliveryValue; suggestion?: DeliverySuggestion; field: FieldError; path: string; onChange: (patch: Partial<DeliveryValue>) => void }) {
  const tooEarly = v.urgent && !!v.deliveryDate && !!s?.urgentDate && v.deliveryDate < s.urgentDate;
  return (
    <div className="mt-4 space-y-3 border-t border-line pt-3 text-sm">
      {s?.note && <p className="rounded-md bg-warning-soft px-3 py-2 text-warning">Production can't work out a delivery date. {s.note}</p>}
      {s?.date && (
        <div>
          <p>
            Ready <span className="font-medium">{formatDateTime(s.readyAt)}</span> behind the orders already in production, {duration(s.steps.reduce((sum, x) => sum + x.minutes, 0))} of machine time.
          </p>
          <ol className="mt-1.5 space-y-1 text-muted">
            {s.steps.map((x, i) => (
              <li key={i}>
                {x.process} on {x.machine}: {formatDateTime(x.start)} to {formatDateTime(x.end)} ({duration(x.minutes)})
              </li>
            ))}
          </ol>
          <p className="mt-1.5 text-xs text-muted">Worked out as if the material is there.</p>
        </div>
      )}
      <Checkbox label="Customer is urgent" description="Use the customer's date. Production gets the order as urgent." checked={v.urgent} onChange={(e) => onChange({ urgent: e.target.checked, deliveryDate: e.target.checked ? (s?.urgentDate ?? s?.date ?? "") : "" })} />
      {v.urgent && (
        <>
          <Field label="Why the customer needs it earlier" required error={field(`${path}.urgentReason`)}>
            {(p) => <Input {...p} maxLength={500} value={v.urgentReason} onChange={(e) => onChange({ urgentReason: e.target.value })} />}
          </Field>
          {s?.urgentDate && (
            <p className={tooEarly ? "rounded-md bg-warning-soft px-3 py-2 text-warning" : "text-muted"}>
              {tooEarly ? `Production can't make this date: put first, before the orders not started yet, it is ready on ${formatDate(s.urgentDate)}.` : `Put first, before the orders not started yet, it is ready on ${formatDate(s.urgentDate)}.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
