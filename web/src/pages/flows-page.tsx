import { Link } from "react-router";
import { PageHeader } from "@/components/common";
import { FLOW_GROUPS, SYSTEM_FLOWS, type SystemFlow } from "@/config/user-flows";

/** Flow card for the list and the Dashboard. */
export function FlowCard({ f }: { f: SystemFlow }) {
  return (
    <Link to={`/flows/${f.id}`} className="flex min-w-0 items-start gap-3 rounded-lg border border-line bg-surface p-3 transition-colors hover:border-primary hover:bg-primary-soft">
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
        <f.icon className="size-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{f.label}</span>
        <span className="line-clamp-2 block text-xs text-muted">{f.summary}</span>
        <span className="mt-1 block text-[11px] text-muted">{f.steps.length} steps · {f.who}</span>
      </span>
    </Link>
  );
}

/** All user journeys, grouped (Setup → Finish). */
export function FlowsPage() {
  return (
    <>
      <PageHeader title="User Journeys" description="Every flow in the system from setup to finishing an order, each as one connected form: the steps in order, what to key in, and the real save at each step." crumbs={[{ label: "User Journeys" }]} />
      <div className="space-y-6">
        {FLOW_GROUPS.map((g, i) => (
          <section key={g}>
            <h2 className="mb-2 text-sm font-semibold text-muted">
              {i + 1} · {g}
            </h2>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {SYSTEM_FLOWS.filter((f) => f.group === g).map((f) => (
                <FlowCard key={f.id} f={f} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
