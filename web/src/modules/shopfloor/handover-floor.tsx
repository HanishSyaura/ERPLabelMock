import type { ReactNode } from "react";
import { Link } from "react-router";
import { Badge, type Tone } from "@/components/ui";
import { formatDateTime, formatQty, humanize } from "@/lib/utils";

/**
 * The floor a shift handover carries (server `snapshot()`, v2). Handovers
 * written before v2 have `running` and `down` only, without record ids.
 */
export interface HandoverFloor {
  v?: 2;
  running: { machineId?: string; machine: string; workOrderId?: string; woNo: string; process: string; good: string; target: string; uom: string; operator: string | null; stop: string | null; stopSince?: string | null; firstArticle?: "PASSED" | "NOT_PASSED" | null }[];
  down: { id?: string; machineId?: string; machine: string; breakdownNo: string; reason: string; since: string }[];
  shift?: {
    start: string;
    end: string;
    upTo: string;
    output: { machineId: string; machine: string; uom: string; good: string; reject: string }[];
    stops: { machineId: string; machine: string; reason: string; startedAt: string; endedAt: string | null }[];
    breakdowns: { id: string; machineId: string; machine: string; breakdownNo: string; reason: string; reportedAt: string; resolvedAt: string | null }[];
  };
  waiting?: { severity: "critical" | "high" | "medium" | "low"; type: string; record: string; reason: string; action: string; path: string | null }[];
  rollsOnHold?: { rollNo: string; workOrderId: string; woNo: string; qty: string; uom: string; location: string | null; remarks: string | null }[];
  next?: { shiftId: string; shift: string | null; day: string; start: string; end: string; planned: boolean; jobs: { machineId: string; machine: string; workOrderId: string; woNo: string; process: string; plannedStart: string; plannedEnd: string; qty: string; uom: string }[] } | null;
}

const SEVERITY: Record<string, Tone> = { critical: "danger", high: "danger", medium: "warning", low: "neutral" };
const clock = (v: string) => new Date(v).toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit" });
/** Time only on the day of `ref` (the shift start), else with the date. */
const at = (v: string, ref?: string) => (ref && new Date(v).toDateString() === new Date(ref).toDateString() ? clock(v) : formatDateTime(v));
const cap = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
const OUTPUT_CONTROL = "/shopfloor/machine-output-control";

/** A record reference: a link on the desktop, plain text where links would leave the screen (handheld). */
function Ref({ to, links, children }: { to: string | null | undefined; links: boolean; children: ReactNode }) {
  if (!links || !to) return <span className="font-medium">{children}</span>;
  return (
    <Link to={to} className="link link-primary font-medium">
      {children}
    </Link>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="mt-5 first:mt-0">
      <h3 className="mb-1 text-sm font-semibold">
        {title}
        {count !== undefined && <span className="ml-1 font-normal text-muted">({count})</span>}
      </h3>
      {children}
    </section>
  );
}

const None = ({ children }: { children: ReactNode }) => <p className="py-1 text-sm text-muted">{children}</p>;

