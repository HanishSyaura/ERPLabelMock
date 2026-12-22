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

/** One routine step: category, default machine, setup time, output, prints and speed. */
export function ProcessStepFields({ processId, value, onChange, path, field, disabled }: { processId: string | undefined; value: StepValues; onChange: (v: StepValues) => void; path: string; field: FieldError; disabled?: boolean }) {
  const cats = useMachineCategories();
  const machines = useMachines();
  const able = categoriesFor(cats.data, processId, value.machineCategoryId);
  const set = (patch: Partial<StepValues>) => onChange({ ...value, ...patch });
  const input = (k: "setupMins" | "outputPerPress" | "noOfPrint" | "speed", label: string) => (
    <Field label={label} error={field(`${path}.${k}`)}>
      {(p) => <Input {...p} inputMode={k === "noOfPrint" ? "numeric" : "decimal"} value={value[k]} disabled={disabled} onChange={(e) => set({ [k]: e.target.value })} />}
    </Field>
  );
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <Field label="Machine category" error={field(`${path}.machineCategoryId`)}>
        {(p) => (
          <Select {...p} value={value.machineCategoryId} disabled={disabled} onChange={(e) => set({ machineCategoryId: e.target.value, defaultMachineId: keepMachine(machines.data, value.defaultMachineId, e.target.value) })}>
            <option value="">Any machine</option>
            {able.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} – {c.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Default machine" error={field(`${path}.defaultMachineId`)}>
        {(p) => (
          <Select {...p} value={value.defaultMachineId} disabled={disabled} onChange={(e) => set({ defaultMachineId: e.target.value })}>
            <MachineOptions machines={machines.data} categoryId={value.machineCategoryId} categoryIds={new Set(able.map((c) => c.id))} value={value.defaultMachineId} />
          </Select>
        )}
      </Field>
      {input("setupMins", "Setup time (mins)")}
      {input("outputPerPress", "Output per press")}
      {input("noOfPrint", "No. of print")}
      {input("speed", "Speed time")}
      <Field label="Speed UOM" error={field(`${path}.speedUom`)}>
        {(p) => <Input {...p} value={value.speedUom} disabled={disabled} maxLength={20} placeholder="m/min" onChange={(e) => set({ speedUom: e.target.value })} />}
      </Field>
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
      <legend className="mb-2 text-[0.9375rem] font-semibold">Printing machine</legend>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ol className="space-y-3">
          {value.machines.map((m, i) => (
            <li key={i} className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)] items-start gap-2">
              <span className="pt-8 text-sm font-semibold">{i + 1}</span>
              <Field label="Machine category" error={field(`spec.printingMachines.${i}.machineCategoryId`)}>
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
              <Field label="Machine code" error={field(`spec.printingMachines.${i}.machineId`)}>
                {(p) => (
                  <Select {...p} value={m.machineId} disabled={disabled} onChange={(e) => setRow(i, { machineId: e.target.value })}>
                    <MachineOptions machines={machines.data} categoryId={m.machineCategoryId} value={m.machineId} />
                  </Select>
                )}
              </Field>
            </li>
          ))}
        </ol>
        <div className="grid grid-cols-2 content-start gap-3">
          {input("noOfPrint", "printNoOfPrint", "No. of print")}
          {input("setupMins", "printSetupMins", "Setup time (mins)")}
          {input("outputPerPress", "printOutputPerPress", "Output per press")}
          {input("speed", "printSpeed", "Speed time")}
          <Field label="Speed UOM" error={field("spec.printSpeedUom")}>
            {(p) => <Input {...p} value={value.speedUom} disabled={disabled} maxLength={20} placeholder="m/min" onChange={(e) => onChange({ ...value, speedUom: e.target.value })} />}
          </Field>
        </div>
      </div>
    </fieldset>
  );
}

export const MACHINE_NOTE = "These figures are what the card says. Auto schedule still picks the machine in the category that finishes first, with the setup time and speed in Master Data › Machine.";
