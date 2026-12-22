import { AlertTriangle, CheckCircle2, FilePlus2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useBlocker, useParams, useSearchParams } from "react-router";
import {
  ConfirmDialog,
  ErrorState,
  LoadingState,
  PageHeader,
  Tabs,
} from "@/components/common";
import { StatusBadge } from "@/components/status";
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  LinkButton,
  Select,
  Textarea,
} from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { cn, formatDate, formatDateTime, humanize } from "@/lib/utils";
import { useFormError } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";
import { DieCutField } from "@/modules/master-data/die-cut-field";
import { PrintDocumentButton } from "@/modules/documents/print-dialog";
import { rev } from "./api";
import { useMachineCategories, useMachines, useRoutines } from "@/modules/planning/api";
import { CustomerCodeOptions, EndUserOptions, NotInMaster } from "@/modules/master-data/reference-pickers";
import { buildPrinting, buildProcess, MACHINE_NOTE, PrintingMachineFields, printingValues, ProcessStepFields, stepValues, type PrintingValues, type StepValues } from "./card-process";
import { WindingIcon, WindingPicker } from "./winding";
import {
  SPEC_GROUPS,
  specValue,
  useProduct,
  useProductHistory,
  useProductMutation,
  type CardSpec,
  type CardView,
  type ProductDetail,
  type QpaLine,
} from "./product-api";
import { CardApproval } from "./approval-page";
import { CompareRevisions } from "./card-compare";

type Tab = "card" | "bom" | "process" | "orders" | "history";

/** Old product URL: the Master Card now lives on its Parent Code page. */
export function ProductDetailPage() {
  const { id = "" } = useParams();
  const product = useProduct(id);
  if (product.isPending) return <LoadingState />;
  if (product.error) return <ErrorState error={product.error} onRetry={() => void product.refetch()} />;
  return <Navigate to={`/bom/master-card/${product.data.id}`} replace />;
}

/**
 * Master Card of one finished-good part. Reading and editing are separate:
 * the page shows what production uses now; `?mc=edit` opens the draft form.
 * The open tab and the form step live in the URL (`mc`, `step`).
 */
export function MasterCardPanel({ productId }: { productId: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const raw = params.get("mc");
  const product = useProduct(productId);
  const start = useProductMutation(() => api.post(`/products/${productId}/cards`));
  if (product.isPending) return <LoadingState />;
  if (product.error) return <ErrorState error={product.error} onRetry={() => void product.refetch()} />;
  const p = product.data;
  const manage = can("bom.product.manage");
  // What production uses, else the newest sample revision, else the draft.
  const shown = p.released ?? p.samples[0] ?? p.draft;
  const go = (mc: Tab | "edit", step?: SectionId) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (mc === "card") next.delete("mc");
      else next.set("mc", mc);
      if (step) next.set("step", step);
      else next.delete("step");
      return next;
    });
  const startDraft = () => start.mutate(undefined, { onSuccess: () => (toast.success("Draft started."), go("edit")), onError: toast.error });

  if (raw === "edit" && p.draft)
    return (
      <>
        <PageHeader
          title={`Edit Master Card ${rev(p.draft.revisionNo)}`}
          description={`${p.productCode}, ${p.name}. ${p.released ? `Production keeps using ${rev(p.released.revisionNo)} until you release this draft.` : "Production can use it once you release it."}`}
          crumbs={[{ label: "Master Card", to: "/bom" }, { label: p.productCode, to: `/bom/master-card/${p.id}` }, { label: "Edit draft" }]}
          actions={<Button onClick={() => go("card")}>Close</Button>}
        />
        {/* New key when the draft takes another BOM revision: its Component Code rows change. */}
        <DraftEditor
          key={`${p.draft.id}-${p.draft.component?.revisionNo ?? 0}`}
          p={p}
          draft={p.draft}
          section={(params.get("step") as SectionId) || "header"}
          setSection={(s) => go("edit", s)}
          onExit={() => go("card")}
        />
      </>
    );

  const tab: Tab = raw === "bom" || raw === "process" || raw === "orders" || raw === "history" ? raw : "card";
  return (
    <>
      <PageHeader
        title={p.name}
        crumbs={[{ label: "Master Card", to: "/bom" }, { label: p.productCode }]}
        actions={
          <>
            {shown && <PrintDocumentButton type="MASTER_CARD" id={p.id} />}
            <LinkButton to={`/bom/${p.fatherCode.id}`}>Artwork and Component Codes</LinkButton>
            {manage && p.status === "ACTIVE" && (p.released || p.samples.length > 0) && !p.draft && (
              <Button variant="primary" icon={<FilePlus2 className="size-4" />} loading={start.isPending} onClick={startDraft}>
                New revision
              </Button>
            )}
          </>
        }
      />
      <NextAction p={p} manage={manage} starting={start.isPending} onStart={startDraft} onEdit={(step) => go("edit", step)} />
      <CardHeader p={p} card={shown} />
      <Tabs<Tab>
        value={tab}
        onChange={(t) => go(t)}
        tabs={[
          { id: "card", label: "AFRF-CS" },
          { id: "bom", label: "Material Spec - Engineering" },
          { id: "process", label: "Process Detail - Engineering" },
          { id: "orders", label: `Orders (${p.orders.length})` },
          { id: "history", label: "Revisions" },
        ]}
      />
      {tab === "card" && (shown ? <SpecView card={shown} /> : <EmptyCard text="The specification appears here once a Master Card is started." />)}
      {tab === "bom" && (shown ? <MaterialSpecView card={shown} /> : <EmptyCard text="The materials appear here once a Master Card is started." />)}
      {tab === "process" && (shown ? <ProcessView card={shown} /> : <EmptyCard text="The process steps appear here once a Master Card is started." />)}
      {tab === "orders" && <OrdersView p={p} />}
      {tab === "history" && (
        <div className="space-y-5">
          <Revisions p={p} />
          {shown && <CardApproval p={p} card={shown} />}
          <CompareRevisions p={p} />
          <HistoryView id={p.id} />
        </div>
      )}
    </>
  );
}

