import { AlertTriangle, CheckCircle2, ChevronRight, FilePlus2, RefreshCw } from "lucide-react";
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
import { useDieCuts } from "@/modules/master-data/api";
import { PrintDocumentButton } from "@/modules/documents/print-dialog";
import { fileUrl, rev, type FileInfo } from "./api";
import { categoriesFor, useMachineCategories, useMachines, useRoutines } from "@/modules/planning/api";
import { CustomerCodeOptions, EndUserOptions } from "@/modules/master-data/reference-pickers";
import { ArtworkPreview, ArtworkThumb } from "./artwork";
import { ConversionPanel } from "./conversion-panel";
import { MaterialNeedPanel } from "./material-need";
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
import { buildColours, ColourEditor, colourRows, ColoursCard, colourText } from "./card-colours";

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
      <Hero p={p} card={shown} />
      <Tabs<Tab>
        value={tab}
        onChange={(t) => go(t)}
        tabs={[
          { id: "card", label: "Specification" },
          { id: "bom", label: "Material Spec" },
          { id: "process", label: "Process Detail" },
          { id: "orders", label: `Orders (${p.orders.length})` },
          { id: "history", label: "Revisions" },
        ]}
      />
      {tab === "card" && (shown ? <SpecView p={p} card={shown} /> : <EmptyCard text="The specification appears here once a Master Card is started." />)}
      {tab === "bom" && (shown ? <MaterialSpecView card={shown} productId={p.id} uom={p.uom} /> : <EmptyCard text="The materials appear here once a Master Card is started." />)}
      {tab === "process" && (shown ? <ProcessView card={shown} /> : <EmptyCard text="The process steps appear here once a Master Card is started." />)}
      {tab === "orders" && <OrdersView p={p} />}
      {tab === "history" && (
        <div className="space-y-5">
          <Revisions p={p} />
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

/** The label itself, its size as on a drawing, its codes and its process route. */
function Hero({ p, card }: { p: ProductDetail; card: CardView | null }) {
  const s: CardSpec = card?.spec ?? {};
  const facts: [string, ReactNode][] = [
    ["Customer", s.customerCode ?? p.customerName ?? "—"],
    ["Customer part code", s.customerPartCode ?? p.customerPartNo ?? "—"],
    ["NMI No.", p.part.nmiNo ?? "—"],
    ["Part code", <TextLink key="p" to={`/master-data/part-master/${p.part.id}`}>{p.productCode}</TextLink>],
    ["Artwork No.", <TextLink key="f" to={`/bom/${p.fatherCode.id}`}>{p.fatherCode.fatherCode}</TextLink>],
    ["Unit", p.uom],
  ];
  return (
    <section className="edge lift mb-6 grid min-w-0 overflow-hidden rounded-lg bg-surface lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <LabelDrawing file={card?.artwork.file ?? p.artworkFile} widthMm={s.labelWidthMm} heightMm={s.labelHeightMm} />
      <div className="min-w-0 space-y-5 p-5">
        <div className="flex flex-wrap items-center gap-2">
          {p.status !== "ACTIVE" ? <Badge>Inactive</Badge> : p.released ? <Badge tone="success">Ready for production</Badge> : <Badge tone="warning">Not released yet</Badge>}
          {card && (
            <span className="text-sm text-muted">
              Master Card {rev(card.revisionNo)}
              {card.releasedAt ? `, released ${formatDate(card.releasedAt)}${card.releasedBy ? ` by ${card.releasedBy}` : ""}` : card.status === "SAMPLE" ? ", frozen for a sample" : ", draft"}
              {card.goldenSample && <Badge tone="success" className="ml-2">Approved sample</Badge>}
            </span>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 xl:grid-cols-3">
          {facts.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="font-semibold break-words">{v}</dd>
            </div>
          ))}
        </dl>
        <div>
          <p className="mb-2 text-xs text-muted">How it is made{card?.routine ? ` (${card.routine.code})` : ""}</p>
          {card?.routine ? (
            <ol className="flex flex-wrap items-center gap-y-2">
              {card.routine.steps.map((x, i) => (
                <li key={i} className="flex items-center">
                  {i > 0 && <ChevronRight className="mx-1 size-4 text-muted" aria-hidden />}
                  <span className="edge rounded-md bg-primary-soft px-2.5 py-1 text-sm font-semibold text-text">
                    {i + 1}. {x}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm">No routing chosen.</p>
          )}
        </div>
      </div>
    </section>
  );
}

const TextLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link to={to} className="text-primary underline underline-offset-2">
    {children}
  </Link>
);

/** Artwork with its width and height marked like on a technical drawing. */
function LabelDrawing({ file, widthMm, heightMm }: { file: FileInfo | null; widthMm?: number; heightMm?: number }) {
  return (
    <div className="grid min-w-0 place-items-center border-edge bg-surface-2 p-5 max-lg:border-b-(length:--edge-w) lg:border-r-(length:--edge-w)">
      <div className="grid max-w-full grid-cols-[auto_minmax(0,1fr)] gap-2 text-sm font-semibold tabular-nums">
        {heightMm ? (
          <div className="flex flex-col items-center gap-1">
            <span className="w-px flex-1 bg-text" />
            <span className="rotate-180 [writing-mode:vertical-rl]">{heightMm} mm</span>
            <span className="w-px flex-1 bg-text" />
          </div>
        ) : (
          <span />
        )}
        {file?.previewKind === "image" ? (
          <a href={fileUrl(file.id)} target="_blank" rel="noreferrer" title="Open the artwork" className="min-w-0">
            <img src={fileUrl(file.id)} alt={`Artwork ${file.originalName}`} className="max-h-64 w-auto max-w-full object-contain" />
          </a>
        ) : file?.previewKind === "pdf" ? (
          <div className="w-72 max-w-full font-normal">
            <ArtworkPreview file={file} height="h-56" />
          </div>
        ) : (
          <ArtworkThumb file={file} className="h-40 w-56 max-w-full" />
        )}
        {widthMm ? (
          <div className="col-start-2 flex items-center gap-2">
            <span className="h-px flex-1 bg-text" />
            {widthMm} mm
            <span className="h-px flex-1 bg-text" />
          </div>
        ) : null}
      </div>
    </div>
  );
}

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

type SectionId = "header" | "afrf" | "spec" | "material" | "process" | "release";
/** The Master Card draft form, split into steps. `groups` are SPEC_GROUPS titles. */
const SECTIONS: { id: SectionId; label: string; hint: string; groups: string[] }[] = [
  { id: "header", label: "Header", hint: "Customer and tooling", groups: ["Header", "Tooling and customer"] },
  { id: "afrf", label: "AFRF-CS", hint: "Direction, packing", groups: ["AFRF-CS"] },
  { id: "spec", label: "Label & delivery", hint: "Size, print and roll", groups: ["Label", "Print and finishing", "Delivery"] },
  { id: "material", label: "Material Spec", hint: "Die and quantities", groups: ["Die Cut Spec"] },
  { id: "process", label: "Process Detail", hint: "Route and machines", groups: [] },
  { id: "release", label: "Review & release", hint: "Check, then release", groups: [] },
];
/** Which section a server field path belongs to (for error dots and jumping). */
function sectionOfPath(path: string): SectionId | null {
  if (path === "routineId" || path.startsWith("spec.processDetail") ) return "process";
  if (path === "changeNote") return "release";
  if (path.startsWith("spec.colourSpec")) return "spec";
  if (path.startsWith("spec.bomDetail") || path === "spec.dieCutId") return "material";
  const key = path.replace(/^spec\./, "").split(".")[0];
  const group = SPEC_GROUPS.find((g) => g.fields.some((x) => x.key === key))?.title;
  return group ? (SECTIONS.find((x) => x.groups.includes(group))?.id ?? null) : null;
}

/** The step that fixes a release problem; null = the Parent Code's Component Codes. */
function sectionOfProblem(text: string): SectionId | null {
  if (text.startsWith("QPA")) return "material";
  if (text.startsWith("Colour ")) return "spec";
  if (text.startsWith("Customer approval")) return "release";
  const t = text.toLowerCase();
  const group = SPEC_GROUPS.find((g) => g.fields.some((x) => x.required && (t.startsWith(x.label.toLowerCase()) || (x.key === "winding" && t.includes("winding")))));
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
  const [colours, setColours] = useState(() => colourRows(draft));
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
    return { ...spec, ...structs.build(), colourSpec: buildColours(colours) };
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
          <ol className="flex min-w-max gap-2 xl:grid xl:min-w-0 xl:grid-cols-6">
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
          {current.groups.map((title) => {
            const g = SPEC_GROUPS.find((x) => x.title === title);
            return g ? renderGroup(g) : null;
          })}

          {section === "spec" && <ColourEditor rows={colours} setRows={setColours} field={field} disabled={!manage} />}

          {section === "material" && <MaterialSpecEditor draft={draft} steps={steps} s={structs} field={field} disabled={!manage} />}

          {section === "process" && (
            <>
              <Field label="Routing (Routine Code)" hint="From Routine Master. New Job Orders for this part use it as their process route; its steps appear below." error={field("routineId")}>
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
              {compare && p.released && <CompareView from={p.released} to={{ ...draft, spec: buildSpec() as CardSpec }} colours={colours.map((c) => ({ name: c.name, standard: c.standard?.label.split(" – ")[0], anilox: c.anilox }))} />}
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

function CompareView({ from, to, colours }: { from: CardView; to: CardView; colours: Parameters<typeof colourText>[0] }) {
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
  const before = colourText(from.colours.map((c) => ({ name: c.name, standard: c.standard?.code, anilox: c.anilox })));
  const after = colourText(colours);
  if (before !== after) lines.push({ label: "Colours to print", before, after });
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

const SPEC_FIELDS = new Map(SPEC_GROUPS.flatMap((g) => g.fields.map((f) => [f.key, f] as const)));
/** Read-only specification by the question it answers, not by owning record. */
const SPEC_VIEW: { title: string; keys: (keyof CardSpec)[] }[] = [
  { title: "Label", keys: ["labelWidthMm", "labelHeightMm", "shape", "cornerRadiusMm", "across", "gapAcrossMm", "gapAroundMm", "endUser"] },
  { title: "Print and tooling", keys: ["printMethod", "colours", "varnish", "finishing", "dieRef", "plateRef", "afrfMaterial", "afrfColor", "afrfForm", "supplierCode"] },
  { title: "Roll and carton", keys: ["winding", "printingDirection", "coreMm", "labelsPerRoll", "maxRollDiameterMm", "rollsPerCarton"] },
];
const INSTRUCTIONS: (keyof CardSpec)[] = ["customerRequirements", "specialInstruction", "packingInstruction", "afrfDetail", "afrfRemark"];

function SpecView({ p, card }: { p: ProductDetail; card: CardView }) {
  const { spec } = card;
  const has = (k: keyof CardSpec) => spec[k] !== undefined && spec[k] !== null && spec[k] !== "";
  const notes = INSTRUCTIONS.filter(has);
  return (
    <div className="space-y-5">
      {notes.length > 0 && (
        <Card title="Instructions for this label">
          <dl className="grid gap-x-8 gap-y-4 md:grid-cols-2">
            {notes.map((k) => (
              <div key={k} className="min-w-0">
                <dt className="text-xs text-muted">{SPEC_FIELDS.get(k)!.label}</dt>
                <dd className="break-words whitespace-pre-line">{String(spec[k])}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
      <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {SPEC_VIEW.map((g) => {
          const empty = g.keys.filter((k) => !has(k) && k !== "printingDirection");
          return (
            <Card key={g.title} title={g.title}>
              {g.keys.includes("winding") && spec.winding && (
                <div className="mb-1 flex items-center gap-3 border-b border-line pb-3">
                  <WindingIcon position={Number(spec.winding)} className="h-28 w-auto shrink-0 rounded-md border border-line bg-white p-1" />
                  <div className="min-w-0 text-sm">
                    <p className="text-muted">Printing direction</p>
                    <p className="font-semibold">{specValue(SPEC_FIELDS.get("winding")!, spec.winding)}</p>
                  </div>
                </div>
              )}
              <dl className="divide-y divide-line text-sm">
                {g.title === "Print and tooling" && card.die && <SpecRow label="Die Cut Code" value={card.die.code} />}
                {g.keys
                  .filter((k) => k !== "winding" && has(k))
                  .map((k) => (
                    <SpecRow key={k} label={SPEC_FIELDS.get(k)!.label} value={specValue(SPEC_FIELDS.get(k)!, spec[k])} />
                  ))}
              </dl>
              {empty.length > 0 && <p className="mt-3 text-xs text-muted">Not filled in: {empty.map((k) => SPEC_FIELDS.get(k)!.label).join(", ")}</p>}
            </Card>
          );
        })}
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <ColoursCard card={card} />
        <CardApproval p={p} card={card} />
      </div>
    </div>
  );
}

const SpecRow = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-baseline justify-between gap-4 py-2">
    <dt className="shrink-0 text-muted">{label}</dt>
    <dd className="min-w-0 text-right font-medium break-words">{value}</dd>
  </div>
);

// ---------------------------------------------------------------------------
// Material Spec (BOM detail + Die Cut Spec + QPA), Process Detail
// ---------------------------------------------------------------------------

const SOURCE_TONE = { MANUAL: "info", CALCULATED: "success", BOM: "neutral", MISSING: "danger" } as const;
const SOURCE_LABEL = { MANUAL: "Manual QPA", CALCULATED: "Calculated", BOM: "BOM quantity", MISSING: "Missing" } as const;
const fmtQpa = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 6 }));

/** Die Cut Spec with the UPS / feed working, and the QPA rule list. */
function DieSpecBlock({ card }: { card: CardView }) {
  const d = card.dieSpec;
  return (
    <div className="edge rounded-md bg-surface p-4 text-sm">
      <p className="mb-3 font-semibold">Die Cut Spec</p>
      <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[9rem_1fr_9rem_1fr]">
        <dt className="text-muted">Die Cut Code</dt>
        <dd>{card.die ? `${card.die.code} · ${card.die.description}` : "—"}</dd>
        <dt className="text-muted">Feed length</dt>
        <dd>
          {d.feedLengthMm != null ? `${d.feedLengthMm} mm` : "—"}
          {d.feedLengthFrom === "die repeat" && <span className="text-xs text-muted"> (from the die repeat)</span>}
        </dd>
        <dt className="text-muted">Feed UPS</dt>
        <dd>
          {d.feedUps ?? "—"}
          {d.feedUpsFormula && <span className="block text-xs text-muted">{d.feedUpsFormula}</span>}
        </dd>
        <dt className="text-muted">Actual UPS</dt>
        <dd>{d.actualUps ?? "—"}</dd>
        <dt className="text-muted">Sample count</dt>
        <dd>{card.spec.sampleCount ?? "—"}</dd>
        <dt className="text-muted">QPA (web per label)</dt>
        <dd>{d.qpa != null ? `${fmtQpa(d.qpa)} mm` : "—"}</dd>
      </dl>
      <p className="mt-2 rounded bg-surface-2 px-2 py-1 font-mono text-xs">{d.formula}</p>
    </div>
  );
}

function QpaRules() {
  return (
    <details className="rounded-md bg-surface-2 p-3 text-xs">
      <summary className="cursor-pointer font-semibold">How QPA is calculated (check with the customer)</summary>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>QPA = quantity of the part used by 1 finished label (1 PCS), in the part's unit.</li>
        <li>Feed length = web travel per die repeat (default: the die's repeat). Feed UPS = die across × around; Actual UPS defaults to Feed UPS.</li>
        <li>
          Web parts in m²: <span className="font-mono">width (mm) × feed length (mm) ÷ actual UPS ÷ 1,000,000</span>. Width = the line width here, else the part's width in Part Master.
        </li>
        <li>
          Web parts in m: <span className="font-mono">feed length (mm) ÷ actual UPS ÷ 1,000</span>.
        </li>
        <li>
          Cores: <span className="font-mono">1 ÷ labels per roll</span>. Packaging: <span className="font-mono">1 ÷ (labels per roll × rolls per carton)</span>.
        </li>
        <li>Other units (ink in kg, foil rolls…): the BOM quantity. A Manual QPA always replaces the calculated value.</li>
        <li>QPA has no waste in it. The waste allowance (setup metres and running %) is set per process in Process Detail and added on the MRS.</li>
      </ul>
    </details>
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
              Width {l.widthMm ?? "—"}, length {l.lengthMm ?? "—"}, height or diameter {l.heightMm ?? "—"} mm. BOM quantity {l.bomQty ?? "—"}.
              {l.manualQpa != null && l.calculated != null ? ` Calculated ${fmtQpa(l.calculated)}, replaced by the Manual QPA.` : ""}
            </p>
          </details>
        </li>
      ))}
    </ul>
  );
}

/** Read-only Process Detail of a card. */
function ProcessView({ card }: { card: CardView }) {
  const cats = useMachineCategories();
  const catName = (id?: string | null) => cats.data?.find((c) => c.id === id)?.code ?? (id ? "—" : "Any machine");
  const steps = card.routine?.stepDetail ?? [];
  const detail = new Map((card.spec.processDetail ?? []).map((r) => [r.seq, r]));
  return (
      <Card title={card.routine ? `${card.routine.name} (${card.routine.code})` : "Process Detail"}>
        {!card.routine ? (
          <p className="py-4 text-center text-sm text-muted">No routine on this card.</p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="px-2 py-2">Seq</th>
                  <th className="px-2 py-2">Process</th>
                  <th className="px-2 py-2">Machine category</th>
                  <th className="px-2 py-2 text-right">Output / press</th>
                  <th className="px-2 py-2 text-right">No. of print</th>
                  <th className="px-2 py-2 text-right">Setup waste (m)</th>
                  <th className="px-2 py-2 text-right">Running waste</th>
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
                      <td className="px-2 py-2 text-right tabular-nums">{r?.outputPerPress ?? "—"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{r?.noOfPrint ?? "—"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{r?.setupWasteM ?? "—"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{r?.runningWastePct != null ? `${r.runningWastePct}%` : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
  );
}

/** Read-only Material Spec: what one label uses, the die, what an order needs and the unit conversion. */
function MaterialSpecView({ card, productId, uom }: { card: CardView; productId: string; uom: string }) {
  return (
    <div className="space-y-5">
      <Card title="Material used for one label (QPA)">
        <QpaTable lines={card.qpa} />
      </Card>
      <DieSpecBlock card={card} />
      <QpaRules />
      <MaterialNeedPanel key={`need-${card.id}`} productId={productId} cardId={card.id} uom={uom} />
      <ConversionPanel key={card.id} path={`/products/${productId}/cards/${card.id}/conversion`} />
    </div>
  );
}

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
const str = (v: number | null | undefined) => (v == null ? "" : String(v));

type BomRow = { sonCode: string; widthMm: string; lengthMm: string; heightMm: string; manualQpa: string; usedFromSeq: string };
type ProcRow = { seq: number; machineCategoryId: string; outputPerPress: string; noOfPrint: string; setupWasteM: string; runningWastePct: string };

/** Draft editors for the structured parts of the card; parent keeps the state. */
function useCardStructures(draft: CardView, routineSteps: { seq: number; process: string }[]) {
  const bomInit = (): BomRow[] => {
    const saved = new Map((draft.spec.bomDetail ?? []).map((b) => [b.sonCode, b]));
    return draft.qpa.map((l) => {
      const b = saved.get(l.sonCode);
      return { sonCode: l.sonCode, widthMm: str(b?.widthMm), lengthMm: str(b?.lengthMm), heightMm: str(b?.heightMm), manualQpa: str(b?.manualQpa), usedFromSeq: str(b?.usedFromSeq) };
    });
  };
  const procFrom = (steps: { seq: number }[], prev: ProcRow[] = []): ProcRow[] => {
    const saved = new Map((draft.spec.processDetail ?? []).map((r) => [r.seq, r]));
    const kept = new Map(prev.map((r) => [r.seq, r]));
    return steps.map(({ seq }) => {
      const k = kept.get(seq);
      if (k) return k;
      const r = saved.get(seq);
      return { seq, machineCategoryId: r?.machineCategoryId ?? "", outputPerPress: str(r?.outputPerPress), noOfPrint: str(r?.noOfPrint), setupWasteM: str(r?.setupWasteM), runningWastePct: str(r?.runningWastePct) };
    });
  };
  const [bom, setBom] = useState<BomRow[]>(bomInit);
  const [proc, setProc] = useState<ProcRow[]>(() => procFrom(routineSteps));
  const [dieCutId, setDieCutId] = useState(draft.spec.dieCutId ?? "");
  const build = () => ({
    ...(dieCutId ? { dieCutId } : {}),
    bomDetail: bom
      .map((b) => ({ sonCode: b.sonCode, widthMm: numOrNull(b.widthMm), lengthMm: numOrNull(b.lengthMm), heightMm: numOrNull(b.heightMm), manualQpa: numOrNull(b.manualQpa), usedFromSeq: numOrNull(b.usedFromSeq) }))
      .filter((b) => b.widthMm != null || b.lengthMm != null || b.heightMm != null || b.manualQpa != null || b.usedFromSeq != null),
    processDetail: proc
      .map((r) => ({
        seq: r.seq,
        machineCategoryId: r.machineCategoryId || null,
        outputPerPress: numOrNull(r.outputPerPress),
        noOfPrint: numOrNull(r.noOfPrint),
        setupWasteM: numOrNull(r.setupWasteM),
        runningWastePct: numOrNull(r.runningWastePct),
      }))
      .filter((r) => r.machineCategoryId || r.outputPerPress != null || r.noOfPrint != null || r.setupWasteM != null || r.runningWastePct != null),
  });
  return { bom, setBom, proc, setProc, resetProc: (steps: { seq: number }[]) => setProc((p) => procFrom(steps, p)), dieCutId, setDieCutId, build };
}

function MaterialSpecEditor({ draft, steps, s, field, disabled }: { draft: CardView; steps: { seq: number; process: string }[]; s: ReturnType<typeof useCardStructures>; field: (p: string) => string | undefined; disabled: boolean }) {
  const dies = useDieCuts({ page: 1, pageSize: 100, status: "ACTIVE" });
  const qpaOf = new Map(draft.qpa.map((l) => [l.sonCode, l]));
  const set = (i: number, k: keyof BomRow, v: string) => s.setBom((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-[0.9375rem] font-semibold">Die and materials</legend>
      <Field label="Die Cut Code" error={field("spec.dieCutId")} hint="From Die Cut Master. Feed length and Feed UPS default from the die (Die Cut Spec fields above override).">
        {(props) => (
          <Select {...props} value={s.dieCutId} disabled={disabled} onChange={(e) => s.setDieCutId(e.target.value)}>
            <option value="">No die</option>
            {dies.data?.data.map((d) => (
              <option key={d.id} value={d.id}>
                {d.code} – {d.description} ({d.labelWidthMm} × {d.labelHeightMm} mm, {d.across} × {d.around})
              </option>
            ))}
          </Select>
        )}
      </Field>
      <DieSpecBlock card={draft} />
      <p className="text-sm font-semibold">BOM Detail</p>
      {!s.bom.length && <p className="text-sm text-muted">The Parent Code has no Component Codes yet.</p>}
      <ul className="space-y-3">
        {s.bom.map((r, i) => {
          const l = qpaOf.get(r.sonCode)!;
          return (
            <li key={r.sonCode} className="rounded-md border border-line p-3">
              <div className="mb-2 flex flex-wrap items-baseline gap-x-3 text-sm">
                <span className="font-medium">{r.sonCode}</span>
                <span>{l.materialCode}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted">{l.materialDescription}</span>
                <span className="font-medium tabular-nums">
                  QPA {fmtQpa(l.qpa)} {l.uom}
                </span>
                <Badge tone={SOURCE_TONE[l.source]}>{SOURCE_LABEL[l.source]}</Badge>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    ["widthMm", "Width (mm)"],
                    ["lengthMm", "Length (mm)"],
                    ["heightMm", "Height / Ø (mm)"],
                    ["manualQpa", `Manual QPA (${l.uom})`],
                  ] as const
                ).map(([k, label]) => (
                  <Field key={k} label={label} error={field(`spec.bomDetail.${i}.${k}`)}>
                    {(props) => <Input {...props} inputMode="decimal" value={r[k]} disabled={disabled} onChange={(e) => set(i, k, e.target.value)} placeholder={k === "widthMm" && l.widthMm != null && !r.widthMm ? String(l.widthMm) : undefined} />}
                  </Field>
                ))}
                <Field label="Used from process" className="col-span-2 sm:col-span-4" error={field(`spec.bomDetail.${i}.usedFromSeq`)} hint="Waste of this process and every later one is added to the part. Not set: label stock, film and laminate count from the first process; ink, cores and cartons get no waste.">
                  {(props) => (
                    <Select {...props} value={r.usedFromSeq} disabled={disabled} onChange={(e) => set(i, "usedFromSeq", e.target.value)}>
                      <option value="">Not set</option>
                      {steps.map((st) => (
                        <option key={st.seq} value={st.seq}>
                          {st.seq}. {st.process}
                        </option>
                      ))}
                      {r.usedFromSeq && !steps.some((st) => String(st.seq) === r.usedFromSeq) && <option value={r.usedFromSeq}>Step {r.usedFromSeq} (not in the routine)</option>}
                    </Select>
                  )}
                </Field>
              </div>
              <p className="mt-2 rounded bg-surface-2 px-2 py-1 font-mono text-xs">{l.formula}</p>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted">QPA and formulas recalculate when the draft is saved.</p>
      <QpaRules />
    </fieldset>
  );
}

function ProcessEditor({ steps, s, field, disabled }: { steps: { seq: number; processId: string; process: string }[]; s: ReturnType<typeof useCardStructures>; field: (p: string) => string | undefined; disabled: boolean }) {
  const cats = useMachineCategories();
  const setP = (i: number, k: keyof ProcRow, v: string) => s.setProc((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-[0.9375rem] font-semibold">Process Detail</legend>
      {!steps.length && <p className="text-sm text-muted">Choose a routine (Routing) to fill in the process detail.</p>}
      {steps.length > 0 && <p className="max-w-prose text-sm text-muted">Choose the machine category only. Auto schedule gives each Job Order the machine in that category that finishes it earliest, using the setup time and speed in Master Data › Machine.</p>}
      <ul className="space-y-3">
        {s.proc.map((r, i) => (
          <li key={r.seq} className="rounded-md border border-line p-3">
            <p className="mb-2 text-sm font-medium">
              {r.seq}. {steps.find((x) => x.seq === r.seq)?.process}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Field className="col-span-2" label="Machine category" error={field(`spec.processDetail.${i}.machineCategoryId`)}>
                {(props) => (
                  <Select {...props} value={r.machineCategoryId} disabled={disabled} onChange={(e) => setP(i, "machineCategoryId", e.target.value)}>
                    <option value="">Any machine</option>
                    {categoriesFor(cats.data, steps.find((x) => x.seq === r.seq)?.processId, r.machineCategoryId).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} – {c.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {(
                [
                  ["outputPerPress", "Output per press"],
                  ["noOfPrint", "No. of print"],
                  ["setupWasteM", "Setup waste (m)"],
                  ["runningWastePct", "Running waste (%)"],
                ] as const
              ).map(([k, label]) => (
                <Field key={k} label={label} error={field(`spec.processDetail.${i}.${k}`)}>
                  {(props) => <Input {...props} inputMode="decimal" value={r[k]} disabled={disabled} onChange={(e) => setP(i, k, e.target.value)} />}
                </Field>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {steps.length > 0 && <p className="text-xs text-muted">Waste allowance: setup waste is metres of full web per Job Order, running waste is a % of the net quantity. The MRS adds both to the material. Leave empty for none.</p>}
    </fieldset>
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
