import { useQueries } from "@tanstack/react-query";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ErrorState } from "@/components/common";
import { Board, keep, moved, MoveButtons, readKept } from "@/components/dashboard";
import { Button, Dialog, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { DASHBOARDS, type DashSection, type DashSource } from "./sources";

/**
 * The user's own dashboard on the Home page: any section of any module's
 * dashboard, in the user's order (kept in this browser per user). A key is
 * "<dashboard>:<section>".
 */
const KEEP = "home-dashboard";
const ALL = DASHBOARDS.flatMap((src) => src.sections.map((section) => ({ key: `${src.id}:${section.id}`, src, section })));
type Item = { key: string; src: DashSource; section: DashSection };
/** Until the user chooses: production first, then the other modules. */
const STANDARD = ALL.filter((x) => x.section.onHome).sort((a, b) => Number(b.src.id === "mes") - Number(a.src.id === "mes")).map((x) => x.key);

function useChosen(userId: string | undefined) {
  const read = () => {
    const raw = readKept(KEEP, userId);
    return Array.isArray(raw) ? [...new Set(raw)].filter((k): k is string => ALL.some((x) => x.key === k)) : STANDARD;
  };
  const [chosen, setState] = useState<string[]>(read);
  useEffect(() => setState(read()), [userId]);
  const set = (next: string[]) => {
    setState(next);
    keep(KEEP, userId, next);
  };
  return [chosen, set] as const;
}

export function HomeDashboard() {
  const { can, session } = useAuth();
  const [chosen, setChosen] = useChosen(session?.user.id);
  const [choosing, setChoosing] = useState(false);
  const sources = DASHBOARDS.filter((s) => s.visible(can));
  const items = chosen.flatMap((k) => ALL.filter((x) => x.key === k && sources.includes(x.src)));
  // Only dashboards with a chosen section are asked for; all of them while the user is choosing.
  const results = useQueries({
    queries: sources.map((s) => ({ queryKey: s.queryKey, queryFn: () => api.get<unknown>(s.url), staleTime: 0, refetchInterval: 60_000, enabled: choosing || items.some((x) => x.src === s) })),
  });
  const resultOf = (s: DashSource) => results[sources.indexOf(s)]!;
  const render = (x: Item): ReactNode | null => {
    const data = resultOf(x.src).data;
    return data === undefined ? null : x.section.render(data as never);
  };
  const shown = items.flatMap((x) => {
    const node = render(x);
    return node === null
      ? []
      : [{ def: { ...x.section, id: x.key }, node: (
          <div data-area={x.src.id}>
            <Link to={x.src.path} className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-text hover:underline">
              <span className="size-2 rounded-full bg-(--brand)" aria-hidden /> {x.src.name}
            </Link>
            {node}
          </div>
        ) }];
  });
  const failed = sources.filter((s) => items.some((x) => x.src === s) && resultOf(s).error && resultOf(s).data === undefined);
  const loading = sources.some((s) => items.some((x) => x.src === s) && resultOf(s).isLoading);

  return (
    <section aria-labelledby="my-dashboard-title">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="my-dashboard-title" className="font-display text-xl font-semibold tracking-tight">My dashboard</h2>
        <Button onClick={() => setChoosing(true)} icon={<SlidersHorizontal className="size-4" />}>Choose and arrange</Button>
      </div>
      <div className="space-y-4">
        {failed.map((s) => (
          <div key={s.id}>
            <p className="mb-1.5 text-xs font-medium text-muted">{s.name}</p>
            <ErrorState error={resultOf(s).error} onRetry={() => void resultOf(s).refetch()} />
          </div>
        ))}
        {loading && !shown.length ? (
          <div className="grid place-items-center py-10"><Spinner className="size-6" /></div>
        ) : (
          (shown.length > 0 || !failed.length) && <Board sections={shown} empty="Nothing to show here. Use Choose and arrange to pick sections from the dashboards of the modules." />
        )}
      </div>
      <ChooseDialog open={choosing} onClose={() => setChoosing(false)} items={items} chosen={chosen} onChange={setChosen} sources={sources} has={(x) => render(x) !== null} loading={(s) => resultOf(s).isLoading} />
    </section>
  );
}

function ChooseDialog({ open, onClose, items, chosen, onChange, sources, has, loading }: { open: boolean; onClose: () => void; items: Item[]; chosen: string[]; onChange: (keys: string[]) => void; sources: DashSource[]; has: (x: Item) => boolean; loading: (s: DashSource) => boolean }) {
  if (!open) return null;
  const visible = items.map((x) => x.key);
  const row = (x: Item, text: string, actions: ReactNode) => (
    <li key={x.key} data-area={x.src.id} className="flex items-center gap-2 rounded-md edge bg-surface px-3 py-2">
      <span className="size-2 shrink-0 rounded-full bg-(--brand)" aria-hidden />
      <span className="min-w-0 flex-1 text-sm">
        <span className="block">{x.section.title}</span>
        <span className="block text-xs text-muted">{text}</span>
      </span>
      {actions}
    </li>
  );
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="Your dashboard on the Home page"
      description="Pick sections from the dashboard of any module you may view, in the order you want. Kept in this browser for your account."
      footer={
        <>
          <Button variant="ghost" onClick={() => onChange(STANDARD)}>Back to the standard choice</Button>
          <Button variant="primary" onClick={onClose}>Done</Button>
        </>
      }
    >
      <h3 className="mb-2 text-sm font-semibold">On your Home page</h3>
      {items.length ? (
        <ol className="space-y-1.5">
          {items.map((x, i) =>
            row(x, `${x.src.name}${has(x) || loading(x.src) ? "" : " · nothing to show now"}`, (
              <>
                <MoveButtons title={x.section.title} first={i === 0} last={i === items.length - 1} onMove={(by) => onChange(moved(chosen, x.key, by, visible))} />
                <Button size="sm" variant="ghost" aria-label={`Remove ${x.section.title}, ${x.src.name}`} title="Remove" onClick={() => onChange(chosen.filter((k) => k !== x.key))} icon={<X className="size-4" />} />
              </>
            )),
          )}
        </ol>
      ) : (
        <p className="text-sm text-muted">Nothing chosen. Add a section below.</p>
      )}
      {sources.map((s) => {
        const more = ALL.filter((x) => x.src === s && !chosen.includes(x.key) && has(x));
        if (!more.length && !loading(s)) return null;
        return (
          <section key={s.id} className="mt-5" aria-label={s.name}>
            <h3 className="mb-2 text-sm font-semibold">Add from {s.name}</h3>
            {loading(s) ? <Spinner /> : (
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {more.map((x) => row(x, x.section.about, <Button size="sm" variant="ghost" aria-label={`Add ${x.section.title}, ${s.name}`} onClick={() => onChange([...chosen, x.key])} icon={<Plus className="size-4" />}>Add</Button>))}
              </ul>
            )}
          </section>
        );
      })}
    </Dialog>
  );
}
