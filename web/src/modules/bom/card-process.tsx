import { Field, Input, Select } from "@/components/ui";
import { categoriesFor, useMachineCategories, useMachines, type Machine } from "@/modules/planning/api";
import type { CardSpec, ProcessDetailRow } from "./product-api";

/**
 * Process Detail – Engineering of the Master Card: the figures of each routine
 * step and the Printing Machine block. Used by the draft form and by product
 * onboarding. Kept as text while typing; `buildProcess` / `buildPrinting` give
 * the values to send.
 */
export const EMPTY_STEP = { machineCategoryId: "", defaultMachineId: "", setupMins: "", outputPerPress: "", noOfPrint: "", speed: "", speedUom: "" };
export type StepValues = typeof EMPTY_STEP;
export interface PrintingValues {
  machines: { machineCategoryId: string; machineId: string }[];
  noOfPrint: string;
  setupMins: string;
  outputPerPress: string;
  speed: string;
  speedUom: string;
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: string) => (v.trim() === "" ? null : Number(v));
/** A machine that isn't in the chosen category is cleared with the category change. */
const keepMachine = (machines: Machine[] | undefined, machineId: string, categoryId: string) => (categoryId && machines?.find((m) => m.id === machineId)?.categoryId !== categoryId ? "" : machineId);

export const stepValues = (r: ProcessDetailRow | undefined): StepValues => ({
  machineCategoryId: text(r?.machineCategoryId),
  defaultMachineId: text(r?.defaultMachineId),
  setupMins: text(r?.setupMins),
  outputPerPress: text(r?.outputPerPress),
  noOfPrint: text(r?.noOfPrint),
  speed: text(r?.speed),
  speedUom: text(r?.speedUom),
});
export const buildProcess = (rows: (StepValues & { seq: number })[]): ProcessDetailRow[] =>
  rows
    .filter((r) => (Object.keys(EMPTY_STEP) as (keyof StepValues)[]).some((k) => r[k].trim()))
    .map((r) => ({
      seq: r.seq,
      machineCategoryId: r.machineCategoryId || null,
      defaultMachineId: r.defaultMachineId || null,
      setupMins: num(r.setupMins),
      outputPerPress: num(r.outputPerPress),
      noOfPrint: num(r.noOfPrint),
      speed: num(r.speed),
      speedUom: r.speedUom.trim() || null,
    }));

export function printingValues(spec: CardSpec): PrintingValues {
  // Older cards kept these figures on each machine row.
  const old = (spec.printingMachines?.[0] ?? {}) as { noOfPrint?: number; setupMins?: number; outputPerPress?: number; speed?: number };
  return {
  machines: [0, 1, 2].map((i) => ({ machineCategoryId: text(spec.printingMachines?.[i]?.machineCategoryId), machineId: text(spec.printingMachines?.[i]?.machineId) })),
  noOfPrint: text(spec.printNoOfPrint ?? old.noOfPrint),
  setupMins: text(spec.printSetupMins ?? old.setupMins),
  outputPerPress: text(spec.printOutputPerPress ?? old.outputPerPress),
  speed: text(spec.printSpeed ?? old.speed),
  speedUom: text(spec.printSpeedUom),
  };
}
/** Rows keep their place (1 to 3); empty ones after the last filled one are left out. */
export function buildPrinting(v: PrintingValues): Partial<CardSpec> {
  const last = v.machines.reduce((n, m, i) => (m.machineCategoryId || m.machineId ? i + 1 : n), 0);
  const n = (key: keyof CardSpec, value: string) => (value.trim() ? { [key]: Number(value) } : {});
  return {
    ...(last ? { printingMachines: v.machines.slice(0, last).map((m) => ({ machineCategoryId: m.machineCategoryId || null, machineId: m.machineId || null })) } : {}),
    ...n("printNoOfPrint", v.noOfPrint),
    ...n("printSetupMins", v.setupMins),
    ...n("printOutputPerPress", v.outputPerPress),
    ...n("printSpeed", v.speed),
    ...(v.speedUom.trim() ? { printSpeedUom: v.speedUom.trim() } : {}),
  };
}

type FieldError = (path: string) => string | undefined;

function MachineOptions({ machines, categoryId, categoryIds, value }: { machines: Machine[] | undefined; categoryId: string; categoryIds?: Set<string>; value: string }) {
  return (
    <>
      <option value="">Not set</option>
      {machines
        ?.filter((m) => m.id === value || (m.isActive && (categoryId ? m.categoryId === categoryId : !categoryIds || categoryIds.has(m.categoryId))))
        .map((m) => (
          <option key={m.id} value={m.id}>
            {m.code} – {m.name}
          </option>
        ))}
    </>
  );
}

