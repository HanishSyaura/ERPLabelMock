import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { DataTable, PageHeader, SearchInput, type Column } from "@/components/common";
import { FormDialog, useUrlFilters } from "@/components/forms";
import { Badge, Button, Checkbox, Dialog, Field, Input, Select, Spinner, Textarea } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { useProcesses } from "@/modules/planning/api";
import { HandoverFloorView, type HandoverFloor } from "./handover-floor";

/** Shopfloor › Shift Handover: what the next shift must know, with the floor as it was then. */

interface Handover {
  id: string;
  day: string;
  shift: { id: string; code: string; name: string };
  area: string | null;
  notes: string;
  floor: HandoverFloor;
  givenAt: string;
  givenBy: string | null;
  mine: boolean;
  receivedAt: string | null;
  receivedBy: string | null;
  receivedNote: string | null;
}

export function ShiftHandoverPage() {
  const { can } = useAuth();
  const record = can("shopfloor.handover.record");
  const { get, set, page } = useUrlFilters();
  const p = { page, q: get("q"), open: get("open") };
  const list = useQuery({ queryKey: ["handovers", p], queryFn: () => api.list<Handover>(`/shopfloor/handovers${qs(p)}`), placeholderData: (prev) => prev });
  const [writing, setWriting] = useState(false);
  const [open, setOpen] = useState<Handover | null>(null);
  const columns: Column<Handover>[] = [
    {
      key: "shift",
      header: "Shift",
      cell: (h) => (
        <div>
          <p className="font-medium whitespace-nowrap">{formatDate(h.day)}</p>
          <p className="text-xs text-muted">
            {h.shift.name}
            {h.area && `, ${h.area}`}
          </p>
        </div>
      ),
    },
    { key: "notes", header: "Notes", cell: (h) => <span className="line-clamp-2 max-w-xl whitespace-pre-line">{h.notes}</span> },
    { key: "given", header: "Given by", hideOnMobile: true, cell: (h) => h.givenBy },
    { key: "state", header: "Received", cell: (h) => (h.receivedAt ? `${h.receivedBy}, ${formatDateTime(h.receivedAt)}` : <Badge tone="warning">Not yet</Badge>) },
  ];
  return (
    <>
      <PageHeader
        title="Shift Handover"
        description="Notes for the next shift. What the shift made, the floor now, open work and the next shift's plan are added automatically."
        crumbs={[{ label: "Shopfloor" }, { label: "Shift Handover" }]}
        actions={
          record && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setWriting(true)}>
              Write a handover
            </Button>
          )
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(h) => h.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(n) => set({ page: String(n) })}
        onRowClick={setOpen}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Notes, area" />
            <Checkbox label="Only not received" checked={get("open") === "1"} onChange={(e) => set({ open: e.target.checked ? "1" : "" })} />
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No shift handovers found.</p>}
      />
      {writing && <WriteDialog onClose={() => setWriting(false)} />}
      {open && <HandoverDialog h={open} record={record} onClose={() => setOpen(null)} />}
    </>
  );
}

interface FloorAnswer {
  day: string;
  shiftId: string | null;
  suggested: { day: string; shiftId: string } | null;
  shifts: { id: string; name: string; startTime: string; endTime: string }[];
  snapshot: HandoverFloor | null;
}

function WriteDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ day: "", shiftId: "", area: "", notes: "" });
  const now = useQuery({ queryKey: ["handovers", "floor", form.day, form.shiftId], queryFn: () => api.get<FloorAnswer>(`/shopfloor/handovers/floor${qs({ day: form.day, shiftId: form.shiftId })}`), staleTime: 0, placeholderData: (prev) => prev });
  const processes = useProcesses("ACTIVE");
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  // The shift handing over now (Shift Calendar) unless the user picks another.
  const day = form.day || now.data?.day || "";
  const shiftId = form.shiftId || now.data?.shiftId || "";
  const snap = now.data?.snapshot;
  return (
    <FormDialog title="Write a shift handover" size="lg" confirmLabel="Hand over" done="Handover saved." refresh={["handovers"]} onClose={onClose} onSave={() => api.post("/shopfloor/handovers", { ...form, day, shiftId })}>
      {(field) => (
        <>
          <Field
            label="Shift that leaves"
            required
            error={field("shiftId")}
            hint={now.data && !now.data.shifts.length ? "No shifts are set up yet. Add them in the Shift Calendar." : now.data?.suggested?.shiftId === shiftId && now.data.suggested.day === day ? "The shift handing over now, from the Shift Calendar." : undefined}
          >
            {(p) => (
              <Select {...p} value={shiftId} onChange={set("shiftId")}>
                <option value="">Choose…</option>
                {now.data?.shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.startTime}–{s.endTime})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Day the shift started" required error={field("day")}>
            {(p) => <Input {...p} type="date" value={day} onChange={set("day")} />}
          </Field>
          <Field label="Area" error={field("area")} hint="A process from the Process master, or the whole floor" className="sm:col-span-2">
            {(p) =>
              processes.isError ? (
                <Input {...p} value={form.area} onChange={set("area")} placeholder="e.g. Printing" />
              ) : (
                <Select {...p} value={form.area} onChange={set("area")}>
                  <option value="">Whole floor</option>
                  {processes.data?.map((x) => (
                    <option key={x.id} value={x.name}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              )
            }
          </Field>
          <Field label="What the next shift must know" required error={field("notes")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={5} value={form.notes} onChange={set("notes")} />}
          </Field>
          <section className="rounded-box border border-line p-3 sm:col-span-2">
            <h3 className="mb-2 text-sm font-semibold">Added automatically</h3>
            {snap ? <HandoverFloorView floor={snap} links={false} /> : now.error ? <p className="text-sm text-danger">{(now.error as Error).message}</p> : now.isPending ? <Spinner /> : <p className="text-sm text-muted">Choose a shift that has started.</p>}
          </section>
        </>
      )}
    </FormDialog>
  );
}

function HandoverDialog({ h, record, onClose }: { h: Handover; record: boolean; onClose: () => void }) {
  const [receiving, setReceiving] = useState(false);
  const [note, setNote] = useState("");
  if (receiving)
    return (
      <FormDialog title={`Receive ${h.shift.name}, ${formatDate(h.day)}`} confirmLabel="Receive" done="Handover received." refresh={["handovers"]} onClose={onClose} onSave={() => api.post(`/shopfloor/handovers/${h.id}/receive`, { note })}>
        {(field) => (
          <Field label="Note" error={field("note")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        )}
      </FormDialog>
    );
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`${h.shift.name}, ${formatDate(h.day)}${h.area ? `, ${h.area}` : ""}`}
      description={`Given by ${h.givenBy ?? "—"}, ${formatDateTime(h.givenAt)}`}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          {record && !h.receivedAt && !h.mine && (
            <Button variant="primary" onClick={() => setReceiving(true)}>
              Receive
            </Button>
          )}
        </>
      }
    >
      <p className="text-sm whitespace-pre-line">{h.notes}</p>
      <div className="mt-5">
        <HandoverFloorView floor={h.floor} />
      </div>
      <p className="mt-4 text-sm text-muted">
        {h.receivedAt ? `Received by ${h.receivedBy}, ${formatDateTime(h.receivedAt)}${h.receivedNote ? `: ${h.receivedNote}` : ""}` : h.mine ? "Somebody from the next shift receives it." : "Not received yet."}
      </p>
    </Dialog>
  );
}
