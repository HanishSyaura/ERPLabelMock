import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CheckCircle2, Keyboard, Lock, User } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider, UNSAFE_LocationContext, useLocation, useNavigate, useSearchParams, type RouteObject } from "react-router";
import { PAGE_ROUTES } from "@/app/router";
import { EmbeddedPage, InlineDialog } from "@/components/embed";
import { ErrorState, LoadingState, PageHeader, SearchInput } from "@/components/common";
import { Journey } from "@/components/journey";
import { StatusBadge } from "@/components/status";
import { Button, Card, Field, Input } from "@/components/ui";
import { SYSTEM_FLOWS, type SystemFlow } from "@/config/user-flows";
import { api, qs } from "@/lib/api";
import { cn, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import type { BoardMachine } from "@/modules/shopfloor/monitor-pages";
import type { WoRow } from "@/modules/planning/api";

/** Flow state kept in the URL (step and the records picked), so a flow can be resumed or shared. */
export function useFlowParams() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const set = (patch: Record<string, string | null>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
      return next;
    });
  return { get, set };
}

/**
 * One connected flow: title, the steps as a journey, the current step's form
 * and, beside it, what to key in and what happens. `done` marks finished
 * steps; `locked` steps can't be opened yet (they need an earlier record);
 * `finished` ticks every step and leaves the room to the FlowEnd.
 */
export function FlowShell({
  flow,
  current,
  done = [],
  skipped = [],
  onSelect,
  locked,
  finished = false,
  children,
}: {
  flow: SystemFlow;
  current: string;
  done?: string[];
  skipped?: string[];
  onSelect?: (id: string) => void;
  locked?: (id: string) => boolean;
  finished?: boolean;
  children: ReactNode;
}) {
  const { can } = useAuth();
  const idx = Math.max(0, flow.steps.findIndex((s) => s.id === current));
  const step = flow.steps[idx]!;
  const denied = !finished && step.permission && !can(step.permission);
  return (
    <>
      <PageHeader title={flow.label} description={flow.summary} crumbs={[{ label: "User journeys", to: "/flows" }, { label: flow.label }]} />
      <div className="mb-5 rounded-md edge lift bg-surface px-2 pt-3">
        <Journey
          steps={flow.steps.map((s) => ({ id: s.id, label: s.title, state: skipped.includes(s.id) ? "skipped" : finished || done.includes(s.id) ? "done" : "todo" }))}
          current={finished ? "" : step.id}
          onSelect={onSelect}
          locked={locked}
        />
      </div>
      <div className={cn("grid gap-4", !finished && "xl:grid-cols-[minmax(0,1fr)_17rem]")}>
        <div className="min-w-0">
          {denied && (
            <p className="mb-3 flex items-center gap-2 rounded-md bg-warning-soft px-3 py-2 text-sm">
              <Lock className="size-4 shrink-0 text-warning" /> Your role can't do this step; someone with the permission has to. You can still see it.
            </p>
          )}
          {children}
        </div>
        {!finished && <aside className="min-w-0 space-y-3 xl:order-none">
          <Card title={`Step ${idx + 1} of ${flow.steps.length} · ${step.title}`}>
            {step.keyIn.length > 0 && (
              <>
                <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-muted">
                  <Keyboard className="size-3.5" /> Key in
                </p>
                <ul className="mb-3 list-disc space-y-0.5 pl-5 text-sm">
                  {step.keyIn.map((k) => (
                    <li key={k}>{k}</li>
                  ))}
                </ul>
              </>
            )}
            <p className="mb-1 text-xs font-semibold text-muted">What happens</p>
            <p className="text-sm">{step.result}</p>
            <p className="mt-3 flex items-center gap-1 border-t border-line pt-2 text-xs text-muted">
              <User className="size-3.5" /> {flow.who}
            </p>
          </Card>
        </aside>}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Journey frame: what a step shows never leaves the journey
// ---------------------------------------------------------------------------

/** Where the step itself is drawn in the frame's own history. */
const STEP_PATH = "/__journey-step";
const StepContent = createContext<ReactNode>(null);
const LeaveJourney = createContext<(to: string) => void>(() => undefined);

function StepHome() {
  return <>{useContext(StepContent)}</>;
}

/** A journey link (/flows…), the dashboard or an unknown path: the one way out, on purpose. */
function Leave() {
  const leave = useContext(LeaveJourney);
  const { pathname, search } = useLocation();
  useEffect(() => leave(pathname + search), [leave, pathname, search]);
  return null;
}

/** A record or page opened from a step, shown in the journey with a way back. */
function OpenedHere() {
  const navigate = useNavigate();
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md edge bg-primary-soft px-3 py-2 text-sm">
        <span className="min-w-0 flex-1">Opened here, inside the journey. What you save is saved as usual.</span>
        <Button size="sm" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => void navigate(-1)}>
          Back
        </Button>
        <Button size="sm" onClick={() => void navigate(STEP_PATH)}>
          Back to the step
        </Button>
      </div>
      <EmbeddedPage.Provider value={true}>
        <Outlet />
      </EmbeddedPage.Provider>
    </>
  );
}

