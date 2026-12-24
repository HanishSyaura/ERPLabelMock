import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, Minus, PackageCheck, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Badge, Button, Spinner } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { cn, formatQty } from "@/lib/utils";
import { SUPPLIER_NAMES_LIST, SupplierNameOptions, useMasterHint } from "@/modules/master-data/reference-pickers";
import { DISPOSITION_LABEL, DISPOSITIONS, useDefects, useInspections, useOqcCandidates, type Disposition, type InspectionDetail, type QcType } from "@/modules/qc/api";
import { attachPhotos, PhotoPicker } from "@/modules/qc/photos";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { ScreenTitle, useListPath } from "./handheld-home";
import { ScanBox } from "./scan-box";
import { TxButton, TxError, useTransaction } from "./transaction";
import { Actions, Alert, allowLeave, Big, CheckCard, ErrorPanel, FormScreen, GuardForm, Loading, NumberInput, Panel, PassTiles, QtyInput, RowButton, Section, StepBar, TextInput, Tile } from "./ui";
import { useSteps } from "./use-params";

/**
 * Quality on the handheld. Both screens start with the lots that wait (an inspection
 * left halfway is found again there); ?do= checks a new lot in, ?insp= is one lot,
 * shown by its status: checks and Check Out, then the result and the decision.
 *   IQC: part → lot → Check In → checks and defects → Check Out → result, decide
 *   OQC: offer a Job Order (scan / pick) → the same
 */
interface PartOption {
  id: string;
  code: string;
  description: string;
  uom: string;
  category: string | null;
}
interface Lot {
  lotRef: string;
  supplierName: string;
  deliveryRef: string;
  purchaseOrderRef: string;
  qty: string;
  sampleSize: string;
}
const NO_LOT: Lot = { lotRef: "", supplierName: "", deliveryRef: "", purchaseOrderRef: "", qty: "", sampleSize: "" };
const IQC_STEPS = ["Part", "Lot", "Inspect", "Result"];
const OQC_STEPS = ["Job Order", "Inspect", "Result"];

const useInspectionDetail = (id: string) => useQuery({ queryKey: ["qc", "inspection", id], queryFn: () => api.get<InspectionDetail>(`/qc/inspections/${id}`) });

// ---------------------------------------------------------------------------
// The two screens
// ---------------------------------------------------------------------------
export function HandheldIqc() {
  const { can } = useAuth();
  const steps = useSteps();
  const [part, setPart] = useState<PartOption | null>(null);
  const insp = steps.params.get("insp");
  const doing = steps.params.get("do");
  if (insp) return <LotScreen key={insp} type="IQC" inspId={insp} />;
  if (can("qc.iqc.inspect")) {
    // The part is kept in memory only: after a reload it is scanned again.
    if (doing === "lot" && part) return <ReceiveLot part={part} onCancel={() => steps.back("do")} onCheckedIn={(id) => (allowLeave(), steps.open({ do: null, insp: id }, true))} />;
    if (doing) return <PartFinder onPick={(p) => (setPart(p), steps.open({ do: "lot" }))} onBack={() => steps.back("do")} />;
  }
  return <Waiting type="IQC" />;
}

export function HandheldOqc() {
  const { can } = useAuth();
  const steps = useSteps();
  const insp = steps.params.get("insp");
  if (insp) return <LotScreen key={insp} type="OQC" inspId={insp} />;
  if (steps.params.get("do") && can("qc.oqc.inspect")) return <OfferJobOrder />;
  return <Waiting type="OQC" />;
}

