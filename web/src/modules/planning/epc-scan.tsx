import { useMutation } from "@tanstack/react-query";
import { ScanLine } from "lucide-react";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { formatQty } from "@/lib/utils";
import type { MovementType, MrsLineView } from "./ops-api";

/** EPC: the label ID of one received unit, scanned when its material is issued or comes back. */
export type EpcStatus = "AVAILABLE" | "ISSUED" | "VOID";
export interface Epc {
  id: string;
  epcNo: string;
  serialNo: number;
  materialId: string;
  materialCode: string;
  description: string;
  /** On the unit when received, and what of it is not issued. */
  qty: string;
  remaining: string;
  uom: string;
  lotRef: string | null;
  supplierName: string | null;
  wmsReceiptRef: string | null;
  remarks: string | null;
  status: EpcStatus;
  voidReason: string | null;
  createdAt: string;
}
/** `out` = what of the unit can come back from each line of the requisition. */
export interface ScannedEpc extends Epc {
  out: { lineId: string; qty: string }[];
}

export const scanEpc = (code: string, mrsId?: string) => api.get<ScannedEpc>(`/epc/scan/${encodeURIComponent(code.trim())}${qs({ mrsId })}`);

const smaller = (a: string, b: string) => (Number(a) <= Number(b) ? a : b);

/** Quantity a scan starts with: as much of the unit as the line can still take or give back. */
export function epcQty(type: MovementType, epc: ScannedEpc, line: Pick<MrsLineView, "id" | "remainingToIssue" | "onHand">) {
  if (type === "ISSUE") return smaller(epc.remaining, line.remainingToIssue);
  if (type === "ADDITIONAL_ISSUE") return epc.remaining;
  return smaller(epc.out.find((o) => o.lineId === line.id)?.qty ?? "0", line.onHand);
}

/** The line a scanned unit belongs to, or why there is none (the server checks everything again). */
export function lineForEpc(type: MovementType, epc: ScannedEpc, lines: MrsLineView[]): MrsLineView {
  const issuing = type === "ISSUE" || type === "ADDITIONAL_ISSUE";
  const mine = lines.filter((l) => l.materialId === epc.materialId);
  if (epc.status === "VOID") throw new Error(`${epc.epcNo} is void: ${epc.voidReason}`);
  if (!mine.length) throw new Error(`${epc.epcNo} is ${epc.materialCode}, which is not on this requisition.`);
  if (issuing && epc.status === "ISSUED") throw new Error(`${epc.epcNo} is already issued. Return it first.`);
  const line = mine.find((l) => (type === "ISSUE" ? Number(l.remainingToIssue) > 0 : type === "ADDITIONAL_ISSUE" ? Number(l.remainingToIssue) === 0 : Number(epcQty(type, epc, l)) > 0));
  if (line) return line;
  if (type === "ISSUE") throw new Error(`${epc.materialCode} is fully issued on this requisition.`);
  if (type === "ADDITIONAL_ISSUE") throw new Error(`Issue the rest of the request of ${epc.materialCode} first.`);
  throw new Error(`Nothing of ${epc.epcNo} is out on this requisition.`);
}

export const epcText = (e: Epc) => `${e.epcNo}: ${e.materialCode}, ${formatQty(e.remaining)} of ${formatQty(e.qty)} ${e.uom} not issued${e.lotRef ? `, lot ${e.lotRef}` : ""}`;

/** Scan field of the desktop forms. A scanner types the code and presses Enter; that never saves the form around it. */
export function EpcScanField({ mrsId, onFound, hint, className, autoFocus }: { mrsId: string; onFound: (epc: ScannedEpc) => void; hint?: string; className?: string; autoFocus?: boolean }) {
  const [code, setCode] = useState("");
  const find = useMutation({
    // `onFound` refuses a unit that doesn't fit by throwing: its message shows here.
    mutationFn: async (c: string) => onFound(await scanEpc(c, mrsId)),
    onSuccess: () => setCode(""),
  });
  const go = () => code.trim() && !find.isPending && find.mutate(code);
  return (
    <Field label="Scan EPC" hint={hint} error={find.error ? (find.error as Error).message : undefined} className={className}>
      {(p) => (
        <div className="flex gap-2">
          <Input
            {...p}
            value={code}
            autoComplete="off"
            placeholder="Scan or type the EPC no."
            autoFocus={autoFocus}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              go();
            }}
          />
          <Button icon={<ScanLine className="size-4" />} loading={find.isPending} disabled={!code.trim()} onClick={go}>
            Add
          </Button>
        </div>
      )}
    </Field>
  );
}
