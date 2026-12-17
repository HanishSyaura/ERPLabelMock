import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, formatDateTime } from "@/lib/utils";
import type { TemplateItem } from "@/modules/qc/api";
import { answerText, limitText, type SetupState } from "@/modules/shopfloor/setups";
import { Alert, FormScreen, TxButton, TxError, useTransaction } from "./handheld-app";

/** Set-up sheet of the running session, with the settings of last time next to it. Never blocks work. */
export function SetupForm({ sessionId, subtitle, onCancel, onDone, kind = "SETUP" }: { sessionId: string; subtitle: string; onCancel: () => void; onDone: (ok: boolean) => void; kind?: "SETUP" | "PARAMETERS" }) {
  const path = kind === "PARAMETERS" ? "parameters" : "setup";
  const what = kind === "PARAMETERS" ? "process parameters" : "set-up sheet";
  const state = useQuery({ queryKey: ["hh", path, sessionId], queryFn: () => api.get<SetupState>(`/shopfloor/sessions/${sessionId}/${path}`) });
  const [answers, setAnswers] = useState<Record<number, { pass?: boolean; value?: string }>>({});
  const [remarks, setRemarks] = useState("");
  const tx = useTransaction();
  const items = state.data?.template?.items ?? [];
  const before = state.data?.before;
  const save = () =>
    tx.run(
      `/shopfloor/sessions/${sessionId}/${path}`,
      { results: items.map((_, index) => ({ index, pass: answers[index]?.pass ?? null, value: answers[index]?.value?.trim() ? Number(answers[index].value.replace(",", ".")) : null })), remarks },
      (r: { ok: boolean }) => onDone(r.ok),
    );
  // Matched by name: the sheet may have changed since.
  const lastTime = (c: TemplateItem) => {
    const was = before?.checks.find((x) => x.label === c.label);
    return was ? answerText(was) : null;
  };
  return (
    <FormScreen title={state.data?.template?.name ?? (kind === "PARAMETERS" ? "Process parameters" : "Set-up sheet")} subtitle={subtitle} onCancel={onCancel}>
      {state.isPending && <Spinner />}
      {state.error && <Alert tone="danger">{(state.error as Error).message}</Alert>}
      {state.data && !state.data.template && <Alert tone="info">This process has no {what}.</Alert>}
      {state.data?.last && <Alert tone="info">Recorded {formatDateTime(state.data.last.recordedAt)}. Saving again adds a new record.</Alert>}
      {before && (
        <p className="text-base text-muted">
          Last time: {before.workOrder.woNo}, {formatDateTime(before.recordedAt)}, the same label on this machine.
        </p>
      )}
      <ol className="space-y-3">
        {items.map((c, i) => {
          const a = answers[i] ?? {};
          const set = (patch: typeof a) => setAnswers((all) => ({ ...all, [i]: { ...all[i], ...patch } }));
          const last = lastTime(c);
          return (
            <li key={i} className="rounded-md edge bg-surface p-3">
              <p className="text-lg font-semibold">
                {c.label}
                {c.required && <span className="ml-1 text-danger">*</span>}
              </p>
              {limitText(c) && <p className="text-base text-muted first-letter:uppercase">{limitText(c)}</p>}
              {last && (
                <p className="text-base">
                  Last time <span className="font-semibold">{last}</span>
                </p>
              )}
              {c.kind === "MEASURE" ? (
                <label className="mt-2 flex items-center gap-2">
                  <input inputMode="decimal" aria-label={c.label} value={a.value ?? ""} onChange={(e) => set({ value: e.target.value })} className="h-14 w-full min-w-0 rounded-md edge bg-surface px-4 text-lg" />
                  {c.unit && <span className="text-lg">{c.unit}</span>}
                </label>
              ) : (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {[true, false].map((v) => (
                    <button key={String(v)} type="button" aria-pressed={a.pass === v} aria-label={`${c.label}: ${v ? "OK" : "not OK"}`} onClick={() => set({ pass: v })} className={cn("h-14 rounded-md edge text-lg font-semibold", a.pass !== v ? "bg-surface" : v ? "bg-success-fill text-on-fill" : "bg-danger-fill text-on-fill")}>
                      {v ? "OK" : "Not OK"}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {items.length > 0 && (
        <>
          <label className="block">
            <span className="mb-1 block text-base font-semibold">Note</span>
            <input value={remarks} onChange={(e) => setRemarks(e.target.value)} className="h-14 w-full rounded-md edge bg-surface px-4 text-lg" />
          </label>
          <TxButton tx={tx} size="xl" variant="primary" className="w-full" onClick={save}>
            {kind === "PARAMETERS" ? "Save parameters" : "Save set-up"}
          </TxButton>
          <TxError tx={tx} onRetry={save} />
        </>
      )}
    </FormScreen>
  );
}
