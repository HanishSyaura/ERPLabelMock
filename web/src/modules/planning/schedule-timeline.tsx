import { Siren } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { StatusBadge } from "@/components/status";
import { Badge, Card } from "@/components/ui";
import { cn, formatDate, formatQty } from "@/lib/utils";
import { hours, type BoardSession, type ScheduleBoard, type ScheduleOp, type Span } from "./schedule-api";

/** "MATERIAL_JAM" -> "material jam" */
const REASON: Record<string, string> = { SENSOR_CONTROL: "sensor or control" };
export const downReason = (r: string) => REASON[r] ?? r.replace(/_/g, " ").toLowerCase();

/**
 * Machine Schedule timeline. Left of "now" is what the machines really did
 * (sessions); right of it is the applied plan at the times expected now. Bars
 * come from the server as working parts, so breaks, downtime and time outside
 * the shifts stay blank. One row per machine, one column per hour; a day is
 * always 24 hours from the first shift (user request 2026-12-24).
 *
 * Cut queue by drag and drop (user request 2026-12-24): a planned bar can be
 * dropped in one place only, the front of its machine's queue, right after the
 * job running now. Dropping changes nothing by itself: `onCut` asks for the
 * reason and shows the impact first.
 */

/** The planned step that was dropped at the front of its machine's queue. */
export interface CutDrop {
  workOrderId: string;
  woNo: string;
  woProcessId: string;
  process: string;
  machineId: string;
  machineCode: string;
}

/** Pixels the pointer moves before a click becomes a drag. */
const DRAG_PX = 6;

type Kind = "MADE" | ScheduleOp["queue"];
export const LOOK: Record<Kind, { bar: string; label: string }> = {
  MADE: { bar: "bg-success-soft", label: "Already made" },
  NORMAL: { bar: "bg-primary-soft", label: "Planned" },
  CUT_QUEUE: { bar: "bg-danger-soft cut-queue-stripes", label: "Cut queue (goes first)" },
  RESUME: { bar: "bg-info-soft", label: "Balance of a stopped job" },
  PUSHED: { bar: "bg-warning-soft", label: "Moved later by the cut queue" },
};

interface Part {
  start: number;
  end: number;
  made: boolean;
}

interface Bar {
  key: string;
  workOrderId: string;
  woNo: string;
  fatherCode: string;
  customerRef: string | null;
  process: string;
  stepSeq: number;
  machineId: string;
  start: number;
  end: number;
  /** Only time in production is drawn. */
  parts: Part[];
  kind: Kind;
  session?: BoardSession;
  op?: ScheduleOp;
  late: boolean;
  /** Should have started over 15 minutes ago, but no Check In yet. */
  overdue: boolean;
}

export const ms = (iso: string) => new Date(iso).getTime();
const HOUR = 3_600_000;
/** Narrowest hour column with room for its "08:00", and the machine column (w-40). */
const HOUR_PX = 37;
const HEAD_PX = 160;
const clock = (t: number) => new Date(t).toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit", hour12: false });
/** "14:30", with the day when it isn't today. */
export const when = (t: number) =>
  new Date(t).toDateString() === new Date().toDateString() ? clock(t) : `${new Date(t).toLocaleDateString("en-MY", { weekday: "short", day: "2-digit", month: "short" })} ${clock(t)}`;
/** JO-2026-00035 -> "JO 35": the part that tells bars apart. */
const shortNo = (no: string) => no.replace(/^(\w+)-\d{4}-0*(\d+)$/, "$1 $2");

const partsOf = (spans: Span[] | undefined, made: boolean): Part[] => (spans ?? []).map((s) => ({ start: ms(s.start), end: ms(s.end), made }));
/** Not started, although the plan says so for over 15 minutes. */
const isOverdue = (o: ScheduleOp, now: number) => !o.stopped && (!!o.expected || o.waiting) && o.stepStatus !== "RUNNING" && ms(o.plannedStart) < now - HOUR / 4;

