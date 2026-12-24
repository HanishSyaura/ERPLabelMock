import type { Tx } from "./prisma";
import { errors } from "./errors";

/**
 * Next document number for a sequence (e.g. ART:A012 -> "A012-00123",
 * yearly PJO -> "PJO-2026-0001"). Call inside the transaction that creates
 * the record: the row lock serialises concurrent creators.
 */
export async function nextNumber(tx: Tx, key: string, now: Date): Promise<string> {
  const { prefix, padding, value, year, yearly } = await takeNumber(tx, key, now);
  const num = String(value).padStart(padding, "0");
  return yearly ? `${prefix}-${year}-${num}` : `${prefix}-${num}`;
}

/** Takes the next value of a sequence, for numbers written another way (sales orders). */
export async function takeNumber(tx: Tx, key: string, now: Date) {
  const rows = await tx.$queryRaw<{ prefix: string; padding: number; next_value: number; yearly: number; year: number | null }[]>`
    SELECT prefix, padding, next_value, yearly, year FROM number_sequences WHERE \`key\` = ${key} FOR UPDATE`;
  const seq = rows[0];
  if (!seq) throw errors.badRequest(`Number sequence "${key}" is not configured.`);
  const year = now.getUTCFullYear();
  let value = Number(seq.next_value);
  if (seq.yearly && seq.year !== year) value = 1;
  // Raw: a sequence somebody else first used at the same moment is locked here but not in this transaction's snapshot, so a Prisma update would not find it.
  await tx.$executeRaw`UPDATE number_sequences SET next_value = ${value + 1}, year = ${seq.yearly ? year : null}, updated_at = ${now} WHERE \`key\` = ${key}`;
  return { prefix: seq.prefix, padding: Number(seq.padding), value, year, yearly: !!seq.yearly };
}

/** Sequences the system ships with (inserted by the seed when missing). */
export const NUMBER_SEQUENCES = [
  { key: "PJO", prefix: "PJO", padding: 5, yearly: true },
  { key: "JO", prefix: "JO", padding: 5, yearly: true },
  { key: "MRS", prefix: "MRS", padding: 5, yearly: true },
  { key: "WIP", prefix: "WIP", padding: 7, yearly: true },
  { key: "SES", prefix: "S", padding: 6, yearly: true },
  { key: "BRK", prefix: "BD", padding: 5, yearly: true },
  { key: "ISS", prefix: "ISS", padding: 6, yearly: true },
  { key: "MAI", prefix: "MAI", padding: 5, yearly: true },
  { key: "MRR", prefix: "MRR", padding: 5, yearly: true },
  { key: "MRJ", prefix: "MRJ", padding: 5, yearly: true },
  { key: "SCR", prefix: "SCR", padding: 5, yearly: true },
  { key: "IQC", prefix: "IQC", padding: 5, yearly: true },
  { key: "OQC", prefix: "OQC", padding: 5, yearly: true },
  { key: "LBL", prefix: "LBL", padding: 7, yearly: true },
  { key: "IPQ", prefix: "IPQC", padding: 5, yearly: true },
  { key: "NCR", prefix: "NCR", padding: 5, yearly: true },
  { key: "INK", prefix: "INK", padding: 5, yearly: true },
  { key: "MWO", prefix: "MWO", padding: 5, yearly: true },
  { key: "APR", prefix: "APR", padding: 5, yearly: true },
  { key: "ROL", prefix: "ROL", padding: 6, yearly: true },
  { key: "SCH", prefix: "SCH", padding: 5, yearly: true },
  { key: "SMP", prefix: "SMP", padding: 5, yearly: true },
  { key: "DEV", prefix: "DEV", padding: 5, yearly: true },
  { key: "QT", prefix: "QT", padding: 5, yearly: true },
  { key: "SO", prefix: "SO", padding: 5, yearly: true },
  { key: "PR", prefix: "PR", padding: 5, yearly: true },
  { key: "DO", prefix: "DO", padding: 5, yearly: true },
] as const;
