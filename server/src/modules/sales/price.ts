import { D, q } from "../../lib/qty";
import type { DbOrTx } from "../../lib/prisma";

type Amount = Parameters<typeof D>[0];
export interface Tier {
  moq: Amount;
  unitPrice: Amount;
}

/** Decimal(18,6) as text without trailing zeros. */
export const price = (v: Amount) => D(v).toDecimalPlaces(6).toFixed();

/** The tier of a quantity: the highest MOQ it reaches (8,000 takes the 5,000 price). null = below the lowest MOQ. */
export function tierFor<T extends Tier>(tiers: T[], qty: Amount): T | null {
  return [...tiers].sort((a, b) => D(b.moq).comparedTo(D(a.moq))).find((t) => D(t.moq).lessThanOrEqualTo(D(qty))) ?? null;
}

/** The newest issued quotation of a customer for a Part Code in that unit; the card's form decides when both forms were quoted. */
export async function quotedPrices(db: DbOrTx, customerId: string, bomId: string, uom: string, form?: string | null) {
  const items = await db.quotationItem.findMany({
    where: { bomId, uom, quotation: { customerId, status: "ISSUED" } },
    orderBy: [{ quotation: { issuedAt: "desc" } }, { lineNo: "asc" }],
    include: { prices: { orderBy: { moq: "asc" } }, quotation: { select: { id: true, quotationNo: true, revisionNo: true } } },
  });
  const newest = items.filter((i) => i.quotation.id === items[0]?.quotation.id);
  return newest.find((i) => i.form === form?.toUpperCase()) ?? newest[0] ?? null;
}
export type Quoted = NonNullable<Awaited<ReturnType<typeof quotedPrices>>>;

export const quotationRef = (x: { quotationNo: string; revisionNo: number }) => (x.revisionNo ? `${x.quotationNo} (R${x.revisionNo})` : x.quotationNo);

/** Price of a quantity from the quotation, with where it came from. */
export function priceOf(quoted: Quoted | null, qty: Amount) {
  const tier = quoted ? tierFor(quoted.prices, qty) : null;
  return tier ? { unitPrice: price(tier.unitPrice), source: `${quotationRef(quoted!.quotation)}, from ${q(tier.moq)}` } : null;
}
