import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { StatusBadge } from "@/components/status";
import { Button, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatQty } from "@/lib/utils";
import type { Candidate, Change } from "@/modules/shopfloor/monitor-pages";
import { useAuth } from "@/stores/auth";
import { Alert, ErrorPanel } from "./handheld-app";
import { ModuleBand } from "./handheld-home";

/** Machine changes on the floor: ask for one, see the answer; supervisors decide here too. */
export function HandheldChanges() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { can } = useAuth();
  const approver = can("shopfloor.machine.change.approve");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = useQuery({ queryKey: ["hh", "changes", "PENDING"], queryFn: () => api.get<Change[]>("/shopfloor/machine-changes?status=PENDING&pageSize=50"), refetchInterval: 15_000 });
  const latest = useQuery({ queryKey: ["hh", "changes", "latest"], queryFn: () => api.get<Change[]>("/shopfloor/machine-changes?pageSize=10"), refetchInterval: 15_000 });
  const jobs = useQuery({ enabled: picking, queryKey: ["hh", "changes", "candidates"], queryFn: () => api.get<Candidate[]>("/shopfloor/machine-changes/candidates") });
  const decide = async (id: string, approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/shopfloor/machine-changes/${id}/decision`, { approve });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["hh"] });
    }
  };
  const decided = latest.data?.filter((c) => c.status !== "PENDING").slice(0, 5) ?? [];

  if (picking)
    return (
      <div className="space-y-3">
        <ModuleBand module="production" title="Which job has to move?" onBack={() => setPicking(false)} />
        <p className="text-sm text-muted">Stopped jobs and jobs planned next. A running job must be checked out first (type Machine Change).</p>
        {jobs.isPending ? (
          <Spinner />
        ) : jobs.error ? (
          <ErrorPanel message={jobs.error.message} onRetry={() => void jobs.refetch()} />
        ) : !jobs.data.length ? (
          <Alert tone="info">No job can be moved now.</Alert>
        ) : (
          jobs.data.map((s) => (
            <button key={s.id} onClick={() => navigate(`/hh/m/${s.assignedMachine.id}/change/${s.id}?wo=${encodeURIComponent(s.woNo)}&back=changes`)} className="flex w-full items-center justify-between gap-3 rounded-md edge bg-surface p-3 text-left active:bg-primary-soft">
              <span className="min-w-0">
                <span className="block text-lg font-semibold">{s.woNo}</span>
                <span className="block text-sm text-muted">
                  {s.process.name}, {formatQty(s.quantities.outstanding)} {s.uom} {s.started ? "left" : "to make, not started"}
                </span>
              </span>
              <span className="shrink-0 text-right font-semibold">
                {s.assignedMachine.code}
                {s.down && <span className="block text-sm text-danger">Machine down</span>}
              </span>
            </button>
          ))
        )}
      </div>
    );

  return (
    <div className="space-y-4">
      <ModuleBand module="production" title="Machine changes" onBack={() => navigate("/hh/module/production")} />
      {can("shopfloor.machine.change") && (
        <Button size="xl" variant="primary" className="w-full" onClick={() => setPicking(true)}>
          {approver ? "Move a job" : "Request a machine change"}
        </Button>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <section className="space-y-2">
        <h2 className="text-lg font-bold">Waiting for approval</h2>
        {waiting.isPending ? (
          <Spinner />
        ) : waiting.error ? (
          <ErrorPanel message={waiting.error.message} onRetry={() => void waiting.refetch()} />
        ) : !waiting.data.length ? (
          <p className="text-muted">Nothing is waiting.</p>
        ) : (
          waiting.data.map((c) => (
            <div key={c.id} className="space-y-3 rounded-md edge lift bg-surface p-3">
              <ChangeText c={c} />
              {approver && (
                <div className="grid grid-cols-2 gap-2">
                  <Button size="lg" disabled={busy} onClick={() => void decide(c.id, false)}>
                    Reject
                  </Button>
                  <Button size="lg" variant="primary" disabled={busy} onClick={() => void decide(c.id, true)}>
                    Approve
                  </Button>
                </div>
              )}
            </div>
          ))
        )}
      </section>
      {decided.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-bold">Last decisions</h2>
          {decided.map((c) => (
            <div key={c.id} className="rounded-md edge bg-surface p-3">
              <ChangeText c={c} />
              {c.decidedBy && <p className="text-sm text-muted">Decided by {c.decidedBy}</p>}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

const ChangeText = ({ c }: { c: Change }) => (
  <div>
    <div className="flex items-start justify-between gap-2">
      <p className="text-lg font-semibold">{c.woNo}</p>
      <StatusBadge kind="change" value={c.status} />
    </div>
    <p>
      {c.process}: {c.from ? `${c.from.code} to ${c.to?.code}` : `run on ${c.to?.code}`}, {formatQty(c.outstandingQty)} left
    </p>
    <p className="text-sm">{c.reason}</p>
    <p className="text-sm text-muted">
      {c.requestedBy}, {formatDateTime(c.requestedAt)}
    </p>
  </div>
);