function EmptyCard({ text }: { text: string }) {
  return (
    <Card>
      <p className="py-6 text-center text-sm text-muted">{text}</p>
    </Card>
  );
}

/** What needs doing with this product. Nothing is shown when nothing does. */
function NextAction({ p, manage, starting, onStart, onEdit }: { p: ProductDetail; manage: boolean; starting: boolean; onStart: () => void; onEdit: (step?: SectionId) => void }) {
  let title: string;
  let detail: string;
  let action: ReactNode = null;
  const keeps = p.released ? `Production keeps using ${rev(p.released.revisionNo)} until then.` : "Orders can't be created until then.";
  const startButton = manage && (
    <Button loading={starting} onClick={onStart}>
      {p.released ? "New revision" : "Start Master Card"}
    </Button>
  );
  if (p.status !== "ACTIVE") {
    title = "This product is inactive";
    detail = "New orders can't use it.";
    if (p.draft) action = <Button onClick={() => onEdit()}>Open draft</Button>;
  } else if (p.draft) {
    const n = p.draft.releaseProblems.length;
    title = n ? `${rev(p.draft.revisionNo)} is a draft with ${n} ${n === 1 ? "thing" : "things"} to complete` : `${rev(p.draft.revisionNo)} is ready to release`;
    detail = `${n ? "Complete it, then release it." : "Check it, then release it."} ${keeps}`;
    action = <Button onClick={() => onEdit(n ? undefined : "release")}>{!manage ? "View draft" : n ? "Continue editing" : "Review and release"}</Button>;
  } else if (p.samples[0]) {
    const s = p.samples[0];
    const n = s.releaseProblems.length;
    title = `${rev(s.revisionNo)} is frozen for a sample`;
    detail = n ? `Before it can be released: ${s.releaseProblems.join("; ")}.` : `It can be released as it is, or changed in a new revision. ${keeps}`;
    action = (
      <span className="flex flex-wrap gap-2">
        {!n && <SampleReleaseButton p={p} card={s} />}
        {startButton}
      </span>
    );
  } else if (!p.released) {
    title = "No Master Card yet";
    detail = "Start one, fill it in and release it. Orders can be created after that.";
    action = startButton;
  } else if (p.fatherCode.newerThanReleased) {
    title = "The artwork or materials have changed";
    detail = `Production still uses the older ones in ${rev(p.released.revisionNo)}. Make a new revision to use the latest.`;
    action = startButton;
  } else return null;
  return (
    <div className="edge lift mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-soft px-4 py-3 text-warning">
      <div className="min-w-0">
        <p className="font-bold">{title}</p>
        <p className="text-sm">{detail}</p>
      </div>
      {action}
    </div>
  );
}

const measurement = (s: CardSpec) => (s.labelHeightMm || s.labelWidthMm ? `${s.labelHeightMm ?? "—"} mm x ${s.labelWidthMm ?? "—"} mm` : "—");

/** NMI No. belongs to the part, so it saves on its own, not with the draft. */
function NmiField({ p }: { p: ProductDetail }) {
  const [value, setValue] = useState(p.part.nmiNo ?? "");
  const toast = useToast();
  const save = useProductMutation(() => api.patch(`/materials/${p.part.id}`, { nmiNo: value.trim() || null }));
  const changed = value.trim() !== (p.part.nmiNo ?? "");
  return (
    <div className="flex max-w-md items-end gap-2">
      <Field label="NMI No." className="flex-1">{(f) => <Input {...f} value={value} maxLength={40} onChange={(e) => setValue(e.target.value)} />}</Field>
      <Button disabled={!changed} loading={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => toast.success("NMI No. saved."), onError: (e) => toast.error(e) })}>
        Save NMI No.
      </Button>
    </div>
  );
}

/** The header of the card: the part, its customer and who prepared and approved it. */
function headerFacts(p: ProductDetail, card: CardView | null): [string, ReactNode][] {
  return [
    ["NMI No.", p.part.nmiNo ?? "—"],
    ["Part code", p.productCode],
    ["Art No.", <TextLink key="f" to={`/bom/${p.fatherCode.id}`}>{p.fatherCode.fatherCode}</TextLink>],
    ["Prepared by", card?.createdBy ?? "—"],
    ["Approved by", card?.releasedAt ? `${card.releasedBy ?? "—"}, ${formatDateTime(card.releasedAt)}` : "Not released yet"],
  ];
}

function CardHeader({ p, card }: { p: ProductDetail; card: CardView | null }) {
  const s: CardSpec = card?.spec ?? {};
  const own = headerFacts(p, card);
  const facts: [string, ReactNode][] = [
    ...own.slice(0, 3),
    ["Measurement (H x W)", measurement(s)],
    ["Customer part code", s.customerPartCode ?? "—"],
    ["Customer code", s.customerCode ?? "—"],
    ["End user", s.endUser ?? "—"],
    ...own.slice(3),
  ];
  return (
    <section className="edge lift mb-6 min-w-0 space-y-5 rounded-lg bg-surface p-5">
      <div className="flex flex-wrap items-center gap-2">
        {p.status !== "ACTIVE" ? <Badge>Inactive</Badge> : p.released ? <Badge tone="success">Ready for production</Badge> : <Badge tone="warning">Not released yet</Badge>}
        {card && (
          <span className="text-sm text-muted">
            Master Card {rev(card.revisionNo)}
            {card.status === "SAMPLE" ? ", frozen for a sample" : card.status === "DRAFT" ? ", draft" : ""}
            {card.goldenSample && <Badge tone="success" className="ml-2">Approved sample</Badge>}
          </span>
        )}
      </div>
      <Facts items={facts} />
    </section>
  );
}

