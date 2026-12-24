import { useQuery } from "@tanstack/react-query";
import { RefreshCw, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { ErrorState, LoadingState, PageHeader } from "@/components/common";
import { ArrangeDialog, Board, standardLayout, useLayout } from "@/components/dashboard";
import { Button } from "@/components/ui";
import { AREAS, type AreaId } from "@/config/navigation";
import { api } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { dashboardOf } from "./sources";

/** Dashboard of one module (Core, Sales, WMS, Configuration): its sections in the user's own order. */
function AreaDashboard({ id }: { id: AreaId }) {
  const src = dashboardOf(id);
  const { session } = useAuth();
  const data = useQuery({ queryKey: src.queryKey, queryFn: () => api.get<unknown>(src.url), staleTime: 0, refetchInterval: 60_000 });
  const [layout, setLayout] = useLayout(`dashboard-layout-${id}`, session?.user.id, src.sections);
  const [arranging, setArranging] = useState(false);
  const rendered = data.data !== undefined ? src.sections.map((def) => ({ def, node: def.render(data.data as never) })).filter((x) => x.node !== null) : [];
  const shown = layout.order.flatMap((s) => rendered.filter((x) => x.def.id === s && !layout.hidden.includes(s)));
  return (
    <>
      <PageHeader
        title={src.name}
        description={src.about}
        crumbs={[{ label: AREAS.find((a) => a.id === id)!.label }, { label: "Dashboard" }]}
        actions={
          <>
            <Button onClick={() => void data.refetch()} disabled={data.isFetching} icon={<RefreshCw className={data.isFetching ? "size-4 animate-spin" : "size-4"} />}>Refresh</Button>
            <Button onClick={() => setArranging(true)} disabled={!data.data} icon={<SlidersHorizontal className="size-4" />}>Arrange</Button>
          </>
        }
      />
      {data.data !== undefined ? <Board sections={shown} empty="Nothing on this dashboard. Use Arrange to show sections." /> : data.error ? <ErrorState error={data.error} onRetry={() => void data.refetch()} /> : <LoadingState />}
      <ArrangeDialog title={`Arrange the ${src.name}`} standard={standardLayout(src.sections)} open={arranging} onClose={() => setArranging(false)} available={rendered.map((x) => x.def)} layout={layout} onChange={setLayout} />
    </>
  );
}
export const CoreDashboardPage = () => <AreaDashboard id="core" />;
export const SalesDashboardPage = () => <AreaDashboard id="sales" />;
export const WmsDashboardPage = () => <AreaDashboard id="wms" />;
export const ConfigurationDashboardPage = () => <AreaDashboard id="configuration" />;