const FRAME_ROUTES: RouteObject[] = [
  { path: STEP_PATH, element: <StepHome /> },
  { path: "/flows/*", element: <Leave /> },
  { path: "/", element: <Leave /> },
  { element: <OpenedHere />, children: PAGE_ROUTES },
  { path: "*", element: <Leave /> },
];

/**
 * A step's pages and forms run in their own in-memory history: a row clicked,
 * a record created or a link followed opens inside the journey (with Back),
 * never on the real page, and a page's own tabs and filters can't touch the
 * journey's URL. Only the data goes through, by the normal API.
 */
function JourneyFrame({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [router] = useState(() => createMemoryRouter(FRAME_ROUTES, { initialEntries: [STEP_PATH] }));
  return (
    <LeaveJourney.Provider value={(to) => void navigate(to)}>
      <StepContent.Provider value={children}>
        {/* A router inside the app's router: start from an empty location context. */}
        <UNSAFE_LocationContext.Provider value={null as never}>
          <RouterProvider router={router} />
        </UNSAFE_LocationContext.Provider>
      </StepContent.Provider>
    </LeaveJourney.Provider>
  );
}

/** Render a real dialog form in place, as the body of a step. */
export function InlineStep({ children }: { children: ReactNode }) {
  return (
    <JourneyFrame>
      <InlineDialog.Provider value={true}>{children}</InlineDialog.Provider>
    </JourneyFrame>
  );
}

/** Render a real page in place (compact page heading). */
export function EmbeddedStep({ children }: { children: ReactNode }) {
  return (
    <JourneyFrame>
      <EmbeddedPage.Provider value={true}>{children}</EmbeddedPage.Provider>
    </JourneyFrame>
  );
}

/** Back / next under a step. */
export function StepNav({ onBack, onNext, nextLabel = "Next", nextDisabled, extra }: { onBack?: () => void; onNext?: () => void; nextLabel?: string; nextDisabled?: boolean; extra?: ReactNode }) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
      {onBack && (
        <Button icon={<ArrowLeft className="size-4" />} onClick={onBack}>
          Back
        </Button>
      )}
      <div className="flex-1" />
      {extra}
      {onNext && (
        <Button variant="primary" onClick={onNext} disabled={nextDisabled}>
          {nextLabel} <ArrowRight className="size-4" />
        </Button>
      )}
    </div>
  );
}

/** Record ids handed to a following flow, e.g. { production: { machine: id } }. */
export type Carry = Record<string, Record<string, string>>;

/**
 * Where to go after a flow: the following flows the user may start (the first
 * is the main button), who continues when the role can't, and all journeys.
 */
export function FlowNext({ flow, next = flow.next, carry, children }: { flow: SystemFlow; next?: string[]; carry?: Carry; children?: ReactNode }) {
  const { can } = useAuth();
  const flows = next.flatMap((id) => SYSTEM_FLOWS.find((f) => f.id === id) ?? []);
  const allowed = (f: SystemFlow) => {
    const key = f.steps.find((s) => s.permission)?.permission;
    return !key || can(key);
  };
  const open = flows.filter(allowed);
  const others = flows.filter((f) => !allowed(f));
  return (
    <>
      {others.map((f) => (
        <p key={f.id} className="mb-2 flex items-center gap-2 text-sm">
          <User className="size-4 shrink-0 text-muted" />
          <span>
            <b>{f.label}</b> is continued by: {f.who}.
          </span>
        </p>
      ))}
      <div className="flex flex-wrap gap-2">
        {open.map((f, i) => (
          <Link key={f.id} to={{ pathname: `/flows/${f.id}`, search: new URLSearchParams(carry?.[f.id]).toString() }}>
            <Button variant={i === 0 ? "primary" : undefined}>
              {i === 0 ? "Next: " : ""}
              {f.label} <ArrowRight className="size-4" />
            </Button>
          </Link>
        ))}
        {children}
        <Link to="/flows">
          <Button variant="ghost">All user journeys</Button>
        </Link>
      </div>
    </>
  );
}

/** The end of a flow: what was done, then where to go. `actions` = do it again and similar. */
export function FlowEnd({ flow, title, next, carry, actions, children }: { flow: SystemFlow; title: string; next?: string[]; carry?: Carry; actions?: ReactNode; children?: ReactNode }) {
  return (
    <Card>
      <div className="py-2">
        <p className="flex items-center gap-2 text-base font-semibold text-success">
          <CheckCircle2 className="size-5 shrink-0" /> {title}
        </p>
        {children && <div className="mt-1 text-sm text-muted">{children}</div>}
        <div className="mt-4">
          <FlowNext flow={flow} next={next} carry={carry}>
            {actions}
          </FlowNext>
        </div>
      </div>
    </Card>
  );
}