const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="grid grid-cols-2 gap-x-6 gap-y-4 lg:grid-cols-3">
    {items.map(([k, v]) => (
      <div key={k} className="min-w-0">
        <dt className="text-xs text-muted">{k}</dt>
        <dd className="font-semibold break-words whitespace-pre-line">{v}</dd>
      </div>
    ))}
  </dl>
);

const TextLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link to={to} className="text-primary underline underline-offset-2">
    {children}
  </Link>
);

function Revisions({ p }: { p: ProductDetail }) {
  return (
    <Card title="All revisions">
      {p.cards.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted">No Master Card revisions yet.</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {p.cards.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
              <span className="font-semibold">{rev(c.revisionNo)}</span>
              <StatusBadge kind="card" value={c.status} />
              {c.goldenSample && <Badge tone="success">Approved sample</Badge>}
              <span className="min-w-0 flex-1 basis-48">{c.changeNote ?? <span className="text-muted">No note</span>}</span>
              <span className="text-muted">
                Artwork {rev(c.artworkRevision)}, BOM {c.componentRevision ? rev(c.componentRevision) : "none"}
              </span>
              {c.releasedAt && (
                <span className="text-muted">
                  Released {formatDate(c.releasedAt)}
                  {c.releasedBy ? ` by ${c.releasedBy}` : ""}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted">A released revision never changes, nor does one frozen for a sample. Orders keep the revision they were created on.</p>
    </Card>
  );
}

const toInput = (spec: CardSpec) =>
  Object.fromEntries(
    Object.entries(spec).map(([k, v]) => [
      k,
      v === undefined || v === null ? "" : String(v),
    ]),
  ) as Record<string, string>;

type SectionId = "header" | "afrf" | "material" | "process" | "release";
/** The Master Card draft form, split into steps. `groups` are SPEC_GROUPS titles. */
const SECTIONS: { id: SectionId; label: string; hint: string; groups: string[] }[] = [
  { id: "header", label: "Header", hint: "Size and customer", groups: ["Header"] },
  { id: "afrf", label: "AFRF-CS", hint: "Product specification", groups: ["Product Specification"] },
  { id: "material", label: "Material Spec", hint: "BOM detail and die cut", groups: ["Die Cut Spec"] },
  { id: "process", label: "Process Detail", hint: "Routine and machines", groups: [] },
  { id: "release", label: "Review & release", hint: "Check, then release", groups: [] },
];
/** Which section a server field path belongs to (for error dots and jumping). */
function sectionOfPath(path: string): SectionId | null {
  if (path === "routineId" || path.startsWith("spec.processDetail") || path.startsWith("spec.print")) return "process";
  if (path === "changeNote") return "release";
  if (path.startsWith("spec.bomDetail") || path === "spec.dieCutId") return "material";
  const key = path.replace(/^spec\./, "").split(".")[0];
  const group = SPEC_GROUPS.find((g) => g.fields.some((x) => x.key === key))?.title;
  return group ? (SECTIONS.find((x) => x.groups.includes(group))?.id ?? null) : null;
}

/** The step that fixes a release problem; null = the Parent Code's Component Codes. */
function sectionOfProblem(text: string): SectionId | null {
  if (text.startsWith("QPA")) return "material";
  if (text.startsWith("Customer approval")) return "release";
  const t = text.toLowerCase();
  const group = SPEC_GROUPS.find((g) => g.fields.some((x) => x.required && (t.startsWith(x.label.toLowerCase()) || (x.key.startsWith("label") && t.startsWith("label ")))));
  return group ? (SECTIONS.find((x) => x.groups.includes(group.title))?.id ?? null) : null;
}

function DraftEditor({
  p,
  draft,
  section: wanted,
  setSection,
  onExit,
}: {
  p: ProductDetail;
  draft: CardView;
  section: SectionId;
  setSection: (s: SectionId) => void;
  onExit: () => void;
}) {
  const { can } = useAuth();
  const toast = useToast();
  const routines = useRoutines();
  const [values, setValues] = useState<Record<string, string>>(() =>
    toInput(draft.spec),
  );
  const [routineId, setRoutineId] = useState(draft.routine?.id ?? "");
  const steps = routines.data?.find((r) => r.id === routineId)?.steps.map((x) => ({ seq: x.seq, processId: x.process.id, process: x.process.name })) ?? (routineId === draft.routine?.id ? (draft.routine?.stepDetail ?? []) : []);
  const structs = useCardStructures(draft, draft.routine?.stepDetail ?? []);
  const stepKey = steps.map((x) => x.seq).join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => structs.resetProc(steps), [stepKey]);
  const [changeNote, setChangeNote] = useState(draft.changeNote ?? "");
  const [compare, setCompare] = useState(false);
  const [confirm, setConfirm] = useState<"release" | "discard" | null>(null);
  const { field, handle, setError, error } = useFormError();
  const manage = can("bom.product.manage");
  const section = SECTIONS.some((x) => x.id === wanted) ? wanted : "header";
  const index = SECTIONS.findIndex((x) => x.id === section);
  const current = SECTIONS[index]!;
  /** Sections holding a field the last save complained about. */
  const errorSections = new Set((error?.issues ?? []).map((i) => sectionOfPath(i.path)).filter((x): x is SectionId => !!x));
  const onSaveError = (e: unknown) => {
    handle(e);
    const first = e instanceof ApiError ? e.issues.map((i) => sectionOfPath(i.path)).find(Boolean) : undefined;
    if (first) setSection(first);
  };
  const renderGroup = (g: (typeof SPEC_GROUPS)[number]) => (
          <fieldset key={g.title} className="space-y-3">
            <legend className="mb-2 text-[0.9375rem] font-semibold">
              {g.title}
            </legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {g.fields.map((f) => (
                <Field
                  key={f.key}
                  label={f.unit ? `${f.label} (${f.unit})` : f.label}
                  required={f.required}
                  error={field(`spec.${f.key}`)}
                  className={
                    f.kind === "long" || f.kind === "winding"
                      ? "sm:col-span-2 lg:col-span-4"
                      : undefined
                  }
                >
                  {(props) =>
                    f.kind === "winding" ? (
                      <WindingPicker
                        value={values[f.key] ?? ""}
                        onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))}
                        disabled={!manage}
                      />
                    ) : f.kind === "long" ? (
                      <Textarea
                        {...props}
                        rows={2}
                        value={values[f.key] ?? ""}
                        onChange={(e) =>
                          setValues((v) => ({ ...v, [f.key]: e.target.value }))
                        }
                        disabled={!manage}
                      />
                    ) : (
                      <>
                      {f.list === "customer-codes" && <CustomerCodeOptions />}
                      {f.list === "end-users" && <EndUserOptions />}
                      <Input
                        {...props}
                        list={f.list}
                        inputMode={
                          f.kind === "text"
                            ? undefined
                            : f.kind === "int"
                              ? "numeric"
                              : "decimal"
                        }
                        value={values[f.key] ?? ""}
                        onChange={(e) =>
                          setValues((v) => ({ ...v, [f.key]: e.target.value }))
                        }
                        disabled={!manage}
                      />
                      {f.list && <NotInMaster kind={(f.list === "customer-codes" ? "customerCode" : "endUserName")} value={values[f.key]} />}
                      </>
                    )
                  }
                </Field>
              ))}
            </div>
          </fieldset>
  );

  const buildSpec = () => {
    const spec: Record<string, string | number> = {};
    for (const g of SPEC_GROUPS)
      for (const f of g.fields) {
        const v = (values[f.key] ?? "").trim();
        if (!v) continue;
        spec[f.key] = f.kind === "number" || f.kind === "int" ? Number(v) : v;
      }
    return { ...spec, ...structs.build() };
  };
  const payload = { spec: buildSpec(), routineId: routineId || null, changeNote: changeNote || null };
  const snapshot = JSON.stringify(payload);
  const [saved, setSaved] = useState(snapshot);
  const dirty = manage && saved !== snapshot;
  /** Set before leaving on purpose (released / discarded), so nothing asks. */
  const leaving = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation: a, nextLocation: b }) =>
      dirty && !leaving.current && (a.pathname !== b.pathname || new URLSearchParams(a.search).get("mc") !== new URLSearchParams(b.search).get("mc")),
  );
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = useProductMutation((extra: { refreshRevisions?: boolean }) => api.patch(`/products/${p.id}/cards/${draft.id}`, { ...payload, ...extra }));
  const release = useProductMutation(() => api.post<{ revisionNo: number; superseded: number | null }>(`/products/${p.id}/cards/${draft.id}/release`));
  const discard = useProductMutation(() => api.delete(`/products/${p.id}/cards/${draft.id}`));
  // Promises, not mutate() callbacks: those are dropped when a refetch remounts or removes this form.
  const saveDraft = async (message: string, extra: { refreshRevisions?: boolean } = {}) => {
    try {
      await save.mutateAsync(extra);
      setError(null);
      setSaved(snapshot);
      toast.success(message);
      return true;
    } catch (e) {
      onSaveError(e);
      return false;
    }
  };
  const finish = (run: Promise<unknown>, message: string) => {
    leaving.current = true;
    run
      .then(() => {
        toast.success(message);
        onExit();
      })
      .catch((e: unknown) => {
        leaving.current = false;
        toast.error(e);
        setConfirm(null);
      });
  };
  const next = async () => {
    if (dirty && !(await saveDraft("Draft saved."))) return;
    setSection(SECTIONS[index + 1]!.id);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty) void saveDraft("Draft saved.");
  };
  /** Required entries still empty in a step (QPA as of the last save). */
  const missing = (id: SectionId) =>
    SPEC_GROUPS.filter((g) => SECTIONS.find((x) => x.id === id)!.groups.includes(g.title))
      .flatMap((g) => g.fields)
      .filter((f) => f.required && !(values[f.key] ?? "").trim()).length + (id === "material" ? draft.qpa.filter((l) => l.source === "MISSING").length : 0);

  return (
    <Card>
      {(!draft.artwork.current || (draft.component && !draft.component.current)) && (
        <div className="edge mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-warning-soft p-3 text-sm text-warning">
          <span>The Parent Code has newer artwork or Component Codes than this draft.</span>
          {manage && (
            <Button size="sm" icon={<RefreshCw className="size-4" />} loading={save.isPending} onClick={() => void saveDraft("Draft now uses the latest artwork and Component Codes.", { refreshRevisions: true })}>
              Use the latest
            </Button>
          )}
        </div>
      )}
      <form onSubmit={submit} noValidate>
        <nav aria-label="Master Card sections" className="relative mb-6 overflow-x-auto pb-1.5">
          <ol className="flex min-w-max gap-2 xl:grid xl:min-w-0 xl:grid-cols-5">
            {SECTIONS.map((sec, i) => {
              const on = section === sec.id;
              const bad = errorSections.has(sec.id);
              const left = missing(sec.id);
              return (
                <li key={sec.id} className="w-44 xl:w-auto">
                  <button
                    type="button"
                    onClick={() => setSection(sec.id)}
                    aria-current={on ? "step" : undefined}
                    className={cn("edge flex size-full flex-col rounded-md px-3 py-2 text-left", on ? "bg-action text-on-fill" : "bg-surface hover:bg-surface-2")}
                  >
                    <span className="text-sm font-bold">
                      {i + 1}. {sec.label}
                    </span>
                    <span className={cn("text-xs", !on && (bad ? "font-semibold text-danger" : left ? "font-semibold text-warning" : "text-muted"))}>{bad ? "Check this step" : left ? `${left} to fill in` : sec.hint}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="space-y-5">
          {section === "header" && (
            <div className="space-y-2">
              <Facts items={headerFacts(p, draft)} />
              {manage && can("bom.material.manage") && <NmiField p={p} />}
              <p className="text-xs text-muted">Prepared by is who started the draft, approved by is who releases it.</p>
            </div>
          )}
          {section === "material" && <BomDetailEditor draft={draft} s={structs} field={field} disabled={!manage} />}
          {current.groups.map((title) => {
            const g = SPEC_GROUPS.find((x) => x.title === title);
            return g ? renderGroup(g) : null;
          })}
          {section === "material" && <DieEditor draft={draft} s={structs} field={field} disabled={!manage} />}

          {section === "process" && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Routine code" hint="New Job Orders for this part follow this routine." error={field("routineId")}>
                {(props) => (
                  <Select {...props} value={routineId} onChange={(e) => setRoutineId(e.target.value)} disabled={!manage}>
                    <option value="">Not set</option>
                    {routines.data
                      ?.filter((r) => r.status === "ACTIVE" || r.id === routineId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.code} – {r.steps.map((s) => s.process.name).join(" → ")}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <div>
                <p className="mb-1 text-sm">Process</p>
                <p className="py-2 text-sm font-medium">{steps.map((x) => x.process).join(" → ") || "—"}</p>
              </div>
              </div>
              <ProcessEditor steps={steps} s={structs} field={field} disabled={!manage} />
            </>
          )}

          {section === "release" && (
            <>
              <Field label="What changed" hint="Shown in the revision list and the audit trail." error={field("changeNote")}>
                {(props) => <Input {...props} value={changeNote} onChange={(e) => setChangeNote(e.target.value)} disabled={!manage} />}
              </Field>
              {draft.releaseProblems.length > 0 ? (
                <div className="edge rounded-md bg-warning-soft p-4 text-sm text-warning">
                  <p className="mb-2 flex items-center gap-2 font-bold">
                    <AlertTriangle className="size-4 shrink-0" /> Complete these before you release
                  </p>
                  <ul className="space-y-1.5">
                    {draft.releaseProblems.map((x) => {
                      const to = sectionOfProblem(x);
                      return (
                        <li key={x} className="flex flex-wrap items-center gap-x-3">
                          <span>{x}</span>
                          {to === "release" ? null : to ? (
                            <button type="button" className="font-semibold underline underline-offset-2" onClick={() => setSection(to)}>
                              Go to {SECTIONS.find((y) => y.id === to)!.label}
                            </button>
                          ) : (
                            <Link to={`/bom/${p.fatherCode.id}`} className="font-semibold underline underline-offset-2">
                              Open the Parent Code
                            </Link>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : (
                <p className="edge flex items-center gap-2 rounded-md bg-success-soft p-4 text-sm font-semibold text-success">
                  <CheckCircle2 className="size-4 shrink-0" /> {dirty ? "Save your changes, then release." : "Everything required is filled in. Ready to release."}
                </p>
              )}
              <CardApproval p={p} card={draft} />
              {manage && (
                <div className="flex flex-wrap gap-2">
                  {p.released && <Button onClick={() => setCompare((c) => !c)}>{compare ? "Hide comparison" : `Compare with ${rev(p.released.revisionNo)}`}</Button>}
                  {can("bom.mastercard.release") && (
                    <Button variant="primary" disabled={draft.releaseProblems.length > 0 || dirty} onClick={() => setConfirm("release")}>
                      Release {rev(draft.revisionNo)}
                    </Button>
                  )}
                  <div className="flex-1" />
                  <Button variant="ghost" className="text-danger" onClick={() => setConfirm("discard")}>
                    Discard draft
                  </Button>
                </div>
              )}
              {compare && p.released && <CompareView from={p.released} to={{ ...draft, spec: buildSpec() as CardSpec }} />}
            </>
          )}
        </div>

        {/* Sticky action bar: going on saves what changed. */}
        <div className="edge-t sticky bottom-0 z-10 -mx-4 mt-6 -mb-4 flex flex-wrap items-center gap-3 rounded-b-md bg-surface px-4 py-3">
          <Button disabled={index === 0} onClick={() => setSection(SECTIONS[index - 1]!.id)}>
            Back
          </Button>
          {manage && (
            <span className="text-sm text-muted" aria-live="polite">
              {dirty ? "Unsaved changes" : "All changes saved"}
            </span>
          )}
          <div className="flex-1" />
          {manage && (
            <Button type="submit" disabled={!dirty} loading={save.isPending}>
              Save draft
            </Button>
          )}
          {index < SECTIONS.length - 1 && (
            <Button variant="primary" disabled={save.isPending} onClick={() => void next()}>
              {dirty ? "Save and continue" : "Continue"}
            </Button>
          )}
        </div>
      </form>
      <ConfirmDialog
        open={blocker.state === "blocked"}
        title="Leave without saving?"
        message="The changes you made since the last save will be lost."
        confirmLabel="Leave"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onClose={() => blocker.reset?.()}
      />
      <ConfirmDialog
        open={confirm === "release"}
        title={`Release Master Card ${rev(draft.revisionNo)}?`}
        message={`New Production Job Orders for ${p.productCode} will use it${p.released ? ` instead of ${rev(p.released.revisionNo)}` : ""}. Orders already created keep their revision. A released revision can't be edited.`}
        confirmLabel="Release"
        busy={release.isPending}
        onConfirm={() => finish(release.mutateAsync(undefined), `Master Card ${rev(draft.revisionNo)} released.`)}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === "discard"}
        title={`Discard draft ${rev(draft.revisionNo)}?`}
        message="The draft is deleted. Released revisions are not affected."
        confirmLabel="Discard"
        tone="danger"
        busy={discard.isPending}
        onConfirm={() => finish(discard.mutateAsync(undefined), "Draft discarded.")}
        onClose={() => setConfirm(null)}
      />
    </Card>
  );
}

function CompareView({ from, to }: { from: CardView; to: CardView }) {
  const lines: { label: string; before: string; after: string }[] = [];
  if (from.artwork.revisionNo !== to.artwork.revisionNo)
    lines.push({
      label: "Artwork",
      before: rev(from.artwork.revisionNo),
      after: rev(to.artwork.revisionNo),
    });
  if ((from.component?.revisionNo ?? 0) !== (to.component?.revisionNo ?? 0))
    lines.push({
      label: "BOM",
      before: from.component ? rev(from.component.revisionNo) : "—",
      after: to.component ? rev(to.component.revisionNo) : "—",
    });
  if ((from.routine?.id ?? "") !== (to.routine?.id ?? ""))
    lines.push({
      label: "Routing",
      before: from.routine?.code ?? "—",
      after: to.routine?.code ?? "—",
    });
  for (const g of SPEC_GROUPS)
    for (const f of g.fields) {
      const a = specValue(f, from.spec[f.key]);
      const b = specValue(f, to.spec[f.key]);
      if (a !== b) lines.push({ label: f.label, before: a, after: b });
    }
  return (
    <div className="rounded-md bg-info-soft p-3 text-sm">
      <p className="mb-2 font-medium text-info">
        Changes from {rev(from.revisionNo)} to this draft{" "}
        {lines.length === 0 && "· none"}
      </p>
      <ul className="space-y-1">
        {lines.map((l) => (
          <li key={l.label} className="flex flex-wrap gap-x-2">
            <span className="text-muted">{l.label}:</span>
            <span className="line-through decoration-danger">{l.before}</span>
            <span>→</span>
            <span className="font-medium">{l.after}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Other tabs
// ---------------------------------------------------------------------------

const fieldsOf = (title: string) => SPEC_GROUPS.find((g) => g.title === title)!.fields;

/** AFRF-CS, read-only. */
function SpecView({ card }: { card: CardView }) {
  const { spec } = card;
  return (
    <Card title="Product Specification">
      <dl className="grid gap-x-8 gap-y-4 md:grid-cols-2">
        {fieldsOf("Product Specification").map((f) => (
          <div key={f.key} className="min-w-0">
            <dt className="text-xs text-muted">{f.label}</dt>
            <dd className="font-medium break-words whitespace-pre-line">
              {specValue(f, spec[f.key])}
              {f.kind === "winding" && spec.winding && <WindingIcon position={Number(spec.winding)} className="mt-2 h-32 w-auto rounded-md border border-line bg-white p-1" />}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Material Spec (BOM detail + Die Cut Spec), Process Detail
// ---------------------------------------------------------------------------

const SOURCE_TONE = { MANUAL: "info", CALCULATED: "success", BOM: "neutral", MISSING: "danger" } as const;
const SOURCE_LABEL = { MANUAL: "Manual QPA", CALCULATED: "Calculated", BOM: "BOM quantity", MISSING: "Missing" } as const;
const fmtQpa = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 6 }));

/** Die Cut Spec: what is entered, else what the die gives. */
function DieSpecView({ card }: { card: CardView }) {
  const d = card.dieSpec;
  return (
    <Card title="Die Cut Spec">
      <Facts
        items={[
          ["Die cut code", card.die?.code ?? "—"],
          ["Sample count", card.spec.sampleCount ?? "—"],
          ["Feed length", d.feedLengthMm != null ? `${d.feedLengthMm} mm` : "—"],
          ["Feed UPS", d.feedUps != null ? `${d.feedUps} UPS` : "—"],
          ["QPA", d.qpa != null ? `${fmtQpa(d.qpa)} mm` : "—"],
          ["Actual UPS", d.actualUps != null ? `${d.actualUps} UPS` : "—"],
        ]}
      />
    </Card>
  );
}

function QpaTable({ lines }: { lines: QpaLine[] }) {
  if (!lines.length) return <p className="py-4 text-center text-sm text-muted">The Parent Code has no Component Codes yet.</p>;
  return (
    <ul className="divide-y divide-line">
      {lines.map((l) => (
        <li key={l.sonCode} className="py-2.5 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1 basis-56">
              <span className="block font-semibold">{l.materialDescription}</span>
              <span className="text-xs text-muted">
                {l.materialCode}, Component Code {l.sonCode}
              </span>
            </span>
            <span className="font-medium tabular-nums">
              QPA {fmtQpa(l.qpa)} {l.uom}
            </span>
            <Badge tone={SOURCE_TONE[l.source]}>{SOURCE_LABEL[l.source]}</Badge>
          </div>
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer text-muted">How this was worked out</summary>
            <p className="mt-1 rounded bg-surface-2 px-2 py-1 font-mono">{l.formula}</p>
            <p className="mt-1 text-muted">
              BOM quantity {l.bomQty ?? "—"}.
              {l.manualQpa != null && l.calculated != null ? ` Calculated ${fmtQpa(l.calculated)}, replaced by the Manual QPA.` : ""}
            </p>
          </details>
        </li>
      ))}
    </ul>
  );
}

const Th = ({ children, right }: { children: ReactNode; right?: boolean }) => <th className={cn("px-2 py-2", right && "text-right")}>{children}</th>;
const Num = ({ v }: { v: number | null | undefined }) => <td className="px-2 py-2 text-right tabular-nums">{v ?? "—"}</td>;

/** Read-only Process Detail of a card. */
function ProcessView({ card }: { card: CardView }) {
  const cats = useMachineCategories();
  const machines = useMachines();
  const catName = (id?: string | null) => cats.data?.find((c) => c.id === id)?.code ?? "—";
  const machineName = (id?: string | null) => machines.data?.find((m) => m.id === id)?.code ?? "—";
  const steps = card.routine?.stepDetail ?? [];
  const { spec } = card;
  const printing = printingValues(spec);
  const detail = new Map((spec.processDetail ?? []).map((r) => [r.seq, r]));
  return (
    <div className="space-y-5">
      <Card title="Process Detail">
        <Facts
          items={[
            ["Routine code", card.routine?.code ?? "—"],
            ["Process", steps.map((x) => x.process).join(" → ") || "—"],
          ]}
        />
        {steps.length > 0 && (
          <div className="relative mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <Th>Seq no.</Th>
                  <Th>Process</Th>
                  <Th>Machine category</Th>
                  <Th>Default machine</Th>
                  <Th right>Setup time (mins)</Th>
                  <Th right>Output per press</Th>
                  <Th right>No. of print</Th>
                  <Th right>Speed time</Th>
                  <Th>Speed UOM</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {steps.map((st) => {
                  const r = detail.get(st.seq);
                  return (
                    <tr key={st.seq}>
                      <td className="px-2 py-2">{st.seq}</td>
                      <td className="px-2 py-2">{st.process}</td>
                      <td className="px-2 py-2">{catName(r?.machineCategoryId)}</td>
                      <td className="px-2 py-2">{machineName(r?.defaultMachineId)}</td>
                      <Num v={r?.setupMins} />
                      <Num v={r?.outputPerPress} />
                      <Num v={r?.noOfPrint} />
                      <Num v={r?.speed} />
                      <td className="px-2 py-2">{r?.speedUom ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="Printing machine">
        <div className="grid gap-6 lg:grid-cols-2">
          <table className="w-full self-start text-left text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <Th>No.</Th>
                <Th>Machine category</Th>
                <Th>Machine code</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[0, 1, 2].map((i) => (
                <tr key={i}>
                  <td className="px-2 py-2">{i + 1}</td>
                  <td className="px-2 py-2">{catName(spec.printingMachines?.[i]?.machineCategoryId)}</td>
                  <td className="px-2 py-2">{machineName(spec.printingMachines?.[i]?.machineId)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Facts
            items={[
              ["No. of print", printing.noOfPrint || "—"],
              ["Setup time (mins)", printing.setupMins || "—"],
              ["Output per press", printing.outputPerPress || "—"],
              ["Speed time", printing.speed ? `${printing.speed} ${printing.speedUom}`.trim() : "—"],
            ]}
          />
        </div>
      </Card>
    </div>
  );
}

/** Read-only Material Spec: what one label uses and the die. */
function MaterialSpecView({ card }: { card: CardView }) {
  return (
    <div className="space-y-5">
      <Card title="BOM Detail">
        <QpaTable lines={card.qpa} />
      </Card>
      <DieSpecView card={card} />
    </div>
  );
}

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
type ProcRow = StepValues & { seq: number };

/** Draft editors for the structured parts of the card; parent keeps the state. */
function useCardStructures(draft: CardView, routineSteps: { seq: number }[]) {
  const [bom, setBom] = useState(() => {
    const saved = new Map((draft.spec.bomDetail ?? []).map((b) => [b.sonCode, b.manualQpa]));
    return draft.qpa.map((l) => ({ sonCode: l.sonCode, manualQpa: saved.get(l.sonCode) == null ? "" : String(saved.get(l.sonCode)) }));
  });
  const procFrom = (steps: { seq: number }[], prev: ProcRow[] = []): ProcRow[] =>
    steps.map(({ seq }) => prev.find((r) => r.seq === seq) ?? { seq, ...stepValues(draft.spec.processDetail?.find((r) => r.seq === seq)) });
  const [proc, setProc] = useState<ProcRow[]>(() => procFrom(routineSteps));
  const [printing, setPrinting] = useState<PrintingValues>(() => printingValues(draft.spec));
  const [dieCutId, setDieCutId] = useState(draft.spec.dieCutId ?? "");
  const build = () => ({
    ...(dieCutId ? { dieCutId } : {}),
    bomDetail: bom.map((b) => ({ sonCode: b.sonCode, manualQpa: numOrNull(b.manualQpa) })).filter((b) => b.manualQpa != null),
    processDetail: buildProcess(proc),
    ...buildPrinting(printing),
  });
  return { bom, setBom, proc, setProc, resetProc: (steps: { seq: number }[]) => setProc((p) => procFrom(steps, p)), printing, setPrinting, dieCutId, setDieCutId, build };
}

type EditorProps = { s: ReturnType<typeof useCardStructures>; field: (p: string) => string | undefined; disabled: boolean };

function BomDetailEditor({ draft, s, field, disabled }: EditorProps & { draft: CardView }) {
  const qpaOf = new Map(draft.qpa.map((l) => [l.sonCode, l]));
  /** Where each filled-in row lands in what is sent (empty rows are left out). */
  const sent = s.bom.filter((r) => r.manualQpa.trim()).map((r) => r.sonCode);
  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="mb-2 text-[0.9375rem] font-semibold">BOM Detail</legend>
      {!s.bom.length && <p className="text-sm text-muted">The Parent Code has no Component Codes yet.</p>}
      <ul className="divide-y divide-line">
        {s.bom.map((r, i) => {
          const l = qpaOf.get(r.sonCode)!;
          return (
            <li key={r.sonCode} className="grid items-end gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <div className="min-w-0 text-sm">
                <p className="text-xs text-muted">Material</p>
                <p className="font-semibold">
                  {l.materialCode} <span className="font-normal">{l.materialDescription}</span>
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="font-medium tabular-nums">
                    QPA {fmtQpa(l.qpa)} {l.uom}
                  </span>
                  <Badge tone={SOURCE_TONE[l.source]}>{SOURCE_LABEL[l.source]}</Badge>
                </p>
                <p className="mt-1 font-mono text-xs break-words text-muted">{l.formula}</p>
              </div>
              <Field label={`Manual QPA (${l.uom})`} error={field(`spec.bomDetail.${sent.indexOf(r.sonCode)}.manualQpa`)}>
                {(props) => <Input {...props} inputMode="decimal" value={r.manualQpa} disabled={disabled} onChange={(e) => s.setBom((rows) => rows.map((x, j) => (j === i ? { ...x, manualQpa: e.target.value } : x)))} />}
              </Field>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted">QPA is worked out again when the draft is saved. Cores and cartons use the pcs per roll and rolls per pack in Part Master.</p>
    </fieldset>
  );
}

function DieEditor({ draft, s, field, disabled }: EditorProps & { draft: CardView }) {
  return (
    <div className="grid items-start gap-3 sm:grid-cols-2">
      <DieCutField error={field("spec.dieCutId")} hint="Feed length and Feed UPS come from the die when left empty above." value={s.dieCutId} disabled={disabled} onChange={s.setDieCutId} />
      <div className="text-sm">
        <p className="mb-1">QPA</p>
        <p className="font-semibold tabular-nums">{draft.dieSpec.qpa != null ? `${fmtQpa(draft.dieSpec.qpa)} mm` : "—"}</p>
        <p className="mt-1 text-xs text-muted">{draft.dieSpec.formula}</p>
      </div>
    </div>
  );
}

function ProcessEditor({ steps, s, field, disabled }: EditorProps & { steps: { seq: number; processId: string; process: string }[] }) {
  const filled = buildProcess(s.proc).map((r) => r.seq);
  return (
    <div className="space-y-5">
      <fieldset className="min-w-0 space-y-3">
        <legend className="mb-2 text-[0.9375rem] font-semibold">Process Detail</legend>
        {steps.length ? <p className="max-w-prose text-sm text-muted">{MACHINE_NOTE}</p> : <p className="text-sm text-muted">Choose a routine code to fill in its processes.</p>}
        <ul className="space-y-3">
          {s.proc.map((r) => {
            const step = steps.find((x) => x.seq === r.seq);
            return (
              <li key={r.seq} className="rounded-md border border-line p-3">
                <p className="mb-2 text-sm font-medium">
                  {r.seq}. {step?.process}
                </p>
                <ProcessStepFields
                  processId={step?.processId}
                  value={r}
                  path={`spec.processDetail.${filled.indexOf(r.seq)}`}
                  field={field}
                  disabled={disabled}
                  onChange={(v) => s.setProc((rows) => rows.map((x) => (x.seq === r.seq ? { ...v, seq: r.seq } : x)))}
                />
              </li>
            );
          })}
        </ul>
      </fieldset>
      <PrintingMachineFields value={s.printing} onChange={s.setPrinting} field={field} disabled={disabled} />
    </div>
  );
}

function OrdersView({ p }: { p: ProductDetail }) {
  return (
    <Card title="Production Job Orders">
      {p.orders.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted">
          No Production Job Orders yet
          {p.released ? "." : ". Release a Master Card first."}
        </p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {p.orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-3 py-2">
              <Link
                to={`/planning/production-job-order/${o.id}`}
                className="font-medium text-primary hover:underline"
              >
                {o.pjoNo}
              </Link>
              <span className="tabular-nums text-muted">
                {o.orderQty} {o.uom}
              </span>
              {o.cardRevisionNo && (
                <Badge
                  tone={
                    o.cardRevisionNo === p.currentCardRevNo ? "info" : "warning"
                  }
                >
                  Master Card {rev(o.cardRevisionNo)}
                </Badge>
              )}
              <span className="text-muted">{formatDate(o.requiredDate)}</span>
              <span className="flex-1" />
              <StatusBadge kind="pjo" value={o.status} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function HistoryView({ id }: { id: string }) {
  const history = useProductHistory(id, true);
  if (history.isPending) return <LoadingState />;
  if (history.error)
    return (
      <ErrorState
        error={history.error}
        onRetry={() => void history.refetch()}
      />
    );
  return (
    <Card title="History">
      {history.data.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted">
          No changes recorded.
        </p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {history.data.map((h) => (
            <li key={h.id} className="py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{humanize(h.action)}</span>
                <span className="text-muted">
                  {formatDateTime(h.occurredAt)} · {h.userName ?? "System"}
                </span>
              </div>
              {h.remarks && <p className="text-muted">{h.remarks}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}


/** Releases a revision that was frozen for a sample, as it is. */
function SampleReleaseButton({ p, card }: { p: ProductDetail; card: CardView }) {
  const { can } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const release = useProductMutation(() => api.post(`/products/${p.id}/cards/${card.id}/release`));
  if (!can("bom.mastercard.release")) return null;
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        Release {rev(card.revisionNo)}
      </Button>
      <ConfirmDialog
        open={open}
        title={`Release Master Card ${rev(card.revisionNo)}?`}
        message={`New Production Job Orders for ${p.productCode} will use it${p.released ? ` instead of ${rev(p.released.revisionNo)}` : ""}, exactly as it was frozen for the sample${card.goldenSample ? " that was approved" : ""}. Orders already created keep their revision.`}
        confirmLabel="Release"
        busy={release.isPending}
        onConfirm={() => release.mutate(undefined, { onSuccess: () => (toast.success(`Master Card ${rev(card.revisionNo)} released.`), setOpen(false)), onError: toast.error })}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
