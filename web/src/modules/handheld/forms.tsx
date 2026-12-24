import { useQuery } from "@tanstack/react-query";
import { AlertOctagon, CheckCircle2, Pause, Play, Wrench } from "lucide-react";
import { useState } from "react";
import { checkoutLabel, CHECKOUT_TYPES } from "@/components/status";
import { Button, Dialog, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { ReasonCodeSelect } from "@/modules/planning/reason-select";
import type { Interruption } from "@/modules/planning/schedule-api";
import { useDowntimeReasons } from "@/modules/shopfloor/downtime";
import { rejectNotice, type RejectLimit } from "@/modules/shopfloor/reject";
import { useShopfloorReference, useWasteReady, wastePayload, type WasteDraft } from "@/modules/shopfloor/waste";
import { TxButton, TxError, useTransaction } from "./transaction";
import type { Dashboard, Session } from "./types";
import { Actions, Alert, FormScreen, Panel, QtyInput, TextInput, Tile, type Notice } from "./ui";
import { WasteEditor } from "./waste-editor";

/** Forms of a running job. The web user journeys use the same ones. */

/** The machine stands still but the job stays checked in. A broken machine is a breakdown instead. */
export function StopForm({ session, onCancel, onDone }: { session: Session; onCancel: () => void; onDone: () => void }) {
  const reasons = useDowntimeReasons();
  const [remarks, setRemarks] = useState("");
  const [reasonCodeId, setReason] = useState("");
  const tx = useTransaction();
  const save = () => tx.run(`/shopfloor/sessions/${session.sessionId}/downtime`, { reasonCodeId, remarks }, onDone);
  return (
    <FormScreen title="Why did the machine stop?" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel}>
      {reasons.isPending ? <Spinner /> : reasons.error ? <Alert tone="danger">{(reasons.error as Error).message}</Alert> : null}
      {reasons.data && !reasons.data.length && <Alert tone="info">No stop reasons are set up yet. A supervisor adds them under Master Data › Reason Code.</Alert>}
      <div className="grid gap-2 sm:grid-cols-2">
        {reasons.data?.map((r) => (
          <Tile key={r.id} on={reasonCodeId === r.id} onClick={() => setReason(r.id)} className="text-lg">
            {r.description}
          </Tile>
        ))}
      </div>
      <TextInput label="Note (optional)" value={remarks} onChange={setRemarks} />
      <TxError tx={tx} onRetry={save} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!reasonCodeId} onClick={save}>
          Save stop
        </TxButton>
      </Actions>
    </FormScreen>
  );
}

export function StopNotice({ session, canWork, onDone }: { session: Session; canWork: boolean; onDone: () => void }) {
  const tx = useTransaction();
  const resume = () => tx.run(`/shopfloor/sessions/${session.sessionId}/resume`, {}, onDone);
  return (
    <div className="space-y-2">
      <Alert tone="warning">
        <p className="text-lg font-semibold">Stopped: {session.stop!.reason}</p>
        <p>
          Since {formatDateTime(session.stop!.startedAt)}
          {session.stop!.remarks && `. ${session.stop!.remarks}`}
        </p>
        {canWork && (
          <TxButton tx={tx} size="xl" variant="primary" className="mt-2 w-full" icon={<Play className="size-6" />} onClick={resume}>
            Running again
          </TxButton>
        )}
      </Alert>
      <TxError tx={tx} onRetry={resume} />
    </div>
  );
}

export function OutputForm({ session, onCancel, onDone }: { session: Session; onCancel: () => void; onDone: (lines: string[], notice: Notice) => void }) {
  const [good, setGood] = useState("");
  const [waste, setWaste] = useState<WasteDraft[]>([]);
  const wasteReady = useWasteReady(waste);
  const tx = useTransaction();
  const uom = session.workOrder.uom;
  const available = Number(session.process.quantities.available);
  const save = () =>
    tx.run(`/shopfloor/sessions/${session.sessionId}/outputs`, { goodQty: good || 0, waste: wastePayload(waste) }, (r: { addedReject: string; sessionGood: string; sessionReject: string; rejectLimit: RejectLimit }) =>
      onDone([`+${formatQty(good || 0)} good, +${formatQty(r.addedReject)} reject`, `This session now: ${formatQty(r.sessionGood)} good, ${formatQty(r.sessionReject)} reject`], rejectNotice(session.process.name, r.rejectLimit)),
    );
  return (
    <FormScreen title="Record output" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel} dirty={!!good || waste.length > 0}>
      <QtyInput label="Good made since the last entry" value={good} onChange={setGood} unit={uom} autoFocus hint={`Session so far: ${formatQty(session.machineGood)} good, ${formatQty(session.machineReject)} reject`} />
      {Number(good) > available && (
        <Alert tone="warning">
          Only {formatQty(available)} {uom} can still be added. Check the count.
        </Alert>
      )}
      <WasteEditor workOrderId={session.workOrder.id} uom={uom} lines={waste} onChange={setWaste} />
      <TxError tx={tx} onRetry={save} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={(!Number(good) && !waste.length) || !wasteReady} onClick={save}>
          Save output
        </TxButton>
      </Actions>
    </FormScreen>
  );
}

