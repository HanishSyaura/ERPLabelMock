import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { DataTable, ErrorState, LoadingState, PageHeader, SearchInput, type Column } from "@/components/common";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { api, ApiError, qs } from "@/lib/api";
import { cn, formatDateTime } from "@/lib/utils";
import { rev } from "@/modules/bom/api";
import { useAuth } from "@/stores/auth";
import {
  BACKINGS,
  conditionsText,
  GEOMETRIES,
  ILLUMINANTS,
  labText,
  MEASURE_MODES,
  OBSERVERS,
  useColourStandard,
  useColourStandards,
  type ColourComparison,
  type ColourStandard,
  type ColourStandardDetail,
  type Swatch,
} from "./colour-api";
import { DetailsDialog, StatusDialog, TargetDialog } from "./colour-standard-dialogs";

const LIST = "/master-data/colour-standard-master";

/** Approximate colour from the server; never a reference for judging a print. */
function SwatchBox({ swatch, className }: { swatch: Swatch; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-9 shrink-0 rounded-md border border-line", className)}
      style={{ backgroundColor: swatch.rgb }}
      title={swatch.inGamut ? "Approximate screen colour" : "Approximate: a screen can't show this colour"}
    />
  );
}

export function ColourStandardListPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const set = (patch: Record<string, string>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
      if (!("page" in patch)) next.delete("page");
      return next;
    });
  const page = Number(get("page") || 1);
  const list = useColourStandards({ page, q: get("q"), status: get("status") });
  const [creating, setCreating] = useState(false);
  const columns: Column<ColourStandard>[] = [
    {
      key: "code",
      header: "Colour",
      cell: (c) => (
        <div className="flex min-w-0 items-center gap-3">
          <SwatchBox swatch={c.current.preview} />
          <div className="min-w-0">
            <p className="font-medium whitespace-nowrap">{c.code}</p>
            <p className="line-clamp-1 max-w-xs text-xs text-muted">{c.name}</p>
          </div>
        </div>
      ),
    },
    {
      key: "lab",
      header: "L* / a* / b*",
      cell: (c) => (
        <div>
          <p className="whitespace-nowrap tabular-nums">{labText(c.current)}</p>
          <p className="text-xs text-muted">{conditionsText(c.current)}</p>
        </div>
      ),
    },
    { key: "tol", header: "Tolerance", cell: (c) => (c.current.tolerance ? <span className="whitespace-nowrap tabular-nums">ΔE00 ≤ {c.current.tolerance}</span> : <span className="text-xs text-muted">Not set</span>) },
    { key: "customer", header: "Customer", hideOnMobile: true, cell: (c) => c.customerName ?? "—" },
    { key: "ref", header: "Reference", hideOnMobile: true, cell: (c) => c.reference ?? "—" },
    { key: "rev", header: "Rev", hideOnMobile: true, cell: (c) => <span className="whitespace-nowrap">{rev(c.currentRevNo)}</span> },
    { key: "status", header: "Status", cell: (c) => <StatusBadge kind="record" value={c.status} /> },
  ];
  return (
    <>
      <PageHeader
        title="Colour Standard Master"
        description="Agreed colours: L*a*b* target, how it was measured, the substrate and the ΔE2000 tolerance."
        crumbs={[{ label: "Master Data" }, { label: "Colour Standard Master" }]}
        actions={
          can("qc.colour.manage") && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              New colour standard
            </Button>
          )
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(c) => c.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(p) => set({ page: String(p) })}
        onRowClick={(c) => navigate(`${LIST}/${c.id}`)}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Code, name, reference, customer" />
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-48" aria-label="Status">
              <option value="">In use and retired</option>
              <option value="ACTIVE">In use</option>
              <option value="INACTIVE">Retired</option>
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">{get("q") || get("status") ? "No colour standards match." : "No colour standards yet."}</p>}
      />
      {creating && <TargetDialog standard={null} onClose={() => setCreating(false)} onSaved={(id) => navigate(`${LIST}/${id}`)} />}
    </>
  );
}

