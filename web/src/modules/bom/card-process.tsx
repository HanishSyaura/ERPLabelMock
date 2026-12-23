import { Input, Select } from "@/components/ui";
import { categoriesFor, useMachineCategories, useMachines, type Machine } from "@/modules/planning/api";
import { defaultMachines, type ProcessDetailRow } from "./product-api";

/**
 * Process Detail – Engineering of the Master Card: the figures of each routine
 * step. Used by the draft form and by product onboarding. Kept as text while
 * typing; `buildProcess` gives the values to send. The Printing Machine block
 * repeated the printing step and is gone (user request 2026-12-23).
 */
export const EMPTY_STEP = { machineCategoryId: "", defaultMachineIds: [] as string[], setupMins: "", outputPerPress: "", noOfPrint: "", speed: "", speedUom: "" };
export type StepValues = typeof EMPTY_STEP;
type StepText = Exclude<keyof StepValues, "defaultMachineIds">;
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: string) => (v.trim() === "" ? null : Number(v));
/** A machine that isn't in the chosen category is cleared with the category change. */
const keepMachine = (machines: Machine[] | undefined, machineId: string, categoryId: string) => (categoryId && machines?.find((m) => m.id === machineId)?.categoryId !== categoryId ? "" : machineId);

export const stepValues = (r: ProcessDetailRow | undefined): StepValues => ({
  machineCategoryId: text(r?.machineCategoryId),
  defaultMachineIds: defaultMachines(r),
  setupMins: text(r?.setupMins),
  outputPerPress: text(r?.outputPerPress),
  noOfPrint: text(r?.noOfPrint),
  speed: text(r?.speed),
  speedUom: text(r?.speedUom),
});
export const buildProcess = (rows: (StepValues & { seq: number })[]): ProcessDetailRow[] =>
  rows
    .filter((r) => (Object.keys(EMPTY_STEP) as (keyof StepValues)[]).some((k) => (k === "defaultMachineIds" ? r[k].length : r[k].trim())))
    .map((r) => ({
      seq: r.seq,
      machineCategoryId: r.machineCategoryId || null,
      ...(r.defaultMachineIds.length ? { defaultMachineIds: r.defaultMachineIds } : {}),
      setupMins: num(r.setupMins),
      outputPerPress: num(r.outputPerPress),
      noOfPrint: num(r.noOfPrint),
      speed: num(r.speed),
      speedUom: r.speedUom.trim() || null,
    }));

type FieldError = (path: string) => string | undefined;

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
            const props = (key: StepText, label: string) => ({ "aria-label": `${process}: ${label}`, "aria-invalid": !!field(`${path}.${key}`), value: value[key], disabled });
            const message = (at: string) => field(at) && <p className="mt-1 text-xs text-danger">{field(at)}</p>;
            const error = (key: StepText) => message(`${path}.${key}`);
            const machineList = machines.data?.filter((m) => value.defaultMachineIds.includes(m.id) || (m.isActive && m.categoryId === value.machineCategoryId)) ?? [];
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
                  <Select {...props("machineCategoryId", "machine category")} onChange={(e) => set({ machineCategoryId: e.target.value, defaultMachineIds: value.defaultMachineIds.filter((id) => keepMachine(machines.data, id, e.target.value)) })}>
                    <option value="">Any machine</option>
                    {able.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code}
                      </option>
                    ))}
                  </Select>
                  {error("machineCategoryId")}
                </td>
                <td className="min-w-44 px-1.5 py-2">
                  <div role="group" aria-label={`${process}: default machines`} className="max-h-40 overflow-y-auto rounded-md border border-line px-2 py-1">
                    {machineList.map((m) => (
                      <label key={m.id} title={m.name} className="flex cursor-pointer items-center gap-2 py-1">
                        <input
                          type="checkbox"
                          className="checkbox checkbox-sm rounded-sm"
                          checked={value.defaultMachineIds.includes(m.id)}
                          disabled={disabled}
                          onChange={(e) => set({ defaultMachineIds: e.target.checked ? [...value.defaultMachineIds, m.id] : value.defaultMachineIds.filter((id) => id !== m.id) })}
                        />
                        {m.code}
                      </label>
                    ))}
                    {!machineList.length && <p className="py-1 text-xs text-muted">{value.machineCategoryId ? "No machine in this category yet" : "Choose a machine category first"}</p>}
                  </div>
                  {message(`${path}.defaultMachineIds`)}
                  {value.defaultMachineIds.map((_, i) => message(`${path}.defaultMachineIds.${i}`))}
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

export const MACHINE_NOTE = "These figures are what the card says. Auto schedule still picks the machine in the category that finishes first, with the setup time and speed in Master Data › Machine.";
