import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { PageHeader, SearchInput } from "@/components/common";
import { Journey, NextJourney, type JourneyStep } from "@/components/journey";
import { Badge, Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { api, ApiError, qs } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { rev, useUoms, type BomRow } from "@/modules/bom/api";
import { ArtworkThumb } from "@/modules/bom/artwork";
import { allowanceText, BOM_QTY_WARNING, groupQty, needParts, requirementQuery, validQty } from "@/modules/bom/material-need";
import { useProduct, useProducts } from "@/modules/bom/product-api";
import { PRIORITIES, useRoutines, type PjoDetail } from "./api";

/**
 * New Production Job Order as one journey, start to end:
 *   1 Product      finished-good part with a released Master Card (or a Part Code without a part)
 *   2 Order        quantity, customer PO, required date, priority (route from the Master Card)
 *   3 Material     what the MRS will ask for: QPA × quantity + waste allowance, from the Master Card
 *   4 Review       release now (makes the MRS and sends it to the WMS) or keep as draft, then create
 *   Done           what was created and what happens next on the floor
 * The order is one job (user request 2026-12-23). An order from Sales is made by its sales order.
 * Everything is created through the normal APIs, one call after another; if
 * one fails, what was already created stays and the screen says so.
 */
type StepId = "product" | "order" | "material" | "review" | "done";

interface Pick {
  bomId: string;
  productId: string | null;
  code: string;
  name: string;
  artworkFile: BomRow["artworkFile"];
  cardRev: number | null;
}
interface Created {
  label: string;
  ref: string;
  to: string;
}

export function NewPjoJourneyPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const uoms = useUoms();
  const routines = useRoutines();
  const [step, setStep] = useState<StepId>("product");
  const [pick, setPick] = useState<Pick | null>(null);
  const [order, setOrder] = useState({ orderQty: "", uom: "PCS", salesOrderRef: "", customerRef: "", requiredDate: "", priority: "NORMAL", orderType: "", soItemRemark: "", remarks: "" });
  const [routineId, setRoutineId] = useState("");
  const [releaseOrder, setReleaseOrder] = useState(can("planning.pjo.release"));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<string | null>(null);
  const [created, setCreated] = useState<Created[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [pjo, setPjo] = useState<{ id: string; pjoNo: string } | null>(null);

  const product = useProduct(pick?.productId ?? "");
  const card = pick?.productId ? product.data?.released ?? null : null;
  const [skipped, setSkipped] = useState<string[]>([]);
  const orderQty = Number(order.orderQty) || 0;
  const need = useQuery({ ...requirementQuery(pick?.productId ?? "", card?.id ?? "", order.orderQty.trim(), order.uom), enabled: step === "material" && !!card && validQty(order.orderQty) });

  useEffect(() => {
    if (product.data) setOrder((o) => ({ ...o, uom: product.data!.uom }));
  }, [product.data]);

  // ----- validation per step ------------------------------------------------
  const check = (s: StepId): Record<string, string> => {
    const e: Record<string, string> = {};
    if (s === "product" && !pick) e.product = "Choose what to produce";
    if (s === "order") {
      if (!(orderQty > 0)) e.orderQty = "Enter the order quantity";
      if (!order.uom) e.uom = "Choose a unit";
      if (pick && !pick.productId && !routineId) e.routine = "Choose the routine (this Part Code has no Master Card)";
      if (pick?.productId && card && !card.routine && !routineId) e.routine = "The Master Card has no routine; choose one";
    }
    return e;
  };
  const ORDER: StepId[] = ["product", "order", "material", "review", "done"];
  const index = ORDER.indexOf(step);
  const go = (to: StepId) => {
    const target = ORDER.indexOf(to);
    if (target > index) {
      for (const s of ORDER.slice(0, target)) {
        const e = check(s);
        if (Object.keys(e).length) {
          setErrors(e);
          setStep(s);
          return;
        }
      }
    }
    setErrors({});
    setStep(to);
  };
  const stepState = (s: StepId): JourneyStep["state"] => {
    if (step === "done") return s === "material" && !(card && releaseOrder) ? "skipped" : "done";
    if (s === "material" && !card) return "skipped";
    return undefined;
  };
  const steps: JourneyStep<StepId>[] = [
    { id: "product", label: "Product", hint: "What to make", state: stepState("product") },
    { id: "order", label: "Order", hint: "Qty, PO, date", state: stepState("order") },
    { id: "material", label: "Material", hint: "MRS from QPA", state: stepState("material") },
    { id: "review", label: "Review", hint: "Release & create", state: stepState("review") },
    { id: "done", label: "Done", hint: "Next on the floor", state: step === "done" && !failure ? "done" : failure ? "error" : undefined },
  ];

  // ----- create -----------------------------------------------------------------
  const create = async () => {
    setFailure(null);
    setCreated([]);
    setSkipped([]);
    const made: Created[] = [];
    const push = (c: Created) => {
      made.push(c);
      setCreated([...made]);
    };
    try {
      setRunning("Creating the Production Job Order…");
      const p = await api.post<{ id: string; pjoNo: string }>("/planning/production-job-orders", {
        bomId: pick!.bomId,
        orderQty: order.orderQty,
        uom: order.uom,
        requiredDate: order.requiredDate || null,
        priority: order.priority,
        salesOrderRef: order.salesOrderRef,
        customerRef: order.customerRef,
        orderType: order.orderType,
        soItemRemark: order.soItemRemark,
        remarks: order.remarks,
      });
      setPjo(p);
      push({ label: "Production Job Order", ref: p.pjoNo, to: `/planning/production-job-order/${p.id}` });
      if (releaseOrder) {
        setRunning(`Releasing ${p.pjoNo} (freezes the Master Card)…`);
        await api.post(`/planning/production-job-orders/${p.id}/release`, routineId ? { routineId } : {});
        const { material } = await api.get<PjoDetail>(`/planning/production-job-orders/${p.id}`);
        for (const m of material.mrs) push({ label: "MRS, sent to the WMS", ref: m.mrsNo, to: `/planning/material-requisition-sheet/${m.id}` });
        if (material.notRequested.length) setSkipped([`No quantity could be worked out for ${material.notRequested.join(", ")}. Request it from the MRS page.`]);
      }
      await qc.invalidateQueries({ queryKey: ["planning"] });
      void qc.invalidateQueries({ queryKey: ["wms"] });
      setStep("done");
    } catch (e) {
      setFailure(e instanceof ApiError ? (e.issues[0]?.message ?? e.message) : String(e));
      setStep("done");
    } finally {
      setRunning(null);
    }
  };

  return (
    <>
      <PageHeader
        title="New Production Job Order"
        description="Choose what to make, then the quantity and material. An order from Sales is made by its sales order, not here."
        crumbs={[{ label: "Planning" }, { label: "Production Job Order", to: "/planning/production-job-order" }, { label: "New" }]}
      />
      <Card className="mb-4">
        <Journey steps={steps} current={step} onSelect={step === "done" || running ? undefined : go} locked={(s) => s === "done"} />
      </Card>

      {step === "product" && <ProductStep pick={pick} onPick={setPick} error={errors.product} />}

      {step === "order" && pick && (
        <Card title={`Order for ${pick.code}`}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Order quantity" required error={errors.orderQty}>{(p) => <Input {...p} inputMode="decimal" value={order.orderQty} onChange={(e) => setOrder((o) => ({ ...o, orderQty: e.target.value }))} autoFocus />}</Field>
            <Field label="Unit" required error={errors.uom}>
              {(p) => (
                <Select {...p} value={order.uom} onChange={(e) => setOrder((o) => ({ ...o, uom: e.target.value }))}>
                  {uoms.data?.map((u) => (
                    <option key={u.code} value={u.code}>
                      {u.code} – {u.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Sales order no." hint="The order number comes from it: SO2600016182 gives P26-16182-01. Without one it is PJO and the year.">{(p) => <Input {...p} maxLength={60} value={order.salesOrderRef} onChange={(e) => setOrder((o) => ({ ...o, salesOrderRef: e.target.value }))} />}</Field>
            <Field label="Customer PO / reference">{(p) => <Input {...p} value={order.customerRef} onChange={(e) => setOrder((o) => ({ ...o, customerRef: e.target.value }))} />}</Field>
            <Field label="Required date">{(p) => <Input {...p} type="date" value={order.requiredDate} onChange={(e) => setOrder((o) => ({ ...o, requiredDate: e.target.value }))} />}</Field>
            <Field label="Priority">
              {(p) => (
                <Select {...p} value={order.priority} onChange={(e) => setOrder((o) => ({ ...o, priority: e.target.value }))}>
                  {PRIORITIES.map((x) => (
                    <option key={x} value={x}>
                      {x.charAt(0) + x.slice(1).toLowerCase()}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Type" hint="Printed on the Production Order, e.g. NEW">{(p) => <Input {...p} maxLength={30} value={order.orderType} onChange={(e) => setOrder((o) => ({ ...o, orderType: e.target.value }))} />}</Field>
            <Field label="Sales order item remark" className="sm:col-span-2">{(p) => <Input {...p} maxLength={500} value={order.soItemRemark} onChange={(e) => setOrder((o) => ({ ...o, soItemRemark: e.target.value }))} />}</Field>
            <Field label="Remarks" className="sm:col-span-2">{(p) => <Textarea {...p} rows={2} value={order.remarks} onChange={(e) => setOrder((o) => ({ ...o, remarks: e.target.value }))} />}</Field>
          </div>
          <div className="mt-5 border-t border-line pt-4">
            <p className="mb-2 text-sm font-semibold">Process route</p>
            {card?.routine && !routineId ? (
              <p className="text-sm">
                From Master Card {rev(card.revisionNo)}: <span className="font-medium">{card.routine.code}</span> – {card.routine.steps.join(" → ")}
              </p>
            ) : null}
            {(!card?.routine || routineId) && (
              <Field label="Routine" error={errors.routine} hint={pick.productId ? "Overrides the Master Card routine for this order." : "This Part Code has no Master Card, so choose the route."}>
                {(p) => (
                  <Select {...p} value={routineId} onChange={(e) => setRoutineId(e.target.value)}>
                    <option value="">{card?.routine ? "Use the Master Card routine" : "Choose…"}</option>
                    {routines.data
                      ?.filter((r) => r.status === "ACTIVE")
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.code} – {r.steps.map((s) => s.process.name).join(" → ")}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
            )}
            {card?.routine && !routineId && (
              <button type="button" className="mt-1 text-xs text-primary hover:underline" onClick={() => setRoutineId(routines.data?.find((r) => r.id === card.routine?.id)?.id ?? "")}>
                Use a different routine
              </button>
            )}
          </div>
        </Card>
      )}

      {step === "material" && (
        <Card title="Material (MRS)">
          {!card ? (
            <p className="text-sm text-muted">No Master Card, so no QPA to calculate material from. Raise the MRS on the MRS page later.</p>
          ) : (
            <>
              <p className="text-sm">The MRS is made and sent to the WMS when the order is released.</p>
              <p className="mt-2 text-xs text-muted">
                Requested quantity = QPA from Master Card {rev(card.revisionNo)} × order quantity, rounded up
                {need.data?.allowance.length ? `, + waste allowance (${allowanceText(need.data.allowance)}).` : ". This card has no waste allowance."}
              </p>
              {need.error && <p className="mt-2 text-sm text-danger">{need.error.message}</p>}
              <div className="relative mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-muted">
                    <tr>
                      <th className="px-2 py-2">Material</th>
                      <th className="px-2 py-2 text-right">QPA</th>
                      <th className="px-2 py-2 text-right whitespace-nowrap">For {orderQty.toLocaleString()} {order.uom}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {card.qpa.map((l) => (
                      <tr key={l.sonCode}>
                        <td className="px-2 py-2">
                          <p className="font-medium">{l.materialCode}</p>
                          <p className="text-xs text-muted">
                            {l.materialDescription}
                          </p>
                        </td>
                        <td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">
                          {l.qpa ?? "—"} {l.uom}
                          {l.source === "BOM" && <p className="max-w-56 text-xs whitespace-normal text-warning">{BOM_QTY_WARNING}</p>}
                        </td>
                        {[0].map((i) => {
                          const n = need.data?.lines.find((x) => x.sonCode === l.sonCode);
                          return (
                            <td key={i} className="px-2 py-2 text-right tabular-nums" title={n?.formula}>
                              {!n ? (need.isFetching ? "…" : "—") : n.total === null ? <span className="text-xs text-warning">{n.formula}</span> : <span className="whitespace-nowrap">{groupQty(n.total)} {l.uom}</span>}
                              {needParts(n) && <p className="text-xs text-muted">{needParts(n)}</p>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      )}

      {step === "review" && pick && (
        <Card title="Review and create">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
            <dt className="text-muted">Product</dt>
            <dd>
              {pick.code} · {pick.name}
              {pick.cardRev ? ` · Master Card ${rev(pick.cardRev)}` : " · no Master Card (Part Code revisions)"}
            </dd>
            <dt className="text-muted">Order</dt>
            <dd>
              {orderQty.toLocaleString()} {order.uom}
              {order.customerRef && ` · PO ${order.customerRef}`}
              {order.requiredDate && ` · required ${order.requiredDate}`} · {order.priority.toLowerCase()} priority
            </dd>
            <dt className="text-muted">Route</dt>
            <dd>{routineId ? routines.data?.find((r) => r.id === routineId)?.code : (card?.routine?.code ?? "—")}</dd>
          </dl>
          <div className="mt-5 space-y-2 border-t border-line pt-4">
            <Checkbox label="Release the order now (freezes the Master Card, artwork and BOM revisions, puts it on the shopfloor and sends its MRS to the WMS)" checked={releaseOrder} disabled={!can("planning.pjo.release")} onChange={(e) => setReleaseOrder(e.target.checked)} />
            {!releaseOrder && <p className="text-xs text-muted">Kept as a draft: release it from the Production Job Order page when ready.</p>}
          </div>
          {running && (
            <p className="mt-4 flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" /> {running}
            </p>
          )}
        </Card>
      )}

      {step === "done" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title={failure ? "Stopped part-way" : "Created"}>
            {failure && (
              <p className="mb-3 flex gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {failure} Everything listed below was created; continue from the Production Job Order.
              </p>
            )}
            <ul className="space-y-2 text-sm">
              {created.map((c) => (
                <li key={c.ref} className="flex items-center gap-2">
                  <CheckCircle2 className="size-4 text-success" />
                  <span className="text-muted">{c.label}</span>
                  <Link to={c.to} className="font-medium text-primary hover:underline">
                    {c.ref}
                  </Link>
                </li>
              ))}
            </ul>
            {skipped.map((s) => (
              <p key={s} className="mt-3 rounded-md bg-warning-soft p-2 text-sm text-warning">{s}</p>
            ))}
            <div className="mt-4 flex flex-wrap gap-2">
              {pjo && <Button variant="primary" onClick={() => navigate(`/planning/production-job-order/${pjo.id}`)}>Open {pjo.pjoNo}</Button>}
              <Button onClick={() => window.location.reload()}>Create another</Button>
            </div>
          </Card>
          <NextJourney
            items={[
              { label: "Issue material", detail: "The WMS checks and books the stock, then the store issues the booked lots.", action: <Link to="/planning/material-requisition-sheet" className="text-xs text-primary hover:underline">MRS</Link> },
              { label: "Run the job", detail: "Operators scan the order's barcode on the handheld: Check In, record output, Check Out per process.", action: <Link to="/planning/production-job-order?stage=in_progress" className="text-xs text-primary hover:underline">Orders in progress</Link> },
              { label: "OQC", detail: "Offer the finished labels to QC; a passed lot is released.", action: <Link to="/qc/oqc-check-in-out" className="text-xs text-primary hover:underline">OQC</Link> },
              { label: "Shipping labels", detail: "Print carton labels for the released quantity.", action: <Link to="/qc/shipping-label" className="text-xs text-primary hover:underline">Labels</Link> },
              { label: "Complete the order", detail: "Close the Production Job Order from its page (Completion card)." },
            ]}
          />
        </div>
      )}

      {step !== "done" && (
        <div className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center gap-2 rounded-md edge bg-surface px-4 py-3">
          <Button disabled={index === 0 || !!running} onClick={() => go(ORDER[index - 1]!)}>
            Back
          </Button>
          <span className="text-xs text-muted">
            Step {index + 1} of 4 · {steps[index]!.label}
          </span>
          <div className="flex-1" />
          {step === "review" ? (
            <Button variant="primary" loading={!!running} disabled={!can("planning.pjo.create")} onClick={() => void create()}>
              Create {releaseOrder ? "and release" : "as draft"}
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

/** Step 1: finished-good parts with a released Master Card, or a Part Code without a part. */
function ProductStep({ pick, onPick, error }: { pick: Pick | null; onPick: (p: Pick) => void; error?: string }) {
  const [mode, setMode] = useState<"card" | "father">("card");
  const [q, setQ] = useState("");
  const cards = useProducts({ page: 1, pageSize: 25, q, card: "released", status: "ACTIVE" });
  const fathers = useQuery({ queryKey: ["boms", "no-part", q], queryFn: () => api.list<BomRow>(`/boms${qs({ q, status: "ACTIVE", product: "without", pageSize: 20 })}`), enabled: mode === "father" });
  const tile = (p: Pick, sub: string, badge: ReactNode) => (
    <button
      key={p.bomId}
      type="button"
      onClick={() => onPick(p)}
      className={`flex items-center gap-3 rounded-lg border p-3 text-left text-sm transition ${pick?.bomId === p.bomId ? "border-primary bg-primary-soft" : "border-line hover:border-primary/50"}`}
    >
      <ArtworkThumb file={p.artworkFile} className="size-14" />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{p.code}</span>
        <span className="line-clamp-1 text-xs text-muted">{p.name}</span>
        <span className="text-xs text-muted">{sub}</span>
      </span>
      {badge}
    </button>
  );
  return (
    <Card title="What do you want to produce?">
      <div className="mb-3 flex flex-wrap gap-2">
        <Button variant={mode === "card" ? "primary" : "secondary"} size="sm" onClick={() => setMode("card")}>
          With a Master Card
        </Button>
        <Button variant={mode === "father" ? "primary" : "secondary"} size="sm" onClick={() => setMode("father")}>
          Without a Master Card
        </Button>
      </div>
      <SearchInput value={q} onChange={setQ} placeholder={mode === "card" ? "Part code, name, customer" : "Part Code or label description"} />
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {mode === "card"
          ? cards.data?.data.map((p) =>
              tile(
                { bomId: p.bomId, productId: p.id, code: p.productCode, name: p.name, artworkFile: p.artworkFile, cardRev: p.currentCardRevNo },
                p.customerName ?? "",
                <Badge tone="success">Card {rev(p.currentCardRevNo)}</Badge>,
              ),
            )
          : fathers.data?.data.map((b) => tile({ bomId: b.id, productId: null, code: b.fatherCode, name: b.labelDescription, artworkFile: b.artworkFile, cardRev: null }, `${b.sonCount} materials`, <Badge tone="neutral">No part</Badge>))}
      </div>
      {mode === "card" && cards.data && !cards.data.data.length && (
        <p className="mt-3 text-sm text-muted">
          No finished-good part with a released Master Card{q ? " matches" : ""}. Release one under{" "}
          <Link to="/bom" className="text-primary hover:underline">
            Master Card
          </Link>
          .
        </p>
      )}
    </Card>
  );
}