const TITLE: Record<QcType, { title: string; icon: typeof PackageCheck; add: string }> = {
  IQC: { title: "Receive a lot (IQC)", icon: PackageCheck, add: "Receive a new lot" },
  OQC: { title: "Finished labels (OQC)", icon: ClipboardCheck, add: "Offer a Job Order to OQC" },
};
function Waiting({ type }: { type: QcType }) {
  const listPath = useListPath("quality");
  const { can } = useAuth();
  const navigate = useNavigate();
  const steps = useSteps();
  const open = useInspections(type, { page: 1, pageSize: 100, view: "open" });
  const t = TITLE[type];
  return (
    <div className="space-y-5">
      <ScreenTitle icon={t.icon} title={t.title} onBack={() => navigate(listPath)} />
      {can(`qc.${type.toLowerCase()}.inspect`) && (
        <Button size="xl" variant="primary" className="w-full" icon={<Plus className="size-6" />} onClick={() => steps.open({ do: "new" })}>
          {t.add}
        </Button>
      )}
      <Section title="Waiting lots">
        {open.data ? (
          open.data.data.length ? (
            <div className="grid gap-2 md:grid-cols-2">
              {open.data.data.map((l) => (
                <RowButton
                  key={l.id}
                  onClick={() => steps.open({ insp: l.id })}
                  title={type === "IQC" ? `${l.part?.code ?? ""}, lot ${l.lotRef ?? ""}` : (l.workOrder?.woNo ?? l.inspNo)}
                  sub={`${l.inspNo}, ${formatQty(l.qty)} ${l.uom}${type === "OQC" ? `, ${l.workOrder?.fatherCode ?? ""}` : ""}`}
                  aside={<Badge tone={l.status === "IN_INSPECTION" ? "info" : "warning"}>{l.status === "IN_INSPECTION" ? "To inspect" : "To decide"}</Badge>}
                />
              ))}
            </div>
          ) : (
            <p className="text-base text-muted">No {type} lots are waiting.</p>
          )
        ) : open.error ? (
          <ErrorPanel message={(open.error as Error).message} onRetry={() => void open.refetch()} />
        ) : (
          <Spinner />
        )}
      </Section>
    </div>
  );
}