/** Process Detail: one row per routine step, columns as on the card. */
export function ProcessStepsTable({ rows, onChange, field, disabled }: { rows: { seq: number; processId: string | undefined; process: string; value: StepValues; path: string }[]; onChange: (seq: number, v: StepValues) => void; field: FieldError; disabled?: boolean }) {
  const cats = useMachineCategories();
  const machines = useMachines();
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[70rem] text-left text-sm">
        <thead className="text-xs text-muted">
          <tr>
            {["Seq No", "Process", "Machine Category", "Default Machine", "Setup Time (mins)", "Output Per Press", "No of Print", "Speed Time", "Speed UOM"].map((h) => (
              <th key={h} className="px-1.5 py-2">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.length === 0 && (
            <tr>
              <td colSpan={9} className="px-1.5 py-4 text-muted">
                Choose a routine code to fill in its processes.
              </td>
            </tr>
          )}
          {rows.map(({ seq, processId, process, value, path }) => {
            const able = categoriesFor(cats.data, processId, value.machineCategoryId);
            const set = (patch: Partial<StepValues>) => onChange(seq, { ...value, ...patch });
            const props = (key: keyof StepValues, label: string) => ({ "aria-label": `${process}: ${label}`, "aria-invalid": !!field(`${path}.${key}`), value: value[key], disabled });
            const error = (key: keyof StepValues) => field(`${path}.${key}`) && <p className="mt-1 text-xs text-danger">{field(`${path}.${key}`)}</p>;
            const figure = (key: "setupMins" | "outputPerPress" | "noOfPrint" | "speed", label: string) => (
              <td className="w-28 px-1.5 py-2">
                <Input {...props(key, label)} className="text-right" inputMode={key === "noOfPrint" ? "numeric" : "decimal"} onChange={(e) => set({ [key]: e.target.value })} />
                {error(key)}
              </td>
            );
            return (
              <tr key={seq} className="align-top">
                <td className="px-1.5 py-4">{seq}</td>
                <td className="px-1.5 py-4 font-medium">{process}</td>
                <td className="min-w-44 px-1.5 py-2">
                  <Select {...props("machineCategoryId", "machine category")} onChange={(e) => set({ machineCategoryId: e.target.value, defaultMachineId: keepMachine(machines.data, value.defaultMachineId, e.target.value) })}>
                    <option value="">Any machine</option>
                    {able.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} – {c.name}
                      </option>
                    ))}
                  </Select>
                  {error("machineCategoryId")}
                </td>
                <td className="min-w-44 px-1.5 py-2">
                  <Select {...props("defaultMachineId", "default machine")} onChange={(e) => set({ defaultMachineId: e.target.value })}>
                    <MachineOptions machines={machines.data} categoryId={value.machineCategoryId} categoryIds={new Set(able.map((c) => c.id))} value={value.defaultMachineId} />
                  </Select>
                  {error("defaultMachineId")}
                </td>
                {figure("setupMins", "setup time in minutes")}
                {figure("outputPerPress", "output per press")}
                {figure("noOfPrint", "number of print")}
                {figure("speed", "speed time")}
                <td className="w-28 px-1.5 py-2">
                  <Input {...props("speedUom", "speed unit")} maxLength={20} placeholder="m/min" onChange={(e) => set({ speedUom: e.target.value })} />
                  {error("speedUom")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Printing Machine: up to three machines and one set of figures for them. */
export function PrintingMachineFields({ value, onChange, field, disabled }: { value: PrintingValues; onChange: (v: PrintingValues) => void; field: FieldError; disabled?: boolean }) {
  const cats = useMachineCategories();
  const machines = useMachines();
  const setRow = (i: number, patch: Partial<PrintingValues["machines"][number]>) => onChange({ ...value, machines: value.machines.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const input = (k: "noOfPrint" | "setupMins" | "outputPerPress" | "speed", key: string, label: string) => (
    <Field label={label} error={field(`spec.${key}`)}>
      {(p) => <Input {...p} inputMode={k === "noOfPrint" ? "numeric" : "decimal"} value={value[k]} disabled={disabled} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />}
    </Field>
  );
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-[0.9375rem] font-semibold">Printing Machine</legend>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ol className="space-y-3">
          {value.machines.map((m, i) => (
            <li key={i} className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)] items-start gap-2">
              <span className="pt-8 text-sm font-semibold">{i + 1}</span>
              <Field label="Machine Category" error={field(`spec.printingMachines.${i}.machineCategoryId`)}>
                {(p) => (
                  <Select {...p} value={m.machineCategoryId} disabled={disabled} onChange={(e) => setRow(i, { machineCategoryId: e.target.value, machineId: keepMachine(machines.data, m.machineId, e.target.value) })}>
                    <option value="">Not set</option>
                    {cats.data
                      ?.filter((c) => c.status === "ACTIVE" || c.id === m.machineCategoryId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} – {c.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Field label="Machine Code" error={field(`spec.printingMachines.${i}.machineId`)}>
                {(p) => (
                  <Select {...p} value={m.machineId} disabled={disabled} onChange={(e) => setRow(i, { machineId: e.target.value })}>
                    <MachineOptions machines={machines.data} categoryId={m.machineCategoryId} value={m.machineId} />
                  </Select>
                )}
              </Field>
            </li>
          ))}
        </ol>
        <div className="grid grid-cols-2 content-start gap-3 *:nth-[-n+3]:col-span-2">
          {input("noOfPrint", "printNoOfPrint", "No of Print")}
          {input("setupMins", "printSetupMins", "Setup Time (mins)")}
          {input("outputPerPress", "printOutputPerPress", "Output Per Press")}
          {input("speed", "printSpeed", "Speed Time")}
          <Field label="Speed UOM" error={field("spec.printSpeedUom")}>
            {(p) => <Input {...p} value={value.speedUom} disabled={disabled} maxLength={20} placeholder="m/min" onChange={(e) => onChange({ ...value, speedUom: e.target.value })} />}
          </Field>
        </div>
      </div>
    </fieldset>
  );
}

export const MACHINE_NOTE = "These figures are what the card says. Auto schedule still picks the machine in the category that finishes first, with the setup time and speed in Master Data › Machine.";
