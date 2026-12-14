import { Link } from "react-router";
import { PageHeader } from "@/components/common";
import { FLOW_GROUPS, SYSTEM_FLOWS, type SystemFlow } from "@/config/user-flows";

/** Flow card for the list and the Dashboard. */
export function FlowCard({ f }: { f: SystemFlow }) {
  return (
    <Link to={`/flows/${f.id}`} className="flex min-w-0 items-start gap-3 rounded-md edge press bg-surface p-3 transition-[translate,box-shadow] duration-100">
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
        <f.icon className="size-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-[0.9375rem] leading-snug font-semibold">{f.label}</span>
        <span className="line-clamp-2 block text-xs text-muted">{f.summary}</span>
        <span className="mt-1 block text-xs text-muted">{f.steps.length} steps, for {f.who.toLowerCase()}</span>
      </span>
    </Link>
  );
}

/** All user journeys, grouped (Setup → Finish). */
export function FlowsPage() {
  return (
    <>
      <PageHeader title="User Journeys" description="Pick what you want to do, and follow the steps from start to finish." crumbs={[{ label: "User Journeys" }]} />
      <div className="space-y-6">
        {FLOW_GROUPS.map((g, i) => (
          <section key={g}>
            <h2 className="mb-3 text-lg font-bold">
              {i + 1}. {g}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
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