/** One lot, by its status. */
function LotScreen({ type, inspId }: { type: QcType; inspId: string }) {
  const insp = useInspectionDetail(inspId);
  const navigate = useNavigate();
  const i = insp.data;
  if (!i) return insp.error ? <ErrorPanel message={(insp.error as Error).message} onRetry={() => void insp.refetch()} /> : <Loading />;
  const steps = type === "IQC" ? IQC_STEPS : OQC_STEPS;
  const inspecting = i.status === "IN_INSPECTION";
  return (
    <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4">
      <ScreenTitle icon={TITLE[type].icon} title={type === "IQC" ? `${i.part?.code ?? ""}, lot ${i.lotRef ?? ""}` : (i.workOrder?.woNo ?? i.inspNo)} sub={i.inspNo} onBack={() => navigate(`/hh/qc/${type.toLowerCase()}`)} />
      <StepBar steps={steps} current={steps.length - (inspecting ? 2 : 1)} />
      {inspecting ? <InspectScreen type={type} i={i} /> : <ResultScreen type={type} i={i} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// IQC: check a lot in
// ---------------------------------------------------------------------------
function PartFinder({ onPick, onBack }: { onPick: (p: PartOption) => void; onBack: () => void }) {
  const [term, setTerm] = useState("");
  const list = useQuery({ queryKey: ["hh", "part-lookup", term], queryFn: () => api.get<PartOption[]>(`/materials/lookup${qs({ q: term })}`), enabled: !!term });
  const exact = term ? list.data?.find((r) => r.code.toUpperCase() === term.toUpperCase()) : undefined;
  useEffect(() => {
    if (!exact) return;
    setTerm("");
    onPick(exact);
    // Only when the scan found it, not when the parent draws again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exact]);
  return (
    <FormScreen title="Which material arrived?" onCancel={onBack}>
      <StepBar steps={IQC_STEPS} current={0} />
      <ScanBox label="Scan the Material Code" placeholder="e.g. PP-WHT-80" onScan={(c) => (c === term ? void list.refetch() : setTerm(c))} busy={list.isFetching} />
      {list.error && !list.data && <Alert tone="danger">{(list.error as Error).message}</Alert>}
      {list.data && !list.data.length && <Alert tone="danger">No active material matches “{term}”.</Alert>}
      {!!list.data?.length && !exact && (
        <Section title={`Matches for “${term}”`}>
          {list.data.map((p) => (
            <RowButton key={p.id} onClick={() => onPick(p)} title={p.code} sub={`${p.description}, ${p.uom}`} />
          ))}
        </Section>
      )}
    </FormScreen>
  );
}

function ReceiveLot({ part, onCancel, onCheckedIn }: { part: PartOption; onCancel: () => void; onCheckedIn: (id: string) => void }) {
  const [lot, setLot] = useState(NO_LOT);
  const set = (k: keyof Lot) => (v: string) => setLot((l) => ({ ...l, [k]: v }));
  const supplierHint = useMasterHint("supplierName", lot.supplierName, "Empty = the material's supplier.");
  const qc = useQueryClient();
  const tx = useTransaction();
  const save = () =>
    tx.run("/qc/iqc", { materialId: part.id, lotRef: lot.lotRef, supplierName: lot.supplierName, deliveryRef: lot.deliveryRef, purchaseOrderRef: lot.purchaseOrderRef || null, qty: lot.qty, uom: part.uom, sampleSize: lot.sampleSize || null }, (r: { id: string }) => {
      void qc.invalidateQueries({ queryKey: ["qc"] });
      onCheckedIn(r.id);
    });
  return (
    <FormScreen title={part.code} subtitle={part.description} onCancel={onCancel} cancelLabel="Change material" dirty={Object.values(lot).some(Boolean)}>
      <StepBar steps={IQC_STEPS} current={1} />
      <TextInput label="Lot / roll no." value={lot.lotRef} onChange={set("lotRef")} />
      <QtyInput label="Delivered quantity" value={lot.qty} onChange={set("qty")} unit={part.uom} />
      <QtyInput label="Sample size (optional)" value={lot.sampleSize} onChange={set("sampleSize")} unit={part.uom} />
      <TextInput label="Supplier (optional)" list={SUPPLIER_NAMES_LIST} hint={supplierHint} value={lot.supplierName} onChange={set("supplierName")} />
      <SupplierNameOptions />
      <TextInput label="Delivery order no. (optional)" value={lot.deliveryRef} onChange={set("deliveryRef")} />
      <TextInput label="Purchase order no. (optional)" value={lot.purchaseOrderRef} onChange={set("purchaseOrderRef")} />
      <TxError tx={tx} onRetry={save} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!lot.lotRef.trim() || !(Number(lot.qty) > 0)} onClick={save}>
          Check In
        </TxButton>
      </Actions>
    </FormScreen>
  );
}

// ---------------------------------------------------------------------------
// OQC: offer a Job Order
// ---------------------------------------------------------------------------
function OfferJobOrder() {
  const steps = useSteps();
  const qc = useQueryClient();
  // A Job Order scanned on the start screen comes along.
  const [term, setTerm] = useState(steps.params.get("code") ?? "");
  const candidates = useOqcCandidates(term);
  const [pick, setPick] = useState<string | null>(null);
  const [qty, setQty] = useState("");
  const [sample, setSample] = useState("");
  const tx = useTransaction();
  const c = candidates.data?.find((x) => x.id === pick);
  // A scan matching exactly one Job Order picks it.
  const exact = term && candidates.data?.length === 1 ? candidates.data[0]! : null;
  const exactId = exact?.id;
  useEffect(() => {
    if (!exact) return;
    setPick(exact.id);
    setQty(exact.availableQty);
    // By id: a reload of the list must not put the quantity back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exactId]);
  if (c) {
    const over = Number(qty) > Number(c.availableQty);
    const save = () =>
      tx.run("/qc/oqc", { workOrderId: c.id, qty, sampleSize: sample || null }, (r: { id: string }) => {
        allowLeave();
        void qc.invalidateQueries({ queryKey: ["qc"] });
        steps.open({ do: null, code: null, insp: r.id }, true);
      });
    return (
      <FormScreen title={c.woNo} subtitle={`${c.pjoNo}, ${c.fatherCode}`} onCancel={() => (setPick(null), setTerm(""), tx.clear())} cancelLabel="Change Job Order" dirty>
        <StepBar steps={OQC_STEPS} current={0} />
        <div className="grid grid-cols-3 gap-2">
          <Big label="Available" value={c.availableQty} strong />
          <Big label="Finished" value={c.finishedQty} />
          <Big label="Offered" value={c.offeredQty} />
        </div>
        <QtyInput label="Quantity to inspect" value={qty} onChange={setQty} unit={c.uom} autoFocus />
        {over && (
          <Alert tone="warning">
            Only {formatQty(c.availableQty)} {c.uom} are available.
          </Alert>
        )}
        <QtyInput label="Sample size (optional)" value={sample} onChange={setSample} unit={c.uom} />
        <TxError tx={tx} onRetry={save} />
        <Actions>
          <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!(Number(qty) > 0) || over} onClick={save}>
            Check In to OQC
          </TxButton>
        </Actions>
      </FormScreen>
    );
  }
  return (
    <FormScreen title="Which Job Order is finished?" onCancel={() => steps.back("do", "code")}>
      <StepBar steps={OQC_STEPS} current={0} />
      <ScanBox label="Scan the Job Order" placeholder="e.g. JO-2026-00001" onScan={setTerm} />
      <Section title={term ? `Matches for “${term}”` : "Finished, not yet offered"}>
        {candidates.data ? (
          candidates.data.length ? (
            candidates.data.map((x) => (
              <RowButton key={x.id} onClick={() => (setPick(x.id), setQty(x.availableQty))} title={x.woNo} sub={`${x.fatherCode}, ${formatQty(x.availableQty)} ${x.uom} available`} />
            ))
          ) : (
            <Alert tone="info">No Job Order with finished labels to offer{term ? " matches" : ""}.</Alert>
          )
        ) : candidates.error ? (
          <Alert tone="danger">{(candidates.error as Error).message}</Alert>
        ) : (
          <Spinner />
        )}
        {term && (
          <Button size="lg" className="w-full" onClick={() => setTerm("")}>
            Show all
          </Button>
        )}
      </Section>
    </FormScreen>
  );
}

// ---------------------------------------------------------------------------
// Checks and Check Out, then the result
// ---------------------------------------------------------------------------
const statusLine = (i: InspectionDetail) =>
  ({
    PASSED: `Passed: ${formatQty(i.goodQty ?? i.qty)} ${i.uom} good${Number(i.rejectQty ?? 0) ? `, ${formatQty(i.rejectQty)} reject` : ""}`,
    ACCEPTED: `Accepted (${i.disposition ? DISPOSITION_LABEL[i.disposition] : ""})`,
    PENDING_DISPOSITION: "Failed, on hold until QC decides",
    REJECTED: "Rejected",
    RETURNED: "Return to supplier",
    REWORK: "Rework, then inspect again",
    IN_INSPECTION: "In inspection",
  })[i.status];

function InspectScreen({ type, i }: { type: QcType; i: InspectionDetail }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const defects = useDefects({ status: "ACTIVE", type });
  const [results, setResults] = useState<Record<number, { pass: boolean | null; value: string }>>({});
  const [found, setFound] = useState<Record<string, number>>({});
  const [rejectQty, setRejectQty] = useState("");
  const [remarks, setRemarks] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const tx = useTransaction();
  const missing = i.checks.filter((c, n) => c.required && (c.kind === "MEASURE" ? !results[n]?.value : results[n]?.pass == null)).length;
  const measurePass = (n: number, v: string) => {
    const c = i.checks[n]!;
    const x = Number(v);
    if (!v || Number.isNaN(x)) return null;
    return (c.min == null || x >= c.min) && (c.max == null || x <= c.max);
  };
  const submit = () =>
    tx.run(
      `/qc/inspections/${i.id}/check-out`,
      {
        results: i.checks.map((c, n) => {
          const r = results[n];
          return c.kind === "MEASURE" ? { index: n, value: r?.value ? Number(r.value) : null, pass: r?.value ? measurePass(n, r.value) : null } : { index: n, pass: r?.pass ?? null };
        }),
        rejectQty: rejectQty || null,
        defects: Object.entries(found)
          .filter(([, q]) => q > 0)
          .map(([defectCodeId, q]) => ({ defectCodeId, qty: String(q) })),
        remarks,
      },
      async () => {
        // The result is saved; photos that did not follow must not read as a failed Check Out.
        await attachPhotos({ inspectionId: i.id }, photos).catch(() => toast.error(new Error("The result is saved, but the photos were not. Add them on the inspection page.")));
        await qc.invalidateQueries({ queryKey: ["qc"] });
        void qc.invalidateQueries({ queryKey: ["hh"] });
      },
    );
  if (!can(`qc.${type.toLowerCase()}.inspect`)) return <Alert tone="info">This lot is being inspected. A decision is needed only if it fails.</Alert>;
  const dirty = Object.keys(results).length > 0 || Object.values(found).some(Boolean) || !!rejectQty || !!remarks || photos.length > 0;
  return (
    <>
      <GuardForm dirty={dirty} />
      <p className="text-base text-muted">
        {formatQty(i.qty)} {i.uom}
        {i.sampleSize ? `, sample ${formatQty(i.sampleSize)}` : ""}
        {i.template ? `, ${i.template.name}` : ""}
      </p>
      <Section title={i.checks.length ? `Checks (${i.checks.filter((c, n) => (c.kind === "MEASURE" ? results[n]?.value : results[n]?.pass != null)).length} of ${i.checks.length})` : "Checks"}>
        {!i.checks.length && <Alert tone="info">No check list for this lot. Record the defects and the reject quantity.</Alert>}
        <ol className="space-y-2">
          {i.checks.map((c, n) => {
            const r = results[n];
            const setR = (patch: Partial<{ pass: boolean | null; value: string }>) => setResults((m) => ({ ...m, [n]: { pass: null, value: "", ...m[n], ...patch } }));
            const mp = c.kind === "MEASURE" && r?.value ? measurePass(n, r.value) : null;
            const limits = [c.target && `target ${c.target}`, c.min != null && `min ${c.min}`, c.max != null && `max ${c.max}`].filter(Boolean).join(", ");
            return (
              <CheckCard key={n} label={c.label} required={c.required} limits={limits && `${limits}${c.unit ? ` ${c.unit}` : ""}`}>
                {c.kind === "MEASURE" ? (
                  <div className="mt-2 flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <NumberInput aria-label={c.label} value={r?.value ?? ""} onChange={(value) => setR({ value })} unit={c.unit} negative />
                    </div>
                    {mp != null && <Badge tone={mp ? "success" : "danger"}>{mp ? "Within limits" : "Outside limits"}</Badge>}
                  </div>
                ) : (
                  <PassTiles label={c.label} value={r?.pass} onChange={(pass) => setR({ pass })} />
                )}
              </CheckCard>
            );
          })}
        </ol>
      </Section>
      {!!defects.data?.length && (
        <Section title="Defects found">
          {defects.data.map((d) => {
            const q = found[d.id] ?? 0;
            const set = (v: number) => setFound((m) => ({ ...m, [d.id]: Math.max(0, v) }));
            return (
              <div key={d.id} className={cn("flex items-center gap-2 rounded-box border p-2 pl-3", q ? "border-error/40 bg-danger-soft" : "border-edge bg-base-100")}>
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold">{d.name}</span>
                  <span className="text-sm text-muted">
                    {d.code}, {d.severity.toLowerCase()}
                  </span>
                </span>
                <Button size="lg" className="size-12 px-0" onClick={() => set(q - 1)} disabled={!q} aria-label={`Less ${d.name}`} icon={<Minus className="size-5" />} />
                <span className="w-9 text-center text-xl font-semibold tabular-nums">{q}</span>
                <Button size="lg" className="size-12 px-0" onClick={() => set(q + 1)} aria-label={`More ${d.name}`} icon={<Plus className="size-5" />} />
              </div>
            );
          })}
        </Section>
      )}
      <QtyInput label="Reject quantity (optional)" value={rejectQty} onChange={setRejectQty} unit={i.uom} />
      <TextInput label="Remarks (optional)" value={remarks} onChange={setRemarks} />
      <PhotoPicker files={photos} onChange={setPhotos} large />
      <TxError tx={tx} onRetry={submit} />
      {missing > 0 && (
        <p className="text-sm text-muted">
          {missing} required check{missing === 1 ? "" : "s"} still to record.
        </p>
      )}
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={missing > 0} onClick={submit}>
          Check Out
        </TxButton>
      </Actions>
    </>
  );
}

function ResultScreen({ type, i }: { type: QcType; i: InspectionDetail }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [disposition, setDisposition] = useState<Disposition | "">("");
  const [note, setNote] = useState("");
  const tx = useTransaction();
  const mayDecide = i.status === "PENDING_DISPOSITION" && can(`qc.${type.toLowerCase()}.disposition`);
  const released = i.status === "PASSED" || i.status === "ACCEPTED";
  const save = () =>
    tx.run(`/qc/inspections/${i.id}/disposition`, { disposition, note }, async () => {
      await qc.invalidateQueries({ queryKey: ["qc"] });
      void qc.invalidateQueries({ queryKey: ["hh"] });
    });
  return (
    <>
      <GuardForm dirty={mayDecide && (!!disposition || !!note)} />
      <div role="status" className={cn("rounded-box p-5 text-center", i.result === "PASS" ? "bg-success text-success-content" : "bg-error text-error-content")}>
        <p className="font-display text-4xl font-semibold tracking-tight">{i.result === "PASS" ? "Pass" : "Fail"}</p>
        <p className="mt-1 text-lg">{statusLine(i)}</p>
      </div>
      {i.defects.length > 0 && (
        <Panel className="p-3">
          <ul className="text-base">
            {i.defects.map((d) => (
              <li key={d.id} className="flex justify-between gap-3">
                {d.name} <span className="font-semibold tabular-nums">{formatQty(d.qty)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {type === "OQC" && released && <Alert tone="success">Ready for shipping labels.</Alert>}
      {mayDecide ? (
        <>
          <Section title="What happens with the lot?">
            <div className="grid gap-2">
              {DISPOSITIONS[type].map((d) => (
                <Tile key={d} on={disposition === d} onClick={() => setDisposition(d)} className="text-lg">
                  {DISPOSITION_LABEL[d]}
                </Tile>
              ))}
            </div>
          </Section>
          <TextInput label="Reason" value={note} onChange={setNote} />
          <TxError tx={tx} onRetry={save} />
          <Actions>
            <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!disposition || !note.trim()} onClick={save}>
              Save decision
            </TxButton>
          </Actions>
        </>
      ) : (
        <>
          {i.status === "PENDING_DISPOSITION" && <Alert tone="warning">The lot is on hold. A QC supervisor decides what happens with it.</Alert>}
          <Actions>
            <Button size="xl" variant="primary" className="flex-1" onClick={() => navigate(`/hh/qc/${type.toLowerCase()}`, { replace: true })}>
              Done
            </Button>
          </Actions>
        </>
      )}
    </>
  );
}
