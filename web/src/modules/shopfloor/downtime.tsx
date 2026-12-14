import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { DataTable, type Column } from "@/components/common";
import { useUrlFilters } from "@/components/forms";
import { Badge, Select } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDateTime, formatQty } from "@/lib/utils";
import { useMachines } from "@/modules/planning/api";

/** A machine standing still with a reason while its job stays checked in. */
export interface OpenStop {
  id: string;
  reason: string;
  startedAt: string;
  remarks: string | null;
}
interface Downtime {
  id: string;
  machine: { code: string; name: string };
  workOrder: { id: string; woNo: string };
  reason: { code: string; description: string };
  remarks: string | null;
  startedAt: string;
  startedBy: string | null;
  endedAt: string | null;
  endedBy: string | null;
  endedByCheckOut: boolean;
  minutes: number;
}

export const useDowntimeReasons = () => useQuery({ queryKey: ["hh", "downtime-reasons"], queryFn: () => api.get<{ id: string; code: string; description: string }[]>("/shopfloor/downtime-reasons"), staleTime: 60_000 });

/** Machine Output Control › Stops. */
export function DowntimeList() {
  const { get, set, page } = useUrlFilters();
  const machines = useMachines({ status: "ACTIVE" });
  const p = { page, machineId: get("machineId"), open: get("open") };
  const list = useQuery({ queryKey: ["shopfloor", "downtimes", p], queryFn: () => api.list<Downtime>(`/shopfloor/downtimes${qs(p)}`), placeholderData: (prev) => prev, refetchInterval: 30_000 });
  const columns: Column<Downtime>[] = [
    { key: "machine", header: "Machine", cell: (d) => <span className="font-medium">{d.machine.code}</span> },
    {
      key: "reason",
      header: "Reason",
      cell: (d) => (
        <div>
          <p>{d.reason.description}</p>
          {d.remarks && <p className="text-xs text-muted">{d.remarks}</p>}
        </div>
      ),
    },
    {
      key: "wo",
      header: "Job Order",
      cell: (d) => (
        <Link to={`/planning/job-order/${d.workOrder.id}`} className="text-primary hover:underline">
          {d.workOrder.woNo}
        </Link>
      ),
    },
    { key: "from", header: "Stopped", cell: (d) => `${formatDateTime(d.startedAt)}${d.startedBy ? `, ${d.startedBy}` : ""}` },
    { key: "to", header: "Running again", hideOnMobile: true, cell: (d) => (d.endedAt ? `${formatDateTime(d.endedAt)}${d.endedByCheckOut ? ", at Check Out" : d.endedBy ? `, ${d.endedBy}` : ""}` : "—") },
    { key: "min", header: "Minutes", className: "text-right", cell: (d) => <span className="tabular-nums">{formatQty(d.minutes)}</span> },
    { key: "status", header: "Status", cell: (d) => (d.endedAt ? <Badge tone="success">Ended</Badge> : <Badge tone="warning">Stopped now</Badge>) },
  ];
  return (
    <DataTable
      columns={columns}
      rows={list.data?.data}
      rowKey={(d) => d.id}
      loading={list.isPending}
      error={list.error}
      onRetry={() => void list.refetch()}
      page={page}
      pageCount={list.data?.meta.pageCount}
      total={list.data?.meta.total}
      onPage={(n) => set({ page: String(n) })}
      toolbar={
        <>
          <Select value={get("machineId")} onChange={(e) => set({ machineId: e.target.value })} className="sm:w-56" aria-label="Machine">
            <option value="">All machines</option>
            {machines.data?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.code} – {m.name}
              </option>
            ))}
          </Select>
          <Select value={get("open")} onChange={(e) => set({ open: e.target.value })} className="sm:w-44" aria-label="State">
            <option value="">All stops</option>
            <option value="1">Stopped now</option>
          </Select>
        </>
      }
      empty={<p className="px-4 py-12 text-center text-sm text-muted">No stops recorded. Operators record them on the handheld while a job is running.</p>}
    />
  );
}
