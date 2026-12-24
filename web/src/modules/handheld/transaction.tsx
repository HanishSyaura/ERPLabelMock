import { useQueryClient } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { Button } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { InHandheld } from "./context";
import { signal } from "./feedback";
import { Alert } from "./ui";

export interface Tx {
  busy: boolean;
  error: ApiError | null;
  /** Keeps the same transaction id until the server answers, so a retry never doubles. */
  run: <R>(path: string, body: Record<string, unknown>, onOk: (r: R) => void | Promise<void>) => Promise<void>;
  clear: () => void;
}

/**
 * One handheld write. After a network failure the same id is sent again: when the
 * first try did arrive the server answers with its result, or refuses figures
 * changed since (SAVED_EARLIER) instead of pretending they were recorded.
 */
export function useTransaction(): Tx {
  const inApp = useContext(InHandheld);
  const qc = useQueryClient();
  const [txnId, setTxnId] = useState(newTxnId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run: Tx["run"] = async (path, body, onOk) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<Parameters<typeof onOk>[0]>(path, { ...body, clientTxnId: txnId });
      setTxnId(newTxnId());
      if (inApp) signal(true);
      await onOk(r);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Something went wrong.");
      // A refused request (4xx) was not applied: new id for the next attempt. A run-out session
      // (401) keeps it, because an earlier try may have arrived.
      if (err.status !== 0 && err.status !== 401 && err.status < 500) setTxnId(newTxnId());
      // The first save did arrive: show what is recorded now.
      if (err.code === "SAVED_EARLIER") void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "auth" });
      if (inApp) signal(false);
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}

export function TxButton({ tx, children, ...rest }: { tx: Tx } & React.ComponentProps<typeof Button>) {
  return (
    <Button {...rest} loading={tx.busy}>
      {children}
    </Button>
  );
}

export function TxError({ tx, onRetry }: { tx: Tx; onRetry: () => void }) {
  if (!tx.error) return null;
  const expired = tx.error.status === 401;
  const network = tx.error.status === 0 || tx.error.status >= 500;
  return (
    <Alert tone="danger">
      <div className="space-y-2">
        <p className="font-semibold">{network ? "No answer from the server. It may not be saved yet." : expired ? "Not saved: you were signed out." : tx.error.code === "SAVED_EARLIER" ? "Saved earlier." : "Not saved."}</p>
        <p>{expired ? "Sign in again, then press save." : tx.error.message}</p>
        {tx.error.issues.map((i) => (
          <p key={i.path}>• {i.message}</p>
        ))}
        {network && (
          <Button size="lg" variant="danger" className="w-full" loading={tx.busy} onClick={onRetry}>
            Try again (never saved twice)
          </Button>
        )}
      </div>
    </Alert>
  );
}
