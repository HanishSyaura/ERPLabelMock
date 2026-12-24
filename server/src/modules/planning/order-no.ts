import { dayKey } from "../../lib/day";
import { nextNumber, takeNumber } from "../../lib/numbering";
import type { Tx } from "../../lib/prisma";

/**
 * Order numbers as the company writes them (user request 2026-12-24):
 *   Sales order           SO<YY><running number, 8 digits>, e.g. SO2600016182
 *   Production Job Order  P<YY>-<last 5 digits of the sales order>-<NN>, e.g. P26-16182-02
 * NN counts the Production Job Orders of that sales order: one per line, so a
 * number is never given twice and a cancelled one is not reused. An order
 * without a sales order (a sample, or one made by hand) stays PJO-<year>-<number>.
 */
const SO_PADDING = 8;
const SO_DIGITS = 5;
const PADDING = 2;

export async function nextSoNo(tx: Tx, now: Date) {
  const n = await takeNumber(tx, "SO", now);
  return `${n.prefix}${String(n.year).slice(2)}${String(n.value).padStart(SO_PADDING, "0")}`;
}

/** P26-16182 for SO2600016182: the year is the sales order's own when its number has one. Null = no running number to take. */
export function pjoPrefix(salesOrderRef: string | null | undefined, now: Date): string | null {
  const so = salesOrderRef?.trim() ?? "";
  const running = /\d+$/.exec(so)?.[0];
  if (!running) return null;
  const year = /^SO(\d{2})\d{8}$/i.exec(so)?.[1] ?? dayKey(now).slice(2, 4);
  return `P${year}-${running.slice(-SO_DIGITS).padStart(SO_DIGITS, "0")}`;
}

export async function nextPjoNo(tx: Tx, salesOrderRef: string | null | undefined, now: Date) {
  const prefix = pjoPrefix(salesOrderRef, now);
  if (!prefix) return nextNumber(tx, "PJO", now);
  const key = `PJO:${prefix}`;
  await tx.$executeRaw`INSERT IGNORE INTO number_sequences (\`key\`, prefix, padding, next_value, yearly, updated_at) VALUES (${key}, ${prefix}, ${PADDING}, 1, false, ${now})`;
  return nextNumber(tx, key, now);
}