/** A finished-step message with what to do next. */
export function StepResult({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <Card>
      <div className="py-2">
        <p className="text-base font-semibold text-success">{title}</p>
        {children && <div className="mt-1 text-sm text-muted">{children}</div>}
        {actions && <div className="mt-4 flex flex-wrap gap-2">{actions}</div>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Pickers
// ---------------------------------------------------------------------------

export const useMachineBoard = (enabled = true) =>
  useQuery({ queryKey: ["shopfloor", "board"], queryFn: () => api.get<BoardMachine[]>("/shopfloor/machine-board"), refetchInterval: 15_000, enabled });

/**
 * Pick a machine: from the live machine board when the user may monitor,
 * otherwise by machine code (like the handheld). `filter` greys out machines
 * that can't be used for this flow, with the reason.
 */
export function MachinePicker({ onPick, why }: { onPick: (id: string) => void; why?: (m: BoardMachine) => string | null }) {
  const { can } = useAuth();
  const monitor = can("shopfloor.output.view") || can("shopfloor.wip.view");
  const board = useMachineBoard(monitor);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!monitor)
    return (
      <Card title="Machine">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            api.get<{ id: string }>(`/shopfloor/machines/by-code/${encodeURIComponent(code.trim())}`).then((m) => onPick(m.id), (err: Error) => setError(err.message));
          }}
        >
          <Field label="Machine code" error={error ?? undefined} className="min-w-48 flex-1">
            {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. FP-01" />}
          </Field>
          <Button variant="primary" type="submit" disabled={!code.trim()}>
            Open
          </Button>
        </form>
      </Card>
    );
  if (board.isPending) return <LoadingState />;
  if (board.error) return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {board.data.map((m) => {
        const blocked = why?.(m) ?? null;
        return (
          <button
            key={m.id}
            disabled={!!blocked}
            onClick={() => onPick(m.id)}
            className={cn("min-w-0 rounded-md edge bg-surface p-3 text-left", blocked ? "cursor-not-allowed opacity-60" : "hover:border-primary hover:bg-primary-soft")}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{m.code}</span>
              <StatusBadge kind="machine" value={m.status} />
            </div>
            <p className="truncate text-sm text-muted">
              {m.name} · {m.category.name}
            </p>
            {m.session && (
              <p className="mt-1 truncate text-xs">
                {m.session.woNo} · {m.session.process} · {formatQty(m.session.machineGood)} {m.session.uom} good
              </p>
            )}
            {m.openBreakdown && <p className="mt-1 text-xs text-danger">{m.openBreakdown.breakdownNo} · {m.openBreakdown.status.toLowerCase().replace(/_/g, " ")}</p>}
            {blocked && <p className="mt-1 text-xs text-muted">{blocked}</p>}
          </button>
        );
      })}
    </div>
  );
}

/** Pick a Job Order (filtered by status), searchable. */
export function JobOrderPicker({ status, onPick, empty = "No Job Orders match." }: { status: string; onPick: (w: WoRow) => void; empty?: string }) {
  const [q, setQ] = useState("");
  const list = useQuery({ queryKey: ["planning", "wos", "flow-pick", status, q], queryFn: () => api.list<WoRow>(`/planning/work-orders${qs({ status, q, pageSize: 30 })}`) });
  return (
    <Card title="Job Order">
      <SearchInput value={q} onChange={setQ} placeholder="Job Order, order, Parent Code, label" />
      <div className="mt-3">
        {list.isPending ? (
          <LoadingState />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.data.data.length ? (
          <p className="py-6 text-center text-sm text-muted">{empty}</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.data.data.map((w) => (
              <li key={w.id}>
                <button onClick={() => onPick(w)} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-primary-soft">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {w.woNo} <span className="text-xs font-normal text-muted">· {w.pjoNo}</span>
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {w.fatherCode} · {w.labelDescription} · {formatQty(w.quantity)} {w.uom}
                    </span>
                  </span>
                  <StatusBadge kind="wo" value={w.status} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/** Small "picked record" bar with a way to change it. */
export function Picked({ label, value, onChange }: { label: string; value: ReactNode; onChange: () => void }) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md edge bg-primary-soft px-3 py-2 text-sm">
      <span className="text-muted">{label}:</span>
      <span className="min-w-0 flex-1 font-medium">{value}</span>
      <Button size="sm" variant="ghost" onClick={onChange}>
        Change
      </Button>
    </div>
  );
}

