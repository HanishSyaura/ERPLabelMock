import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowLeftRight, Bell, ClipboardCheck, ClipboardList, Disc3, Factory, PackageCheck, PackageOpen, Wrench, X, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { Badge } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { MOVEMENT_PATH, MOVEMENT_PERMISSION } from "@/modules/planning/ops-api";
import { signal } from "./feedback";
import { MATERIAL_TASKS } from "./handheld-material";
import { ScanBox } from "./scan-box";
import { Alert, ErrorPanel, IconTile, Loading, RowButton } from "./ui";

/**
 * Handheld start screen: one scan field for every barcode (machine, Job Order,
 * MRS, roll, inspection) and at most five buttons. Every list (running work, what waits,
 * the tasks of an area) is one step in, on `/hh/module/:id` (user request 2026-12-24). The server says what a code is (`/shopfloor/handheld`).
 */
interface Home {
  work: { machineId: string; machine: string; woNo: string; process: string; good: string; uom: string; stopped: string | null }[];
  waiting: { changes: number; handovers: number; iqc: number; oqc: number };
}
interface Device {
  name: string | null;
  assignedMachine: { id: string; code: string; name: string } | null;
}
type Found = { kind: "machine" | "mrs" | "epc" | "roll" | "iqc" | "oqc"; id: string; code: string } | { kind: "job"; id: string; code: string; machineId: string | null };

interface Task {
  key: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  to: string;
}
type Groups = { production: Task[]; material: Task[]; quality: Task[] };
const TITLES: Record<keyof Groups, string> = { production: "Production", material: "Material", quality: "Quality" };
const ICONS: Record<keyof Groups, LucideIcon> = { production: Wrench, material: PackageOpen, quality: ClipboardCheck };
const HOME = "/hh?home=1";

function useTasks(code?: string): Groups {
  const { can } = useAuth();
  const q = code ? `?code=${encodeURIComponent(code)}` : "";
  return {
    production: [
      ...(can("shopfloor.machine.change") ? [{ key: "changes", label: "Machine changes", hint: can("shopfloor.machine.change.approve") ? "Approve requests or move a job" : "Ask to move a job, see the answer", icon: ArrowLeftRight, to: "/hh/changes" }] : []),
      ...(can("shopfloor.roll.view") ? [{ key: "rolls", label: "Rolls", hint: can("shopfloor.roll.manage") ? "Move, hold, release, use" : "Where a roll is and its status", icon: Disc3, to: "/hh/rolls" }] : []),
      ...(can("shopfloor.handover.view") ? [{ key: "handover", label: "Shift handover", hint: can("shopfloor.handover.record") ? "Read, receive or write one" : "What the last shift handed over", icon: ClipboardList, to: "/hh/handover" }] : []),
    ],
    material: MATERIAL_TASKS.filter((t) => can(MOVEMENT_PERMISSION[t.type])).map((t) => ({ key: t.type, label: t.label, hint: t.hint, icon: t.icon, to: `/hh/material/${MOVEMENT_PATH[t.type]}${q}` })),
    quality: [
      ...(can("qc.iqc.inspect") || can("qc.iqc.disposition") ? [{ key: "iqc", label: "Receive a lot (IQC)", hint: "Check in, inspect, release", icon: PackageCheck, to: "/hh/qc/iqc" }] : []),
      ...(can("qc.oqc.inspect") || can("qc.oqc.disposition") ? [{ key: "oqc", label: "Finished labels (OQC)", hint: "Offer a Job Order, inspect, decide", icon: ClipboardCheck, to: "/hh/qc/oqc" }] : []),
    ],
  };
}

/** Where Back leads from a task: the list it is on, or the start screen when it is the only one. */
export function useListPath(group: keyof Groups) {
  return useTasks()[group].length > 1 ? `/hh/module/${group}` : HOME;
}