export function HandoverFloorView({ floor, links = true }: { floor: HandoverFloor; links?: boolean }) {
  const jo = (id?: string) => (id ? `/planning/job-order/${id}` : null);
  const s = floor.shift;
  return (
    <div className="text-sm">
      {s && (
        <Section title={`This shift, ${formatDateTime(s.start)} to ${at(s.end, s.start)}`}>
          {s.output.length ? (
            <table className="table-sm table">
              <thead>
                <tr>
                  <th>Machine</th>
                  <th className="text-right">Good</th>
                  <th className="text-right">Reject</th>
                </tr>
              </thead>
              <tbody>
                {s.output.map((o) => (
                  <tr key={`${o.machineId}-${o.uom}`}>
                    <td>
                      <Ref to={OUTPUT_CONTROL} links={links}>
                        {o.machine}
                      </Ref>
                    </td>
                    <td className="text-right tabular-nums">
                      {formatQty(o.good)} {o.uom}
                    </td>
                    <td className="text-right tabular-nums">
                      {formatQty(o.reject)} {o.uom}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <None>No output recorded in this shift.</None>
          )}
          {(s.stops.length > 0 || s.breakdowns.length > 0) && (
            <ul className="mt-2 divide-y divide-line">
              {s.breakdowns.map((b) => (
                <li key={b.id} className="flex items-start justify-between gap-3 py-1.5">
                  <span>
                    <span className="font-medium">{b.machine}</span>{" "}
                    <Ref to={`${OUTPUT_CONTROL}?tab=breakdowns`} links={links}>
                      {b.breakdownNo}
                    </Ref>
                    , {humanize(b.reason)}
                    <span className="block text-xs text-muted">
                      {at(b.reportedAt, s.start)}
                      {b.resolvedAt ? ` to ${at(b.resolvedAt, b.reportedAt)}` : ", still down"}
                    </span>
                  </span>
                  <Badge tone={b.resolvedAt ? "success" : "danger"}>{b.resolvedAt ? "Repaired" : "Breakdown"}</Badge>
                </li>
              ))}
              {s.stops.map((d) => (
                <li key={`${d.machineId}-${d.startedAt}`} className="flex items-start justify-between gap-3 py-1.5">
                  <span>
                    <Ref to={`${OUTPUT_CONTROL}?tab=stops`} links={links}>
                      {d.machine}
                    </Ref>{" "}
                    stopped: {d.reason}
                    <span className="block text-xs text-muted">
                      {at(d.startedAt, s.start)}
                      {d.endedAt ? ` to ${at(d.endedAt, d.startedAt)}` : ", still stopped"}
                    </span>
                  </span>
                  <Badge tone={d.endedAt ? "success" : "warning"}>{d.endedAt ? "Resumed" : "Stopped"}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      <Section title="On the floor now">
        {!floor.running.length && !floor.down.length ? (
          <None>No machine was running or down.</None>
        ) : (
          <ul className="divide-y divide-line">
            {floor.down.map((d) => (
              <li key={d.breakdownNo} className="flex items-start justify-between gap-3 py-1.5">
                <span>
                  <span className="font-medium">{d.machine}</span>{" "}
                  <Ref to={d.id ? `${OUTPUT_CONTROL}?tab=breakdowns` : null} links={links}>
                    {d.breakdownNo}
                  </Ref>
                  , {humanize(d.reason)}
                  <span className="block text-xs text-muted">Since {formatDateTime(d.since)}</span>
                </span>
                <Badge tone="danger">Down</Badge>
              </li>
            ))}
            {floor.running.map((r) => (
              <li key={r.machine} className="flex items-start justify-between gap-3 py-1.5">
                <span>
                  <span className="font-medium">{r.machine}</span>{" "}
                  <Ref to={jo(r.workOrderId)} links={links}>
                    {r.woNo}
                  </Ref>
                  , {r.process}
                  <span className="block text-xs text-muted">
                    {formatQty(r.good)} of {formatQty(r.target)} {r.uom}
                    {r.operator && `, ${r.operator}`}
                    {r.stop && r.stopSince && `, stopped since ${at(r.stopSince, s?.upTo)}`}
                  </span>
                </span>
                <span className="flex flex-col items-end gap-1">
                  {r.stop ? <Badge tone="warning">{r.stop}</Badge> : <Badge tone="primary">Running</Badge>}
                  {r.firstArticle === "NOT_PASSED" && <Badge tone="danger">First article not passed</Badge>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {floor.waiting && (
        <Section title="Waiting for somebody" count={floor.waiting.length}>
          {floor.waiting.length ? (
            <ul className="divide-y divide-line">
              {floor.waiting.map((w, i) => (
                <li key={i} className="flex items-start justify-between gap-3 py-1.5">
                  <span className="min-w-0">
                    <span className="font-medium">{w.type}: </span>
                    <Ref to={w.path} links={links}>
                      {w.record}
                    </Ref>
                    {w.reason && <span className="block text-xs text-muted">{w.reason}</span>}
                    <span className="block text-xs text-muted">Next: {w.action}</span>
                  </span>
                  <Badge tone={SEVERITY[w.severity]}>{cap(w.severity)}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <None>Nothing on the floor waits for somebody.</None>
          )}
        </Section>
      )}

      {floor.rollsOnHold && floor.rollsOnHold.length > 0 && (
        <Section title="Rolls on hold" count={floor.rollsOnHold.length}>
          <ul className="divide-y divide-line">
            {floor.rollsOnHold.map((r) => (
              <li key={r.rollNo} className="py-1.5">
                <Ref to={`/shopfloor/roll-tracking?q=${encodeURIComponent(r.rollNo)}`} links={links}>
                  {r.rollNo}
                </Ref>
                , <Ref to={jo(r.workOrderId)} links={links}>{r.woNo}</Ref>
                <span className="block text-xs text-muted">
                  {formatQty(r.qty)} {r.uom}
                  {r.location && `, at ${r.location}`}
                  {r.remarks && `, ${r.remarks}`}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {floor.next !== undefined && (
        <Section title={floor.next ? `Next shift: ${floor.next.shift ?? "—"}, from ${formatDateTime(floor.next.start)}` : "Next shift"}>
          {!floor.next ? (
            <None>No next shift in the Shift Calendar.</None>
          ) : !floor.next.planned ? (
            <None>No applied plan to show.</None>
          ) : floor.next.jobs.length ? (
            <ul className="divide-y divide-line">
              {floor.next.jobs.map((j, i) => (
                <li key={i} className="py-1.5">
                  <span className="font-medium">{j.machine}</span>{" "}
                  <Ref to={jo(j.workOrderId)} links={links}>
                    {j.woNo}
                  </Ref>
                  , {j.process}
                  <span className="block text-xs text-muted">
                    {at(j.plannedStart, floor.next?.start)} to {at(j.plannedEnd, j.plannedStart)}, {formatQty(j.qty)} {j.uom}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <None>The applied plan has no work in that shift.</None>
          )}
        </Section>
      )}
    </div>
  );
}
