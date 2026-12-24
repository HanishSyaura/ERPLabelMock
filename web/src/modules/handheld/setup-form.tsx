import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import type { TemplateItem } from "@/modules/qc/api";
import { answerText, limitText, type SetupState } from "@/modules/shopfloor/setups";
import { TxButton, TxError, useTransaction } from "./transaction";
import { Actions, Alert, CheckCard, FormScreen, NumberInput, PassTiles, TextInput } from "./ui";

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
      { results: items.map((_, index) => ({ index, pass: answers[index]?.pass ?? null, value: answers[index]?.value?.trim() ? Number(answers[index].value) : null })), remarks },
      (r: { ok: boolean }) => onDone(r.ok),
    );
  // Matched by name: the sheet may have changed since.
  const lastTime = (c: TemplateItem) => {
    const was = before?.checks.find((x) => x.label === c.label);
    return was ? answerText(was) : null;
  };
  return (
    <FormScreen title={state.data?.template?.name ?? (kind === "PARAMETERS" ? "Process parameters" : "Set-up sheet")} subtitle={subtitle} onCancel={onCancel} dirty={Object.keys(answers).length > 0 || !!remarks}>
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
            <CheckCard key={i} label={c.label} required={c.required} limits={limitText(c)} last={last}>
              {c.kind === "MEASURE" ? (
                <div className="mt-2">
                  <NumberInput aria-label={c.label} value={a.value ?? ""} onChange={(value) => set({ value })} unit={c.unit} negative />
                </div>
              ) : (
                <PassTiles label={c.label} value={a.pass} onChange={(pass) => set({ pass })} />
              )}
            </CheckCard>
          );
        })}
      </ol>
      {items.length > 0 && (
        <>
          <TextInput label="Note (optional)" value={remarks} onChange={setRemarks} />
          <TxError tx={tx} onRetry={save} />
          <Actions>
            <TxButton tx={tx} size="xl" variant="primary" className="flex-1" onClick={save}>
              {kind === "PARAMETERS" ? "Save parameters" : "Save set-up"}
            </TxButton>
          </Actions>
        </>
      )}
    </FormScreen>
  );
}