export interface AltMachine {
  id: string;
  code: string;
  name: string;
  available: boolean;
  note: string | null;
}
/** Machines a step can go to. */
export function MachineTiles({ machines, value, onChange }: { machines: AltMachine[] | undefined; value: string; onChange: (id: string) => void }) {
  if (!machines) return <Spinner />;
  if (!machines.length) return <Alert tone="warning">No other machine can do this process.</Alert>;
  return (
    <div className="grid gap-2">
      {machines.map((m) => (
        <Tile key={m.id} on={value === m.id} disabled={!m.available} onClick={() => onChange(m.id)}>
          <span className="text-lg font-semibold">{m.code}</span> <span className="font-normal text-muted">{m.name}</span>
          {m.note && <span className="block text-sm font-normal text-muted">{m.note}</span>}
        </Tile>
      ))}
    </div>
  );
}

const TYPE_ICON = { COMPLETED: CheckCircle2, MACHINE_BREAKDOWN: AlertOctagon, MACHINE_CHANGE: Wrench } as const;

export function CheckOutForm({ session, cut, onCancel, onDone }: { session: Session; cut?: Interruption | null; onCancel: () => void; onDone: (title: string, lines: string[], type: string | null, notice: Notice) => void }) {
  const { can } = useAuth();
  const [type, setType] = useState<(typeof CHECKOUT_TYPES)[number]["value"] | null>(cut ? "PARTIAL" : null);
  // What this form was opened with: the server refuses it if a supervisor corrected the output since.
  const [recordedGood] = useState(session.machineGood);
  const [good, setGood] = useState(recordedGood);
  const [waste, setWaste] = useState<WasteDraft[]>([]);
  const wasteReady = useWasteReady(waste);
  const [remarks, setRemarks] = useState(cut ? `Cut queue by ${cut.urgentWoNo}` : "");
  const [toMachineId, setTo] = useState("");
  const [changeReason, setChangeReason] = useState("");
  const [changeReasonCodeId, setChangeReasonCodeId] = useState("");
  const reference = useShopfloorReference().data;
  const [breakdownReason, setBreakdownReason] = useState("");
  const [review, setReview] = useState(false);
  const alts = useQuery({
    queryKey: ["hh", "alts", session.process.id],
    queryFn: () => api.get<AltMachine[]>(`/shopfloor/work-order-processes/${session.process.id}/alternative-machines`),
    enabled: type === "MACHINE_CHANGE",
  });
  const tx = useTransaction();
  const uom = session.workOrder.uom;
  const types = CHECKOUT_TYPES.filter((t) => (t.value === "MACHINE_CHANGE" ? can("shopfloor.machine.change") : t.value === "MACHINE_BREAKDOWN" ? can("shopfloor.breakdown.report") : true));
  const target = Number(session.process.quantities.target);
  const processGoodAfter = Number(session.process.quantities.good) - Number(recordedGood) + Number(good || 0);
  const short = type === "COMPLETED" && processGoodAfter < target;
  const lower = Number(good || 0) < Number(recordedGood);
  // What the server asks for with this type; the button says it instead of a refusal after the save.
  const missing = !type
    ? "Choose why you are stopping"
    : lower
      ? "The good total can't be lower than recorded"
      : !wasteReady
        ? "Complete the waste lines"
        : short && !remarks.trim()
          ? "Give the reason for stopping short"
          : type === "MACHINE_CHANGE" && (!toMachineId || !changeReason.trim())
            ? "Choose the machine and give the reason"
            : type === "MACHINE_BREAKDOWN" && !breakdownReason
              ? "Choose the breakdown reason"
              : null;

  const submit = () =>
    tx.run(
      `/shopfloor/sessions/${session.sessionId}/check-out`,
      { type, totalGood: good || 0, recordedGood, waste: wastePayload(waste), remarks: remarks || null, toMachineId: toMachineId || null, changeReason: changeReason || null, changeReasonCodeId: type === "MACHINE_CHANGE" ? changeReasonCodeId || null : null, breakdownReason: breakdownReason || null },
      (r: { status: string; sessionGood: string; sessionReject: string; processGood: string; outstanding: string; breakdownNo: string | null; machineChange: { status: string } | null; rejectLimit: RejectLimit }) =>
        onDone(
          "Production ended",
          [
            `${session.workOrder.woNo}: ${checkoutLabel(type)}`,
            `This session: ${formatQty(r.sessionGood)} good, ${formatQty(r.sessionReject)} reject`,
            `Process total: ${formatQty(r.processGood)}, still to make ${formatQty(r.outstanding)}`,
            ...(r.breakdownNo ? [`Breakdown ${r.breakdownNo} recorded. Machine blocked until released.`] : []),
            ...(r.machineChange ? [r.machineChange.status === "APPROVED" ? "Machine change applied. Check In on the new machine." : "Machine change waiting for supervisor approval."] : []),
            ...(cut ? [`Next on this machine: ${cut.urgentWoNo} (cut queue)`] : []),
          ],
          type,
          rejectNotice(session.process.name, r.rejectLimit),
        ),
    );
  const typeNames = new Map((reference?.wasteTypes ?? []).map((t) => [t.code as string, t.label]));

  return (
    <FormScreen title="Check Out (end work)" subtitle={`${session.workOrder.woNo}, ${session.process.name}`} onCancel={onCancel} dirty={good !== recordedGood || waste.length > 0 || (!cut && !!type)}>
      {cut && (
        <Alert tone="danger">
          Stopping for {cut.urgentWoNo}. Key in the real count; the rest continues {cut.action === "MOVE" ? `on ${cut.resumeMachine.code}` : "here afterwards"}.
        </Alert>
      )}
      <QtyInput label="Total good this session" value={good} onChange={setGood} unit={uom} hint={`Already recorded: ${formatQty(recordedGood)} good, ${formatQty(session.machineReject)} reject. Add only waste that isn't recorded yet.`} />
      {lower && <Alert tone="warning">The total can't be lower than the {formatQty(recordedGood)} already recorded. A supervisor corrects a wrong entry.</Alert>}
      <WasteEditor workOrderId={session.workOrder.id} uom={uom} lines={waste} onChange={setWaste} />
      <fieldset>
        <legend className="mb-2 text-base font-semibold">Why are you stopping?</legend>
        <div className="grid gap-2">
          {types.map((t) => {
            const Icon = TYPE_ICON[t.value as keyof typeof TYPE_ICON] ?? Pause;
            return (
              <Tile key={t.value} on={type === t.value} onClick={() => setType(t.value)} className="flex items-start gap-3">
                <Icon className="mt-0.5 size-5 shrink-0" />
                <span>
                  <span className="block text-lg font-semibold">{t.label}</span>
                  <span className="block text-sm font-normal text-muted">{t.hint}</span>
                </span>
              </Tile>
            );
          })}
        </div>
      </fieldset>
      {short && (
        <Alert tone="warning">
          The process has {formatQty(processGoodAfter)} good, below the target of {formatQty(target)}. Give the reason below.
        </Alert>
      )}
      {type === "MACHINE_CHANGE" && (
        <div className="space-y-3">
          <p className="text-base font-semibold">Continue on</p>
          {alts.error ? <Alert tone="danger">{(alts.error as Error).message}</Alert> : <MachineTiles machines={alts.data} value={toMachineId} onChange={setTo} />}
          <ReasonCodeSelect large reasons={reference?.machineChangeReasons} value={changeReasonCodeId} onPick={(r) => (setChangeReasonCodeId(r?.id ?? ""), r && !changeReason.trim() && setChangeReason(r.description))} />
          <TextInput label="Reason for machine change" value={changeReason} onChange={setChangeReason} />
        </div>
      )}
      {type === "MACHINE_BREAKDOWN" && <ReasonTiles value={breakdownReason} onChange={setBreakdownReason} />}
      <TextInput label={short ? "Reason" : "Remarks (optional)"} value={remarks} onChange={setRemarks} />
      {!review && <TxError tx={tx} onRetry={submit} />}
      {missing && <p className="text-sm text-muted">{missing}.</p>}
      <Actions>
        <Button size="xl" variant="primary" className="flex-1" disabled={!!missing} onClick={() => (tx.clear(), setReview(true))}>
          Check Out
        </Button>
      </Actions>
      <Dialog
        open={review}
        onClose={() => !tx.busy && setReview(false)}
        title="Is this right?"
        description={`${session.workOrder.woNo}, ${session.process.name}`}
        size="sm"
        footer={
          <>
            <Button size="xl" disabled={tx.busy} onClick={() => setReview(false)}>
              Change
            </Button>
            <TxButton tx={tx} size="xl" variant="primary" onClick={submit}>
              Confirm
            </TxButton>
          </>
        }
      >
        <div className="space-y-3 text-base">
          <dl className="divide-y divide-line">
            {[
              ["Total good this session", `${formatQty(good || 0)} ${uom}`],
              ...waste.map((l) => [typeNames.get(l.type) ?? l.type, `${formatQty(l.qty)} ${l.unit}`]),
              ["Process good after this", `${formatQty(processGoodAfter)} of ${formatQty(target)} ${uom}`],
              ["Stopping because", checkoutLabel(type)],
            ].map(([k, v], i) => (
              <div key={i} className="flex justify-between gap-4 py-2">
                <dt className="text-muted">{k}</dt>
                <dd className="text-right font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <TxError tx={tx} onRetry={submit} />
        </div>
      </Dialog>
    </FormScreen>
  );
}

export function BreakdownForm({ machine, session, onCancel, onDone }: { machine: Dashboard["machine"]; session: Session | null; onCancel: () => void; onDone: (lines: string[]) => void }) {
  const [reason, setReason] = useState("");
  const [remarks, setRemarks] = useState("");
  const [recordedGood] = useState(session?.machineGood);
  const [good, setGood] = useState(recordedGood ?? "");
  const [waste, setWaste] = useState<WasteDraft[]>([]);
  const wasteReady = useWasteReady(waste);
  const tx = useTransaction();
  const submit = () =>
    tx.run(`/shopfloor/machines/${machine.id}/breakdowns`, { reason, remarks: remarks || null, ...(session ? { totalGood: good || 0, recordedGood, waste: wastePayload(waste) } : {}) }, (r: { breakdownNo: string; sessionNo: string | null; outstanding: string | null }) =>
      onDone([`${r.breakdownNo} on ${machine.code}`, ...(r.sessionNo ? [`Session ${r.sessionNo} ended with your latest output. Still to make: ${formatQty(r.outstanding)}.`] : []), "The machine is blocked until maintenance releases it."]),
    );
  return (
    <FormScreen title={`Report breakdown of ${machine.code}`} subtitle={session ? `${session.workOrder.woNo}, ${session.process.name} will be stopped` : "No running session"} onCancel={onCancel} dirty={!!reason || !!remarks || waste.length > 0 || good !== (recordedGood ?? "")}>
      <Alert tone="warning">Stop the machine and follow the factory's safety procedure. This report records the breakdown; it doesn't replace physical safety steps.</Alert>
      <ReasonTiles value={reason} onChange={setReason} />
      {session && (
        <>
          <QtyInput label="Latest total good this session" value={good} onChange={setGood} unit={session.workOrder.uom} hint={`Already recorded: ${formatQty(session.machineGood)} good, ${formatQty(session.machineReject)} reject`} />
          <WasteEditor workOrderId={session.workOrder.id} uom={session.workOrder.uom} lines={waste} onChange={setWaste} />
        </>
      )}
      <TextInput label="What happened (optional)" value={remarks} onChange={setRemarks} />
      <TxError tx={tx} onRetry={submit} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="danger" className="flex-1" disabled={!reason || !wasteReady} onClick={submit}>
          Report breakdown
        </TxButton>
      </Actions>
    </FormScreen>
  );
}

function ReasonTiles({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useShopfloorReference();
  return (
    <fieldset>
      <legend className="mb-2 text-base font-semibold">Breakdown reason</legend>
      {ref.error && <Alert tone="danger">{(ref.error as Error).message}</Alert>}
      <div className="grid grid-cols-2 gap-2">
        {ref.data?.breakdownReasons.map((r) => (
          <Tile key={r.code} on={value === r.code} onClick={() => onChange(r.code)}>
            {r.label}
          </Tile>
        ))}
      </div>
    </fieldset>
  );
}

/** The scanned job belongs to another machine: ask to run it on this one. */
export function RunHere({ woNo, woProcessId, machineId, onDone }: { woNo: string; woProcessId: string; machineId: string; onDone: () => void }) {
  const { can } = useAuth();
  const [reason, setReason] = useState("");
  const [reasonCodeId, setReasonCodeId] = useState("");
  const changeReasons = useShopfloorReference().data?.machineChangeReasons;
  const tx = useTransaction();
  const approver = can("shopfloor.machine.change.approve");
  const submit = () => tx.run("/shopfloor/machine-changes", { woProcessId, toMachineId: machineId, reason, reasonCodeId: reasonCodeId || null }, onDone);
  return (
    <Panel>
      <p className="font-display text-lg font-semibold">Run {woNo} here instead?</p>
      <ReasonCodeSelect large reasons={changeReasons} value={reasonCodeId} onPick={(r) => (setReasonCodeId(r?.id ?? ""), r && !reason.trim() && setReason(r.description))} />
      <TextInput label="Reason" value={reason} onChange={setReason} />
      <TxButton tx={tx} size="xl" variant="primary" className="w-full" disabled={!reason.trim()} onClick={submit}>
        {approver ? "Move it to this machine" : "Request machine change"}
      </TxButton>
      {!approver && <p className="text-sm text-muted">A supervisor must approve before you can Check In.</p>}
      <TxError tx={tx} onRetry={submit} />
    </Panel>
  );
}