const useHome = () => useQuery({ queryKey: ["hh", "home"], queryFn: () => api.get<Home>("/shopfloor/handheld/home"), refetchInterval: 30_000 });
const useDevice = () => useQuery({ queryKey: ["hh", "device"], queryFn: () => api.get<Device>("/shopfloor/device") });

function waitingRows(home?: Home) {
  const w = home?.waiting;
  return [
    { n: w?.changes ?? 0, label: "Machine changes to decide", icon: ArrowLeftRight, to: "/hh/changes" },
    { n: w?.handovers ?? 0, label: "Shift handovers to receive", icon: ClipboardList, to: "/hh/handover" },
    { n: w?.iqc ?? 0, label: "Received lots to inspect or decide", icon: PackageCheck, to: "/hh/qc/iqc" },
    { n: w?.oqc ?? 0, label: "Finished lots to inspect or decide", icon: ClipboardCheck, to: "/hh/qc/oqc" },
  ].filter((x) => x.n > 0);
}

export function HandheldHome() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [params] = useSearchParams();
  const device = useDevice();
  const home = useHome();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A Job Order was scanned that no single machine is known for: the next scan is its machine. */
  const [job, setJob] = useState<string | null>(null);
  const tasks = useTasks();
  const work = can("shopfloor.output.record");
  const pinned = work ? (device.data?.assignedMachine ?? null) : null;
  const only = work && !tasks.material.length && !tasks.quality.length;
  // A handheld pinned to a machine and used only for production opens on it.
  if (device.isPending) return <Loading />;
  if (pinned && only && params.get("home") !== "1") return <Navigate to={`/hh/m/${pinned.id}`} replace />;

  const scan = async (code: string) => {
    setBusy(true);
    setError(null);
    try {
      const f = await api.get<Found>(`/shopfloor/handheld/scan/${encodeURIComponent(code)}`);
      signal(true);
      if (f.kind === "machine") navigate(`/hh/m/${f.id}${job ? `/wo/${encodeURIComponent(job)}` : ""}`);
      else if (f.kind === "roll") navigate(`/hh/rolls?code=${encodeURIComponent(f.code)}`);
      else if (f.kind === "iqc" || f.kind === "oqc") navigate(`/hh/qc/${f.kind}?insp=${f.id}`);
      else if (f.kind === "mrs" || f.kind === "epc") toMaterial(f.code);
      else if (work && f.kind === "job") {
        // Running: its machine. Not started: the machine of this handheld, else the one it is planned on.
        const running = home.data?.work.find((w) => w.woNo === f.code);
        const machine = running?.machineId ?? pinned?.id ?? f.machineId;
        if (running) navigate(`/hh/m/${running.machineId}`);
        else if (machine) navigate(`/hh/m/${machine}/wo/${encodeURIComponent(f.code)}`);
        else setJob(f.code);
      } else if (tasks.material.length) toMaterial(f.code);
      else if (can("qc.oqc.inspect")) navigate(`/hh/qc/oqc?do=offer&code=${encodeURIComponent(f.code)}`);
      else setError(`This account has nothing to do with ${f.code}.`);
    } catch (e) {
      signal(false);
      setError(e instanceof ApiError ? e.message : "Scan failed.");
    } finally {
      setBusy(false);
    }
  };
  const toMaterial = (code: string) => navigate(tasks.material.length === 1 ? tasks.material[0]!.to + `?code=${encodeURIComponent(code)}` : `/hh/module/material?code=${encodeURIComponent(code)}`);

  const waiting = waitingRows(home.data);
  const running = home.data?.work ?? [];
  // One entry opens at once; more of them open their list.
  const mine = running.length + (pinned && !running.some((r) => r.machineId === pinned.id) ? 1 : 0);
  const buttons: HomeButton[] = [
    ...(mine > 0 ? [{ key: "work", icon: Factory, label: "My work", sub: mine > 1 ? `${mine} machines` : (running[0]?.woNo ?? pinned?.code), to: mine > 1 ? "/hh/module/work" : `/hh/m/${running[0]?.machineId ?? pinned?.id}` }] : []),
    ...(waiting.length > 0 ? [{ key: "waiting", icon: Bell, label: "Waiting for you", count: waiting.reduce((n, x) => n + x.n, 0), to: waiting.length > 1 ? "/hh/module/waiting" : waiting[0]!.to }] : []),
    ...(Object.keys(TITLES) as (keyof Groups)[])
      .filter((g) => tasks[g].length > 0)
      .map((g) => (tasks[g].length > 1 ? { key: g, icon: ICONS[g], label: TITLES[g], to: `/hh/module/${g}` } : { key: g, icon: tasks[g][0]!.icon, label: tasks[g][0]!.label, to: tasks[g][0]!.to })),
  ];
  const nothing = !work && !tasks.production.length && !tasks.material.length && !tasks.quality.length;
  const what = [...(work ? ["machine", "Job Order"] : tasks.material.length || can("qc.oqc.inspect") ? ["Job Order"] : []), ...(tasks.material.length ? ["MRS", "EPC"] : []), ...(can("shopfloor.roll.view") ? ["roll"] : []), ...(tasks.quality.length ? ["inspection"] : [])];

  return (
    <div className="space-y-5">
      {nothing ? (
        <Alert tone="info">This account has no handheld tasks yet. Ask a supervisor to check its role.</Alert>
      ) : (
        what.length > 0 && (
          <div className="space-y-2">
            {job && (
              <Alert tone="info">
                <div className="flex items-start justify-between gap-2">
                  <p>
                    <span className="font-semibold">{job}</span>: now scan the machine it runs on.
                  </p>
                  <button type="button" className="btn btn-ghost btn-circle -m-2" aria-label="Forget this Job Order" onClick={() => setJob(null)}>
                    <X className="size-5" />
                  </button>
                </div>
              </Alert>
            )}
            <ScanBox label={job ? "Scan the machine" : `Scan a ${what.length > 1 ? `${what.slice(0, -1).join(", ")} or ${what[what.length - 1]}` : what[0]}`} placeholder="Scan or type a code" onScan={(c) => void scan(c)} busy={busy} />
            {error && <Alert tone="danger">{error}</Alert>}
          </div>
        )
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {buttons.map((b) => (
          <HomeTile key={b.key} icon={b.icon} label={b.label} sub={b.sub} count={b.count} onClick={() => navigate(b.to)} />
        ))}
      </div>
      {home.error && !home.data && <Alert tone="warning">Running work and waiting tasks could not be loaded.</Alert>}
      {device.data?.name && <p className="text-xs text-muted">Device: {device.data.name}</p>}
    </div>
  );
}

interface HomeButton {
  key: string;
  icon: LucideIcon;
  label: string;
  sub?: string;
  count?: number;
  to: string;
}

function HomeTile({ icon, label, sub, count, onClick }: Omit<HomeButton, "key" | "to"> & { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-32 min-w-0 flex-col justify-between gap-3 rounded-box border border-edge bg-base-100 p-4 text-left shadow-xs transition-colors active:bg-base-200">
      <span className="flex w-full items-start justify-between gap-2">
        <IconTile icon={icon} />
        {count !== undefined && <span className="font-display text-2xl font-semibold tabular-nums">{count}</span>}
      </span>
      <span className="w-full min-w-0">
        <span className="block text-lg leading-snug font-semibold break-words">{label}</span>
        {sub && <span className="block truncate text-sm text-muted">{sub}</span>}
      </span>
    </button>
  );
}

function TaskList({ tasks }: { tasks: Task[] }) {
  const navigate = useNavigate();
  return (
    <div className="space-y-2">
      {tasks.map((t) => (
        <RowButton key={t.key} icon={t.icon} title={t.label} sub={t.hint} onClick={() => navigate(t.to)} />
      ))}
    </div>
  );
}

/** Title of a handheld screen with the way back. */
export function ScreenTitle({ icon, title, sub, aside, onBack }: { icon: LucideIcon; title: string; sub?: string; aside?: ReactNode; onBack: () => void }) {
  return (
    <div className="flex items-center gap-3">
      <button type="button" onClick={onBack} className="btn btn-ghost btn-circle -ml-2 size-11" aria-label="Back">
        <ArrowLeft className="size-6" />
      </button>
      <IconTile icon={icon} className="size-10!" />
      <div className="min-w-0 flex-1">
        <h1 className="font-display text-xl leading-tight font-semibold tracking-tight break-words">{title}</h1>
        {sub && <p className="truncate text-sm text-muted">{sub}</p>}
      </div>
      {aside}
    </div>
  );
}

/** One list, a step in from the start screen; after scanning an MRS or Job Order, what to do with it. */
export function HandheldModule() {
  const { moduleId = "" } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const code = params.get("code") ?? undefined;
  const groups = useTasks(code);
  const back = () => navigate(HOME);
  if (moduleId === "work") return <MyWork onBack={back} />;
  if (moduleId === "waiting") return <Waiting onBack={back} />;
  const group = moduleId as keyof Groups;
  if (!(moduleId in TITLES) || !groups[group].length) return <Navigate to={HOME} replace />;
  return (
    <div className="space-y-4">
      <ScreenTitle icon={ICONS[group]} title={code ?? TITLES[group]} sub={code ? "What do you want to do?" : undefined} onBack={back} />
      <TaskList tasks={groups[group]} />
    </div>
  );
}

function MyWork({ onBack }: { onBack: () => void }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const home = useHome();
  const device = useDevice();
  const pinned = can("shopfloor.output.record") ? device.data?.assignedMachine : null;
  const running = home.data?.work ?? [];
  if (home.isPending || device.isPending) return <Loading />;
  return (
    <div className="space-y-4">
      <ScreenTitle icon={Factory} title="My work" onBack={onBack} />
      {home.error && !home.data && <ErrorPanel message="Running work could not be loaded." onRetry={() => void home.refetch()} />}
      <div className="space-y-2">
        {running.map((r) => (
          <RowButton
            key={r.machineId}
            icon={Factory}
            title={r.woNo}
            sub={`${r.process} on ${r.machine}, ${formatQty(r.good)} ${r.uom} good`}
            aside={r.stopped && <Badge tone="warning">Stopped</Badge>}
            onClick={() => navigate(`/hh/m/${r.machineId}`)}
          />
        ))}
        {pinned && !running.some((r) => r.machineId === pinned.id) && <RowButton icon={Factory} title={pinned.code} sub={`${pinned.name}, the machine of this handheld`} onClick={() => navigate(`/hh/m/${pinned.id}`)} />}
        {home.data && !running.length && !pinned && <Alert tone="info">You have no running work.</Alert>}
      </div>
    </div>
  );
}

function Waiting({ onBack }: { onBack: () => void }) {
  const navigate = useNavigate();
  const home = useHome();
  const rows = waitingRows(home.data);
  if (home.isPending) return <Loading />;
  return (
    <div className="space-y-4">
      <ScreenTitle icon={Bell} title="Waiting for you" onBack={onBack} />
      {home.error && !home.data && <ErrorPanel message="Waiting tasks could not be loaded." onRetry={() => void home.refetch()} />}
      <div className="space-y-2">
        {rows.map((x) => (
          <RowButton key={x.to} icon={x.icon} title={x.label} aside={<span className="font-display text-xl font-semibold tabular-nums">{x.n}</span>} onClick={() => navigate(x.to)} />
        ))}
        {home.data && !rows.length && <Alert tone="info">Nothing is waiting for you.</Alert>}
      </div>
    </div>
  );
}
