import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SearchSelect } from "@/components/search-select";
import { Plus, Trash2 } from "lucide-react";
import { Button, Field, Input, Select } from "@/components/ui";
import { api, qs } from "@/lib/api";
import type { ArtworkDetails } from "./api";
import type { PickedMaterial } from "./material-picker";

/** Material, number of colours and measurement of an artwork, as typed in a form. */
export interface ArtworkDetailValues {
  /** One per row; empty rows are not saved. */
  materials: string[];
  colourCount: string;
  labelHeightMm: string;
  labelWidthMm: string;
  /** Round label: one diameter, kept as height and width. */
  labelRound: boolean;
}
export const DEFAULT_COLOURS = "4";
const MAX_MATERIALS = 10;
export const NEW_ARTWORK_DETAILS: ArtworkDetailValues = { materials: [""], colourCount: DEFAULT_COLOURS, labelHeightMm: "", labelWidthMm: "", labelRound: false };

export const detailValues = (a: ArtworkDetails): ArtworkDetailValues => ({
  materials: a.materials.length ? a.materials : [""],
  colourCount: a.colourCount?.toString() ?? "",
  labelHeightMm: a.labelHeightMm?.toString() ?? "",
  labelWidthMm: a.labelWidthMm?.toString() ?? "",
  labelRound: a.labelRound,
});

const number = (v: string) => (v.trim() ? Number(v) : null);
/** For the API: empty = not known. */
export const detailBody = (v: ArtworkDetailValues) => ({
  materials: v.materials.map((m) => m.trim()).filter(Boolean),
  colourCount: number(v.colourCount),
  labelHeightMm: number(v.labelHeightMm),
  labelWidthMm: number(v.labelRound ? v.labelHeightMm : v.labelWidthMm),
  labelRound: v.labelRound,
});

/** "47 mm diameter" or "50 mm x 30 mm" (H x W). */
export const measurementText = (h: number | null | undefined, w: number | null | undefined, round?: boolean) => (h == null && w == null ? "—" : round && h === w ? `${h} mm diameter` : `${h ?? "—"} mm x ${w ?? "—"} mm`);

/**
 * The Product Master items behind the materials of an artwork. A material chosen from
 * the list is kept as "CODE description", so its code finds it again; the others are
 * specifications in words and stay words.
 */
export async function findMaterials(materials: string[]): Promise<{ found: PickedMaterial[]; words: string[] }> {
  const texts = materials.map((m) => m.trim()).filter(Boolean);
  const hits = await Promise.all(
    texts.map(async (text) => {
      const options = await api.get<PickedMaterial[]>(`/materials/lookup${qs({ q: text.split(/\s+/)[0]!.slice(0, 60) })}`);
      const t = text.toUpperCase();
      return options.filter((m) => t === m.code.toUpperCase() || t.startsWith(`${m.code.toUpperCase()} `)).sort((a, b) => b.code.length - a.code.length)[0];
    }),
  );
  const found = hits.filter((m): m is PickedMaterial => !!m);
  return { found: [...new Map(found.map((m) => [m.id, m])).values()], words: texts.filter((_, i) => !hits[i]) };
}

/** The Material entry a Master Card starts with (the server does the same for a first draft). */
export const cardMaterial = (materials: string[]) => materials.map((m) => m.trim()).filter(Boolean).join(" + ");
/** The Color entry a Master Card starts with (the server does the same for a first draft). */
export const cardColour = (count: string) => (Number(count) > 0 ? `${Number(count)}C` : "");

/** One line for lists: material, colours, H x W. Empty when nothing is known. */
export const detailText = (a: ArtworkDetails) =>
  [
    a.materials.join(" + "),
    a.colourCount !== null && `${a.colourCount} colour${a.colourCount === 1 ? "" : "s"}`,
    a.labelHeightMm !== null && a.labelWidthMm !== null && (a.labelRound ? `${a.labelHeightMm} mm diameter` : `${a.labelHeightMm} × ${a.labelWidthMm} mm (H × W)`),
  ]
    .filter(Boolean)
    .join(" · ");

