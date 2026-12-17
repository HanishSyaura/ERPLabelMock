import { useQuery } from "@tanstack/react-query";
import { Badge, Card } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, formatDateTime, formatQty } from "@/lib/utils";
import type { TemplateItem } from "@/modules/qc/api";

/** Set-up sheets: settings and checks recorded while a machine is set up for a job. */

type Answered = TemplateItem & { pass: boolean | null; value: number | null };
export interface SetupRecord {
  id: string;
  kind: "SETUP" | "PARAMETERS";
  machine: string;
  process: string;
  workOrder: { id: string; woNo: string };
  template: string;
  checks: Answered[];
  ok: boolean;
  remarks: string | null;
  recordedAt: string;
  recordedBy: string | null;
}
export interface SetupState {
  template: { id: string; name: string; items: TemplateItem[] } | null;
  last: SetupRecord | null;
  /** Last time the same label was set up on this machine. */
  before: SetupRecord | null;
}

export const limitText = (c: TemplateItem) => [c.target && `target ${c.target}`, c.min != null && `min ${c.min}`, c.max != null && `max ${c.max}`].filter(Boolean).join(", ");
export const answerText = (c: Answered) => (c.value !== null ? `${formatQty(c.value)}${c.unit ? ` ${c.unit}` : ""}` : c.pass === null ? null : c.pass ? "OK" : "Not OK");

/** Job Order page: every set-up recorded for the job. */
export function WorkOrderSetupsCard({ workOrderId }: { workOrderId: string }) {
  const list = useQuery({ queryKey: ["shopfloor", "setups", workOrderId], queryFn: () => api.get<SetupRecord[]>(`/shopfloor/work-orders/${workOrderId}/setups`) });
  if (!list.data?.length) return null;
  return (
    <Card title="Set-up and parameter records" className="mb-4">
      <ul className="divide-y divide-line text-sm">
        {list.data.map((r) => (
          <li key={r.id} className="py-2 first:pt-0 last:pb-0">
            <details>
              <summary className="cursor-pointer">
                <span className="font-medium">{r.kind === "PARAMETERS" ? "Parameters" : "Set-up"}, {r.process}</span> on {r.machine} {r.ok ? <Badge tone="success">Within limits</Badge> : <Badge tone="warning">Outside limits</Badge>}
                <span className="block text-xs text-muted">{[formatDateTime(r.recordedAt), r.recordedBy, r.template].filter(Boolean).join(", ")}</span>
              </summary>
              <dl className="mt-2 grid gap-x-8 sm:grid-cols-2">
                {r.checks.map((c, i) => (
                  <div key={i} className="flex justify-between gap-3 border-b border-line py-1.5">
                    <dt className="text-muted">
                      {c.label}
                      {limitText(c) && <span className="block text-xs">{limitText(c)}</span>}
                    </dt>
                    <dd className={cn("font-medium", c.pass === false && "text-danger")}>{answerText(c) ?? "—"}</dd>
                  </div>
                ))}
              </dl>
              {r.remarks && <p className="mt-2">{r.remarks}</p>}
            </details>
          </li>
        ))}
      </ul>
    </Card>
  );
}
