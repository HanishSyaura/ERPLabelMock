import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { useNavigate } from "react-router";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatQty } from "@/lib/utils";
import type { Candidate, Change } from "@/modules/shopfloor/monitor-pages";
import { useAuth } from "@/stores/auth";
import { ScreenTitle, useListPath } from "./handheld-home";
import { TxError, useTransaction } from "./transaction";
import { Alert, ErrorPanel, Panel, RowButton, Section } from "./ui";
import { useSteps } from "./use-params";

/** Machine changes on the floor: ask for one, see the answer; supervisors decide here too. */
export function HandheldChanges() {
  const listPath = useListPath("production");
  const navigate = useNavigate();
  const { can } = useAuth();
  const steps = useSteps();
  const approver = can("shopfloor.machine.change.approve");
  const picking = steps.params.get("do") === "pick";
  const waiting = useQuery({ queryKey: ["hh", "changes", "PENDING"], queryFn: () => api.get<Change[]>("/shopfloor/machine-changes?status=PENDING&pageSize=50"), refetchInterval: 15_000 });
  const latest = useQuery({ queryKey: ["hh", "changes", "latest"], queryFn: () => api.get<Change[]>("/shopfloor/machine-changes?pageSize=10"), refetchInterval: 15_000 });
  const jobs = useQuery({ enabled: picking, queryKey: ["hh", "changes", "candidates"], queryFn: () => api.get<Candidate[]>("/shopfloor/machine-changes/candidates") });
  const decided = latest.data?.filter((c) => c.status !== "PENDING").slice(0, 5) ?? [];

  if (picking)
    return (
      <div className="space-y-4">
        <ScreenTitle icon={ArrowLeftRight} title="Which job has to move?" onBack={() => steps.back("do")} />
        <p className="text-base text-muted">Stopped jobs and jobs planned next. A running job must be checked out first (type Machine Change).</p>
        {jobs.data ? (
          jobs.data.length ? (
            <div className="grid gap-2 md:grid-cols-2">
              {jobs.data.map((s) => (
                <RowButton
                  key={s.id}
                  title={`${s.woNo} on ${s.assignedMachine.code}`}
                  sub={`${s.process.name}, ${formatQty(s.quantities.outstanding)} ${s.uom} ${s.started ? "left" : "to make, not started"}`}
                  aside={s.down && <Badge tone="danger">Machine down</Badge>}
                  onClick={() => navigate(`/hh/m/${s.assignedMachine.id}/change/${s.id}?wo=${encodeURIComponent(s.woNo)}&back=changes`)}
                />
              ))}
            </div>
          ) : (
            <Alert tone="info">No job can be moved now.</Alert>
          )
        ) : jobs.error ? (
          <ErrorPanel message={jobs.error.message} onRetry={() => void jobs.refetch()} />
        ) : (
          <Spinner />
        )}
      </div>
    );

  return (
    <div className="space-y-5">
      <ScreenTitle icon={ArrowLeftRight} title="Machine changes" onBack={() => navigate(listPath)} />
      {can("shopfloor.machine.change") && (
        <Button size="xl" variant="primary" className="w-full" onClick={() => steps.open({ do: "pick" })}>
          {approver ? "Move a job" : "Request a machine change"}
        </Button>
      )}
      <div className="grid items-start gap-5 md:grid-cols-2">
        <Section title="Waiting for approval">
          {waiting.data ? (
            waiting.data.length ? (
              waiting.data.map((c) => <Request key={c.id} c={c} approver={approver} />)
            ) : (
              <p className="text-base text-muted">Nothing is waiting.</p>
            )
          ) : waiting.error ? (
            <ErrorPanel message={waiting.error.message} onRetry={() => void waiting.refetch()} />
          ) : (
            <Spinner />
          )}
        </Section>
        {decided.length > 0 && (
          <Section title="Last decisions">
            {decided.map((c) => (
              <Panel key={c.id} className="p-3">
                <ChangeText c={c} />
                {c.decidedBy && <p className="text-sm text-muted">Decided by {c.decidedBy}</p>}
              </Panel>
            ))}
          </Section>
        )}
      </div>
    </div>
  );
}

function Request({ c, approver }: { c: Change; approver: boolean }) {
  const qc = useQueryClient();
  const approve = useTransaction();
  const reject = useTransaction();
  const decide = (yes: boolean) => (yes ? approve : reject).run(`/shopfloor/machine-changes/${c.id}/decision`, { approve: yes }, () => qc.invalidateQueries({ queryKey: ["hh"] }));
  const busy = approve.busy || reject.busy;
  return (
    <Panel className="p-3">
      <ChangeText c={c} />
      {approver && (
        <div className="grid grid-cols-2 gap-2">
          <Button size="xl" loading={reject.busy} disabled={busy} onClick={() => (approve.clear(), void decide(false))}>
            Reject
          </Button>
          <Button size="xl" variant="primary" loading={approve.busy} disabled={busy} onClick={() => (reject.clear(), void decide(true))}>
            Approve
          </Button>
        </div>
      )}
      <TxError tx={approve} onRetry={() => void decide(true)} />
      <TxError tx={reject} onRetry={() => void decide(false)} />
    </Panel>
  );
}

const ChangeText = ({ c }: { c: Change }) => (
  <div>
    <div className="flex items-start justify-between gap-2">
      <p className="text-lg font-semibold">{c.woNo}</p>
      <StatusBadge kind="change" value={c.status} />
    </div>
    <p className="text-base">
      {c.process}: {c.from ? `${c.from.code} to ${c.to?.code}` : `run on ${c.to?.code}`}, {formatQty(c.outstandingQty)} left
    </p>
    <p className="text-base">{c.reason}</p>
    <p className="text-sm text-muted">
      {c.requestedBy}, {formatDateTime(c.requestedAt)}
    </p>
  </div>
);
