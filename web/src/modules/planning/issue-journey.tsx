import { formatQty } from "@/lib/utils";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, X, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { PageHeader, SearchInput } from "@/components/common";
import { Journey, NextJourney, type JourneyStep } from "@/components/journey";
import { StatusBadge } from "@/components/status";
import { Button, Card, Input } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import type { PartDetail } from "@/modules/master-data/api";
import { EpcScanField, epcQty, lineForEpc, type ScannedEpc } from "./epc-scan";
import { lotNote, useLineLots, useMrs, useMrsList } from "./ops-api";

/**
 * Issue material, start to end:
 *   1 MRS     pick an open Material Requisition Sheet
 *   2 Issue   quantity and lot / roll no. per line (defaults: what is still to issue);
 *             Require-IQC parts need a lot that passed IQC (stock is kept in the WMS).
 *             An MRS the WMS handles has one row per booked lot and nothing else to issue.
 *   Done      what was issued, and next: run the Job Order
 * Scanned EPCs collect under their line (one movement per unit); a line without one takes quantity and lot by hand.
 * Each line is issued as its own movement (the server checks every limit).
 */
type StepId = "mrs" | "issue" | "done";
interface Unit {
  epcNo: string;
  lot: string | null;
  qty: string;
}

export function IssueMaterialJourney() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [step, setStep] = useState<StepId>(params.get("mrs") ? "issue" : "mrs");
  const [q, setQ] = useState("");
  const [mrsId, setMrsId] = useState<string | null>(params.get("mrs"));
  const open = useMrsList({ page: 1, pageSize: 25, q, status: "OPEN" });
  const partly = useMrsList({ page: 1, pageSize: 25, q, status: "PARTIALLY_ISSUED" });
  const mrs = useMrs(mrsId);
  const lines = useMemo(() => (mrs.data?.lines ?? []).filter((l) => Number(l.remainingToIssue) > 0), [mrs.data]);
  const [form, setForm] = useState<Record<string, { qty: string; lot: string }>>({});
  /** Units scanned, per row (a line, or a lot the WMS booked for it). */
  const [units, setUnits] = useState<Record<string, Unit[]>>({});
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ line: string; ok: boolean; text: string }[]>([]);

  // Part details: whether a lot must have passed IQC.
  const materialIds = [...new Set(lines.map((l) => l.materialId))];
  const partQueries = useQueries({ queries: materialIds.map((id) => ({ queryKey: ["materials", "detail", id], queryFn: () => api.get<PartDetail>(`/materials/${id}`) })) });
  const partOf = new Map(partQueries.filter((x) => x.data).map((x) => [x.data!.id, x.data!]));

  const booked = mrs.data?.wms ? new Map(mrs.data.wms.lines.map((l) => [l.lineId, l.lots])) : null;
  const rowsToIssue = lines.flatMap((l) => (booked ? (booked.get(l.id) ?? []).map((b) => ({ key: `${l.id}/${b.lotRef}`, line: l, start: { qty: b.qty, lot: b.lotRef }, fixed: true })) : [{ key: l.id, line: l, start: { qty: l.remainingToIssue, lot: "" }, fixed: false }]));
  const notBooked = booked ? lines.filter((l) => !booked.get(l.id)?.length) : [];
  const covered = (key: string) => (units[key] ?? []).reduce((t, u) => t + (Number(u.qty) || 0), 0);
  const addUnit = (epc: ScannedEpc) => {
    const l = lineForEpc("ISSUE", epc, lines);
    const own = rowsToIssue.filter((r) => r.line.id === l.id);
    // The WMS gives out only what it booked, by lot: the unit goes to the row of its lot.
    const row = booked && epc.lotRef ? own.find((r) => r.start.lot === epc.lotRef) : own[0];
    if (!row) throw new Error(own.length ? `${epc.epcNo} is of lot ${epc.lotRef}, which the WMS did not book for this MRS. Booked: ${own.map((r) => r.start.lot).join(", ")}.` : `The WMS has not booked ${epc.materialCode} for this MRS yet.`);
    if (units[row.key]?.some((u) => u.epcNo === epc.epcNo)) throw new Error(`${epc.epcNo} is already in the list.`);
    const left = Number((Number(row.start.qty) - covered(row.key)).toFixed(4));
    if (left <= 0) throw new Error(`The units scanned already cover ${epc.materialCode}${booked ? ` of lot ${row.start.lot}` : ""}.`);
    setUnits((all) => ({ ...all, [row.key]: [...(all[row.key] ?? []), { epcNo: epc.epcNo, lot: epc.lotRef, qty: epcQty("ISSUE", epc, { ...l, remainingToIssue: String(left) }) }] }));
  };
  const setRowUnits = (key: string, change: (list: Unit[]) => Unit[]) => setUnits((all) => ({ ...all, [key]: change(all[key] ?? []) }));
  const message = (e: unknown) => (e instanceof ApiError ? (e.issues[0]?.message ?? e.message) : String(e));
  const issue = async () => {
    setBusy(true);
    const out: typeof outcome = [];
    for (const { key, line: l, start } of rowsToIssue) {
      if (units[key]?.length) {
        const failed: Unit[] = [];
        for (const u of units[key]!) {
          try {
            const r = await api.post<{ warnings?: string[] }>(`/material/lines/${l.id}/issue`, { qty: u.qty, epcNo: u.epcNo, clientTxnId: newTxnId() });
            out.push({ line: l.materialCode, ok: true, text: [`${formatQty(u.qty)} ${l.uom} · ${u.epcNo}`, ...(r.warnings ?? [])].join(" · ") });
          } catch (e) {
            failed.push(u);
            out.push({ line: l.materialCode, ok: false, text: `${u.epcNo}: ${message(e)}` });
          }
        }
        setRowUnits(key, () => failed);
        continue;
      }
      const v = form[key] ?? start;
      if (!(Number(v.qty) > 0)) continue;
      try {
        const r = await api.post<{ warnings?: string[] }>(`/material/lines/${l.id}/issue`, { qty: v.qty, lotRef: v.lot || null, clientTxnId: newTxnId() });
        out.push({ line: l.materialCode, ok: true, text: [`${v.qty} ${l.uom}${v.lot ? ` · lot ${v.lot}` : ""}`, ...(r.warnings ?? [])].join(" · ") });
      } catch (e) {
        out.push({ line: l.materialCode, ok: false, text: message(e) });
      }
    }
    setOutcome(out);
    // The quantities start again from what is left.
    setForm({});
    await Promise.all(["planning", "wms"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    setBusy(false);
    setStep("done");
  };

  const steps: JourneyStep<StepId>[] = [
    { id: "mrs", label: "MRS", hint: "Which requisition", state: mrsId ? "done" : undefined },
    { id: "issue", label: "Issue", hint: "Qty and lot per line" },
    { id: "done", label: "Done", hint: "Next: run the job", state: step === "done" ? (outcome.some((o) => !o.ok) ? "error" : "done") : undefined },
  ];
  const rows = [...(open.data?.data ?? []), ...(partly.data?.data ?? [])];

  return (
    <>
      <PageHeader title="Issue material" description="Hand material to production against a Material Requisition Sheet, line by line, by lot." crumbs={[{ label: "Material" }, { label: "Material Requisition Sheet", to: "/planning/material-requisition-sheet" }, { label: "Issue" }]} />
      <Card className="mb-4">
        <Journey steps={steps} current={step} onSelect={step === "done" ? undefined : (s) => (s === "mrs" || mrsId) && setStep(s)} />
      </Card>

      {step === "mrs" && (
        <Card title="1. Which MRS?">
          <SearchInput value={q} onChange={setQ} placeholder="MRS no., Job Order, PJO, Part Code or EPC" />
          <ul className="mt-3 divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => (setMrsId(r.id), setForm({}), setUnits({}), setStep("issue"))} className={`flex w-full flex-wrap items-center gap-3 px-2 py-2.5 text-left text-sm hover:bg-surface-2 ${mrsId === r.id ? "bg-primary-soft" : ""}`}>
                  <span className="font-medium">{r.mrsNo}</span>
                  <span>{r.workOrder.woNo}</span>
                  <span className="text-muted">
                    {r.pjoNo} · {r.fatherCode}
                  </span>
                  <span className="flex-1" />
                  <span className="text-xs text-muted">
                    {r.linesFullyIssued} / {r.lineCount} lines issued
                  </span>
                  <StatusBadge kind="mrs" value={r.status} />
                </button>
              </li>
            ))}
          </ul>
          {!rows.length && <p className="py-6 text-center text-sm text-muted">No MRS waiting for issue.</p>}
        </Card>
      )}

      {step === "issue" && mrs.data && (
        <Card title={`2. Issue ${mrs.data.mrsNo} · ${mrs.data.workOrder.woNo}`}>
          {!lines.length ? (
            <p className="text-sm text-muted">Every line is fully issued. More material goes through MRS Additional Issued (Material Movement).</p>
          ) : (
            <>
              <EpcScanField mrsId={mrs.data.id} onFound={addUnit} autoFocus className="mb-4 max-w-md" hint="Each scan adds one unit to its material, with its quantity and lot." />
              <p className="mb-3 text-sm text-muted">{booked ? "These are the lots the WMS booked for this MRS." : "Without an EPC, enter the quantity and lot by hand. Quantities default to what is still to issue. Parts that require IQC need a lot no. that passed IQC."}</p>
              {notBooked.length > 0 && <p className="mb-3 rounded-md bg-warning-soft p-2 text-sm text-warning">Not booked in the WMS yet: {notBooked.map((l) => `${l.materialCode} (${formatQty(l.remainingToIssue)} ${l.uom})`).join(", ")}. It can't be issued now.</p>}
              <ul className="space-y-3">
                {rowsToIssue.map(({ key, line: l, start, fixed }) => {
                  const v = form[key] ?? start;
                  const p = partOf.get(l.materialId);
                  return (
                    <li key={key} className="rounded-lg border border-line p-3">
                      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 text-sm">
                        <span className="font-medium">{l.materialCode}</span>
                        <span className="min-w-0 flex-1 truncate text-muted">{l.materialDescription}</span>
                        <span className="text-xs">
                          requested {formatQty(l.requested)} · issued {formatQty(l.issued)} · <span className="font-medium">to issue {formatQty(l.remainingToIssue)} {l.uom}</span>
                        </span>
                        {p?.requireIqc && <span className="rounded bg-warning-soft px-1.5 text-xs text-warning">Require IQC</span>}
                      </div>
                      {units[key]?.length ? (
                        <>
                          <ul className="divide-y divide-line">
                            {units[key]!.map((u) => (
                              <li key={u.epcNo} className="flex flex-wrap items-center gap-3 py-1.5 text-sm">
                                <span className="min-w-0 flex-1">
                                  <span className="font-medium">{u.epcNo}</span>
                                  {u.lot && <span className="text-muted"> · lot {u.lot}</span>}
                                </span>
                                <Input inputMode="decimal" className="w-28" value={u.qty} onChange={(e) => setRowUnits(key, (list) => list.map((x) => (x.epcNo === u.epcNo ? { ...x, qty: e.target.value } : x)))} aria-label={`Quantity of ${u.epcNo} (${l.uom})`} />
                                <Button size="sm" variant="ghost" icon={<X className="size-4" />} aria-label={`Remove ${u.epcNo}`} onClick={() => setRowUnits(key, (list) => list.filter((x) => x.epcNo !== u.epcNo))} />
                              </li>
                            ))}
                          </ul>
                          <p className="mt-1 text-xs text-muted tabular-nums">
                            {formatQty(covered(key).toFixed(4))} of {formatQty(start.qty)} {l.uom} scanned
                          </p>
                        </>
                      ) : (
                        <div className="grid gap-2 sm:grid-cols-2">
                          <Input inputMode="decimal" value={v.qty} onChange={(e) => setForm((f) => ({ ...f, [key]: { ...v, qty: e.target.value } }))} aria-label={`${l.materialCode} quantity`} placeholder={`Quantity (${l.uom})`} />
                          {fixed ? <p className="self-center text-sm">Lot <span className="font-medium">{v.lot}</span></p> : <LotInput lineId={l.id} value={v.lot} onChange={(lot) => setForm((f) => ({ ...f, [key]: { ...v, lot } }))} label={`${l.materialCode} lot`} />}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Card>
      )}

      {step === "done" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Issued">
            <ul className="space-y-1.5 text-sm">
              {outcome.map((o, k) => (
                <li key={k} className="flex items-start gap-2">
                  {o.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-danger" />}
                  <span>
                    <span className="font-medium">{o.line}</span> <span className={o.ok ? "" : "text-danger"}>{o.text}</span>
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              {outcome.some((o) => !o.ok) && (
                <Button variant="primary" onClick={() => (setOutcome([]), setStep("issue"))}>
                  Fix and issue the rest
                </Button>
              )}
              {mrsId && <Button onClick={() => navigate(`/planning/material-requisition-sheet/${mrsId}`)}>Open the MRS</Button>}
              <Button onClick={() => (setMrsId(null), setOutcome([]), setForm({}), setUnits({}), setStep("mrs"))}>Issue another MRS</Button>
            </div>
          </Card>
          <NextJourney
            items={[
              { label: "Run the job", detail: "Operators Check In on the handheld by scanning the job's barcode.", action: <Link to="/planning/production-job-order?stage=in_progress" className="text-xs text-primary hover:underline">Orders in progress</Link> },
              { label: "Returns, rejects and scrap", detail: "Unused, damaged or scrapped material goes back through Material Movement.", action: <Link to="/planning/material-movement" className="text-xs text-primary hover:underline">Material Movement</Link> },
            ]}
          />
        </div>
      )}

      {step === "issue" && (
        <div className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center gap-2 rounded-md edge bg-surface px-4 py-3">
          <Button onClick={() => setStep("mrs")}>Back</Button>
          <div className="flex-1" />
          <Button variant="primary" loading={busy} disabled={!rowsToIssue.length || !can("planning.mrs.issue")} onClick={() => void issue()}>
            Issue {rowsToIssue.length} {booked ? "lot" : "line"}{rowsToIssue.length === 1 ? "" : "s"}
          </Button>
        </div>
      )}
    </>
  );
}

/** Lot of an issue: suggests the lots that passed IQC and says what the typed one means. */
function LotInput({ lineId, value, onChange, label }: { lineId: string; value: string; onChange: (v: string) => void; label: string }) {
  const lots = useLineLots(lineId);
  const note = lotNote(value, lots.data);
  return (
    <div className="min-w-0">
      <Input value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder="Lot / roll no." list={`lots-${lineId}`} autoComplete="off" />
      <datalist id={`lots-${lineId}`}>
        {lots.data?.lots.filter((l) => l.issuable).map((l) => <option key={l.inspectionNo} value={l.lotRef}>{`${formatQty(l.qty)} ${l.uom} · ${l.inspectionNo}${l.supplier ? ` · ${l.supplier}` : ""}`}</option>)}
      </datalist>
      {note && <p className={note.tone === "ok" ? "mt-1 text-xs text-success" : note.tone === "warn" ? "mt-1 text-xs text-warning" : "mt-1 text-xs text-danger"}>{note.text}</p>}
    </div>
  );
}
