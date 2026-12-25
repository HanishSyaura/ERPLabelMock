import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, PackageOpen } from "lucide-react";
import { useContext, useState } from "react";
import { Badge } from "@/components/ui";
import { formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { ApiError } from "@/lib/api";
import { scanEpc, type Epc } from "@/modules/planning/epc-scan";
import { lotNote, useLineLots } from "@/modules/planning/ops-api";
import { InHandheld } from "./context";
import { signal } from "./feedback";
import { ScanBox } from "./scan-box";
import { TxButton, TxError, useTransaction } from "./transaction";
import { Actions, Alert, ErrorPanel, FormScreen, Loading, QtyInput, RowButton, Section, TextInput } from "./ui";

/** One MRS line of a Job Order, as sent with the Job Order scan. */
export interface JobMaterialLine {
  lineId: string;
  mrsId: string;
  mrsNo: string;
  materialCode: string;
  materialDescription: string;
  uom: string;
  requested: string;
  issued: string;
  remainingToIssue: string;
  /** Lots the WMS booked; null = the WMS doesn't handle this MRS. */
  booked: { lotRef: string; qty: string }[] | null;
}

const useCanIssue = () => {
  const { can } = useAuth();
  return can("shopfloor.material.issue") || can("planning.mrs.issue");
};
const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/** The material a scanned unit is for, or why it can't be issued to this job (the server checks everything again). */
function lineOfUnit(epc: Epc, open: JobMaterialLine[]) {
  if (epc.status === "VOID") throw new Error(`${epc.epcNo} is void: ${epc.voidReason}`);
  if (epc.status === "ISSUED") throw new Error(`${epc.epcNo} is already issued. Return it first.`);
  const mine = open.filter((l) => same(l.materialCode, epc.materialCode));
  if (!mine.length) throw new Error(`${epc.epcNo} is ${epc.materialCode}, which is not to be issued for this Job Order.`);
  const line = mine.find((l) => !l.booked || (epc.lotRef ? l.booked.some((b) => same(b.lotRef, epc.lotRef!)) : l.booked.length === 1));
  if (line) return line;
  const lots = mine.flatMap((l) => l.booked!.map((b) => b.lotRef));
  throw new Error(lots.length ? `${epc.epcNo} is of ${epc.lotRef ? `lot ${epc.lotRef}` : "no lot"}. The WMS booked: ${lots.join(", ")}.` : `The WMS has not booked ${epc.materialCode} yet.`);
}

/**
 * Material of a Job Order before Check In: scan the EPC or the lot on the roll (or the
 * Material Code), or tap the material. The server decides whether the job may start.
 */
export function JobMaterialList({ lines, onPick }: { lines: JobMaterialLine[]; onPick: (lineId: string, lot: string, epcNo?: string) => void }) {
  const canIssue = useCanIssue();
  const inApp = useContext(InHandheld);
  const [unknown, setUnknown] = useState<string | null>(null);
  /** A lot nobody booked: the person says which material it is. */
  const [loose, setLoose] = useState("");
  const [busy, setBusy] = useState(false);
  if (!lines.length) return null;
  // What has nothing yet comes first: it holds the Check In.
  const open = lines.filter((l) => Number(l.remainingToIssue) > 0).sort((a, b) => Number(Number(a.issued) > 0) - Number(Number(b.issued) > 0));

  const refuse = (text: string) => {
    if (inApp) signal(false);
    setUnknown(text);
  };
  const scan = async (code: string) => {
    setUnknown(null);
    setLoose("");
    const lot = open.find((l) => l.booked?.some((b) => same(b.lotRef, code)));
    if (lot) return onPick(lot.lineId, lot.booked!.find((b) => same(b.lotRef, code))!.lotRef);
    const material = open.find((l) => same(l.materialCode, code));
    if (material) return onPick(material.lineId, "");
    setBusy(true);
    try {
      const epc = await scanEpc(code);
      const line = lineOfUnit(epc, open);
      return onPick(line.lineId, epc.lotRef ?? line.booked?.[0]?.lotRef ?? "", epc.epcNo);
    } catch (e) {
      // Not an EPC: a lot nobody booked, below.
      if (!(e instanceof ApiError && e.status === 404)) return refuse((e as Error).message);
    } finally {
      setBusy(false);
    }
    const free = open.filter((l) => !l.booked);
    if (free.length === 1) return onPick(free[0]!.lineId, code.trim());
    if (free.length) return setLoose(code.trim());
    refuse(`${code} is not an EPC, lot or material still to issue for this Job Order.`);
  };

  return (
    <Section title="Material" aside={<span className="text-sm text-muted">{lines.filter((l) => Number(l.issued) > 0).length} of {lines.length} issued</span>}>
      {open.length > 0 && canIssue && <ScanBox label="Scan material" placeholder="EPC, lot / roll no. or Material Code" onScan={(c) => void scan(c)} busy={busy} />}
      {open.length > 0 && !canIssue && <Alert tone="info">Your account can't issue material. Ask a supervisor or the store.</Alert>}
      {unknown && <Alert tone="danger">{unknown}</Alert>}
      {loose && <Alert tone="info">Which material is lot {loose}? Tap it below.</Alert>}
      <div className="space-y-2">
        {lines.map((l) => {
          const none = !(Number(l.issued) > 0);
          const left = Number(l.remainingToIssue) > 0;
          return (
            <RowButton
              key={l.lineId}
              icon={left ? PackageOpen : CheckCircle2}
              highlight={none}
              disabled={!left || !canIssue}
              onClick={() => onPick(l.lineId, l.booked ? "" : loose)}
              title={
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {l.materialCode}
                  <Badge tone={none ? "warning" : left ? "info" : "success"}>{none ? "Not issued" : left ? "Partly issued" : "Issued"}</Badge>
                </span>
              }
              sub={
                <>
                  <span className="line-clamp-1">{l.materialDescription}</span>
                  <span className="block">
                    {formatQty(l.issued)} of {formatQty(l.requested)} {l.uom} issued, {l.mrsNo}
                  </span>
                  {left && l.booked && <span className="block">{l.booked.length ? `Lot ${l.booked.map((b) => b.lotRef).join(", ")}` : "No lot booked by the WMS yet"}</span>}
                </>
              }
            />
          );
        })}
      </div>
    </Section>
  );
}

/** Quantity of one unit or lot, then saved as an issue on its MRS. */
export function IssueJobMaterial({ line, startLot, epcNo, onBack, onSaved }: { line: JobMaterialLine; startLot: string; epcNo?: string | null; onBack: () => void; onSaved: (text: string, warnings: string[]) => void }) {
  const [lot, setLot] = useState(startLot);
  const [typed, setTyped] = useState<string | null>(null);
  const tx = useTransaction();
  const lots = useLineLots(line.lineId);
  const unit = useQuery({ queryKey: ["hh", "epc", epcNo], queryFn: () => scanEpc(epcNo!), enabled: !!epcNo, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false });
  const booked = line.booked?.find((b) => same(b.lotRef, lot));
  // What the lot still has for this job, never more than is asked for.
  const forJob = line.booked ? (booked ? String(Math.min(Number(booked.qty), Number(line.remainingToIssue))) : "") : line.remainingToIssue;
  const suggested = !epcNo ? forJob : !unit.data ? "" : String(Math.min(Number(unit.data.remaining), Number(forJob || line.remainingToIssue)));
  const qty = typed ?? suggested;
  const note = lotNote(booked?.lotRef ?? lot, lots.data);
  const submit = () =>
    void tx.run<{ txnNo: string; warnings?: string[] }>(`/material/lines/${line.lineId}/issue`, { qty, epcNo: epcNo ?? null, lotRef: booked?.lotRef ?? (lot.trim() || null) }, (r) =>
      onSaved(`${formatQty(qty)} ${line.uom} ${line.materialCode} issued (${r.txnNo}).`, r.warnings ?? []),
    );
  if (epcNo && !unit.data) return unit.error ? <ErrorPanel message={(unit.error as Error).message} onRetry={() => void unit.refetch()} /> : <Loading />;
  return (
    <FormScreen title="Issue material" subtitle={`${line.materialCode}, ${line.mrsNo}`} onCancel={onBack} dirty={typed !== null || lot !== startLot}>
      <p className="text-base">{line.materialDescription}</p>
      {unit.data && (
        <p className="text-base">
          <span className="font-semibold">{unit.data.epcNo}</span>, {formatQty(unit.data.remaining)} of {formatQty(unit.data.qty)} {unit.data.uom} not issued{unit.data.lotRef ? `, lot ${unit.data.lotRef}` : ""}
        </p>
      )}
      {!unit.data?.lotRef && <TextInput label="Lot / roll no. (scan or type)" value={lot} onChange={setLot} list={`job-lots-${line.lineId}`} hint={note?.text} />}
      <datalist id={`job-lots-${line.lineId}`}>
        {line.booked
          ? line.booked.map((b) => <option key={b.lotRef} value={b.lotRef}>{`${formatQty(b.qty)} ${line.uom}, booked`}</option>)
          : lots.data?.lots.filter((l) => l.issuable).map((l) => <option key={l.inspectionNo} value={l.lotRef}>{`${formatQty(l.qty)} ${l.uom}, ${l.inspectionNo}`}</option>)}
      </datalist>
      <QtyInput label="Quantity" value={qty} onChange={setTyped} unit={line.uom} hint={`Still to issue: ${formatQty(line.remainingToIssue)} ${line.uom}`} />
      <TxError tx={tx} onRetry={submit} />
      <Actions>
        <TxButton tx={tx} size="xl" variant="primary" className="flex-1" disabled={!(Number(qty) > 0) || (!!line.booked && !booked)} onClick={submit}>
          Issue material
        </TxButton>
      </Actions>
    </FormScreen>
  );
}