export function ColourStandardDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const manage = can("qc.colour.manage");
  const standard = useColourStandard(id);
  const [dialog, setDialog] = useState<"revise" | "edit" | "status" | null>(null);
  if (standard.isPending) return <LoadingState />;
  if (standard.error) return <ErrorState error={standard.error} onRetry={() => void standard.refetch()} />;
  const s = standard.data;
  const active = s.status === "ACTIVE";
  const close = () => setDialog(null);
  return (
    <>
      <PageHeader
        title={s.code}
        description={s.name}
        crumbs={[{ label: "Master Data" }, { label: "Colour Standard Master", to: LIST }, { label: s.code }]}
        actions={
          manage && (
            <>
              <Button onClick={() => setDialog("status")}>{active ? "Retire" : "Reactivate"}</Button>
              <Button onClick={() => setDialog("edit")}>Edit details</Button>
              {active && (
                <Button variant="primary" onClick={() => setDialog("revise")}>
                  Change target
                </Button>
              )}
            </>
          )
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title={`Target · ${rev(s.currentRevNo)}`} actions={<StatusBadge kind="record" value={s.status} />}>
          <Target s={s} />
        </Card>
        <CompareCard key={s.currentRevNo} s={s} />
      </div>
      <Card title={`Revisions (${s.revisions.length})`} className="mt-4">
        <ul className="-my-2 divide-y divide-line">
          {s.revisions.map((r) => (
            <li key={r.id} className="flex gap-3 py-3 text-sm">
              <SwatchBox swatch={r.preview} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{rev(r.revisionNo)}</span>
                  <span className="tabular-nums">{labText(r)}</span>
                  <span className="text-muted">{r.tolerance ? `ΔE00 ≤ ${r.tolerance}` : "no tolerance"}</span>
                  {r.revisionNo === s.currentRevNo && <Badge tone="success">Current</Badge>}
                </p>
                <p className="text-xs break-words text-muted">
                  {conditionsText(r)}
                  {r.substrate && ` · on ${r.substrate.code}`}
                </p>
                <p className="text-xs text-muted">
                  {formatDateTime(r.createdAt)} · {r.createdBy ?? "—"}
                </p>
                {r.changeNote && <p className="mt-1 break-words">{r.changeNote}</p>}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      {dialog === "revise" && <TargetDialog standard={s} onClose={close} />}
      {dialog === "edit" && <DetailsDialog s={s} onClose={close} />}
      {dialog === "status" && <StatusDialog s={s} onClose={close} />}
    </>
  );
}

function Target({ s }: { s: ColourStandardDetail }) {
  const r = s.current;
  const rows: [string, string][] = [
    ["Tolerance", r.tolerance ? `ΔE00 ≤ ${r.tolerance}` : "Not set (no pass / fail)"],
    ["Illuminant", ILLUMINANTS[r.illuminant] ?? r.illuminant],
    ["Observer", OBSERVERS[r.observer] ?? r.observer],
    ["Measurement mode", r.measureMode ? (MEASURE_MODES[r.measureMode] ?? r.measureMode) : "—"],
    ["Geometry", r.geometry ? (GEOMETRIES[r.geometry] ?? r.geometry) : "—"],
    ["Backing", r.backing ? (BACKINGS[r.backing] ?? r.backing) : "—"],
    ["Instrument", r.instrument ?? "—"],
    ["Measured on", r.substrate ? `${r.substrate.code} · ${r.substrate.description}` : "—"],
    ["Target from", r.targetSource ?? "—"],
    ["Reference", s.reference ?? "—"],
    ["Customer", s.customerName ?? "—"],
    ["Remarks", s.remarks ?? "—"],
  ];
  const coordinates = [
    ["L*", r.labL],
    ["a*", r.labA],
    ["b*", r.labB],
  ] as const;
  return (
    <>
      <div className="mb-4 flex items-center gap-4">
        <SwatchBox swatch={r.preview} className="size-20" />
        <div className="min-w-0">
          <dl className="flex gap-5 text-lg font-semibold tabular-nums">
            {coordinates.map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-normal text-muted">{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-xs text-muted">The swatch is approximate{r.preview.inGamut ? "" : " and a screen can't show this colour"}. Never judge a print against a screen.</p>
        </div>
      </div>
      <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[9rem_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="mb-1 min-w-0 break-words sm:mb-0">{v}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** Spectro reading against the current target. The server calculates; nothing is stored. */
function CompareCard({ s }: { s: ColourStandardDetail }) {
  const [form, setForm] = useState({ labL: "", labA: "", labB: "" });
  const [asked, setAsked] = useState<typeof form | null>(null);
  const r = useQuery({
    queryKey: ["colour-standards", "compare", s.id, s.currentRevNo, asked],
    queryFn: () => api.get<ColourComparison>(`/colour-standards/${s.id}/compare${qs({ ...asked!, revisionNo: s.currentRevNo })}`),
    enabled: !!asked,
    retry: false,
  });
  const invalid = asked && r.error instanceof ApiError && r.error.issues.length ? r.error : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAsked({ labL: form.labL.trim(), labA: form.labA.trim(), labB: form.labB.trim() });
  };
  const fields = [
    ["labL", "L*"],
    ["labA", "a*"],
    ["labB", "b*"],
  ] as const;
  return (
    <Card title="Check a reading">
      <form onSubmit={submit} noValidate>
        <div className="grid grid-cols-3 gap-3">
          {fields.map(([k, label]) => (
            <Field key={k} label={label} error={invalid?.field(k)}>
              {(p) => (
                <Input
                  {...p}
                  value={form[k]}
                  autoComplete="off"
                  onChange={(e) => {
                    setForm((f) => ({ ...f, [k]: e.target.value }));
                    setAsked(null);
                  }}
                />
              )}
            </Field>
          ))}
        </div>
        <Button type="submit" variant="primary" className="mt-3" loading={r.isFetching} disabled={fields.some(([k]) => !form[k].trim())}>
          Check
        </Button>
      </form>
      <p className="mt-3 text-xs text-muted">Measure with the same conditions as the target: {conditionsText(s.current)}. A reading taken another way can't be compared. The result is not saved.</p>
      {asked && r.error && !invalid && (
        <div className="mt-3">
          <ErrorState error={r.error} />
        </div>
      )}
      {asked && r.data && (
        <div className="mt-4 rounded-md border border-line p-3" role="status">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex overflow-hidden rounded-md border border-line" aria-hidden title="Target, then reading">
              <span className="size-10" style={{ backgroundColor: s.current.preview.rgb }} />
              <span className="size-10" style={{ backgroundColor: r.data.preview.rgb }} />
            </span>
            <p className="text-2xl font-semibold tabular-nums">ΔE00 {r.data.deltaE.toFixed(2)}</p>
            {r.data.pass === null ? <Badge>No tolerance set</Badge> : <Badge tone={r.data.pass ? "success" : "danger"}>{r.data.pass ? `Within ${r.data.tolerance}` : `Above ${r.data.tolerance}`}</Badge>}
          </div>
          <p className="mt-2 text-sm">{r.data.direction.length ? `The reading is ${r.data.direction.join(", ")} than the target.` : "The reading is the same as the target."}</p>
          <p className="mt-1 text-xs text-muted tabular-nums">
            ΔL* {signed(r.data.dL)} · Δa* {signed(r.data.da)} · Δb* {signed(r.data.db)} · ΔC′ {signed(r.data.dC)} · ΔH′ {signed(r.data.dH)}
          </p>
        </div>
      )}
    </Card>
  );
}
