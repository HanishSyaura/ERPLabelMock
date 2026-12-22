import { api, qs } from "@/lib/api";

/** Material a quantity needs, calculated by the server (bom/requirement.ts). */
export interface MaterialNeed {
  net: string | null;
  setup: string | null;
  running: string | null;
  /** null = can't be calculated; `missing` says why. */
  total: string | null;
  formula: string;
  missing: string[];
  /** BOM = the BOM quantity taken as per label (basis not confirmed): show it as something to check. */
  qpaSource: "MANUAL" | "CALCULATED" | "BOM" | "MISSING";
}
export interface MaterialRequirement {
  masterCard: { productCode: string; revisionNo: number; status: string };
  qty: string;
  uom: string;
  labels: string | null;
  allowance: { seq: number; process: string | null; setupWasteM: string; runningWastePct: string }[];
  lines: ({ sonCode: string; materialCode: string; materialDescription: string; uom: string; qpa: number | null } & MaterialNeed)[];
}

const QTY = /^\d{1,14}(\.\d{1,4})?$/;
export const validQty = (v: string) => QTY.test(v.trim()) && Number(v) > 0;

/** "1234.5" -> "1,234.5": the server's decimal string, grouped but never rounded. */
export const groupQty = (v: string) => {
  const [int, dec] = v.split(".");
  return int!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dec ? `.${dec}` : "");
};

/** Query of one quantity on a Master Card revision. */
export const requirementQuery = (productId: string, cardId: string, qty: string, uom: string) => ({
  queryKey: ["material-requirement", cardId, qty, uom],
  queryFn: () => api.get<MaterialRequirement>(`/products/${productId}/cards/${cardId}/material-requirement${qs({ qty, uom })}`),
  retry: false,
});

/** "838.2 net + 33 setup + 25.146 running"; empty when there is no allowance to show. */
export function needParts(n: Pick<MaterialNeed, "net" | "setup" | "running"> | null | undefined) {
  if (!n?.net || !n.setup || !n.running) return "";
  if (!Number(n.setup) && !Number(n.running)) return "";
  return `${groupQty(n.net)} net + ${groupQty(n.setup)} setup + ${groupQty(n.running)} running`;
}

export const BOM_QTY_WARNING = "Uses the BOM quantity as the quantity per label. Check it, or set a Manual QPA on the Master Card.";

/** "Printing: 80 m setup, 2% running · …" */
export const allowanceText = (a: MaterialRequirement["allowance"]) =>
  a
    .map((s) => `${s.process ?? `Step ${s.seq}`}: ${[...(Number(s.setupWasteM) ? [`${groupQty(s.setupWasteM)} m setup`] : []), ...(Number(s.runningWastePct) ? [`${s.runningWastePct}% running`] : [])].join(", ")}`)
    .join(" · ");