const stoppedLater = (o: ScheduleOp) => !!o.stopped && ms(o.stopped.at) > ms(o.plannedStart);
/** Expected 15 minutes or more away from its planned time. */
export const moved = (o: ScheduleOp) => !!o.expected && o.stepStatus !== "RUNNING" && Math.max(Math.abs(ms(o.expected.start) - ms(o.plannedStart)), Math.abs(ms(o.expected.end) - ms(o.plannedEnd))) >= HOUR / 4;
/** Quantity a planned bar still stands for. */
const toMake = (o: ScheduleOp) => `${formatQty(stoppedLater(o) ? o.stopped!.leftQty : o.qty)} ${o.uom}`;

/** One list of bars: what was really made, and when the rest is expected. */
function buildBars(board: ScheduleBoard, now: number): Bar[] {
  const ops = board.run?.operations ?? [];
  const isLate = (o: ScheduleOp, end: number) => !!o.requiredDate && end > ms(`${o.requiredDate}T23:59:59`);
  const sessions = board.sessions.map((s): Bar => {
    const op = s.checkOutAt ? undefined : ops.find((o) => o.woProcessId === s.woProcessId && (o.expected?.machineId ?? o.machineId) === s.machineId);
    const rest = s.expected?.machineId === s.machineId ? s.expected : null;
    const end = s.checkOutAt ? ms(s.checkOutAt) : rest ? ms(rest.end) : now;
    return {
      ...s,
      key: s.id,
      start: ms(s.checkInAt),
      end,
      parts: [...partsOf(s.worked, true), ...partsOf(rest?.parts, false)],
      kind: s.checkOutAt ? "MADE" : (op?.queue ?? "NORMAL"),
      session: s,
      op,
      late: !!op && isLate(op, end),
      overdue: false,
    };
  });
  const planned = ops
    // The rest of a running session is part of its own bar.
    .filter((o) => o.expected && !board.sessions.some((s) => !s.checkOutAt && s.woProcessId === o.woProcessId && s.machineId === o.expected!.machineId))
    .map((o): Bar => {
      const x = o.expected!;
      return {
        ...o,
        machineId: x.machineId,
        key: o.id,
        start: ms(x.start),
        end: ms(x.end),
        parts: partsOf(x.parts, false),
        kind: o.stopped && o.queue === "NORMAL" ? "RESUME" : o.queue,
        op: o,
        late: isLate(o, ms(x.end)),
        overdue: isOverdue(o, now),
      };
    });
  return [...sessions, ...planned].sort((a, b) => a.start - b.start);
}

/** Bars that overlap in time go on separate lines; work can fill the gap of another bar. */
function lanes(bars: Bar[]) {
  const used: Part[][] = [];
  return bars.map((bar) => {
    let lane = used.findIndex((parts) => !parts.some((p) => bar.parts.some((x) => x.start < p.end && x.end > p.start)));
    if (lane < 0) lane = used.length;
    used[lane] = [...(used[lane] ?? []), ...bar.parts];
    return { bar, lane };
  });
}

