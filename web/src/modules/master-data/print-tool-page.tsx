import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { DataTable, PageHeader, SearchInput, type Column } from "@/components/common";
import { ColourField, FormDialog, JobOrderField, LookupField, useUrlFilters, type Picked } from "@/components/forms";
import { StatusBadge } from "@/components/status";
import { Badge, Button, Card, Field, Input, Select, Textarea, type Tone } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { newTxnId } from "@/lib/use-form-error";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import { DIE_CONDITION_LABEL, type DieCondition } from "./api";
import { LocationSelect, SUPPLIER_NAMES_LIST, SupplierNameOptions, useMasterHint } from "./reference-pickers";

/** Master Data › Print Tooling Master: plates, cylinders, screens and anilox rollers, checked by pre-press against their artwork. */

type ToolType = "PLATE" | "CYLINDER" | "SCREEN" | "ANILOX";
const TYPE_LABEL: Record<ToolType, string> = { PLATE: "Plate", CYLINDER: "Cylinder", SCREEN: "Screen", ANILOX: "Anilox roller" };
interface PrintTool {
  id: string;
  code: string;
  toolType: ToolType;
  description: string;
  bom: { id: string; fatherCode: string } | null;
  artworkRevision: { id: string; revisionNo: number; labelDescription: string } | null;
  colourName: string | null;
  colour: { id: string; code: string; name: string; revisionNo: number } | null;
  lineCount: number | null;
  cellVolume: string | null;
  repeatMm: string | null;
  thicknessMm: string | null;
  condition: DieCondition;
  location: string | null;
  supplierName: string | null;
  /** Expected life and what was recorded; a tool over its life is only pointed out. */
  maxImpressions: number | null;
  usedImpressions: number;
  lifePct: number | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
  verificationNote: string | null;
  remarks: string | null;
  status: "ACTIVE" | "INACTIVE";
}
const Life = ({ tool: t }: { tool: PrintTool }) => {
  if (!t.maxImpressions && !t.usedImpressions) return <>—</>;
  const pct = t.lifePct ?? 0;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-sm tabular-nums">
      {formatQty(t.usedImpressions)}
      {t.maxImpressions && ` of ${formatQty(t.maxImpressions)}`}
      {pct >= 100 ? <Badge tone="danger">Life used up</Badge> : pct >= 90 ? <Badge tone="warning">{formatQty(pct)}% used</Badge> : null}
    </span>
  );
};
const rev = (n: number) => `Rev ${String(n).padStart(2, "0")}`;

