import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { ErrorState, LoadingState, PageHeader } from "@/components/common";
import { Journey, NextJourney, type JourneyStep } from "@/components/journey";
import { Badge, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { PART_KIND_LABEL, usePartCategories, usePartGroups } from "@/modules/master-data/api";
import { useRoutines } from "@/modules/planning/api";
import { useBom, useUoms, type BomDetail, type BomRow } from "./api";
import { cardColour, cardMaterial, detailValues, findMaterials } from "./artwork-details";
import { NewFatherCodeDialog } from "./bom-dialogs";
import { PartCodeChooser } from "./part-code-chooser";
import { buildProcess, EMPTY_STEP, MACHINE_NOTE, ProcessStepsTable, type StepValues } from "./card-process";
import { MaterialPicker, type PickedMaterial } from "./material-picker";
import { SPEC_GROUPS, type ProductDetail, type SpecField } from "./product-api";
import { CardField, spanClass, THIRDS } from "./card-fields";

/**
 * New Master Card, start to end. The only way to make one: the finished-good part
 * is made here too, never first in Part Master. `?parent=<Part Code id>` starts
 * with a Part Code that has no Master Card yet. Every record gets what it needs:
 *   1 Part Code      an existing one without a Master Card (made first in the Part Code window)
 *   2 Component Codes      component materials and quantities (the BOM)
 *   3 Part           finished-good part: description, UOM (code = Art No.),
 *                    category / group, pcs per roll, rolls per pack
 *   4 Header & AFRF-CS    Master Card header and product specification
 *   5 Material & process  die + Die Cut Spec, routine + process detail
 *   6 Review         create everything; release when complete
 *   Done             links and the next step (Production Job Order)
 * The part's label H × W is filled from the card so the two records agree.
 */
type StepId = "artwork" | "sons" | "part" | "customer" | "process" | "review" | "done";
const ORDER: StepId[] = ["artwork", "sons", "part", "customer", "process", "review", "done"];

interface SonLine {
  material: PickedMaterial | null;
  quantity: string;
  manualQpa: string;
  /** Filled in from the Part Code, not chosen here. */
  fromPartCode?: boolean;
}
interface Created {
  label: string;
  ref: string;
  /** Not set for the part: nobody needs to go to Part Master to finish the card. */
  to?: string;
}
/** A Part Code without a Master Card. */
type ParentPick = Pick<BomRow, "id" | "fatherCode" | "labelDescription">;
const group = (title: string) => SPEC_GROUPS.find((g) => g.title === title)!;
/**
 * Step 4 has its own order and widths (user request 2026-12-23). Mate, Detail and Special
 * Instruction are only on the draft form; Mate still comes from the Part Code's materials.
 */
const num = (v: string | undefined) => (v && v.trim() ? Number(v) : undefined);

export function ProductOnboardingPage() {
  const [params, setParams] = useSearchParams();
  const [run, setRun] = useState(0);
  const parentId = params.get("parent") ?? "";
  const another = () => {
    setRun((n) => n + 1);
    setParams({}, { replace: true });
  };
  if (!parentId) return <NewMasterCard key={run} parent={null} onAnother={another} />;
  // The wizard's own save refreshes this Part Code: only the first load decides where to start.
  return <ParentStart key={parentId} id={parentId} onAnother={another} />;
}

function ParentStart({ id: parentId, onAnother }: { id: string; onAnother: () => void }) {
  const query = useBom(parentId);
  const [start, setStart] = useState<{ parent: ParentPick; cardOf: string | null } | null>(null);
  if (!start) {
    if (query.isPending) return <LoadingState />;
    if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
    const { id, fatherCode, labelDescription, finishedPart } = query.data;
    setStart({ parent: { id, fatherCode, labelDescription }, cardOf: finishedPart?.productId ?? null });
    return <LoadingState />;
  }
  if (start.cardOf) return <Navigate to={`/bom/master-card/${start.cardOf}`} replace />;
  return <NewMasterCard parent={start.parent} onAnother={onAnother} />;
}

function NewMasterCard({ parent, onAnother }: { parent: ParentPick | null; onAnother: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const uoms = useUoms();
  const routines = useRoutines();
  const partCats = usePartCategories("ACTIVE");
  const [step, setStep] = useState<StepId>(parent ? "sons" : "artwork");
  // 1: a Master Card always starts from an existing Part Code (user request 2026-12-23)
  const [newCode, setNewCode] = useState(false);
  const [existing, setExisting] = useState<ParentPick | null>(parent);
  // 2
  const [sons, setSons] = useState<SonLine[]>([{ material: null, quantity: "", manualQpa: "" }]);
  const [existingQpa, setExistingQpa] = useState<Record<string, string>>({});
  // 3
  const [part, setPart] = useState({ description: parent?.labelDescription ?? "", uom: "PCS", categoryId: "", groupId: "", pcsPerRoll: "", packQty: "" });
  const partGroups = usePartGroups(part.categoryId ? { categoryId: part.categoryId } : {});
  // 4–6 (Master Card spec, keyed by spec field)
  const [spec, setSpec] = useState<Record<string, string>>({ sampleCount: "300" });
  const [routineId, setRoutineId] = useState("");
  const [proc, setProc] = useState<Record<number, StepValues>>({});
  // 7
  const [release, setRelease] = useState(can("bom.mastercard.release"));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<string | null>(null);
  const [created, setCreated] = useState<Created[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [productId, setProductId] = useState<string | null>(null);
  /** Stopped before the part was made: what is saved already, to carry on from here. */
  const [resume, setResume] = useState<ParentPick | null>(null);

  const artNo = existing?.fatherCode ?? "";
  const existingDetail = useQuery({
    queryKey: ["boms", "detail", existing?.id],
    queryFn: () => api.get<BomDetail>(`/boms/${existing!.id}`),
    enabled: !!existing,
    // The Part Code is changed on its own page (another tab): take the change over on return.
    refetchOnWindowFocus: "always",
  });
  /** Materials the Part Code has in words only: somebody has to choose the item they stand for. */
  const [inWords, setInWords] = useState<string[]>([]);
  // The Part Code starts the card with its customer and what its artwork says, and the
  // Component Codes with its materials. What the Part Code has is locked here (user request
  // 2026-12-23) and follows it; what it doesn't have is entered here.
  const filledFrom = useRef("");
  const picked = existingDetail.data;
  useEffect(() => {
    if (!picked) return;
    const source = `${picked.id}:${picked.artwork.revisionNo}`;
    if (filledFrom.current === source) return;
    const same = filledFrom.current.startsWith(`${picked.id}:`);
    filledFrom.current = source;
    const d = detailValues(picked.artwork);
    const from = { customerCode: picked.customerCode ?? "", afrfMaterial: cardMaterial(d.materials), afrfColor: cardColour(d.colourCount), labelHeightMm: d.labelHeightMm, labelWidthMm: d.labelWidthMm };
    // A newer revision of the same Part Code keeps what was typed here where it still has nothing.
    setSpec((s) => ({ ...s, ...(same ? Object.fromEntries(Object.entries(from).filter(([, v]) => v)) : from) }));
    setPart((x) => ({ ...x, description: picked.labelDescription }));
    const fill = (found: PickedMaterial[], words: string[]) => {
      if (filledFrom.current !== source) return;
      const has = new Set(picked.components.map((c) => c.materialCode));
      setInWords(words);
      const add = found.filter((m) => !has.has(m.code));
      setSons((x) => {
        const lines = add.map((material) => {
          const typed = x.find((l) => l.material?.id === material.id);
          return { material, quantity: typed?.quantity ?? "", manualQpa: typed?.manualQpa ?? "", fromPartCode: true };
        });
        const all = [...lines, ...x.filter((l) => l.material && !l.fromPartCode && !lines.some((n) => n.material.id === l.material!.id))];
        return all.length ? all : [{ material: null, quantity: "", manualQpa: "" }];
      });
      if (add.length) setErrors(({ sons: _, ...e }) => e);
    };
    findMaterials(picked.artwork.materials).then((r) => fill(r.found, r.words), () => fill([], picked.artwork.materials));
  }, [picked]);
  const choose = (b: ParentPick) => {
    setPart((x) => ({ ...x, description: b.labelDescription }));
    setExisting({ id: b.id, fatherCode: b.fatherCode, labelDescription: b.labelDescription });
  };
  const existingSons = existingDetail.data?.components ?? [];
  const newSons = sons.filter((s) => s.material);
  const routine = routines.data?.find((r) => r.id === routineId);
  const routeSteps = useMemo(() => routine?.steps.map((s) => ({ seq: s.seq, processId: s.process.id, process: s.process.name })) ?? [], [routine]);

  const check = (s: StepId): Record<string, string> => {
    const e: Record<string, string> = {};
    if (s === "artwork" && !existing) e.existing = "Choose the Part Code first";
    if (s === "sons" && !existingSons.length && !newSons.length) e.sons = "Add at least one component material";
    if (s === "part") {
      if (!part.description.trim()) e.description = "Enter the description";
      for (const k of ["pcsPerRoll", "packQty"] as const) if (part[k].trim() && !(Number.isInteger(Number(part[k])) && Number(part[k]) > 0)) e[k] = "Enter a whole number above 0";
    }
    if (s === "customer") {
      if (!spec.winding) e["spec.winding"] = "Choose the printing direction";
      for (const f of group("Header").fields) if (f.required && !(f.kind === "number" ? Number(spec[f.key]) > 0 : spec[f.key]?.trim())) e[`spec.${f.key}`] = `Enter the ${f.label.toLowerCase()}`;
    }
    if (s === "process")
      for (const f of group("Die Cut Spec").fields) {
        const v = spec[f.key]?.trim();
        if (!v || f.kind === "text") continue;
        const n = Number(v);
        if (f.key === "sampleCount" ? !(Number.isInteger(n) && n >= 0) : f.kind === "int" ? !(Number.isInteger(n) && n > 0) : !(n > 0))
          e[`spec.${f.key}`] = f.key === "sampleCount" ? "Enter a whole number, 0 or more" : f.kind === "int" ? "Enter a whole number above 0" : "Enter a number above 0";
      }
    return e;
  };
  const index = ORDER.indexOf(step);
  const go = (to: StepId) => {
    const target = ORDER.indexOf(to);
    if (target > index)
      for (const s of ORDER.slice(0, target)) {
        const e = check(s);
        if (Object.keys(e).length) {
          setErrors(e);
          setStep(s);
          return;
        }
      }
    setErrors({});
    setStep(to);
  };
  const steps: JourneyStep<StepId>[] = (
    [
      { id: "artwork", label: "Part Code", hint: "Choose it first" },
      { id: "sons", label: "Component Codes", hint: "Materials (BOM)" },
      { id: "part", label: "Part details", hint: "Unit and packing" },
      { id: "customer", label: "Header & AFRF-CS", hint: "Size, customer, spec" },
      { id: "process", label: "Material & process", hint: "Die, routine, machines" },
      { id: "review", label: "Review", hint: "Create & release" },
      { id: "done", label: "Done", hint: "Ready for orders", state: step === "done" ? (failure ? "error" : "done") : undefined },
    ] as JourneyStep<StepId>[]
  ).map((s) => (step === "done" && s.id !== "done" ? { ...s, state: "done" as const } : s));

  const create = async () => {
    setFailure(null);
    setProblems([]);
    setResume(null);
    let saved: ParentPick | null = null;
    let partMade = false;
    const made: Created[] = [];
    const push = (c: Created) => {
      made.push(c);
      setCreated([...made]);
    };
    try {
      const bomId = existing!.id;
      saved = existing;
      let newCodes: string[] = [];
      if (newSons.length) {
        setRunning("Adding the Component Codes…");
        const added = await api.post<{ sonCodes: string[] }>(`/boms/${bomId}/son-codes`, { lines: newSons.map((l) => ({ materialId: l.material!.id, ...(l.quantity ? { quantity: Number(l.quantity) } : {}) })), changeNote: "Product onboarding" });
        newCodes = added.sonCodes;
        // Saved: if a later step stops, these are the Part Code's own lines and aren't added twice.
        setExistingQpa((m) => ({ ...m, ...Object.fromEntries(newSons.flatMap((l, i) => (l.manualQpa && newCodes[i] ? [[newCodes[i]!, l.manualQpa]] : []))) }));
        setSons([{ material: null, quantity: "", manualQpa: "" }]);
      }
      const bomDetail = [
        ...existingSons.filter((s) => existingQpa[s.sonCode]).map((s) => ({ sonCode: s.sonCode, manualQpa: Number(existingQpa[s.sonCode]) })),
        ...newSons.map((l, i) => (l.manualQpa && newCodes[i] ? { sonCode: newCodes[i]!, manualQpa: Number(l.manualQpa) } : null)).filter((x): x is { sonCode: string; manualQpa: number } => !!x),
      ];

      setRunning("Creating the finished-good part…");
      const p = await api.post<{ id: string; code: string; product: { id: string } | null }>("/materials", {
        description: part.description,
        uom: part.uom,
        source: "Manufactured",
        categoryId: part.categoryId || null,
        groupId: part.groupId || null,
        // Written from the label data, not entered here (user request 2026-12-23).
        specification: `${spec.labelHeightMm} × ${spec.labelWidthMm} mm (H × W)${part.pcsPerRoll ? `, ${part.pcsPerRoll} per roll` : ""}, printing direction ${spec.winding}${spec.afrfColor ? `, ${spec.afrfColor}` : ""}.`,
        partType: "FINISHED_GOOD",
        bomId,
        // Label size from the card, so the part and the card agree.
        measureWMm: num(spec.labelWidthMm) ?? null,
        measureHMm: num(spec.labelHeightMm) ?? null,
        pcsPerRoll: num(part.pcsPerRoll) ?? null,
        packQty: num(part.packQty) ?? null,
        materialType: "Self-adhesive label",
      });
      partMade = true;
      push({ label: "Part code", ref: p.code });
      const pid = p.product!.id;
      setProductId(pid);

      setRunning("Starting the Master Card…");
      const card = await api.post<{ id: string; revisionNo: number }>(`/products/${pid}/cards`);
      const specOut: Record<string, unknown> = {};
      for (const g of SPEC_GROUPS)
        for (const f of g.fields) {
          const v = spec[f.key]?.trim();
          if (v) specOut[f.key] = f.kind === "number" || f.kind === "int" ? Number(v) : v;
        }
      if (bomDetail.length) specOut.bomDetail = bomDetail;
      const processDetail = buildProcess(routeSteps.flatMap((st) => (proc[st.seq] ? [{ seq: st.seq, ...proc[st.seq]! }] : [])));
      if (processDetail.length) specOut.processDetail = processDetail;
      await api.patch(`/products/${pid}/cards/${card.id}`, { spec: specOut, routineId: routineId || null, changeNote: "First issue (product onboarding)" });
      push({ label: "Master Card", ref: `Rev ${String(card.revisionNo).padStart(2, "0")}`, to: `/bom/master-card/${pid}` });
      if (release) {
        const detail = await api.get<ProductDetail>(`/products/${pid}`);
        const open = detail.draft?.releaseProblems ?? [];
        if (open.length) setProblems(open);
        else {
          setRunning("Releasing the Master Card…");
          await api.post(`/products/${pid}/cards/${card.id}/release`);
        }
      }
      await Promise.all([qc.invalidateQueries({ queryKey: ["boms"] }), qc.invalidateQueries({ queryKey: ["products"] }), qc.invalidateQueries({ queryKey: ["materials"] })]);
      setStep("done");
    } catch (e) {
      if (saved && !partMade) setResume(saved);
      await qc.invalidateQueries({ queryKey: ["boms"] });
      setFailure(e instanceof ApiError ? (e.issues[0] ? `${e.issues[0].message} (${e.issues[0].path})` : e.message) : String(e));
      setStep("done");
    } finally {
      setRunning(null);
    }
  };

  const canCreate = can("bom.material.manage") && can("bom.product.manage") && (!newSons.length || can("bom.son.add"));
  const colours = picked?.artwork.colourCount ?? null;
  /** Entries the Part Code has already: not changed here. */
  const locked = new Set([picked?.customerCode && "customerCode", picked?.artwork.labelHeightMm && "labelHeightMm", picked?.artwork.labelWidthMm && "labelWidthMm"].filter(Boolean));
  // Part Master takes 255 characters, a label description may be longer: then it is shortened here.
  const lockedDescription = part.description === picked?.labelDescription && part.description.length <= 255;
  const specField = (f: SpecField) => f.key === "afrfColor" && colours !== null ? (
    // Entered on the Part Code: shown for reference, changed there. Without a number there it is entered here.
    <Field key={f.key} label="Color (quantity)" className={spanClass(f.span)}>
      {(p) => <Input {...p} value={colours} disabled />}
    </Field>
  ) : (
    <CardField key={f.key} f={f} disabled={locked.has(f.key)} value={spec[f.key] ?? ""} onChange={(v) => setSpec((s) => ({ ...s, [f.key]: v }))} error={errors[`spec.${f.key}`]} newLabel={!!existingDetail.data?.customerCode} />
  );
  const fields = (title: string, keys: string[], as: Partial<SpecField>) => keys.map((key) => specField({ ...group(title).fields.find((f) => f.key === key)!, ...as }));
  const section = (label: string, rows: ReactNode) => (
    <fieldset className="mb-5">
      <legend className="mb-2 text-[0.9375rem] font-semibold">{label}</legend>
      <div className="space-y-3">{rows}</div>
    </fieldset>
  );

  /** Back into the form with everything typed; what was saved is used, not made again. */
  const carryOn = (parentCode: ParentPick) => {
    setExisting(parentCode);
    setFailure(null);
    setResume(null);
    setCreated([]);
    setStep("part");
  };

  return (
    <>
      <PageHeader title="New Master Card" description="Choose the Part Code, then fill in the card in 6 steps. Nothing is created until the last step." crumbs={[{ label: "Master Card", to: "/bom" }, { label: "New Master Card" }]} />
      <Card className="mb-4">
        <Journey steps={steps} current={step} onSelect={step === "done" || running ? undefined : go} locked={(s) => s === "done"} />
      </Card>

      {step === "artwork" && (
        <Card
          title="1. Part Code"
          actions={
            can("bom.create") && (
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setNewCode(true)}>
                New Part Code
              </Button>
            )
          }
        >
          <PartCodeChooser free value={existing?.id} onChange={choose} error={errors.existing} />
          {newCode && (
            <NewFatherCodeDialog
              onClose={() => setNewCode(false)}
              onCreated={(b) => {
                setNewCode(false);
                choose(b);
              }}
            />
          )}
        </Card>
      )}

      {step === "sons" && (
        <Card title="2. Component Codes (component materials)">
          <p className="mb-3 text-sm text-muted">Each material becomes a Component Code. QPA is calculated on the Master Card from the die and the part width (m² / m materials), cores and cartons from the pcs per roll and rolls per pack; enter a Manual QPA only to override.</p>
          {existingSons.length > 0 && (
            <ul className="mb-4 divide-y divide-line rounded-md border border-line text-sm">
              {existingSons.map((s) => (
                <li key={s.sonCode} className="grid items-center gap-2 px-3 py-2 sm:grid-cols-[6rem_1fr_7rem_9rem]">
                  <span className="font-medium">{s.sonCode}</span>
                  <span className="min-w-0 truncate">
                    {s.materialCode} <span className="text-muted">{s.materialDescription}</span>
                  </span>
                  <span className="tabular-nums">{s.quantity ? `${s.quantity} ${s.uom ?? ""}` : "—"}</span>
                  <Input type="number" min={0} step="any" inputMode="decimal" value={existingQpa[s.sonCode] ?? ""} onChange={(e) => setExistingQpa((m) => ({ ...m, [s.sonCode]: e.target.value }))} placeholder="Manual QPA" aria-label={`${s.sonCode} manual QPA`} />
                </li>
              ))}
            </ul>
          )}
          {inWords.length > 0 && <p className="mb-3 text-sm text-warning">The Part Code has this only in words, choose the material it stands for: {inWords.join(", ")}</p>}
          <ul className="space-y-2">
            {sons.map((l, i) => (
              <li key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_8rem_8rem_auto]">
                <Field label={`Material ${i + 1}`}>{(p) => l.fromPartCode && l.material ? <Input {...p} value={`${l.material.code} ${l.material.description}`} title={l.material.description} disabled /> : <MaterialPicker value={l.material} onChange={(m) => setSons((x) => x.map((y, k) => (k === i ? { ...y, material: m, fromPartCode: false } : y)))} />}</Field>
                <Field label={`BOM qty${l.material ? ` (${l.material.uom})` : ""}`}>{(p) => <Input {...p} type="number" min={0} step="any" inputMode="decimal" value={l.quantity} onChange={(e) => setSons((x) => x.map((y, k) => (k === i ? { ...y, quantity: e.target.value } : y)))} />}</Field>
                <Field label="Manual QPA">{(p) => <Input {...p} type="number" min={0} step="any" inputMode="decimal" value={l.manualQpa} onChange={(e) => setSons((x) => x.map((y, k) => (k === i ? { ...y, manualQpa: e.target.value } : y)))} />}</Field>
                <Button variant="ghost" icon={<Trash2 className="size-4" />} disabled={sons.length === 1 || l.fromPartCode} aria-label="Remove" onClick={() => setSons((x) => x.filter((_, k) => k !== i))} />
              </li>
            ))}
          </ul>
          {errors.sons && <p className="mt-2 text-sm text-danger">{errors.sons}</p>}
          <Button className="mt-3" icon={<Plus className="size-4" />} onClick={() => setSons((x) => [...x, { material: null, quantity: "", manualQpa: "" }])}>
            Add material
          </Button>
          <p className="mt-3 text-xs text-muted">
            Material missing?{" "}
            <Link to="/master-data/part-master/new" target="_blank" className="text-primary hover:underline">
              Add it as a new part
            </Link>{" "}
            and search again.
          </p>
        </Card>
      )}

      {step === "part" && (
        <Card title="3. Part details of the finished label">
          <p className="mb-3 text-sm text-muted">The code orders use for this label. It is added to Part Master for you when you create the Master Card.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Part Code">{(p) => <Input {...p} value={artNo} disabled />}</Field>
            <Field label="Part UOM">
              {(p) => (
                <Select {...p} value={part.uom} onChange={(e) => setPart((x) => ({ ...x, uom: e.target.value }))}>
                  {uoms.data?.map((u) => (
                    <option key={u.code} value={u.code}>
                      {u.code} – {u.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Part description" required className="sm:col-span-2" error={errors.description}>
              {(p) => <Input {...p} value={part.description} disabled={lockedDescription} onChange={(e) => setPart((x) => ({ ...x, description: e.target.value }))} placeholder={existing?.labelDescription} />}
            </Field>
            <Field label="Part category">
              {(p) => (
                <Select {...p} value={part.categoryId} onChange={(e) => setPart((x) => ({ ...x, categoryId: e.target.value, groupId: "" }))}>
                  <option value="">Not classified</option>
                  {partCats.data?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({PART_KIND_LABEL[c.kind]})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Part group">
              {(p) => (
                <Select {...p} value={part.groupId} disabled={!part.categoryId} onChange={(e) => setPart((x) => ({ ...x, groupId: e.target.value }))}>
                  <option value="">{part.categoryId ? "No group" : "Choose a category first"}</option>
                  {partGroups.data?.filter((g) => g.status === "ACTIVE").map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Pcs per roll" error={errors.pcsPerRoll} hint="Shares a core over the labels on a roll.">{(p) => <Input {...p} type="number" min={1} step={1} inputMode="numeric" value={part.pcsPerRoll} onChange={(e) => setPart((x) => ({ ...x, pcsPerRoll: e.target.value }))} />}</Field>
            <Field label="Rolls per pack" error={errors.packQty}>{(p) => <Input {...p} type="number" min={1} step={1} inputMode="numeric" value={part.packQty} onChange={(e) => setPart((x) => ({ ...x, packQty: e.target.value }))} />}</Field>
          </div>
          <p className="mt-3 text-xs text-muted">Label H × W is copied from the Master Card header in the next step.</p>
        </Card>
      )}

      {step === "customer" && (
        <Card title="4. Master Card header and AFRF-CS">
          {section(
            "Header",
            <>
              <div className="grid gap-3 sm:grid-cols-2">{fields("Header", ["labelHeightMm", "labelWidthMm"], { span: 1 })}</div>
              <div className={THIRDS}>{fields("Header", ["customerCode", "customerPartCode", "endUser"], { span: 1 })}</div>
            </>,
          )}
          {section(
            "AFRF-CS – Product Specification",
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                {fields("Product Specification", ["packingInstruction"], { kind: "text", span: 1 })}
                {fields("Product Specification", ["afrfForm"], { span: 1 })}
                {fields("Product Specification", ["afrfColor"], { kind: "text", span: 1 })}
                {fields("Product Specification", ["supplierCode"], { span: 1 })}
              </div>
              {fields("Product Specification", ["afrfRemark"], { span: 1 })}
              {fields("Product Specification", ["winding"], { span: 1 })}
            </>,
          )}
        </Card>
      )}

      {step === "process" && (
        <Card title="5. Material spec and process detail">
          <fieldset className="mb-5">
            <legend className="mb-2 text-[0.9375rem] font-semibold">Die Cut Spec</legend>
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">{fields("Die Cut Spec", ["dieRef", "sampleCount"], { span: 1 })}</div>
              <div className={THIRDS}>{fields("Die Cut Spec", ["feedLengthMm", "feedUps", "actualUps"], { span: 1 })}</div>
            </div>
            <p className="mt-2 text-xs text-muted">QPA needs the Feed Length and the UPS. It is calculated when the card is saved; check it on the Material Spec tab.</p>
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="mb-2 text-[0.9375rem] font-semibold">Process Detail</legend>
            <Field label="Routine code" hint="The process route new Job Orders use.">
              {(p) => (
                <Select {...p} value={routineId} onChange={(e) => setRoutineId(e.target.value)}>
                  <option value="">Not set yet</option>
                  {routines.data?.filter((r) => r.status === "ACTIVE").map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code} – {r.steps.map((s) => s.process.name).join(" → ")}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <div className="mt-3">
              <ProcessStepsTable rows={routeSteps.map((st) => ({ ...st, value: proc[st.seq] ?? EMPTY_STEP, path: "" }))} field={() => undefined} onChange={(seq, v) => setProc((m) => ({ ...m, [seq]: v }))} />
            </div>
            {routeSteps.length > 0 && <p className="mt-2 max-w-prose text-xs text-muted">{MACHINE_NOTE}</p>}
          </fieldset>
        </Card>
      )}

      {step === "review" && (
        <Card title="6. Review and create">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[11rem_1fr]">
            <dt className="text-muted">Part Code</dt>
            <dd>{artNo} · {existing?.labelDescription}</dd>
            <dt className="text-muted">Component Codes</dt>
            <dd>{[...existingSons.map((s) => s.materialCode), ...newSons.map((s) => `${s.material!.code}${s.quantity ? ` × ${s.quantity}` : ""}${s.manualQpa ? ` (QPA ${s.manualQpa})` : ""}`)].join(", ")}</dd>
            <dt className="text-muted">Part</dt>
            <dd>
              {artNo} · {part.description} · {part.uom}
              {part.categoryId && ` · ${partCats.data?.find((c) => c.id === part.categoryId)?.name}`}
            </dd>
            <dt className="text-muted">Customer</dt>
            <dd>{[spec.customerCode, spec.customerPartCode, spec.endUser].filter(Boolean).join(" · ") || "—"}</dd>
            <dt className="text-muted">AFRF-CS</dt>
            <dd>{[spec.afrfMaterial, spec.afrfColor, spec.afrfForm, spec.packingInstruction].filter(Boolean).join(" · ") || "—"}</dd>
            <dt className="text-muted">Measurement (H x W)</dt>
            <dd>
              {spec.labelHeightMm} mm x {spec.labelWidthMm} mm, printing direction {spec.winding}{part.pcsPerRoll ? `, ${part.pcsPerRoll} pcs per roll` : ""}{part.packQty ? `, ${part.packQty} rolls per pack` : ""}
            </dd>
            <dt className="text-muted">Material and process</dt>
            <dd>
              {spec.dieRef?.trim() ? `Die ${spec.dieRef.trim()}` : "No die"} · {routine ? `${routine.code} (${routeSteps.length} steps, ${Object.keys(proc).length} with machine data)` : "No routing"}
            </dd>
          </dl>
          <div className="mt-5 border-t border-line pt-4">
            <Checkbox label="Release the Master Card now if it is complete (production orders can then be created)" checked={release} disabled={!can("bom.mastercard.release")} onChange={(e) => setRelease(e.target.checked)} />
            <p className="mt-1 text-xs text-muted">Otherwise it stays a draft to finish in the Master Card editor.</p>
          </div>
          {!canCreate && <p className="mt-3 text-sm text-danger">Your role can't create all of these records (Component Codes, part and Master Card).</p>}
          {running && (
            <p className="mt-4 flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" /> {running}
            </p>
          )}
        </Card>
      )}

      {step === "done" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title={failure ? "Stopped part-way" : "Master Card created"}>
            {failure && (
              <p className="mb-3 flex gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {failure}. {created.length ? "What is listed below is saved." : "Nothing new was saved."}{!productId && " Correct it and carry on; what you typed is kept."}
              </p>
            )}
            <ul className="space-y-2 text-sm">
              {created.map((c) => (
                <li key={c.label} className="flex items-center gap-2">
                  <CheckCircle2 className="size-4 text-success" />
                  <span className="text-muted">{c.label}</span>
                  {c.to ? (
                    <Link to={c.to} className="font-medium text-primary hover:underline">
                      {c.ref}
                    </Link>
                  ) : (
                    <span className="font-medium">{c.ref}</span>
                  )}
                </li>
              ))}
            </ul>
            {problems.length > 0 ? (
              <div className="mt-3 rounded-md bg-warning-soft p-3 text-sm text-warning">
                <p className="font-medium">The Master Card stays a draft until these are done:</p>
                <ul className="mt-1 list-disc pl-5">
                  {problems.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            ) : (
              !failure && release && <Badge tone="success" className="mt-3">Master Card released – ready for production orders</Badge>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {failure && !productId && (
                <Button variant="primary" onClick={() => (resume ? carryOn(resume) : (setFailure(null), setStep("review")))}>
                  Correct and carry on
                </Button>
              )}
              {productId && (
                <Button variant="primary" onClick={() => navigate(`/bom/master-card/${productId}`)}>
                  Open the Master Card
                </Button>
              )}
              <Button onClick={onAnother}>New Master Card</Button>
            </div>
          </Card>
          {productId && <NextJourney
            items={[
              { label: "Check QPA", detail: "Material Spec tab of the Master Card shows each Component Code's QPA with its formula.", action: productId ? <Link to={`/bom/master-card/${productId}?mc=bom`} className="text-xs text-primary hover:underline">Material Spec</Link> : undefined },
              { label: "Create a Production Job Order", detail: "Order quantity, Job Orders and MRS in one journey.", action: <Link to="/planning/production-job-order/new" className="text-xs text-primary hover:underline">New PJO</Link> },
            ]}
          />}
        </div>
      )}

      {step !== "done" && (
        <div className="edge sticky bottom-0 z-10 mt-5 flex flex-wrap items-center gap-2 rounded-lg bg-surface px-4 py-3">
          <Button disabled={index === 0 || !!running} onClick={() => go(ORDER[index - 1]!)}>
            Back
          </Button>
          <span className="text-xs text-muted">
            Step {index + 1} of 6
          </span>
          <div className="flex-1" />
          {step === "review" ? (
            <Button variant="primary" loading={!!running} disabled={!canCreate} onClick={() => void create()}>
              Create Master Card
            </Button>
          ) : (
            <Button variant="primary" onClick={() => go(ORDER[index + 1]!)}>
              Next: {steps[index + 1]!.label}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
