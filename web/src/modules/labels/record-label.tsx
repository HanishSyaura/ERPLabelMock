import { Printer } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Dialog, Field, Select } from "@/components/ui";
import { ErrorState, LoadingState } from "@/components/common";
import { useLabelTemplates } from "@/modules/qc/api";
import { DEFAULT_OPTIONS, SCAN_FIELD, type LabelType } from "./config";
import { LabelPaper, printLabels } from "./label-paper";

/** Print the label of a machine, Job Order, roll or EPC (several at once: one label per page) with a label template (System › Templates › Labels). */
export function RecordLabelDialog({ type, title, values, onClose }: { type: Exclude<LabelType, "SHIPPING">; title: string; values: Record<string, string | null> | Record<string, string | null>[]; onClose: () => void }) {
  const templates = useLabelTemplates({ status: "ACTIVE", type });
  const [id, setId] = useState("");
  const area = useRef<HTMLDivElement>(null);
  const labels = Array.isArray(values) ? values : [values];
  const t = templates.data?.find((x) => x.id === id) ?? templates.data?.[0];
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      size="md"
      description="Prints through the browser: choose the label printer, or save as PDF."
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" icon={<Printer className="size-4" />} disabled={!t} onClick={() => area.current && printLabels(area.current)}>
            Print
          </Button>
        </>
      }
    >
      {templates.isPending ? (
        <LoadingState />
      ) : templates.error ? (
        <ErrorState error={templates.error} onRetry={() => void templates.refetch()} />
      ) : !t ? (
        <p className="py-6 text-center text-sm text-muted">No active label template. Add one under System › Templates › Labels.</p>
      ) : (
        <div className="space-y-4">
          {templates.data.length > 1 && (
            <Field label="Label template">
              {(p) => (
                <Select {...p} value={t.id} onChange={(e) => setId(e.target.value)}>
                  {templates.data.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} ({x.widthMm} × {x.heightMm} mm)
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <div ref={area} className="flex max-h-[60vh] flex-col items-center gap-3 overflow-auto rounded-lg bg-surface-2 p-3">
            {labels.map((v) => {
              const code = v[SCAN_FIELD[type]!] ?? "";
              return <LabelPaper key={code} label={{ type, widthMm: t.widthMm, heightMm: t.heightMm, fields: t.fields, values: v, barcode: t.barcode, barcodeValue: code, options: t.options ?? DEFAULT_OPTIONS }} />;
            })}
          </div>
        </div>
      )}
    </Dialog>
  );
}
