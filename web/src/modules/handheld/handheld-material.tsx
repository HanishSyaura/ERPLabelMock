import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowUpFromLine, Ban, PackagePlus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { StatusBadge } from "@/components/status";
import { Button } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { lotNote, MOVEMENT_LABEL, MOVEMENT_PATH, MOVEMENT_PERMISSION, useLineLots, type MovementType, type MrsDetail, type MrsLineView, type MrsRow } from "@/modules/planning/ops-api";
import { ScreenTitle, useListPath } from "./handheld-home";
import { ScanBox } from "./scan-box";
import { TxButton, TxError, useTransaction } from "./transaction";
import { Actions, Alert, allowLeave, ErrorPanel, FormScreen, Loading, Panel, QtyInput, ResultPanel, RowButton, Section, TextInput, Tile } from "./ui";
import { useSteps } from "./use-params";

/**
 * Handheld material movements for the store and the floor: scan the MRS (or
 * the Job Order barcode), pick the material, enter the quantity. Same API and
 * limits as the desktop MRS screens; every save has a transaction id, so a
 * retry after a network drop is never counted twice.
 */

export const MATERIAL_TASKS: { type: MovementType; label: string; hint: string; icon: typeof PackagePlus }[] = [
  { type: "ISSUE", label: "Issue material", hint: "Hand material to a job", icon: ArrowUpFromLine },
  { type: "ADDITIONAL_ISSUE", label: "Additional issue", hint: "More than the MRS asked for", icon: PackagePlus },
  { type: "RETURN", label: "Return material", hint: "Unused material back to store", icon: ArrowDownToLine },
  { type: "REJECT", label: "Reject material", hint: "Damaged or defective", icon: Ban },
  { type: "SCRAP", label: "Scrap material", hint: "Destroyed during production", icon: Trash2 },
];
const SLUG: Record<string, MovementType> = { issue: "ISSUE", "additional-issue": "ADDITIONAL_ISSUE", return: "RETURN", reject: "REJECT", scrap: "SCRAP" };
const REASON: Partial<Record<MovementType, string>> = { ADDITIONAL_ISSUE: "ADDITIONAL_ISSUE", REJECT: "REJECT", SCRAP: "SCRAP" };

const MOVED: Record<MovementType, string> = { ISSUE: "issued", ADDITIONAL_ISSUE: "issued on top", RETURN: "returned", REJECT: "rejected", SCRAP: "scrapped" };

function lineAllowed(type: MovementType, l: MrsLineView) {
  if (type === "ISSUE") return Number(l.remainingToIssue) > 0;
  if (type === "ADDITIONAL_ISSUE") return Number(l.remainingToIssue) === 0;
  return Number(l.onHand) > 0;
}
function lineLimit(type: MovementType, l: MrsLineView) {
  if (type === "ISSUE") return `${formatQty(l.remainingToIssue)} ${l.uom} to issue`;
  if (type === "ADDITIONAL_ISSUE") return `request fully issued (${formatQty(l.issued)} ${l.uom})`;
  return `${formatQty(l.onHand)} ${l.uom} out on this line`;
}

export function HandheldMaterial() {
  const listPath = useListPath("material");
  const { type: slug = "" } = useParams();
  const type = SLUG[slug];
  const { can } = useAuth();
  const navigate = useNavigate();
  const steps = useSteps();
  const mrsId = steps.params.get("mrs");
  const lineId = steps.params.get("line");
  if (!type) return <Navigate to="/hh?home=1" replace />;
  if (!can(MOVEMENT_PERMISSION[type])) return <ErrorPanel message={`This account can't record ${MOVEMENT_LABEL[type].toLowerCase()}.`} onRetry={() => navigate("/hh?home=1")} retryLabel="Back" />;
  const task = MATERIAL_TASKS.find((t) => t.type === type)!;
  if (mrsId && lineId)
    return (
      <MovementForm
        key={lineId}
        type={type}
        mrsId={mrsId}
        lineId={lineId}
        onBack={() => steps.back("line")}
        onDone={(next) => {
          allowLeave();
          // Back must not return to a movement that is saved.
          steps.open(next === "line" ? { line: null } : { line: null, mrs: null }, true);
        }}
      />
    );
  return (
    <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4">
      <ScreenTitle icon={task.icon} title={task.label} sub={task.hint} onBack={() => (mrsId ? steps.back("mrs") : navigate(listPath))} />
      {mrsId ? <PickLine type={type} mrsId={mrsId} onPick={(line) => steps.open({ line })} /> : <FindMrs type={type} />}
    </div>
  );
}

