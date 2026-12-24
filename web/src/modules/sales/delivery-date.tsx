import { Checkbox, Field, Input } from "@/components/ui";
import { cn, formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { todayInput, type DeliverySuggestion } from "./api";

export interface DeliveryValue {
  /** Not urgent: empty = production's date, else the later day the customer chose. */
  deliveryDate: string;
  urgent: boolean;
  urgentReason: string;
}
type FieldError = (path: string) => string | undefined;

const duration = (minutes: number) => {
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), Math.round(minutes % 60)];
  return [d && `${d} d`, h && `${h} h`, m && `${m} min`].filter(Boolean).join(" ") || "0 min";
};
/** "today", "tomorrow", "in 5 days" for a day key. */
const daysAway = (key: string) => {
  const n = Math.round((Date.parse(key) - Date.parse(todayInput())) / 86_400_000);
  return n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
};

/** The delivery date is production's or any later day; an earlier one is for an urgent customer only, with the reason. */
export function DeliveryDateField({ value: v, suggestion: s, working, ready, field, path, onChange }: { value: DeliveryValue; suggestion?: DeliverySuggestion; working: boolean; ready: boolean; field: FieldError; path: string; onChange: (patch: Partial<DeliveryValue>) => void }) {
  const hint = v.urgent ? "The date the customer asks for" : working ? "Asking production…" : s?.date ? (v.deliveryDate > s.date ? `Later than production's ${formatDate(s.date)}` : `Earliest from production, ${daysAway(s.date)}. A later day is fine`) : s || ready ? undefined : "Worked out from the Part Code and quantity";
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
      {s?.date && <Production s={s} />}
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
          {!!s?.pushed.length && <Pushed rows={s.pushed} />}
        </>
      )}
    </div>
  );
}

const Fact = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
  <div className="min-w-0">
    <dt className="text-xs text-muted">{label}</dt>
    <dd className="font-semibold">{value}</dd>
    {hint && <dd className="text-xs text-muted">{hint}</dd>}
  </div>
);
const Head = ({ cells }: { cells: string[] }) => (
  <thead>
    <tr className="text-left text-xs text-muted">{cells.map((c, i) => <th key={c} className={cn("py-1 pr-4 font-medium whitespace-nowrap", i > 0 && "text-right")}>{c}</th>)}</tr>
  </thead>
);

/** Where the date comes from: the queue, every process with its machine, and the material. */
function Production({ s }: { s: DeliverySuggestion }) {
  const first = s.steps[0]!;
  const wait = Math.max(0, Math.round((Date.parse(first.start) - Date.now()) / 60_000));
  const short = s.materials.filter((m) => m.short === null || Number(m.short) > 0);
  return (
    <div className="space-y-4">
      <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Ready" value={formatDateTime(s.readyAt)} hint={s.finishHours ? `${daysAway(s.date!)}, with ${s.finishHours} h for QC and packing` : `${daysAway(s.date!)}, after the last process`} />
        <Fact label="Can start" value={formatDateTime(first.start)} hint={wait > 1 ? `${duration(wait)} from now` : "Straight away"} />
        <Fact label="Machine time" value={duration(s.steps.reduce((sum, x) => sum + x.setupMinutes + x.runMinutes, 0))} hint={`${s.steps.length} process${s.steps.length === 1 ? "" : "es"}, breaks not counted`} />
        <Fact label={`In front on ${first.machine}`} value={s.ahead.length ? `${s.ahead.length} order${s.ahead.length === 1 ? "" : "s"}` : "Nothing"} hint={s.ahead.length ? `${s.ahead.slice(-3).map((x) => x.no).join(", ")}${s.ahead.length > 3 ? ` and ${s.ahead.length - 3} before` : ""}` : undefined} />
      </dl>
      <div className="overflow-x-auto">
        <table className="w-full tabular-nums">
          <Head cells={["Process", "Machine", "Setup", "Run", "Start", "End"]} />
          <tbody>
            {s.steps.map((x, i) => (
              <tr key={i} className="border-t border-line text-right whitespace-nowrap">
                <td className="py-1.5 pr-4 text-left font-medium">{x.process}</td>
                <td className="py-1.5 pr-4">{x.machine}</td>
                <td className="py-1.5 pr-4">{duration(x.setupMinutes)}</td>
                <td className="py-1.5 pr-4">{duration(x.runMinutes)}</td>
                <td className="py-1.5 pr-4">{formatDateTime(x.start)}</td>
                <td className="py-1.5 pr-4">{formatDateTime(x.end)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {s.materials.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full tabular-nums">
            <Head cells={["Material", "Needed", "Free at the WMS", "Short"]} />
            <tbody>
              {s.materials.map((m, i) => (
                <tr key={i} className="border-t border-line text-right whitespace-nowrap">
                  <td className="max-w-72 py-1.5 pr-4 text-left"><span className="font-medium">{m.code}</span> <span className="block truncate text-xs text-muted">{m.description}</span></td>
                  <td className="py-1.5 pr-4">{m.need === null ? <span className="text-xs text-warning">{m.note}</span> : `${formatQty(m.need)} ${m.uom}`}</td>
                  <td className="py-1.5 pr-4">{formatQty(m.free)} {m.uom}</td>
                  <td className={cn("py-1.5 pr-4", Number(m.short) > 0 && "font-semibold text-warning")}>{m.short === null ? "—" : Number(m.short) > 0 ? `${formatQty(m.short)} ${m.uom}` : "Enough"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={short.length ? "rounded-md bg-warning-soft px-3 py-2 text-warning" : "text-xs text-muted"}>
        {short.length ? `The date is only good if the material is there by ${formatDateTime(first.start)}: ${short.map((m) => m.code).join(", ")}.` : s.materials.length ? "The material is free at the WMS now. It is booked when the planner releases the order." : "The Master Card lists no material, so it is not checked."}
      </p>
    </div>
  );
}

/** What putting this order first does to the others. */
function Pushed({ rows }: { rows: DeliverySuggestion["pushed"] }) {
  const late = rows.filter((r) => r.becomesLate).length;
  return (
    <div className={late ? "rounded-md bg-warning-soft px-3 py-2" : "rounded-md bg-base-200 px-3 py-2"}>
      <p className={late ? "font-medium text-warning" : "font-medium"}>
        Put first, it moves {rows.length} other order{rows.length === 1 ? "" : "s"}{late ? `, and ${late} of them would be late` : ", none past its required date"}.
      </p>
      <ul className="mt-1 space-y-0.5 text-xs">
        {rows.slice(0, 5).map((r) => <li key={r.no}>{r.no}: {formatDateTime(r.from)} to {formatDateTime(r.to)}{r.becomesLate ? ", late" : ""}</li>)}
        {rows.length > 5 && <li>and {rows.length - 5} more</li>}
      </ul>
    </div>
  );
}
