import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, FilePlus2, RefreshCw, ShoppingCart } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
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
  Checkbox,
  Field,
  Input,
  Select,
} from "@/components/ui";
import { api, ApiError, qs } from "@/lib/api";
import { cn, formatDate, formatDateTime, formatQty, humanize } from "@/lib/utils";
import { useFormError } from "@/lib/use-form-error";
import { useAuth } from "@/stores/auth";
import { SHOW_SAMPLE } from "@/config/features";
import { useToast } from "@/stores/toast";
import { PrintDocumentButton } from "@/modules/documents/print-dialog";
import { rev, useBom } from "./api";
import { ArtworkThumb } from "./artwork";
import { usePart } from "@/modules/master-data/api";
import { packingErrors, PartClassAndPacking, PartUom, partValues, type PartValues } from "./part-details";
import { cardColour, cardMaterial, detailValues, measurementText } from "./artwork-details";
import { useRoutines } from "@/modules/planning/api";
import { buildProcess, MACHINE_NOTE, ProcessFactsTable, ProcessStepsTable, stepValues, type StepValues } from "./card-process";
import { CARD_GRID, CardField, cardFields, ColourQuantity, DieCutEntries, FactRows, HeaderEntries, NotEntered, Num, spanClass, SpecificationEntries, Th } from "./card-fields";
import { MaterialPicker, type PickedMaterial } from "./material-picker";
import { WindingIcon } from "./winding";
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
  type SpecField,
} from "./product-api";
import { PartCodeTab } from "./bom-detail-page";
import { CardApproval } from "./approval-page";
import { CompareRevisions } from "./card-compare";

type Tab = "card" | "bom" | "process" | "artwork" | "components" | "orders" | "history";