export function PrintToolPage() {
  const { can } = useAuth();
  const manage = can("planning.master.manage");
  const { get, set, page } = useUrlFilters();
  const p = { page, q: get("q"), type: get("type"), status: get("status") };
  const list = useQuery({ queryKey: ["print-tools", p], queryFn: () => api.list<PrintTool>(`/print-tools${qs(p)}`), placeholderData: (prev) => prev });
  const [dialog, setDialog] = useState<{ kind: "edit" | "verify" | "status" | "use"; tool: PrintTool } | { kind: "new" } | null>(null);
  const columns: Column<PrintTool>[] = [
    {
      key: "code",
      header: "Tool no.",
      cell: (t) => (
        <div className="min-w-0">
          <p className="font-medium whitespace-nowrap">{t.code}</p>
          <p className="line-clamp-1 max-w-xs text-xs text-muted">{t.description}</p>
        </div>
      ),
    },
    { key: "type", header: "Type", cell: (t) => TYPE_LABEL[t.toolType] },
    {
      key: "art",
      mobile: "row",
      header: "Made for",
      cell: (t) =>
        t.bom && t.artworkRevision ? (
          <div>
            <p className="whitespace-nowrap">
              {t.bom.fatherCode}, {rev(t.artworkRevision.revisionNo)}
            </p>
            <p className="text-xs text-muted">{[t.colourName, t.colour?.code].filter(Boolean).join(" · ")}</p>
          </div>
        ) : (
          "Any artwork"
        ),
    },
    { key: "spec", header: "Specification", hideOnMobile: true, cell: (t) => <span className="text-sm">{[t.lineCount && `${t.lineCount} lines`, t.cellVolume && `${formatQty(t.cellVolume)} cm³/m²`, t.repeatMm && `repeat ${formatQty(t.repeatMm)} mm`, t.thicknessMm && `${formatQty(t.thicknessMm)} mm thick`].filter(Boolean).join(", ") || "—"}</span> },
    { key: "loc", header: "Location", hideOnMobile: true, cell: (t) => t.location ?? "—" },
    { key: "life", header: "Impressions", hideOnMobile: true, cell: (t) => <Life tool={t} /> },
    { key: "check", header: "Pre-press check", cell: (t) => (t.verifiedAt ? <span className="text-sm">{formatDate(t.verifiedAt)}, {t.verifiedBy}</span> : <Badge tone="warning">Not checked</Badge>) },
    { key: "status", header: "Condition", cell: (t) => (t.status === "ACTIVE" ? <Badge tone={t.condition === "GOOD" ? "success" : t.condition === "WORN" ? "warning" : "danger"}>{DIE_CONDITION_LABEL[t.condition]}</Badge> : <StatusBadge kind="record" value={t.status} />) },
    ...(manage
      ? [
          {
            key: "actions",
            header: "",
            className: "text-right whitespace-nowrap",
            cell: (t: PrintTool) => (
              <span onClick={(e) => e.stopPropagation()}>
                {t.status === "ACTIVE" && !t.verifiedAt && (
                  <Button size="sm" onClick={() => setDialog({ kind: "verify", tool: t })}>
                    Check
                  </Button>
                )}{" "}
                {t.status === "ACTIVE" && (
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "use", tool: t })}>
                    Record use
                  </Button>
                )}{" "}
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "status", tool: t })}>
                  {t.status === "ACTIVE" ? "Retire" : "Reactivate"}
                </Button>
              </span>
            ),
          },
        ]
      : []),
  ];
  const close = () => setDialog(null);
  return (
    <>
      <PageHeader
        title="Print Tooling Master"
        description="Plates, cylinders and screens with the artwork they were made from, and anilox rollers."
        crumbs={[{ label: "Master Data" }, { label: "Print Tooling Master" }]}
        actions={
          manage && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setDialog({ kind: "new" })}>
              New tool
            </Button>
          )
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.data}
        rowKey={(t) => t.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        page={page}
        pageCount={list.data?.meta.pageCount}
        total={list.data?.meta.total}
        onPage={(n) => set({ page: String(n) })}
        onRowClick={manage ? (tool) => setDialog({ kind: "edit", tool }) : undefined}
        toolbar={
          <>
            <SearchInput value={get("q")} onChange={(v) => set({ q: v })} placeholder="Tool no., Parent Code, colour" />
            <Select value={get("type")} onChange={(e) => set({ type: e.target.value })} className="sm:w-44" aria-label="Type">
              <option value="">All types</option>
              {Object.entries(TYPE_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
            <Select value={get("status")} onChange={(e) => set({ status: e.target.value })} className="sm:w-44" aria-label="Status">
              <option value="">In use and retired</option>
              <option value="ACTIVE">In use</option>
              <option value="INACTIVE">Retired</option>
            </Select>
          </>
        }
        empty={<p className="px-4 py-12 text-center text-sm text-muted">No print tools found.</p>}
      />
      {dialog?.kind === "new" && <ToolDialog onClose={close} />}
      {dialog?.kind === "edit" && <ToolDialog tool={dialog.tool} onClose={close} />}
      {dialog?.kind === "verify" && <VerifyDialog tool={dialog.tool} onClose={close} />}
      {dialog?.kind === "use" && <UseDialog tool={dialog.tool} onClose={close} />}
      {dialog?.kind === "status" && <StatusDialog tool={dialog.tool} onClose={close} />}
    </>
  );
}

const KEYS = ["description", "colourName", "lineCount", "cellVolume", "repeatMm", "thicknessMm", "location", "supplierName", "maxImpressions", "remarks"] as const;

function ToolDialog({ tool, onClose }: { tool?: PrintTool; onClose: () => void }) {
  const [code, setCode] = useState(tool?.code ?? "");
  const [toolType, setType] = useState<ToolType>(tool?.toolType ?? "PLATE");
  const [condition, setCondition] = useState<DieCondition>(tool?.condition ?? "GOOD");
  const [form, setForm] = useState(() => Object.fromEntries(KEYS.map((k) => [k, tool?.[k] == null ? "" : String(tool[k])])) as Record<(typeof KEYS)[number], string>);
  const supplierHint = useMasterHint("supplierName", form.supplierName);
  const [bom, setBom] = useState<Picked | null>(tool?.bom ? { id: tool.bom.id, label: tool.bom.fatherCode, hint: tool.artworkRevision?.labelDescription } : null);
  const [artworkId, setArtworkId] = useState(tool?.artworkRevision?.id ?? "");
  const [colour, setColour] = useState<Picked | null>(tool?.colour ? { id: tool.colour.id, label: `${tool.colour.code} – ${tool.colour.name}`, hint: rev(tool.colour.revisionNo) } : null);
  const anilox = toolType === "ANILOX";
  const revisions = useQuery({ queryKey: ["boms", "detail", bom?.id, "artwork"], queryFn: () => api.get<{ id: string; revisionNo: number; labelDescription: string }[]>(`/boms/${bom!.id}/artwork-revisions`), enabled: !!bom && !anilox });
  // A new tool is made from the newest artwork unless somebody chooses another.
  const artwork = anilox ? null : artworkId || (bom ? (revisions.data?.[0]?.id ?? null) : null);
  const text = (k: (typeof KEYS)[number], label: string, field: (p: string) => string | undefined, extra: { required?: boolean; decimal?: boolean; hint?: string } = {}) => (
    <Field label={label} required={extra.required} hint={extra.hint} error={field(k)}>
      {(p) => <Input {...p} inputMode={extra.decimal ? "decimal" : undefined} value={form[k]} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />}
    </Field>
  );
  return (
    <FormDialog<PrintTool>
      title={tool ? `Edit ${tool.code}` : "New print tool"}
      size="lg"
      description={tool?.verifiedAt ? "Changing the artwork or the colour needs a new pre-press check." : undefined}
      refresh={["print-tools"]}
      onClose={onClose}
      done={(t) => `${t.code} saved.`}
      onSave={() => {
        const payload = { ...form, condition, artworkRevisionId: artwork, colourStandardId: colour?.id ?? null };
        return tool ? api.patch(`/print-tools/${tool.id}`, payload) : api.post("/print-tools", { ...payload, code, toolType });
      }}
    >
      {(field) => (
        <>
          <Field label="Tool no." required error={field("code")} hint={tool ? "Tool numbers can't be changed." : undefined}>
            {(p) => <Input {...p} value={code} disabled={!!tool} onChange={(e) => setCode(e.target.value)} />}
          </Field>
          <Field label="Type" required error={field("toolType")}>
            {(p) => (
              <Select {...p} value={toolType} disabled={!!tool} onChange={(e) => setType(e.target.value as ToolType)}>
                {Object.entries(TYPE_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {text("description", "Description", field, { required: true })}
          {!anilox && text("colourName", "Colour it prints", field, { required: true, hint: "e.g. Cyan, White, Varnish" })}
          {!anilox && (
            <>
              <LookupField
                label="Parent Code"
                required
                placeholder="Parent Code or label"
                value={bom}
                onChange={(b) => {
                  setBom(b);
                  setArtworkId("");
                }}
                queryKey="bom"
                search={async (q) => (await api.list<{ id: string; fatherCode: string; labelDescription: string }>(`/boms${qs({ page: 1, pageSize: 10, q })}`)).data.map((b) => ({ id: b.id, label: b.fatherCode, hint: b.labelDescription }))}
                error={bom ? undefined : field("artworkRevisionId")}
              />
              <Field label="Artwork revision" required error={bom ? field("artworkRevisionId") : undefined}>
                {(p) => (
                  <Select {...p} value={artwork ?? ""} disabled={!bom} onChange={(e) => setArtworkId(e.target.value)}>
                    {!revisions.data && <option value="">—</option>}
                    {revisions.data?.map((r) => (
                      <option key={r.id} value={r.id}>
                        {rev(r.revisionNo)} – {r.labelDescription}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <ColourField value={colour} onChange={setColour} error={field("colourStandardId")} />
            </>
          )}
          {text("lineCount", anilox ? "Line count (lines/cm)" : "Screen ruling (lines)", field, { decimal: true })}
          {anilox && text("cellVolume", "Cell volume (cm³/m²)", field, { decimal: true })}
          {!anilox && text("repeatMm", "Repeat (mm)", field, { decimal: true })}
          {!anilox && text("thicknessMm", "Thickness (mm)", field, { decimal: true })}
          <Field label="Condition" error={field("condition")}>
            {(p) => (
              <Select {...p} value={condition} onChange={(e) => setCondition(e.target.value as DieCondition)}>
                {Object.entries(DIE_CONDITION_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Location" error={field("location")} hint="From the Warehouse Master">
            {(p) => <LocationSelect {...p} value={form.location} onChange={(location) => setForm((f) => ({ ...f, location }))} />}
          </Field>
          <Field label="Supplier" error={field("supplierName")} hint={supplierHint}>
            {(p) => (
              <>
                <Input {...p} list={SUPPLIER_NAMES_LIST} value={form.supplierName} onChange={(e) => setForm((f) => ({ ...f, supplierName: e.target.value }))} />
                <SupplierNameOptions />
              </>
            )}
          </Field>
          {text("maxImpressions", "Expected life (impressions)", field, { decimal: true, hint: "Warns at 90%. Empty means no limit." })}
          <Field label="Remarks" error={field("remarks")} className="sm:col-span-2">
            {(p) => <Textarea {...p} rows={2} value={form.remarks} onChange={(e) => setForm((f) => ({ ...f, remarks: e.target.value }))} />}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

/** Impressions are typed in: the press counter isn't connected. */
function UseDialog({ tool, workOrderId, onClose }: { tool: PrintTool; workOrderId?: string; onClose: () => void }) {
  const [wo, setWo] = useState<Picked | null>(null);
  const [impressions, setImpressions] = useState("");
  const [note, setNote] = useState("");
  const [txn] = useState(newTxnId);
  const log = useQuery({ queryKey: ["print-tools", "usages", tool.id], queryFn: () => api.get<Usage[]>(`/print-tools/${tool.id}/usages`) });
  return (
    <FormDialog
      title={`Record use of ${tool.code}`}
      description={`${formatQty(tool.usedImpressions)}${tool.maxImpressions ? ` of ${formatQty(tool.maxImpressions)}` : ""} impressions so far`}
      done={`Use of ${tool.code} recorded.`}
      refresh={["print-tools"]}
      onClose={onClose}
      onSave={() => api.post(`/print-tools/${tool.id}/usages`, { workOrderId: workOrderId ?? wo?.id ?? null, impressions: Number(impressions) || 0, note, clientTxnId: txn })}
    >
      {(field) => (
        <>
          <Field label="Impressions" required error={field("impressions")} hint="Use a minus to correct a mistake">
            {(p) => <Input {...p} value={impressions} onChange={(e) => setImpressions(e.target.value)} />}
          </Field>
          {!workOrderId && <JobOrderField value={wo} onChange={setWo} error={field("workOrderId")} />}
          <Field label="Note" error={field("note")} className="sm:col-span-2">
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          {!!log.data?.length && (
            <section className="sm:col-span-2">
              <h3 className="mb-1 text-sm font-semibold">Latest entries</h3>
              <ul className="divide-y divide-line text-sm">
                {log.data.slice(0, 5).map((u) => (
                  <li key={u.id} className="flex justify-between gap-3 py-1.5">
                    <span>{[formatDateTime(u.createdAt), u.workOrder?.woNo, u.createdBy, u.note].filter(Boolean).join(", ")}</span>
                    <span className="tabular-nums">{formatQty(u.impressions)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </FormDialog>
  );
}
interface Usage {
  id: string;
  impressions: number;
  note: string | null;
  workOrder: { id: string; woNo: string } | null;
  createdAt: string;
  createdBy: string | null;
}

function VerifyDialog({ tool, onClose }: { tool: PrintTool; onClose: () => void }) {
  const [note, setNote] = useState("");
  return (
    <FormDialog
      title={`Pre-press check of ${tool.code}`}
      description={tool.artworkRevision ? `Confirm that this ${TYPE_LABEL[tool.toolType].toLowerCase()} matches ${tool.bom?.fatherCode} artwork ${rev(tool.artworkRevision.revisionNo)}, colour ${tool.colourName}.` : "Confirm that this roller is fit for use."}
      confirmLabel="It matches"
      done={`${tool.code} checked.`}
      refresh={["print-tools"]}
      onClose={onClose}
      onSave={() => api.post(`/print-tools/${tool.id}/verify`, { note })}
    >
      {(field) => (
        <Field label="Note" error={field("note")} className="sm:col-span-2" hint="e.g. compared with the signed proof">
          {(p) => <Textarea {...p} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      )}
    </FormDialog>
  );
}

function StatusDialog({ tool, onClose }: { tool: PrintTool; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const retire = tool.status === "ACTIVE";
  return (
    <FormDialog
      title={`${retire ? "Retire" : "Reactivate"} ${tool.code}?`}
      description={retire ? "It stays on record but is no longer shown for Job Orders." : "It can be used again."}
      confirmLabel={retire ? "Retire" : "Reactivate"}
      tone={retire ? "danger" : "primary"}
      done={`${tool.code} ${retire ? "retired" : "reactivated"}.`}
      refresh={["print-tools"]}
      onClose={onClose}
      onSave={() => api.put(`/print-tools/${tool.id}/status`, { status: retire ? "INACTIVE" : "ACTIVE", reason })}
    >
      {(field) => (
        <Field label="Reason" required={retire} error={field("reason")} className="sm:col-span-2">
          {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
    </FormDialog>
  );
}

type ToolState = "READY" | "NOT_VERIFIED" | "OTHER_ARTWORK" | "DAMAGED";
const STATE: Record<ToolState, [string, Tone]> = { READY: ["Ready", "success"], NOT_VERIFIED: ["Not checked", "warning"], OTHER_ARTWORK: ["Other artwork revision", "danger"], DAMAGED: ["Damaged", "danger"] };

/** Job Order page: plates, cylinders and screens of its Parent Code against the artwork frozen on the order. */
export function WorkOrderToolsCard({ workOrderId, artworkRevision }: { workOrderId: string; artworkRevision: number }) {
  const tools = useQuery({ queryKey: ["print-tools", "wo", workOrderId], queryFn: () => api.get<(PrintTool & { state: ToolState })[]>(`/print-tools/for-work-order/${workOrderId}`) });
  const { can } = useAuth();
  const [using, setUsing] = useState<PrintTool | null>(null);
  if (!tools.data?.length) return null;
  return (
    <Card title="Print tooling" className="mb-4">
      <p className="mb-2 text-sm text-muted">This job prints artwork {rev(artworkRevision)}.</p>
      <ul className="divide-y divide-line text-sm">
        {tools.data.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 last:pb-0">
            <span>
              <span className="font-medium">{t.code}</span> {TYPE_LABEL[t.toolType]}, {t.colourName}, {t.artworkRevision && rev(t.artworkRevision.revisionNo)}
              {t.location && <span className="text-muted">, {t.location}</span>}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              {(t.maxImpressions || t.usedImpressions > 0) && <Life tool={t} />}
              <Badge tone={STATE[t.state][1]}>{STATE[t.state][0]}</Badge>
              {(can("planning.master.manage") || can("shopfloor.output.record")) && (
                <Button size="sm" variant="ghost" onClick={() => setUsing(t)}>
                  Record use
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {using && <UseDialog tool={using} workOrderId={workOrderId} onClose={() => setUsing(null)} />}
    </Card>
  );
}