export function Timeline({ board, onOpen, onMachine, onCut }: { board: ScheduleBoard; onOpen: (workOrderId: string) => void; onMachine: (machineId: string) => void; /** Missing = the user may not cut the queue. */ onCut?: (drop: CutDrop) => void }) {
  const [hover, setHover] = useState<{ bar: Bar; x: number; top: number; bottom: number } | null>(null);
  const now = Date.now();
  const bars = buildBars(board, now);
  const start = ms(board.range.start);
  const end = ms(board.range.end);
  const span = end - start;
  const pos = (t: number) => ((t - start) / span) * 100;
  const visible = bars.filter((b) => b.parts.some((p) => p.end > start && p.start < end));
  const codeOf = (id: string) => board.machines.find((m) => m.id === id)?.code ?? "an inactive machine";
  const ops = board.run?.operations ?? [];
  // No bar for these: nobody knows when they can run.
  const waiting = now < end ? ops.filter((o) => o.waiting) : [];
  const drag = useQueueDrag((b) => onCut?.({ workOrderId: b.workOrderId, woNo: b.woNo, woProcessId: b.op!.woProcessId, process: b.process, machineId: b.machineId, machineCode: codeOf(b.machineId) }));
  const runningOn = (machineId: string) => bars.find((b) => b.machineId === machineId && b.session && !b.session.checkOutAt);
  const queued = (b: Bar) => !b.session && !!b.op && b.op.stepStatus !== "RUNNING";
  /** Not running and not first already. Another day shows only its own bars, so there the queue before it is not known. */
  const canCut = (b: Bar) => !!onCut && queued(b) && (start > now || bars.some((x) => x.machineId === b.machineId && x.workOrderId !== b.workOrderId && queued(x) && x.start < b.start));
  const waitingText = (o: ScheduleOp) => `${shortNo(o.woNo)}${o.stopped ? ` (${formatQty(o.stopped.leftQty)} ${o.uom} left)` : ""}`;

  const columns = Math.round(span / HOUR);
  const ticks = Array.from({ length: columns }, (_, i) => start + i * HOUR);
  // One line per hour, drawn as a background: a week on every row would be thousands of elements.
  const hourLines = { backgroundImage: "linear-gradient(to right, var(--color-line) 1px, transparent 1px)", backgroundSize: `${100 / columns}% 100%` };

  const oneDay = board.range.days === 1;
  const shifts = board.shifts.filter((s) => ms(s.end) > start && ms(s.start) < end);

  // Outside the shifts and during breaks the machines stand still.
  const idle: { from: number; to: number }[] = [];
  let cursor = start;
  for (const w of board.windows) {
    if (ms(w.start) > cursor) idle.push({ from: cursor, to: Math.min(end, ms(w.start)) });
    cursor = Math.max(cursor, ms(w.end));
  }
  if (cursor < end) idle.push({ from: cursor, to: end });

  // Printing first, then die cutting, then slitting: a Job Order moves down the page.
  const groups: { title: string; machines: ScheduleBoard["machines"] }[] = [];
  const first = (m: ScheduleBoard["machines"][number]) => m.processes[0]?.sequence ?? Number.MAX_SAFE_INTEGER;
  for (const m of [...board.machines].sort((a, b) => first(a) - first(b) || a.code.localeCompare(b.code))) {
    const title = m.processes[0]?.name ?? "No process";
    if (groups.at(-1)?.title !== title) groups.push({ title, machines: [] });
    groups.at(-1)!.machines.push(m);
  }

  const renderBar = (b: Bar, lane: number, top: number) => {
    const parts = b.parts.filter((p) => p.end > start && p.start < end);
    // The widest part has the keyboard focus; the text is on every part with room for it.
    const main = parts.reduce((a, p) => (p.end - p.start > a.end - a.start ? p : a));
    const running = !!b.session && !b.session.checkOutAt;
    const machine = codeOf(b.machineId);
    const movable = canCut(b);
    const show = (x: number, el: Element) => {
      const box = el.getBoundingClientRect();
      setHover({ bar: b, x, top: box.top, bottom: box.bottom });
    };
    const detail = b.session?.stoppedFor
      ? `${formatQty(b.session.goodQty)} ${b.session.uom} made`
      : b.kind === "RESUME" && b.op && !running
        ? `${toMake(b.op)} left`
        : b.process;
    return parts.map((p) => {
      const left = Math.max(0, pos(p.start));
      return (
        <button
          key={b.key + p.start}
          type="button"
          onClick={() => {
            if (drag.justDragged()) return;
            setHover(null);
            onOpen(b.workOrderId);
          }}
          onPointerDown={movable ? (e) => drag.start(e, b) : undefined}
          onMouseEnter={(e) => show(e.clientX, e.currentTarget)}
          onMouseLeave={() => setHover(null)}
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && show(e.currentTarget.getBoundingClientRect().left, e.currentTarget)}
          onBlur={() => setHover(null)}
          {...(p === main ? { "aria-label": `${b.woNo}, ${b.process} on ${machine}, ${when(b.start)} to ${when(b.end)}. Show progress` } : { tabIndex: -1, "aria-hidden": true })}
          className={cn(
            "absolute h-10 overflow-hidden rounded-sm border-[1.5px] border-edge px-1.5 text-left text-xs leading-tight transition-opacity focus-visible:outline-2 focus-visible:outline-focus",
            LOOK[p.made ? "MADE" : b.kind].bar,
            b.overdue && "border-dashed",
            movable && "cursor-grab select-none",
            (drag.active ?? hover) && (drag.active ?? hover)!.bar.workOrderId !== b.workOrderId && "opacity-30",
          )}
          style={{ left: `${left}%`, width: `${Math.max(0.4, Math.min(100, pos(p.end)) - left)}%`, top: top + lane * 44 }}
        >
          {(p === main || p.end - p.start > 1.5 * HOUR) && (
            <>
              <span className="flex items-center gap-1 font-semibold whitespace-nowrap">
                {b.kind === "CUT_QUEUE" && <Siren className="size-3 shrink-0 text-danger" aria-hidden />}
                {shortNo(b.woNo)}
                {b.late && <span className="text-danger">late</span>}
              </span>
              <span className="block whitespace-nowrap">{detail}</span>
            </>
          )}
        </button>
      );
    });
  };

  return (
    <Card title="Timeline">
      {bars.some(canCut) && <p className="mb-3 text-sm text-muted">To put a planned job first, drag its bar to the marked place on the same machine. You give the reason and see the impact before anything changes.</p>}
      {oneDay && !board.shifts.length && (
        <p className="mb-3 text-sm">
          <b>No shift on this day.</b> Nothing is planned here. Shifts, holidays and overtime days are set in the{" "}
          <Link to="/master-data/shift-calendar" className="text-primary hover:underline">
            Shift Calendar
          </Link>
          .
        </p>
      )}
      <div className="overflow-x-auto" onScroll={() => setHover(null)}>
        <div style={{ minWidth: columns * HOUR_PX + HEAD_PX }}>
          {!oneDay && (
            <div className="relative ml-32 h-6 text-xs font-semibold sm:ml-40">
              {ticks.filter((_, i) => i % 24 === 0).map((t) => (
                <span key={t} className="absolute top-0 pl-1 whitespace-nowrap" style={{ left: `${pos(t)}%` }}>
                  {new Date(t).toLocaleDateString("en-MY", { weekday: "short", day: "2-digit", month: "short" })}
                </span>
              ))}
            </div>
          )}
          {shifts.length > 0 && (
            <div className="relative mb-1 ml-32 h-7 text-xs sm:ml-40">
              {shifts.map((s) => (
                <div
                  key={s.day + s.code}
                  title={[`Shift ${s.code}: ${clock(ms(s.start))} to ${clock(ms(s.end))}, ${hours(s.netMinutes)} working`, ...s.breaks.map((b) => `${b.name} ${clock(ms(b.start))} to ${clock(ms(b.end))}`)].join("\n")}
                  className="absolute inset-y-0 overflow-hidden rounded-sm border-[1.5px] border-edge bg-surface px-2 leading-6 whitespace-nowrap"
                  style={{ left: `${Math.max(0, pos(ms(s.start)))}%`, width: `${Math.min(100, pos(ms(s.end))) - Math.max(0, pos(ms(s.start)))}%` }}
                >
                  {s.breaks.map((b) => {
                    const part = ms(s.end) - ms(s.start);
                    return (
                      <span key={b.start} className="absolute inset-y-0 overflow-hidden bg-neutral-soft text-center text-muted" style={{ left: `${((ms(b.start) - ms(s.start)) / part) * 100}%`, width: `${((ms(b.end) - ms(b.start)) / part) * 100}%` }}>
                        {/* A short break has no room for its name; the tooltip has it. */}
                        {ms(b.end) - ms(b.start) >= HOUR && b.name}
                      </span>
                    );
                  })}
                  <span className="relative font-semibold">Shift {s.code}</span> <span className="relative">{clock(ms(s.start))} to {clock(ms(s.end))}</span>
                </div>
              ))}
            </div>
          )}
          <div className="relative ml-32 h-6 sm:ml-40 text-xs text-muted tabular-nums">
            {ticks.map((t) => (
              <span key={t} className={cn("absolute top-0 pl-1 whitespace-nowrap", new Date(t).getHours() === 0 && "font-semibold text-text")} style={{ left: `${pos(t)}%` }}>
                {clock(t)}
              </span>
            ))}
          </div>
          {groups.map((g, gi) => (
            <div key={`${g.title}-${gi}`}>
              <h3 className="rounded-sm bg-neutral-soft px-2 py-1 text-xs font-semibold"><span className="sticky left-2">{g.title}</span></h3>
              {g.machines.map((m) => {
                const placed = lanes(visible.filter((b) => b.machineId === m.id));
                const down = board.downtime.filter((d) => d.machineId === m.id && ms(d.from) < end && (!d.to || ms(d.to) > start));
                // The reason gets its own line above the bars.
                const top = down.length ? 22 : 6;
                return (
                  <div key={m.id} className="flex border-b border-line">
                    <button
                      type="button"
                      onClick={() => (setHover(null), onMachine(m.id))}
                      aria-label={`${m.code}, ${m.name}. Show all its jobs`}
                      className="group sticky left-0 z-10 w-32 shrink-0 cursor-pointer bg-surface py-2 pr-2 text-left hover:bg-neutral-soft focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus sm:w-40"
                    >
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
                        <span className="text-primary group-hover:underline">{m.code}</span>
                        {m.status !== "AVAILABLE" && <StatusBadge kind="machine" value={m.status} />}
                      </span>
                      <span className="block truncate text-xs text-muted" title={m.name}>
                        {m.name}
                      </span>
                      {!m.rateCount && <Badge tone="warning">No speeds</Badge>}
                    </button>
                    <div className="relative min-w-0 flex-1 overflow-hidden" style={{ minHeight: Math.max(1, ...placed.map((p) => p.lane + 1)) * 44 + top + 2 }}>
                      {idle.map((i) => (
                        <span key={i.from} className="absolute inset-y-0 bg-neutral-soft/60" style={{ left: `${pos(i.from)}%`, width: `${((i.to - i.from) / span) * 100}%` }} aria-hidden />
                      ))}
                      <span className="absolute inset-0" style={hourLines} aria-hidden />
                      {down.map((d) => {
                        const left = Math.max(0, pos(ms(d.from)));
                        const text = `Down ${when(ms(d.from))}${d.to ? ` to ${when(ms(d.to))}${d.estimated ? " (expected)" : ""}` : ", end not known"}: ${downReason(d.reason)}`;
                        return (
                          <span key={d.from} title={text} className="absolute inset-y-0 overflow-hidden border-x-2 border-danger bg-danger-soft px-1 text-xs leading-5 whitespace-nowrap" style={{ left: `${left}%`, width: `${(d.to ? Math.min(100, pos(ms(d.to))) : 100) - left}%` }}>
                            {text}
                            {d.open && !d.to && waiting.some((o) => o.machineId === m.id) && <span className="block font-semibold">Waiting: {[...new Set(waiting.filter((o) => o.machineId === m.id).map(waitingText))].join(", ")}</span>}
                          </span>
                        );
                      })}
                      {placed.map((p) => renderBar(p.bar, p.lane, top))}
                      {drag.active?.bar.machineId === m.id && <DropZone zone={drag.zone} over={drag.active.over} front={pos(Math.max(now, runningOn(m.id)?.end ?? now))} bar={pos(drag.active.bar.start)} after={runningOn(m.id) && shortNo(runningOn(m.id)!.woNo)} />}
                      {now > start && now < end && <span className="pointer-events-none absolute inset-y-0 border-l-2 border-danger" style={{ left: `${pos(now)}%` }} aria-hidden />}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          {!groups.length && <p className="py-8 text-center text-sm text-muted">No active machines.</p>}
        </div>
      </div>
      <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        {(Object.keys(LOOK) as Kind[])
          .filter((k) => k !== "PUSHED" || visible.some((b) => b.kind === "PUSHED"))
          .map((k) => (
            <li key={k} className="inline-flex items-center gap-1.5">
              <span className={cn("inline-block h-3.5 w-6 rounded-sm border-[1.5px] border-edge", LOOK[k].bar)} aria-hidden />
              {LOOK[k].label}
            </li>
          ))}
        <li className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3.5 border-l-2 border-danger" aria-hidden />
          Now
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3.5 w-6 border border-line bg-neutral-soft/60" aria-hidden />
          Break or no shift
        </li>
        {board.downtime.length > 0 && (
          <li className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3.5 w-6 border-x-2 border-danger bg-danger-soft" aria-hidden />
            Machine down
          </li>
        )}
      </ul>
      {hover && !drag.active && <HoverCard {...hover} machine={codeOf(hover.bar.machineId)} canCut={canCut(hover.bar)} />}
      {drag.active && (
        <div className="pointer-events-none fixed z-50 rounded-md edge lift bg-surface px-3 py-2 text-sm" style={{ left: Math.min(drag.active.x + 14, window.innerWidth - 270), top: drag.active.y + 14 }}>
          <p className="font-semibold">
            {drag.active.bar.woNo}, {drag.active.bar.process}
          </p>
          <p className="text-xs text-muted">{drag.active.over ? "Let go to put it first" : `Drag to the marked place on ${codeOf(drag.active.bar.machineId)}`}</p>
        </div>
      )}
    </Card>
  );
}

interface Drag {
  bar: Bar;
  x: number;
  y: number;
  /** Over the only place it can be dropped. */
  over: boolean;
}

/**
 * Dragging a bar with a mouse or pen (touch scrolls the timeline; Urgent
 * insert does the same there and with the keyboard). It listens on the window,
 * so a refresh of the board in the middle of a drag doesn't lose the pointer.
 */
function useQueueDrag(onDrop: (bar: Bar) => void) {
  const [active, setActive] = useState<Drag | null>(null);
  const zone = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const dragging = !!active;
  // On a long period the front of the queue can be scrolled out of view.
  useEffect(() => {
    if (dragging) zone.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [dragging]);

  const isOver = (x: number, y: number) => {
    const r = zone.current?.getBoundingClientRect();
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };
  const start = (e: ReactPointerEvent, bar: Bar) => {
    dragged.current = false;
    if (e.button !== 0 || e.pointerType === "touch") return;
    stop.current?.();
    const from = { x: e.clientX, y: e.clientY };
    const listeners = new AbortController();
    const end = () => {
      listeners.abort();
      stop.current = null;
      setActive(null);
    };
    stop.current = end;
    const on = { signal: listeners.signal };
    window.addEventListener(
      "pointermove",
      (m) => {
        if (!dragged.current && Math.hypot(m.clientX - from.x, m.clientY - from.y) < DRAG_PX) return;
        dragged.current = true;
        setActive({ bar, x: m.clientX, y: m.clientY, over: isOver(m.clientX, m.clientY) });
      },
      on,
    );
    window.addEventListener(
      "pointerup",
      (u) => {
        const dropped = dragged.current && isOver(u.clientX, u.clientY);
        end();
        if (dropped) onDrop(bar);
      },
      on,
    );
    window.addEventListener("pointercancel", () => ((dragged.current = false), end()), on);
    // Also after Escape: the click of this release comes first, then the bars are normal again.
    window.addEventListener("pointerup", () => setTimeout(() => (dragged.current = false)), { once: true });
    window.addEventListener("keydown", (k) => k.key === "Escape" && end(), on);
  };
  /** The click that follows a drag is not a click on the bar. */
  const justDragged = () => dragged.current;
  return { active, zone, start, justDragged };
}

/** The front of a machine's queue: the only place a bar can be dropped. */
function DropZone({ zone, over, front, bar, after }: { zone: RefObject<HTMLDivElement | null>; over: boolean; front: number; bar: number; after?: string }) {
  return (
    <div
      ref={zone}
      className={cn("pointer-events-none absolute inset-y-0 z-[5] w-44 scroll-ml-40 overflow-hidden rounded-sm border-2 border-dashed border-primary px-2 py-1 text-xs leading-tight", over ? "bg-primary text-primary-content" : "bg-surface text-text")}
      // At the front of the queue, but always in view and never on the dragged bar itself: a small slip must not count as a drop.
      style={{ left: `max(0px, min(${front}%, ${bar}% - 11rem, 100% - 11rem))` }}
    >
      <span className="block font-semibold">Put first</span>
      <span className="block truncate">{after ? `After ${after}, running now` : "Next on this machine"}</span>
    </div>
  );
}

/** Details next to the pointer (or the focused bar). */
function HoverCard({ bar: b, x, top, bottom, machine, canCut }: { bar: Bar; x: number; top: number; bottom: number; machine: string; canCut: boolean }) {
  const s = b.session;
  const running = !!s && !s.checkOutAt;
  const below = bottom + 260 < window.innerHeight;
  const rows: [string, ReactNode][] = [["Step", `${b.stepSeq}. ${b.process} on ${machine}`]];
  if (s) {
    rows.push(running ? ["Started", when(b.start)] : ["Worked", `${when(b.start)} to ${when(b.end)}`]);
    rows.push(["Made", `${formatQty(s.goodQty)} ${s.uom}${Number(s.rejectQty) ? `, ${formatQty(s.rejectQty)} rejected` : ""}`]);
    if (running && b.op) rows.push(["Planned end", when(ms(b.op.plannedEnd))]);
    if (running && s.expected) rows.push(["Expected end", when(b.end)]);
  } else if (b.op) {
    if (b.op.stopped) rows.push(["Stopped", `${when(ms(b.op.stopped.at))}${b.op.stopped.breakdown ? " by a breakdown" : ""}, ${formatQty(b.op.stopped.madeQty)} ${b.op.uom} made`]);
    rows.push(["Planned", `${when(ms(b.op.plannedStart))} to ${when(ms(b.op.plannedEnd))}`]);
    if (moved(b.op)) rows.push(["Now expected", `${when(b.start)} to ${when(b.end)}`]);
    rows.push([b.op.stopped ? "Left" : "To make", toMake(b.op)]);
    rows.push(["Time", `${hours(b.op.setupMinutes)} setup, ${hours(b.op.runMinutes)} running`]);
  }
  if (b.customerRef) rows.push(["Customer ref", b.customerRef]);
  if (b.op?.requiredDate)
    rows.push([
      "Required",
      <span className={cn(b.late && "font-semibold text-danger")}>
        {formatDate(b.op.requiredDate)}
        {b.late && " (will be late)"}
      </span>,
    ]);
  return (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-50 w-72 rounded-md edge lift bg-surface p-3 text-sm"
      style={{ left: Math.max(8, Math.min(x, window.innerWidth - 304)), ...(below ? { top: bottom + 8 } : { bottom: window.innerHeight - top + 8 }) }}
    >
      <p className="flex flex-wrap items-center justify-between gap-2 font-semibold">
        {b.woNo}
        <span className={cn("rounded-sm border-[1.5px] border-edge px-1.5 text-xs font-medium", LOOK[running ? "MADE" : b.kind].bar)}>
          {running ? "Running now" : s?.stoppedFor ? `Stopped for ${shortNo(s.stoppedFor)}` : b.overdue ? "Not started yet" : LOOK[b.kind].label}
        </span>
      </p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {b.kind === "CUT_QUEUE" && b.op?.cutQueue?.reason && <p className="mt-2 border-t border-line pt-2">Goes first: {b.op.cutQueue.reason}</p>}
      <p className="mt-2 text-xs text-muted">Click to see the progress of every step{canCut && ". Drag to put it first"}</p>
    </div>
  );
}