/** Old product URL: the Master Card now lives on its Part Code page. */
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
  const navigate = useNavigate();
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
          section={(params.get("step") as SectionId) || "afrf"}
          setSection={(s) => go("edit", s)}
          onExit={() => go("card")}
        />
      </>
    );

  const tab = (["bom", "process", "artwork", "components", "orders", "history"] as const).find((t) => t === raw) ?? "card";
  return (
    <>
      <PageHeader
        title={p.name}
        crumbs={[{ label: "Master Card", to: "/bom" }, { label: p.productCode }]}
        actions={
          <>
            {shown && <PrintDocumentButton type="MASTER_CARD" id={p.id} />}
            {/* Only a released card can be ordered. The Part Code starts with its customer's code. */}
            {can("sales.order.manage") && p.status === "ACTIVE" && p.released && (
              <Button icon={<ShoppingCart className="size-4" />} onClick={() => navigate(`/sales/order/new${qs({ customer: p.productCode.replace(/-\d+$/, ""), bomId: p.fatherCode.id })}`)}>
                New sales order
              </Button>
            )}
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
          { id: "bom", label: "Material Spec" },
          { id: "process", label: "Process Detail" },
          { id: "artwork", label: "Artwork" },
          { id: "components", label: "Materials" },
          { id: "orders", label: `Orders (${p.orders.length})` },
          { id: "history", label: "Revisions" },
        ]}
      />
      {tab === "card" && (shown ? <SpecView card={shown} /> : <EmptyCard text="The specification appears here once a Master Card is started." />)}
      {tab === "bom" && (shown ? <MaterialSpecView card={shown} /> : <EmptyCard text="The materials appear here once a Master Card is started." />)}
      {tab === "process" && (shown ? <ProcessView card={shown} /> : <EmptyCard text="The process steps appear here once a Master Card is started." />)}
      {(tab === "artwork" || tab === "components") && <PartCodeTab bomId={p.fatherCode.id} view={tab} />}
      {tab === "orders" && <OrdersView p={p} />}
      {tab === "history" && (
        <div className="space-y-5">
          <Revisions p={p} />
          {shown && <CardApproval p={p} card={shown} />}
          <CompareRevisions p={p} />
          <HistoryView id={p.id} />
          <PartCodeTab bomId={p.fatherCode.id} view="history" />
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

const measurement = (s: CardSpec, round?: boolean) => (s.labelHeightMm || s.labelWidthMm ? measurementText(s.labelHeightMm, s.labelWidthMm, round) : null);

/** What the label is, at a glance: artwork, codes, status, who it is for and who signed the card. */
function CardHeader({ p, card }: { p: ProductDetail; card: CardView | null }) {
  const s: CardSpec = card?.spec ?? {};
  const artwork = card?.artwork.file ?? p.artworkFile;
  const facts: { label: string; value: ReactNode }[] = [
    { label: "Customer", value: p.customerName ? `${p.customerName}${s.customerCode && s.customerCode !== p.customerName ? ` (${s.customerCode})` : ""}` : s.customerCode },
    { label: "End User", value: s.endUser },
    { label: "Customer Part Code", value: s.customerPartCode },
    { label: "Measurement (H × W)", value: measurement(s, card?.artwork.round) },
  ];
  return (
    <section className="edge lift mb-5 min-w-0 overflow-hidden rounded-lg bg-surface">
      <div className="flex flex-col gap-5 p-5 sm:flex-row">
        <Link to="?mc=artwork" className="shrink-0 self-start text-center text-xs text-primary underline-offset-2 hover:underline" title="Open the artwork">
          <ArtworkThumb file={artwork} className="mb-1.5 h-36 w-48" />
          Artwork {rev(card?.artwork.revisionNo ?? p.fatherCode.currentArtworkRevNo)}
        </Link>
        <div className="min-w-0 flex-1 space-y-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="font-display text-xl font-semibold tracking-tight">{p.productCode}</h2>
            {p.status !== "ACTIVE" ? <Badge>Inactive</Badge> : p.released ? <Badge tone="success">Ready for production</Badge> : <Badge tone="warning">Not released yet</Badge>}
            {SHOW_SAMPLE && card?.goldenSample && <Badge tone="success">Approved sample</Badge>}
            {card && (
              <span className="text-sm text-muted">
                Master Card {rev(card.revisionNo)}
                {card.status === "SAMPLE" ? ", frozen for a sample" : card.status === "DRAFT" ? ", draft" : ""}
              </span>
            )}
          </div>
          <dl className="grid gap-x-6 gap-y-4 border-t border-line pt-4 sm:grid-cols-2">
            {facts.map((x) => (
              <div key={x.label} className="min-w-0">
                <dt className="text-xs text-muted">{x.label}</dt>
                <dd className="mt-0.5 font-semibold break-words">{x.value || <NotEntered />}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      {card && (
        <div className="flex flex-wrap gap-x-8 gap-y-1 border-t border-line bg-surface-2 px-5 py-3 text-sm">
          <Signed label="Prepared by" name={card.createdBy} at={card.createdAt} />
          {card.releasedAt ? <Signed label="Approved by" name={card.releasedBy} at={card.releasedAt} /> : <span className="text-muted">Not approved yet</span>}
        </div>
      )}
    </section>
  );
}

const Signed = ({ label, name, at }: { label: string; name: string | null; at: string }) => (
  <span>
    <span className="text-muted">{label}</span> <span className="font-medium">{name ?? "—"}</span> <span className="text-muted">· {formatDateTime(at)}</span>
  </span>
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
              {SHOW_SAMPLE && c.goldenSample && <Badge tone="success">Approved sample</Badge>}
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
      <p className="mt-2 text-xs text-muted">A released revision never changes{SHOW_SAMPLE ? ", nor does one frozen for a sample" : ""}. Orders keep the revision they were created on.</p>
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

type SectionId = "afrf" | "material" | "process" | "release";
/** The Master Card draft form: the header stays on top, these are the tabs under it. `groups` are SPEC_GROUPS titles. */
const SECTIONS: { id: SectionId; label: string; hint: string; groups: string[] }[] = [
  { id: "afrf", label: "AFRF-CS", hint: "Product specification", groups: ["Product Specification"] },
  { id: "material", label: "Material Spec - Engineering", hint: "BOM detail and die cut", groups: ["Die Cut Spec"] },
  { id: "process", label: "Process Detail - Engineering", hint: "Routine and machines", groups: [] },
  { id: "release", label: "Review & release", hint: "Check, then release", groups: [] },
];
/** Which section a server field path belongs to (for error dots and jumping). */
function sectionOfPath(path: string): SectionId | null {
  if (path === "routineId" || path.startsWith("spec.processDetail") || path.startsWith("spec.print")) return "process";
  if (path === "changeNote") return "release";
  if (path.startsWith("spec.bomDetail") || ["uom", "categoryId", "groupId", "pcsPerRoll", "packQty", "quantity"].includes(path)) return "material";
  const key = path.replace(/^spec\./, "").split(".")[0];
  const group = SPEC_GROUPS.find((g) => g.fields.some((x) => x.key === key))?.title;
  return group ? (SECTIONS.find((x) => x.groups.includes(group))?.id ?? null) : null;
}

/** The tab that fixes a release problem ("header" = above the tabs); null = the Part Code's Component Codes. */
function sectionOfProblem(text: string): SectionId | "header" | null {
  if (text.startsWith("QPA")) return "material";
  if (text.startsWith("Customer approval")) return "release";
  const t = text.toLowerCase();
  const group = SPEC_GROUPS.find((g) => g.fields.some((x) => x.required && (t.startsWith(x.label.toLowerCase()) || (x.key.startsWith("label") && t.startsWith("label ")))));
  return group ? (SECTIONS.find((x) => x.groups.includes(group.title))?.id ?? "header") : null;
}

type DraftExtra = { refreshRevisions?: boolean; spec?: object };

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
  const qc = useQueryClient();
  const routines = useRoutines();
  const [values, setValues] = useState<Record<string, string>>(() =>
    toInput(draft.die ? { ...draft.spec, dieRef: draft.die.code } : draft.spec),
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
  const section = SECTIONS.some((x) => x.id === wanted) ? wanted : "afrf";
  const index = SECTIONS.findIndex((x) => x.id === section);
  /** Sections holding a field the last save complained about. */
  const errorSections = new Set((error?.issues ?? []).map((i) => sectionOfPath(i.path)).filter((x): x is SectionId => !!x));
  const onSaveError = (e: unknown) => {
    handle(e);
    const first = e instanceof ApiError ? e.issues.map((i) => sectionOfPath(i.path)).find(Boolean) : undefined;
    if (first) setSection(first);
  };
  // What the die gives shows in the empty entries as of the last save.
  const fromDie: Partial<Record<string, number | null>> = { feedLengthMm: draft.dieSpec.feedLengthMm, feedUps: draft.dieSpec.feedUps, actualUps: draft.dieSpec.actualUps };
  // What the Part Code has is locked and follows it, as in New Master Card (user request 2026-12-23):
  // its customer, and the artwork details while this draft uses the current artwork.
  const partCode = useBom(p.fatherCode.id).data;
  const fromPartCode = useMemo(() => {
    if (!partCode) return {};
    const a = detailValues(partCode.artwork);
    const all: Record<string, string> = {
      customerCode: partCode.customerCode ?? "",
      ...(draft.artwork.current ? { afrfMaterial: cardMaterial(a.materials), afrfColor: cardColour(a.colourCount), labelHeightMm: a.labelHeightMm, labelWidthMm: a.labelWidthMm } : {}),
    };
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v)) as Record<string, string>;
  }, [partCode, draft.artwork.current]);
  useEffect(() => {
    if (manage) setValues((s) => ({ ...s, ...fromPartCode }));
  }, [fromPartCode, manage]);
  const entry = (f: SpecField) =>
    f.key === "afrfColor" && fromPartCode.afrfColor ? (
      <ColourQuantity key={f.key} count={partCode!.artwork.colourCount!} span={f.span} />
    ) : (
      <CardField key={f.key} f={f} value={values[f.key] ?? ""} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} error={field(`spec.${f.key}`)} disabled={!manage || !!fromPartCode[f.key]} placeholder={fromDie[f.key]?.toString()} newLabel={!!fromPartCode.customerCode} />
    );
  // Not entered any more; a card that has one still shows it, so it can be corrected before it is printed.
  const older = cardFields("Product Specification").filter((f) => ["afrfMaterial", "afrfDetail", "specialInstruction"].includes(f.key) && draft.spec[f.key] && partCode && !fromPartCode[f.key]);

  const buildSpec = () => {
    const spec: Record<string, string | number> = {};
    for (const g of SPEC_GROUPS)
      for (const f of g.fields) {
        const v = (values[f.key] ?? "").trim();
        if (!v) continue;
        spec[f.key] = f.kind === "number" || f.kind === "int" ? Number(v) : v;
      }
    // A die chosen from the Die Cut Master before stays linked (its repeat and UPS count) until another code is typed.
    if (draft.die && spec.dieRef === draft.die.code) {
      delete spec.dieRef;
      return { ...spec, ...structs.build(), dieCutId: draft.die.id };
    }
    return { ...spec, ...structs.build() };
  };
  const payload = { spec: buildSpec(), routineId: routineId || null, changeNote: changeNote || null };
  const snapshot = JSON.stringify(payload);
  const [saved, setSaved] = useState(snapshot);
  // Part details belong to Product Master, the BOM quantity to the Part Code: both are saved there with the draft.
  const partDetail = usePart(p.part.id).data;
  const [partEdit, setPartEdit] = useState<Partial<PartValues>>({});
  const partNow = partValues(partDetail ?? { uom: p.uom, categoryId: null, groupId: null, pcsPerRoll: p.part.pcsPerRoll, packQty: p.part.packQty });
  const part = { ...partNow, ...partEdit };
  const partChange = Object.fromEntries((Object.keys(partNow) as (keyof PartValues)[]).filter((k) => part[k] !== partNow[k]).map((k) => [k, part[k] || null]));
  const partErrors = packingErrors(part);
  /** Component Code revision as this form left it: a changed quantity makes a new one before the page is read again. */
  const savedRevNo = useRef(0);
  const componentRevNo = () => Math.max(savedRevNo.current, p.fatherCode.currentComponentRevNo);
  const [bomQty, setBomQty] = useState<Record<string, string>>({});
  const upToDate = draft.artwork.current && (!draft.component || draft.component.current);
  const canEditQty = manage && upToDate && can("bom.son.edit");
  const qtyChange = draft.qpa.filter((l) => bomQty[l.sonCode] !== undefined && numOrNull(bomQty[l.sonCode]!) !== (l.bomQty == null ? null : Number(l.bomQty)));
  const qtyError = (sonCode: string) => (bomQty[sonCode]?.trim() && !(Number(bomQty[sonCode]) > 0) ? "Enter a number above 0" : undefined);
  const dirty = manage && (saved !== snapshot || Object.keys(partChange).length > 0 || qtyChange.length > 0);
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

  const save = useProductMutation(async (extra: DraftExtra) => {
    if (Object.keys(partChange).length) {
      await api.patch(`/materials/${p.part.id}`, partChange);
      await qc.invalidateQueries({ queryKey: ["materials", "detail", p.part.id] });
      setPartEdit({});
    }
    let revNo = componentRevNo();
    for (const l of qtyChange) {
      const line = partCode?.components.find((c) => c.sonCode === l.sonCode);
      if (!line) throw new Error(`${l.materialCode} is no longer on the Part Code. Reload the page.`);
      const r = await api.patch<{ revisionNo: number }>(`/boms/${p.fatherCode.id}/son-codes/${line.sonCodeId}`, { quantity: numOrNull(bomQty[l.sonCode]!), changeNote: "Changed on the Master Card", expectedComponentRevNo: revNo });
      revNo = r.revisionNo;
    }
    savedRevNo.current = revNo;
    const done = await api.patch(`/products/${p.id}/cards/${draft.id}`, { ...payload, ...(qtyChange.length ? { refreshRevisions: true } : {}), ...extra });
    setBomQty({});
    return done;
  });
  const release = useProductMutation(() => api.post<{ revisionNo: number; superseded: number | null }>(`/products/${p.id}/cards/${draft.id}/release`));
  const discard = useProductMutation(() => api.delete(`/products/${p.id}/cards/${draft.id}`));
  // Promises, not mutate() callbacks: those are dropped when a refetch remounts or removes this form.
  const saveDraft = async (message: string, extra: DraftExtra = {}) => {
    if (Object.keys(partErrors).length || qtyChange.some((l) => qtyError(l.sonCode))) {
      setSection("material");
      return false;
    }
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
  /** A material picked on the card becomes a Component Code of the Part Code, and the draft takes that list. */
  const [adding, setAdding] = useState(false);
  const addMaterial = async (materialId: string, manualQpa: number | null) => {
    if (dirty && !(await saveDraft("Draft saved."))) return;
    setAdding(true);
    try {
      const { sonCodes } = await api.post<{ sonCodes: string[] }>(`/boms/${p.fatherCode.id}/son-codes`, { lines: [{ materialId }], changeNote: "Added on the Master Card", expectedComponentRevNo: componentRevNo() });
      const spec = payload.spec;
      await saveDraft("Material added.", { refreshRevisions: true, ...(manualQpa ? { spec: { ...spec, bomDetail: [...spec.bomDetail, { sonCode: sonCodes[0]!, manualQpa }] } } : {}) });
    } catch (e) {
      toast.error(e);
    } finally {
      setAdding(false);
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
          <span>The Part Code has newer artwork or materials than this draft.</span>
          {manage && (
            <Button size="sm" icon={<RefreshCw className="size-4" />} loading={save.isPending} onClick={() => void saveDraft("Draft now uses the latest artwork and materials.", { refreshRevisions: true })}>
              Use the latest
            </Button>
          )}
        </div>
      )}
      <form onSubmit={submit} noValidate>
        <fieldset className="mb-6 min-w-0">
          <legend className="mb-2 text-[0.9375rem] font-semibold">Header</legend>
          <div className="mb-3 grid gap-3 sm:grid-cols-2">
          <Field label="Part Code">{(f) => <Input {...f} value={p.productCode} disabled />}</Field>
          <Field label="Part Description">{(f) => <Input {...f} value={p.name} title={p.name} disabled />}</Field>
          </div>
          <HeaderEntries entry={entry} />
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Prepared By">
            {(f) => <Input {...f} value={draft.createdBy ?? "—"} disabled />}
          </Field>
          <Field label="Approved By">
            {(f) => <Input {...f} value={draft.releasedAt ? `${draft.releasedBy ?? "—"}, ${formatDateTime(draft.releasedAt)}` : "Not released yet"} disabled />}
          </Field>
          </div>
        </fieldset>

        <nav aria-label="Master Card sections" className="relative mb-6 overflow-x-auto pb-1.5">
          <ol className="flex min-w-max gap-2 xl:grid xl:min-w-0 xl:grid-cols-4">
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
          {section === "afrf" && (
            <fieldset className="min-w-0">
              <legend className="mb-2 text-[0.9375rem] font-semibold">AFRF-CS – Product Specification</legend>
              <SpecificationEntries entry={entry} />
              {older.length > 0 && <div className="mt-3 space-y-3">{older.map((f) => entry({ ...f, span: 1 }))}</div>}
            </fieldset>
          )}
          {section === "material" && (
            <>
              <fieldset className="min-w-0">
                <legend className="mb-2 text-[0.9375rem] font-semibold">Part details</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <PartUom value={part} onChange={(v) => setPartEdit((x) => ({ ...x, ...v }))} disabled={!manage || !can("bom.material.manage")} error={field} />
                  <PartClassAndPacking value={part} onChange={(v) => setPartEdit((x) => ({ ...x, ...v }))} disabled={!manage || !partDetail || !can("bom.material.manage")} error={(k) => partErrors[k] ?? field(k)} />
                </div>
                <p className="mt-2 text-xs text-muted">Kept in Product Master: a change counts there as soon as the draft is saved.</p>
              </fieldset>
              <BomDetailEditor bomQty={{ values: bomQty, set: (code, v) => setBomQty((x) => ({ ...x, [code]: v })), error: qtyError, disabled: !canEditQty }} draft={draft} s={structs} field={field} disabled={!manage} onAdd={manage && can("bom.son.add") ? addMaterial : undefined} upToDate={upToDate} busy={adding || save.isPending} />
              <fieldset className="min-w-0">
                <legend className="mb-2 text-[0.9375rem] font-semibold">Die Cut Spec</legend>
                <div className="space-y-3">
                  <DieCutEntries entry={entry} />
                  <Field label="QPA (mm)" hint={draft.dieSpec.formula}>
                    {(f) => <Input {...f} value={fmtQpa(draft.dieSpec.qpa)} disabled />}
                  </Field>
                </div>
              </fieldset>
            </>
          )}

          {section === "process" && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Routine Code" hint="New Job Orders for this part follow this routine." error={field("routineId")}>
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
                          {to === "release" || to === "header" ? null : to ? (
                            <button type="button" className="font-semibold underline underline-offset-2" onClick={() => setSection(to)}>
                              Go to {SECTIONS.find((y) => y.id === to)!.label}
                            </button>
                          ) : (
                            <Link to="?mc=components" className="font-semibold underline underline-offset-2">
                              Open the materials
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
      const of = (c: CardView) => specValue(f, f.key === "dieRef" ? (c.die?.code ?? c.spec.dieRef) : c.spec[f.key]);
      const a = of(from);
      const b = of(to);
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

/** AFRF-CS, read-only: what it is made of and how it is delivered, side by side. */
function SpecView({ card }: { card: CardView }) {
  const { spec } = card;
  const materials = (spec.afrfMaterial ?? "").split(" + ").filter((m) => m.trim());
  const winding = cardFields("Product Specification").find((f) => f.key === "winding")!;
  // Not entered any more: shown only on a card that has one.
  const older = [
    { label: "Detail", value: spec.afrfDetail },
    { label: "Special Instruction", value: spec.specialInstruction },
  ].filter((x) => x.value);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card title="Product Specification">
        <FactRows
          items={[
            {
              label: "Material",
              value: materials.length > 0 && (
                <ul className="space-y-1">
                  {materials.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              ),
            },
            { label: "Color", value: spec.afrfColor },
            { label: "Form", value: spec.afrfForm },
            { label: "Supplier", value: spec.supplierCode },
            { label: "Remark", value: spec.afrfRemark },
            ...older,
          ].map((x) => ({ ...x, value: x.value || null }))}
        />
      </Card>
      <Card title="Winding and packing">
        <FactRows
          items={[
            {
              label: "Printing Direction",
              value: spec.winding && (
                <div className="flex flex-wrap items-center gap-4">
                  <WindingIcon position={Number(spec.winding)} className="h-28 w-auto rounded-md border border-line bg-white p-1" />
                  <span className="min-w-0 flex-1 basis-32">{specValue(winding, spec.winding)}</span>
                </div>
              ),
            },
            { label: "Pcs per roll", value: spec.labelsPerRoll ? formatQty(spec.labelsPerRoll) : null },
            { label: "Rolls per pack", value: spec.rollsPerCarton ? formatQty(spec.rollsPerCarton) : null },
            { label: "Packing Instruction", value: spec.packingInstruction },
          ]}
        />
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Material Spec (BOM detail + Die Cut Spec), Process Detail
// ---------------------------------------------------------------------------

const fmtQpa = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 6 }));

/** Die Cut Spec: what is entered, else what the die gives. */
function DieSpecView({ card }: { card: CardView }) {
  const d = card.dieSpec;
  return (
    <Card title="Die Cut Spec">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 xl:grid-cols-6">
        {[
          { label: "Die Cut Code", value: card.die?.code ?? card.spec.dieRef },
          { label: "Sample Count", value: card.spec.sampleCount },
          { label: "Feed Length", value: d.feedLengthMm != null && `${d.feedLengthMm} mm` },
          { label: "Feed UPS", value: d.feedUps },
          { label: "Actual UPS", value: d.actualUps },
          { label: "QPA", value: d.qpa != null && `${fmtQpa(d.qpa)} mm` },
        ].map((x) => (
          <div key={x.label} className="min-w-0">
            <dt className="text-xs text-muted">{x.label}</dt>
            <dd className="mt-0.5 font-semibold break-words tabular-nums">{x.value || <NotEntered />}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

type ManualCell = (l: QpaLine) => ReactNode;
/** BOM Detail with the columns of the card; `manual` draws the last column of the draft form. */
function QpaTable({ lines, manual, quantity }: { lines: QpaLine[]; manual?: ManualCell; quantity?: ManualCell }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[56rem] text-left text-sm">
        <thead className="text-xs text-muted">
          <tr>
            <Th>Material Code</Th>
            <Th right>BOM qty</Th>
            <Th right>QPA</Th>
            <Th>UOM</Th>
            <Th right>Width (mm)</Th>
            <Th right>Length (mm)</Th>
            <Th right>Height / Diameter (mm)</Th>
            <Th>Manual QPA</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {lines.length === 0 && (
            <tr>
              <td colSpan={8} className="px-2 py-4 text-muted">
                No materials yet.
              </td>
            </tr>
          )}
          {lines.map((l) => (
            <tr key={l.sonCode} className="align-top">
              <td className="px-2 py-2">
                <span className="block font-medium">{l.materialCode}</span>
                <span className="block text-muted">{l.materialDescription}</span>
                <details className="text-xs text-muted">
                  <summary className="cursor-pointer">How QPA was worked out</summary>
                  <p className="mt-1 font-mono">{l.formula}</p>
                  <p className="mt-1">
                    BOM quantity {l.bomQty ?? "—"}.{l.manualQpa != null && l.calculated != null ? ` Calculated ${fmtQpa(l.calculated)}, replaced by the Manual QPA.` : ""}
                  </p>
                </details>
              </td>
              <td className="px-2 py-2 text-right tabular-nums">{quantity ? quantity(l) : (l.bomQty ?? "—")}</td>
              <td className="px-2 py-2 text-right font-medium tabular-nums">{l.source === "MISSING" ? <Badge tone="danger">Missing</Badge> : fmtQpa(l.qpa)}</td>
              <td className="px-2 py-2">{l.uom}</td>
              <Num v={l.widthMm} />
              <Num v={l.lengthMm} />
              <Num v={l.heightMm} />
              <td className="px-2 py-2">{manual ? manual(l) : l.manualQpa != null ? "Yes" : "No"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Read-only Process Detail of a card. */
function ProcessView({ card }: { card: CardView }) {
  const steps = card.routine?.stepDetail ?? [];
  const { spec } = card;
  return (
    <div className="space-y-5">
      <Card title="Process Detail" actions={card.routine && <span className="text-sm text-muted">Routine {card.routine.code}</span>}>
        {steps.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted">No routine chosen yet.</p>
        ) : (
          <>
            <ol className="mb-4 flex flex-wrap items-center gap-2 text-sm">
              {steps.map((x, i) => (
                <li key={x.seq} className="flex items-center gap-2">
                  {i > 0 && <ArrowRight aria-hidden className="size-4 text-muted" />}
                  <span className="rounded-md border border-line bg-surface-2 px-3 py-1.5 font-medium">{x.process}</span>
                </li>
              ))}
            </ol>
            <ProcessFactsTable steps={steps} rows={spec.processDetail} />
          </>
        )}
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
    return draft.qpa.map((l) => ({ sonCode: l.sonCode, manual: saved.get(l.sonCode) != null, manualQpa: saved.get(l.sonCode) == null ? "" : String(saved.get(l.sonCode)) }));
  });
  const procFrom = (steps: { seq: number }[], prev: ProcRow[] = []): ProcRow[] =>
    steps.map(({ seq }) => prev.find((r) => r.seq === seq) ?? { seq, ...stepValues(draft.spec.processDetail?.find((r) => r.seq === seq)) });
  const [proc, setProc] = useState<ProcRow[]>(() => procFrom(routineSteps));
  const build = () => ({
    bomDetail: bom.filter((b) => b.manual).map((b) => ({ sonCode: b.sonCode, manualQpa: numOrNull(b.manualQpa) })).filter((b) => b.manualQpa != null),
    processDetail: buildProcess(proc),
  });
  return { bom, setBom, proc, setProc, resetProc: (steps: { seq: number }[]) => setProc((p) => procFrom(steps, p)), build };
}

type EditorProps = { s: ReturnType<typeof useCardStructures>; field: (p: string) => string | undefined; disabled: boolean };

function BomDetailEditor({ bomQty, draft, s, field, disabled, onAdd, upToDate, busy }: EditorProps & { bomQty: { values: Record<string, string>; set: (sonCode: string, v: string) => void; error: (sonCode: string) => string | undefined; disabled: boolean }; draft: CardView; onAdd?: (materialId: string, manualQpa: number | null) => Promise<void>; upToDate: boolean; busy: boolean }) {
  const [material, setMaterial] = useState<PickedMaterial | null>(null);
  const [manual, setManual] = useState(false);
  const [qpa, setQpa] = useState("");
  const rows = new Map(s.bom.map((r) => [r.sonCode, r]));
  /** Where each filled-in row lands in what is sent (the others are left out). */
  const sent = s.bom.filter((r) => r.manual && r.manualQpa.trim()).map((r) => r.sonCode);
  const set = (sonCode: string, patch: Partial<(typeof s.bom)[number]>) => s.setBom((all) => all.map((x) => (x.sonCode === sonCode ? { ...x, ...patch } : x)));
  const badQpa = manual && !(Number(qpa) > 0);
  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="mb-2 text-[0.9375rem] font-semibold">BOM Detail</legend>
      {onAdd && (
        <div className={cn(CARD_GRID, "items-end")}>
          <Field label="Material" className={spanClass(2)}>
            {() => <MaterialPicker value={material} onChange={setMaterial} />}
          </Field>
          <div className="space-y-1.5">
            <Checkbox label="Manual QPA" checked={manual} onChange={(e) => setManual(e.target.checked)} />
            {manual && <Input aria-label={`QPA of the new material${material ? ` in ${material.uom}` : ""}`} placeholder={material ? `QPA in ${material.uom}` : "QPA"} inputMode="decimal" value={qpa} onChange={(e) => setQpa(e.target.value)} />}
          </div>
          <Button loading={busy} disabled={!material || badQpa || !upToDate} onClick={() => void onAdd(material!.id, manual ? Number(qpa) : null)}>
            Add material
          </Button>
          {!upToDate && <p className="text-xs text-warning sm:col-span-2 lg:col-span-4">Use the latest artwork and materials (above) before you add a material.</p>}
        </div>
      )}
      <QpaTable
        lines={draft.qpa}
        quantity={(l) => (
          <div className="w-28">
            <Input aria-label={`BOM quantity of ${l.materialCode} in ${l.uom}`} aria-invalid={!!bomQty.error(l.sonCode)} type="number" min={0} step="any" inputMode="decimal" className="text-right" value={bomQty.values[l.sonCode] ?? (l.bomQty == null ? "" : String(Number(l.bomQty)))} disabled={bomQty.disabled} onChange={(e) => bomQty.set(l.sonCode, e.target.value)} />
            {bomQty.error(l.sonCode) && <p className="mt-1 text-xs text-danger">{bomQty.error(l.sonCode)}</p>}
          </div>
        )}
        manual={(l) => {
          const r = rows.get(l.sonCode);
          if (!r) return null;
          const error = field(`spec.bomDetail.${sent.indexOf(l.sonCode)}.manualQpa`) ?? (r.manual && !r.manualQpa.trim() ? "Enter the QPA, or untick" : undefined);
          return (
            <div className="flex items-center gap-2">
              <input type="checkbox" className="checkbox checkbox-sm checkbox-primary" aria-label={`Manual QPA for ${l.materialCode}`} checked={r.manual} disabled={disabled} onChange={(e) => set(l.sonCode, { manual: e.target.checked })} />
              {r.manual && (
                <div className="w-32">
                  <Input aria-label={`QPA of ${l.materialCode} in ${l.uom}`} aria-invalid={!!error} inputMode="decimal" value={r.manualQpa} disabled={disabled} onChange={(e) => set(l.sonCode, { manualQpa: e.target.value })} />
                  {error && <p className="mt-1 text-xs text-danger">{error}</p>}
                </div>
              )}
            </div>
          );
        }}
      />
      <p className="text-xs text-muted">QPA is worked out again when the draft is saved. Sizes come from Product Master. A changed BOM qty makes a new BOM revision of the Part Code. Remove a material on the Part Code page.</p>
    </fieldset>
  );
}

function ProcessEditor({ steps, s, field, disabled }: EditorProps & { steps: { seq: number; processId: string; process: string }[] }) {
  const filled = buildProcess(s.proc).map((r) => r.seq);
  return (
    <div className="space-y-5">
      <fieldset className="min-w-0 space-y-3">
        <legend className="mb-2 text-[0.9375rem] font-semibold">Process Detail</legend>
        <ProcessStepsTable
          rows={s.proc.map((r) => {
            const step = steps.find((x) => x.seq === r.seq);
            return { seq: r.seq, processId: step?.processId, process: step?.process ?? "", value: r, path: `spec.processDetail.${filled.indexOf(r.seq)}` };
          })}
          field={field}
          disabled={disabled}
          onChange={(seq, v) => s.setProc((rows) => rows.map((x) => (x.seq === seq ? { ...v, seq } : x)))}
        />
        {steps.length > 0 && <p className="max-w-prose text-xs text-muted">{MACHINE_NOTE}</p>}
      </fieldset>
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
    <Card title="Master Card history">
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
