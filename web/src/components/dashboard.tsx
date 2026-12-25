import { ArrowDown, ArrowUp, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { cn, formatQty } from "@/lib/utils";
import { Button, Card, Checkbox, Dialog } from "./ui";

/**
 * What every dashboard shares (Production Whiteboard, Dashboard of the other
 * modules, Home page): sections, the user's own arrangement and figure cards.
 */
export interface Section {
  id: string;
  title: string;
  /** What it shows, in the Arrange list. */
  about: string;
  /** Half: two side by side on a wide screen. */
  half?: boolean;
  /** Off until the user turns it on (keeps the first view short). */
  offByDefault?: boolean;
}

/** Kept per user in this browser; when storage is not available, until the page is reloaded. */
export function readKept(key: string, userId: string | undefined): unknown {
  try {
    return JSON.parse(localStorage.getItem(`${key}:${userId ?? "anon"}`) ?? "null");
  } catch {
    return null;
  }
}
export function keep(key: string, userId: string | undefined, value: unknown) {
  try {
    localStorage.setItem(`${key}:${userId ?? "anon"}`, JSON.stringify(value));
  } catch {
    /* see readKept */
  }
}

export interface Layout {
  order: string[];
  hidden: string[];
}
export const standardLayout = (sections: Section[]): Layout => ({ order: sections.map((x) => x.id), hidden: sections.filter((x) => x.offByDefault).map((x) => x.id) });

/** The user's order and hidden sections; a section added later joins at its default place. */
function readLayout(key: string, userId: string | undefined, sections: Section[]): Layout {
  const standard = standardLayout(sections);
  const raw = readKept(key, userId) as Partial<Layout> | null;
  if (!raw || !Array.isArray(raw.order)) return standard;
  const known = new Set(standard.order);
  const order = raw.order.filter((id) => known.has(id));
  for (const id of standard.order) if (!order.includes(id)) order.splice(standard.order.indexOf(id), 0, id);
  const hidden = (Array.isArray(raw.hidden) ? raw.hidden : []).filter((id) => known.has(id));
  for (const id of standard.hidden) if (!raw.order.includes(id)) hidden.push(id);
  return { order, hidden };
}

/** `sections` must be a constant of its module, not made on each render. */
export function useLayout(key: string, userId: string | undefined, sections: Section[]) {
  const [layout, setState] = useState<Layout>(() => readLayout(key, userId, sections));
  useEffect(() => setState(readLayout(key, userId, sections)), [key, userId, sections]);
  const setLayout = (next: Layout) => {
    setState(next);
    keep(key, userId, next);
  };
  return [layout, setLayout] as const;
}

export interface Shown {
  def: Section;
  node: ReactNode;
}

/**
 * Full-width sections across; a run of half-width ones packs into two columns
 * (each column fills down, so a short section never leaves a hole beside a tall one).
 */
export function Board({ sections, empty }: { sections: Shown[]; empty: string }) {
  if (!sections.length)
    return (
      <Card>
        <p className="py-6 text-center text-sm text-muted">{empty}</p>
      </Card>
    );
  const runs: Shown[][] = [];
  for (const x of sections) {
    const last = runs.at(-1);
    if (x.def.half && last?.[0]?.def.half) last.push(x);
    else runs.push([x]);
  }
  return (
    <div className="space-y-4">
      {runs.map((run) =>
        run.length > 1 ? (
          <div key={run[0]!.def.id} className="gap-4 lg:columns-2">
            {run.map(({ def, node }) => (
              <div key={def.id} className="mb-4 min-w-0 break-inside-avoid last:mb-0">
                {node}
              </div>
            ))}
          </div>
        ) : (
          <div key={run[0]!.def.id} className="min-w-0">
            {run[0]!.node}
          </div>
        ),
      )}
    </div>
  );
}

/** Up and down buttons of a row in a list the user orders. */
export function MoveButtons({ title, first, last, onMove }: { title: string; first: boolean; last: boolean; onMove: (by: -1 | 1) => void }) {
  return (
    <>
      <Button size="sm" variant="ghost" aria-label={`Move ${title} up`} disabled={first} onClick={() => onMove(-1)} icon={<ArrowUp className="size-4" />} />
      <Button size="sm" variant="ghost" aria-label={`Move ${title} down`} disabled={last} onClick={() => onMove(1)} icon={<ArrowDown className="size-4" />} />
    </>
  );
}

/** Swaps an id with the one above or below it among those the user can see; the others keep their place. */
export function moved(order: string[], id: string, by: -1 | 1, visible: string[]) {
  const other = visible[visible.indexOf(id) + by];
  if (!other) return order;
  const next = [...order];
  next[order.indexOf(id)] = other;
  next[order.indexOf(other)] = id;
  return next;
}

export function ArrangeDialog({ open, onClose, title, available, standard, layout, onChange }: { open: boolean; onClose: () => void; title: string; available: Section[]; standard: Layout; layout: Layout; onChange: (l: Layout) => void }) {
  const list = layout.order.flatMap((id) => available.filter((x) => x.id === id));
  const visible = list.map((x) => x.id);
  const toggle = (id: string, show: boolean) => onChange({ ...layout, hidden: show ? layout.hidden.filter((x) => x !== id) : [...layout.hidden, id] });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description="Order and show the sections you need. Only sections you may view are listed. Kept in this browser for your account."
      footer={
        <>
          <Button variant="ghost" onClick={() => onChange(standard)}>
            Back to the standard layout
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <ol className="space-y-1.5">
        {list.map((def, i) => {
          const shown = !layout.hidden.includes(def.id);
          return (
            <li key={def.id} className={cn("flex items-center gap-2 rounded-md edge px-3 py-2", shown ? "bg-surface" : "bg-neutral-soft")}>
              <div className="min-w-0 flex-1">
                <Checkbox label={def.title} description={`${def.about}${def.half ? " · half width" : ""}`} checked={shown} onChange={(e) => toggle(def.id, e.target.checked)} />
              </div>
              <MoveButtons title={def.title} first={i === 0} last={i === list.length - 1} onMove={(by) => onChange({ ...layout, order: moved(layout.order, def.id, by, visible) })} />
            </li>
          );
        })}
      </ol>
    </Dialog>
  );
}

export interface Figure {
  icon: LucideIcon;
  label: string;
  value: number;
  hint?: string;
  /** The list with the same records. */
  to: string;
  tone?: "danger" | "warning" | "success" | "primary";
}

/** Counts that open their list; danger and warning fill the card while there is something to do. */
export function FigureCards({ figures }: { figures: Figure[] }) {
  if (!figures.length) return null;
  return (
    <section className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4" aria-label="Key figures">
      {figures.map((c) => {
        const filled = c.value > 0 && (c.tone === "danger" || c.tone === "warning");
        return (
          <Link key={c.label} to={c.to} className={cn("min-w-0 rounded-md edge press px-3 py-2.5 transition-[translate,box-shadow] duration-100 sm:px-4 sm:py-3", !filled ? "bg-surface" : c.tone === "danger" ? "bg-danger-fill text-on-fill" : "bg-warning-fill text-on-fill")} title={`Open: ${c.label}`}>
            <p className="flex items-start gap-1.5 text-sm leading-tight font-medium">
              <c.icon className="size-4 shrink-0" />
              <span className="min-w-0">{c.label}</span>
            </p>
            <p className="mt-1 text-3xl font-bold tabular-nums">{formatQty(c.value)}</p>
            {c.hint && <p className={cn("text-xs", !filled && "text-muted")}>{c.hint}</p>}
          </Link>
        );
      })}
    </section>
  );
}