function FindMrs({ type }: { type: MovementType }) {
  const { params, open: go } = useSteps();
  const code = params.get("code");
  const outward = type === "ISSUE" || type === "ADDITIONAL_ISSUE";
  const found = useQuery({
    queryKey: ["hh", "mrs-find", code, outward],
    queryFn: () => api.list<MrsRow>(`/material/requisitions${qs({ q: code ?? "", pageSize: 20, ...(outward ? {} : { withOnHand: "1" }) })}`),
    enabled: code !== null,
    staleTime: 0,
  });
  const all = (found.data?.data ?? []).filter((m) => !["CLOSED", "CANCELLED"].includes(m.status));
  // A scanned barcode is a whole number: JO-2026-00063 must not also match PJO-2026-00063's other Job Orders.
  const scanned = (code ?? "").trim().toUpperCase();
  const exact = all.filter((m) => m.mrsNo.toUpperCase() === scanned || m.workOrder.woNo.toUpperCase() === scanned);
  const open = exact.length ? exact : all;
  const single = code !== null && found.data && open.length === 1 ? open[0]!.id : null;
  // One match: go straight to it (the scan already identified the sheet).
  useEffect(() => {
    if (single) go({ mrs: single, code: null }, true);
  }, [single, go]);
  if (single) return <Loading />;
  return (
    <>
      <ScanBox label="Scan the MRS or Job Order" placeholder="e.g. MRS-2026-00001 or JO-2026-00001" onScan={(c) => (c === code ? void found.refetch() : go({ code: c }, code !== null))} busy={found.isFetching} />
      {found.error && !found.data && <Alert tone="danger">{(found.error as Error).message}</Alert>}
      {code !== null && found.data && open.length === 0 && <Alert tone="warning">{outward ? `No open MRS found for "${code}".` : `No open MRS with material out found for "${code}".`}</Alert>}
      {open.length > 1 && (
        <Section title="Several MRS match. Choose one:">
          {open.map((m) => (
            <RowButton key={m.id} title={m.mrsNo} sub={`${m.workOrder.woNo}, ${m.fatherCode}`} aside={<StatusBadge kind="mrs" value={m.status} />} onClick={() => go({ mrs: m.id, code: null })} />
          ))}
        </Section>
      )}
    </>
  );
}

const useMrsDetail = (id: string) => useQuery({ queryKey: ["hh", "mrs", id], queryFn: () => api.get<MrsDetail>(`/material/requisitions/${id}`) });

function PickLine({ type, mrsId, onPick }: { type: MovementType; mrsId: string; onPick: (id: string) => void }) {
  const mrs = useMrsDetail(mrsId);
  if (!mrs.data) return mrs.error ? <ErrorPanel message={(mrs.error as Error).message} onRetry={() => void mrs.refetch()} /> : <Loading />;
  const m = mrs.data;
  const usable = m.lines.filter((l) => lineAllowed(type, l));
  return (
    <>
      <Panel className="space-y-0 gap-0">
        <p className="font-display text-2xl font-semibold tracking-tight">{m.mrsNo}</p>
        <p className="text-base">
          {m.workOrder.woNo}, {m.pjo.fatherCode}
        </p>
        <p className="line-clamp-2 text-sm text-muted">{m.pjo.labelDescription}</p>
      </Panel>
      {m.workOrder.status === "ON_HOLD" && (type === "ISSUE" || type === "ADDITIONAL_ISSUE") && <Alert tone="danger">Job Order on hold: {m.workOrder.holdReason}. Issue is refused until the hold is released.</Alert>}
      {usable.length === 0 && <Alert tone="info">Nothing on this MRS can be {MOVED[type]} right now.</Alert>}
      <Section title="Which material?">
        {m.lines.map((l) => (
          <RowButton
            key={l.id}
            disabled={!lineAllowed(type, l)}
            onClick={() => onPick(l.id)}
            title={l.materialCode}
            sub={
              <>
                <span className="block">{l.materialDescription}</span>
                <span className="block text-base font-medium text-text tabular-nums">{lineLimit(type, l)}</span>
              </>
            }
          />
        ))}
      </Section>
    </>
  );
}

