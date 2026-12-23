import { Field, Input, Select } from "@/components/ui";
import { PART_KIND_LABEL, usePartCategories, usePartGroups, type PartDetail } from "@/modules/master-data/api";
import { useUoms } from "./api";

/** What New Master Card enters about the finished label; kept in Product Master, the same entries on the draft form (user request 2026-12-23). */
export interface PartValues {
  uom: string;
  categoryId: string;
  groupId: string;
  pcsPerRoll: string;
  packQty: string;
}
const plain = (v: string | null) => (v === null ? "" : String(Number(v)));
export const partValues = (p: Pick<PartDetail, "uom" | "categoryId" | "groupId" | "pcsPerRoll" | "packQty">): PartValues => ({
  uom: p.uom,
  categoryId: p.categoryId ?? "",
  groupId: p.groupId ?? "",
  pcsPerRoll: plain(p.pcsPerRoll),
  packQty: plain(p.packQty),
});
/** Pcs per roll and rolls per pack: empty or a whole number above 0. */
export function packingErrors(v: Pick<PartValues, "pcsPerRoll" | "packQty">): Record<string, string> {
  const wrong = (["pcsPerRoll", "packQty"] as const).filter((k) => v[k].trim() && !(Number.isInteger(Number(v[k])) && Number(v[k]) > 0));
  return Object.fromEntries(wrong.map((k) => [k, "Enter a whole number above 0"]));
}

type EntryProps = { value: PartValues; onChange: (patch: Partial<PartValues>) => void; disabled?: boolean; error?: (key: string) => string | undefined };

export function PartUom({ value, onChange, disabled, error }: EntryProps) {
  const uoms = useUoms();
  return (
    <Field label="Part UOM" error={error?.("uom")}>
      {(p) => (
        <Select {...p} value={value.uom} disabled={disabled} onChange={(e) => onChange({ uom: e.target.value })}>
          {value.uom && !uoms.data?.some((u) => u.code === value.uom) && <option value={value.uom}>{value.uom}</option>}
          {uoms.data?.map((u) => (
            <option key={u.code} value={u.code}>
              {u.code} – {u.label}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

export function PartClassAndPacking({ value, onChange, disabled, error }: EntryProps) {
  const categories = usePartCategories();
  const groups = usePartGroups(value.categoryId ? { categoryId: value.categoryId } : {});
  return (
    <>
      <Field label="Product category" error={error?.("categoryId")}>
        {(p) => (
          <Select {...p} value={value.categoryId} disabled={disabled} onChange={(e) => onChange({ categoryId: e.target.value, groupId: "" })}>
            <option value="">Not classified</option>
            {categories.data
              ?.filter((c) => c.status === "ACTIVE" || c.id === value.categoryId)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({PART_KIND_LABEL[c.kind]})
                </option>
              ))}
          </Select>
        )}
      </Field>
      <Field label="Product group" error={error?.("groupId")}>
        {(p) => (
          <Select {...p} value={value.groupId} disabled={disabled || !value.categoryId} onChange={(e) => onChange({ groupId: e.target.value })}>
            <option value="">{value.categoryId ? "No group" : "Choose a category first"}</option>
            {groups.data
              ?.filter((g) => g.status === "ACTIVE" || g.id === value.groupId)
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
          </Select>
        )}
      </Field>
      <Field label="Pcs per roll" error={error?.("pcsPerRoll")} hint="Shares a core over the labels on a roll.">
        {(p) => <Input {...p} type="number" min={1} step={1} inputMode="numeric" value={value.pcsPerRoll} disabled={disabled} onChange={(e) => onChange({ pcsPerRoll: e.target.value })} />}
      </Field>
      <Field label="Rolls per pack" error={error?.("packQty")}>
        {(p) => <Input {...p} type="number" min={1} step={1} inputMode="numeric" value={value.packQty} disabled={disabled} onChange={(e) => onChange({ packQty: e.target.value })} />}
      </Field>
    </>
  );
}
