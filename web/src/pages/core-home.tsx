import { AlertTriangle, ArrowRight, CheckCircle2, History } from "lucide-react";
import { Link } from "react-router";
import { EmptyState } from "@/components/common";
import { useVisibleModules } from "@/components/module-switcher";
import { Card } from "@/components/ui";
import { AREAS, type NavPage } from "@/config/navigation";
import { formatDateTime, formatQty, humanize } from "@/lib/utils";

/** GET /master-data/overview; `page` is the id of a menu page. */
export interface Overview {
  masters: { page: string; active: number; inactive: number | null }[];
  attention: { key: string; page: string; title: string; reason: string; action: string; count: number; records: { id: string | null; label: string }[] }[];
  changes: { id: string; page: string; action: string; recordRef: string | null; entityId: string | null; occurredAt: string; userName: string | null }[];
}
/** Masters whose records have a page of their own. */
const HAS_DETAIL = ["product-master", "colour-standard-master"];
/** Audit words of the old names ("PART_CREATED") in the words used on screen. */
const actionText = (action: string) => humanize(action.replace(/^PART_/, "PRODUCT_").replace(/^UOM_/, "UNIT_"));

/** The sections of the Core Dashboard (modules/dashboards/sources.tsx). */
type Pages = Map<string, NavPage>;
const usePages = (): Pages => new Map(useVisibleModules().flatMap((m) => m.pages.map((p) => [p.id, p] as const)));
const recordPath = (page: NavPage, id: string | null) => (id && HAS_DETAIL.includes(page.id) ? `${page.path}/${id}` : page.path);

/** One card per group of the Core sidebar. */
export function CoreCounts({ masters }: { masters: Overview["masters"] }) {
  const pages = usePages();
  const sections = (AREAS.find((a) => a.id === "core")!.sections ?? []).map((s) => ({
    ...s,
    rows: s.pages.flatMap((id) => {
      const page = pages.get(id);
      const count = masters.find((m) => m.page === id);
      return page && count ? [{ page, count }] : [];
    }),
  }));
  return (
    <section className="gap-4 space-y-4 md:columns-2 xl:columns-3" aria-label="Records">
      {sections.filter((s) => s.rows.length).map((s) => (
        <Card key={s.id} className="break-inside-avoid" title={<span className="flex items-center gap-2"><s.icon className="size-4 text-muted" /> {s.label}</span>}>
          <ul className="-my-2 divide-y divide-line">
            {s.rows.map(({ page, count }) => (
              <li key={page.id}>
                <Link to={page.path} className="group flex items-baseline gap-3 py-1">
                  <span className="min-w-0 flex-1 truncate text-sm group-hover:text-primary">{page.label}</span>
                  {!!count.inactive && <span className="text-xs text-muted">{formatQty(count.inactive)} inactive</span>}
                  <span className="min-w-10 text-right font-display font-semibold tabular-nums">{formatQty(count.active)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </section>
  );
}

export function CoreNeedsAction({ items }: { items: Overview["attention"] }) {
  const pages = usePages();
  return (
    <Card title="Needs action">
      {!items.length ? (
        <p className="flex items-center gap-2 text-sm"><CheckCircle2 className="size-4 text-success" /> Nothing is missing in the master data you can see.</p>
      ) : (
        <ul className="-my-3 divide-y divide-line">
          {items.map((a) => {
            const page = pages.get(a.page);
            if (!page) return null;
            const more = a.count - a.records.length;
            return (
              <li key={a.key} className="flex items-start gap-3 py-3">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="flex items-start gap-2 font-medium"><span className="min-w-0">{a.title}</span>{a.records.length > 0 && <span className="badge shrink-0 badge-sm tabular-nums">{formatQty(a.count)}</span>}</p>
                  <p className="text-muted">{a.reason}</p>
                  {a.records.length > 0 && (
                    <p className="mt-1 break-words">
                      {a.records.map((r, i) => (
                        <span key={r.id ?? r.label}>
                          {i > 0 && ", "}
                          {r.id && HAS_DETAIL.includes(page.id) ? <Link to={recordPath(page, r.id)} className="link font-medium link-hover">{r.label}</Link> : <span className="font-medium">{r.label}</span>}
                        </span>
                      ))}
                      {more > 0 && <span className="text-muted"> and {formatQty(more)} more</span>}
                    </p>
                  )}
                  <Link to={page.path} className="mt-1 inline-flex items-center gap-1 font-medium text-primary hover:underline">{a.action} <ArrowRight className="size-4 shrink-0" /></Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export function CoreChanges({ rows }: { rows: Overview["changes"] }) {
  const pages = usePages();
  return (
    <Card title="Latest changes">
      {!rows.length ? <EmptyState title="No changes yet" description="Master data that somebody adds or changes is listed here." /> : (
        <ol className="-my-2 divide-y divide-line">
          {rows.map((c) => {
            const page = pages.get(c.page);
            if (!page) return null;
            return (
              <li key={c.id}>
                <Link to={recordPath(page, c.entityId)} className="group flex items-start gap-3 py-2">
                  <History className="mt-0.5 size-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm"><span className="font-medium group-hover:text-primary">{c.recordRef ?? page.label}</span> {actionText(c.action)}</span>
                    <span className="block text-xs text-muted">{page.label}, {c.userName ?? "System"}, {formatDateTime(c.occurredAt)}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