function MovementForm({ type, mrsId, lineId, onBack, onDone }: { type: MovementType; mrsId: string; lineId: string; onBack: () => void; onDone: (next: "line" | "new") => void }) {
  const mrs = useMrsDetail(mrsId);
  const reasonCategory = REASON[type];
  const reasons = useQuery({ queryKey: ["hh", "reasons", reasonCategory], queryFn: () => api.get<{ id: string; code: string; description: string }[]>(`/material/reasons${qs({ category: reasonCategory, status: "ACTIVE" })}`), enabled: !!reasonCategory });
  const device = useQuery({ queryKey: ["hh", "device"], queryFn: () => api.get<{ assignedMachine: { id: string; code: string } | null }>("/shopfloor/device"), enabled: type === "SCRAP" });
  const [qty, setQty] = useState("");
  const [lot, setLot] = useState("");
  const [wmsRef, setWmsRef] = useState("");
  const [reason, setReason] = useState("");
  const [step, setStep] = useState("");
  const [remarks, setRemarks] = useState("");
  const [done, setDone] = useState<{ txnNo: string; line: MrsLineView; replayed: boolean; warnings?: string[] } | null>(null);
  const tx = useTransaction();
  const qc = useQueryClient();
  const issuing = type === "ISSUE" || type === "ADDITIONAL_ISSUE";
  const lots = useLineLots(issuing ? lineId : null);
  if (!mrs.data) return mrs.error ? <ErrorPanel message={(mrs.error as Error).message} onRetry={() => void mrs.refetch()} /> : <Loading />;
  const line = mrs.data.lines.find((l) => l.id === lineId);
  if (!line) return <ErrorPanel message="This material line was not found." onRetry={onBack} retryLabel="Back" />;

  if (done) {
    const more = lineAllowed(type, done.line);
    return (
        <ResultPanel
          ok
          title={`${MOVEMENT_LABEL[type]} saved`}
          notice={done.warnings?.length ? { tone: "warning", text: done.warnings.join(" ") } : undefined}
          lines={[`${done.txnNo}${done.replayed ? " (already saved earlier)" : ""}`, `${formatQty(qty)} ${line.uom} ${line.materialCode}`, `Out on line now: ${formatQty(done.line.onHand)} ${line.uom}`, ...(type === "ISSUE" ? [`Still to issue: ${formatQty(done.line.remainingToIssue)} ${line.uom}`] : [])]}
          onDone={() => onDone("new")}
          doneLabel="Next MRS"
        >
          <Button size="xl" className="w-full" onClick={() => onDone("line")}>
            Another material on {mrs.data.mrsNo}
          </Button>
          {more && <p className="text-center text-sm text-muted">This line can take more.</p>}
        </ResultPanel>
    );
  }

  const submit = () =>
    void tx.run<{ txnNo: string; line: MrsLineView; replayed: boolean; warnings?: string[] }>(
      `/material/lines/${lineId}/${MOVEMENT_PATH[type]}`,
      {
        qty,
        lotRef: lot || null,
        wmsRef: wmsRef || null,
        reasonCodeId: reason || null,
        machineId: type === "SCRAP" ? (device.data?.assignedMachine?.id ?? null) : null,
        woProcessId: step || null,
        remarks: remarks || null,
      },
      (r) => {
        setDone(r);
        void qc.invalidateQueries({ queryKey: ["hh", "mrs"] });
      },
    );

  return (
    <FormScreen title={MOVEMENT_LABEL[type]} subtitle={`${line.materialCode}, ${mrs.data.mrsNo}`} onCancel={onBack} dirty={!!qty || !!lot || !!remarks || !!reason}>
      <QtyInput label="Quantity" value={qty} onChange={setQty} unit={line.uom} autoFocus hint={lineLimit(type, line)} />
      <TextInput label="WMS document no. (optional)" value={wmsRef} onChange={setWmsRef} />
      <TextInput label="Lot / roll no. (scan or type)" value={lot} onChange={setLot} list={issuing ? `lots-${lineId}` : undefined} hint={issuing ? lotNote(lot, lots.data, type)?.text : undefined} />
      {issuing && (
        <datalist id={`lots-${lineId}`}>
          {type === "ISSUE" && lots.data?.booked?.map((b) => <option key={`b-${b.lotRef}`} value={b.lotRef}>{`${b.qty} ${line.uom}, booked`}</option>)}
          {(type !== "ISSUE" || !lots.data?.booked) && lots.data?.lots.filter((l) => l.issuable).map((l) => <option key={l.inspectionNo} value={l.lotRef}>{`${l.qty} ${l.uom} · ${l.inspectionNo}`}</option>)}
        </datalist>
      )}
      {reasonCategory && (
        <fieldset>
          <legend className="mb-2 text-base font-semibold">Reason</legend>
          {reasons.data?.length === 0 ? (
            <Alert tone="warning">No reasons set up yet. A supervisor adds them on the desktop register page.</Alert>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {reasons.data?.map((r) => (
                <Tile key={r.id} on={reason === r.id} onClick={() => setReason(r.id)}>
                  {r.description}
                </Tile>
              ))}
            </div>
          )}
        </fieldset>
      )}
      {type === "SCRAP" && (
        <fieldset>
          <legend className="mb-2 text-base font-semibold">At which process? (optional)</legend>
          <div className="grid grid-cols-2 gap-2">
            {mrs.data.workOrder.processes.map((p) => (
              <Tile key={p.id} on={step === p.id} onClick={() => setStep(step === p.id ? "" : p.id)}>
                {p.seq}. {p.name}
              </Tile>
            ))}
          </div>
          {device.data?.assignedMachine && <p className="mt-2 text-sm text-muted">Recorded on machine {device.data.assignedMachine.code} (this handheld's machine).</p>}
        </fieldset>
      )}
      <TextInput label="Remarks (optional)" value={remarks} onChange={setRemarks} />
      <TxError tx={tx} onRetry={submit} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!Number(qty) || (!!reasonCategory && !reason)} onClick={submit}>
          Save {MOVEMENT_LABEL[type].toLowerCase()}
        </TxButton>
      </Actions>
    </FormScreen>
  );
}
