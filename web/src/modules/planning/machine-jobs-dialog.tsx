import { GripVertical } from "lucide-react";
import { useState } from "react";
import { DataTable, SearchInput, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Dialog, Select } from "@/components/ui";
import { cn, formatDate, formatQty } from "@/lib/utils";
import { DragLabel, useQueueDrag, type CutDrop } from "./queue-drag";
import { useMachineJobs, type MachineJob, type ScheduleBoard } from "./schedule-api";
import { LOOK, ms, when } from "./schedule-timeline";

const isOpen = (j: MachineJob) => j.stepStatus !== "COMPLETED";
const startOf = (j: MachineJob) => j.startedAt ?? j.expectedStart ?? j.plannedStart;
const endOf = (j: MachineJob) => j.expectedEnd ?? j.plannedEnd;
const isLate = (j: MachineJob) => isOpen(j) && !!j.requiredDate && !!endOf(j) && ms(endOf(j)!) > ms(`${j.requiredDate}T23:59:59`);

/** Planned on this machine and not started; what can't run now has no place in the queue. */
const isQueued = (j: MachineJob) => isOpen(j) && !j.startedAt && j.stepStatus !== "RUNNING" && j.planned && !j.waiting && j.woStatus !== "ON_HOLD";

/**
 * Every job assigned to one machine, on any day (not only the day on the timeline).
 * `onCut` = the user may cut the queue: a job is put first by dragging its handle
 * to the top (user request 2026-12-24), or by pressing it (touch, keyboard).
 */
export function MachineJobsDialog({ machine, onOpen, onCut, onClose }: { machine: ScheduleBoard["machines"][number]; onOpen: (workOrderId: string) => void; onCut?: (drop: CutDrop) => void; onClose: () => void }) {
  const jobs = useMachineJobs(machine.id);
  const [q, setQ] = useState("");
  const [show, setShow] = useState("");
  const all = jobs.data?.jobs;
  const text = q.trim().toLowerCase();
  const rows = all?.filter((j) => (!show || isOpen(j) === (show === "open")) && (!text || [j.woNo, j.fatherCode, j.process, j.customerRef].some((v) => v?.toLowerCase().includes(text))));
  const open = all?.filter(isOpen).length ?? 0;

  const cut = (j: MachineJob) => onCut?.({ workOrderId: j.workOrderId, woNo: j.woNo, woProcessId: j.id, process: j.process, machineId: machine.id, machineCode: machine.code });
  const drag = useQueueDrag<MachineJob>((j) => cut(j));
  const canCut = (j: MachineJob) => !!onCut && isQueued(j) && !!all?.some((x) => x.workOrderId !== j.workOrderId && isQueued(x) && ms(startOf(x)!) < ms(startOf(j)!));
  const anyCut = !!all?.some(canCut);
  const running = all?.find((j) => j.startedAt);

  const columns: Column<MachineJob>[] = [
    {
      key: "job",
      header: "Job Order",
      cell: (j) => (
        <span className="flex items-center gap-1">
          {canCut(j) ? (
            <button type="button" onPointerDown={(e) => drag.start(e, j, machine.id)} onClick={() => !drag.justDragged() && cut(j)} aria-label={`Put ${j.woNo} first`} title="Drag to the top to put it first" className="btn btn-ghost btn-sm btn-square -ml-2 shrink-0 cursor-grab text-muted">
              <GripVertical className="size-4" aria-hidden />
            </button>
          ) : (
            anyCut && <span className="-ml-2 w-8 shrink-0" aria-hidden />
          )}
          <button type="button" onClick={() => onOpen(j.workOrderId)} className={cn("text-left font-medium whitespace-nowrap text-primary hover:underline", drag.active && drag.active.item.id !== j.id && "opacity-50")}>
            {j.woNo}
            <span className="block text-xs font-normal text-muted">{j.fatherCode}</span>
          </button>
        </span>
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
      {anyCut && (
        <div ref={drag.zone(machine.id)} className={cn("mb-3 rounded-md border-2 border-dashed px-3 py-3 text-sm", drag.active?.over ? "border-primary bg-primary text-primary-content" : drag.active ? "border-primary" : "border-line text-muted")}>
          <b>Put first{running ? `, after ${running.woNo} running now` : ""}.</b> Drag a job here by its handle, or press the handle. You give the reason and see the impact before anything changes.
        </div>
      )}
      {drag.active && <DragLabel x={drag.active.x} y={drag.active.y} title={`${drag.active.item.woNo}, ${drag.active.item.process}`} hint={drag.active.over ? "Let go to put it first" : "Drag to the marked place at the top"} />}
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
