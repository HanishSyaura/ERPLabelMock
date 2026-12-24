import { useState } from "react";
import { DataTable, SearchInput, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Dialog, Select } from "@/components/ui";
import { cn, formatDate, formatQty } from "@/lib/utils";
import { useMachineJobs, type MachineJob, type ScheduleBoard } from "./schedule-api";
import { LOOK, ms, when } from "./schedule-timeline";

const isOpen = (j: MachineJob) => j.stepStatus !== "COMPLETED";
const startOf = (j: MachineJob) => j.startedAt ?? j.expectedStart ?? j.plannedStart;
const endOf = (j: MachineJob) => j.expectedEnd ?? j.plannedEnd;
const isLate = (j: MachineJob) => isOpen(j) && !!j.requiredDate && !!endOf(j) && ms(endOf(j)!) > ms(`${j.requiredDate}T23:59:59`);

/** Every job assigned to one machine, on any day (not only the day on the timeline). */
export function MachineJobsDialog({ machine, onOpen, onClose }: { machine: ScheduleBoard["machines"][number]; onOpen: (workOrderId: string) => void; onClose: () => void }) {
  const jobs = useMachineJobs(machine.id);
  const [q, setQ] = useState("");
  const [show, setShow] = useState("");
  const all = jobs.data?.jobs;
  const text = q.trim().toLowerCase();
  const rows = all?.filter((j) => (!show || isOpen(j) === (show === "open")) && (!text || [j.woNo, j.fatherCode, j.process, j.customerRef].some((v) => v?.toLowerCase().includes(text))));
  const open = all?.filter(isOpen).length ?? 0;

  const columns: Column<MachineJob>[] = [
    {
      key: "job",
      header: "Job Order",
      cell: (j) => (
        <button type="button" onClick={() => onOpen(j.workOrderId)} className="font-medium whitespace-nowrap text-primary hover:underline">
          {j.woNo}
          <span className="block text-xs font-normal text-muted">{j.fatherCode}</span>
        </button>
      ),
    },
    { key: "step", header: "Step", cell: (j) => <span className="whitespace-nowrap">{j.stepSeq}. {j.process}</span> },
    {
      key: "start",
      header: "Start",
      cell: (j) => (
        <span className="whitespace-nowrap tabular-nums">
          {startOf(j) ? when(ms(startOf(j)!)) : "Not known"}
          {!j.planned && <span className="block text-xs text-muted">not in the plan</span>}
          {j.waiting && <span className="block text-xs text-danger">can't run now</span>}
        </span>
      ),
    },
    { key: "end", header: "End", cell: (j) => <span className="whitespace-nowrap tabular-nums">{endOf(j) ? when(ms(endOf(j)!)) : "Not known"}</span> },
    {
      key: "qty",
      header: "Qty",
      className: "text-right",
      cell: (j) => (
        <span className="whitespace-nowrap tabular-nums">
          {formatQty(j.qty)} {j.uom}
          {Number(j.madeQty) > 0 && <span className="block text-xs text-muted">{formatQty(j.madeQty)} made</span>}
        </span>
      ),
    },
    { key: "prio", header: "Priority", cell: (j) => <StatusBadge kind="priority" value={j.priority} /> },
    {
      key: "required",
      header: "Required",
      cell: (j) => (
        <span className={cn("whitespace-nowrap", isLate(j) && "font-semibold text-danger")}>
          {formatDate(j.requiredDate)}
          {isLate(j) && " (late)"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (j) => (
        <span className="flex flex-wrap gap-1">
          {j.woStatus === "ON_HOLD" ? <StatusBadge kind="wo" value={j.woStatus} /> : <StatusBadge kind="process" value={j.stepStatus} />}
          {isOpen(j) && j.queue === "CUT_QUEUE" && <Badge tone="danger">Cut queue</Badge>}
          {isOpen(j) && j.queue === "RESUME" && <Badge tone="info">{LOOK.RESUME.label}</Badge>}
        </span>
      ),
    },
  ];

  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={`Jobs on ${machine.code}`}
      description={[machine.name, all && `${open} still to do`].filter(Boolean).join(", ")}
      footer={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(j) => j.id}
        loading={jobs.isPending}
        error={jobs.error}
        onRetry={() => void jobs.refetch()}
        tools={false}
        toolbar={
          <>
            <SearchInput value={q} onChange={setQ} placeholder="Search Job Order, Part Code, process" />
            <Select value={show} onChange={(e) => setShow(e.target.value)} className="w-40" aria-label="Jobs shown">
              <option value="">All jobs</option>
              <option value="open">Still to do</option>
              <option value="done">Finished</option>
            </Select>
          </>
        }
        empty={<p className="px-4 py-8 text-center text-sm text-muted">{all?.length ? "No job matches." : "No job is assigned to this machine."}</p>}
      />
    </Dialog>
  );
}