/** Material from Product Master (searched while typing) or a specification in words. */
function MaterialSpecInput(props: { value: string; onChange: (v: string) => void; disabled?: boolean; "aria-label"?: string }) {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim().slice(0, 60)), 200);
    return () => clearTimeout(t);
  }, [text]);
  const found = useQuery({
    queryKey: ["materials", "lookup", term],
    queryFn: () => api.get<PickedMaterial[]>(`/materials/lookup${qs({ q: term })}`),
    enabled: !props.disabled,
    staleTime: 30_000,
  });
  return (
    <SearchSelect
      {...props}
      freeText
      maxLength={200}
      onSearch={setText}
      loading={found.isPending || text.trim().slice(0, 60) !== term}
      options={found.data?.map((m) => ({ value: `${m.code} ${m.description}`.slice(0, 200), label: m.code, hint: m.description })) ?? []}
      placeholder="Search, or type the specification"
      emptyText="Not in Product Master: kept as typed."
    />
  );
}

export function ArtworkDetailFields({ value, onChange, field, disabled }: { value: ArtworkDetailValues; onChange: (v: ArtworkDetailValues) => void; field: (path: string) => string | undefined; disabled?: boolean }) {
  const set = (patch: Partial<ArtworkDetailValues>) => onChange({ ...value, ...patch });
  return (
    <>
      <div>
        <p className="mb-1.5 text-sm font-medium">Material Code / Specification</p>
        <ul className="space-y-2">
          {value.materials.map((m, i) => (
            <li key={i}>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <MaterialSpecInput aria-label={`Material ${i + 1}`} disabled={disabled} value={m} onChange={(v) => set({ materials: value.materials.map((x, k) => (k === i ? v : x)) })} />
                </div>
                {value.materials.length > 1 && !disabled && (
                  <Button variant="ghost" size="sm" icon={<Trash2 className="size-4" />} aria-label={`Remove material ${i + 1}`} onClick={() => set({ materials: value.materials.filter((_, k) => k !== i) })} />
                )}
              </div>
              {field(`materials.${i}`) && <p className="mt-1 text-xs text-danger">{field(`materials.${i}`)}</p>}
            </li>
          ))}
        </ul>
        {!disabled && value.materials.length < MAX_MATERIALS && (
          <Button size="sm" className="mt-2" icon={<Plus className="size-4" />} onClick={() => set({ materials: [...value.materials, ""] })}>
            Add material
          </Button>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Color (quantity)" error={field("colourCount")}>
          {(p) => <Input {...p} type="number" min={0} max={20} step={1} disabled={disabled} value={value.colourCount} onChange={(e) => set({ colourCount: e.target.value })} />}
        </Field>
        <Field label="Shape">
          {(p) => (
            <Select {...p} disabled={disabled} value={value.labelRound ? "round" : "sides"} onChange={(e) => set(e.target.value === "round" ? { labelRound: true, labelWidthMm: value.labelHeightMm } : { labelRound: false })}>
              <option value="sides">Height x width</option>
              <option value="round">Round</option>
            </Select>
          )}
        </Field>
        <Field label={value.labelRound ? "Diameter (mm)" : "Measurement H (mm)"} className={value.labelRound ? "sm:col-span-2" : undefined} error={field("labelHeightMm")}>
          {(p) => <Input {...p} type="number" min={0} step="any" disabled={disabled} value={value.labelHeightMm} onChange={(e) => set({ labelHeightMm: e.target.value, ...(value.labelRound ? { labelWidthMm: e.target.value } : {}) })} />}
        </Field>
        {!value.labelRound && (
          <Field label="Measurement W (mm)" error={field("labelWidthMm")}>
            {(p) => <Input {...p} type="number" min={0} step="any" disabled={disabled} value={value.labelWidthMm} onChange={(e) => set({ labelWidthMm: e.target.value })} />}
          </Field>
        )}
      </div>
    </>
  );
}
