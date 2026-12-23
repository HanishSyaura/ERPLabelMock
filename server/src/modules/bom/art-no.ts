import type { Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { Db, DbOrTx, Tx } from "../../lib/prisma";
import { recordAudit } from "../audit/audit.service";

/**
 * Art No (user request 2026-12-22): the Art No (Parent Code) and the Part Code
 * of a label are one code, <customer code>-<running number>, e.g. A012-00172.
 * Every customer has its own count (number_sequences row "ART:<code>", made on
 * first use). A Component Code is <Art No>-<line>.
 */
const PADDING = 5;
const sequenceKey = (customerCode: string) => `ART:${customerCode}`;

export async function activeCustomer(tx: DbOrTx, code: string) {
  const c = await tx.customer.findUnique({ where: { code: code.trim().toUpperCase() } });
  if (!c || c.status !== "ACTIVE") throw errors.validation([{ path: "customerCode", message: "Choose an active customer from the Customer Master" }]);
  return c;
}

const isTaken = async (tx: DbOrTx, code: string) => {
  const [bom, part] = await Promise.all([tx.bom.findUnique({ where: { fatherCode: code }, select: { id: true } }), tx.material.findUnique({ where: { code }, select: { id: true } })]);
  return !!(bom || part);
};

/** The Art No `nextArtNo` would give now, without taking it. */
export async function peekArtNo(db: DbOrTx, customerCode: string): Promise<string> {
  const seq = await db.numberSequence.findUnique({ where: { key: sequenceKey(customerCode) } });
  for (let value = seq?.nextValue ?? 1; ; value++) {
    const code = `${seq?.prefix ?? customerCode}-${String(value).padStart(seq?.padding ?? PADDING, "0")}`;
    if (!(await isTaken(db, code))) return code;
  }
}

/** Next free Art No of a customer; a code somebody already typed on a part is skipped. */
export async function nextArtNo(tx: Tx, customerCode: string, now: Date): Promise<string> {
  const key = sequenceKey(customerCode);
  await tx.$executeRaw`INSERT IGNORE INTO number_sequences (\`key\`, prefix, padding, next_value, yearly, updated_at) VALUES (${key}, ${customerCode}, ${PADDING}, 1, false, ${now})`;
  for (;;) {
    const code = await nextNumber(tx, key, now);
    if (!(await isTaken(tx, code))) return code;
  }
}

/**
 * Screens, documents and messages know one code of a label: the Part Code
 * (user request 2026-12-23). `boms.father_code` is the same code; only labels
 * from before 2026-12-22 can have another one there (BOM-000008), and it is
 * never shown once the label has its part. Select a bom with BOM_CODE and send
 * partCodeOf(bom); search with codeContains().
 */
export const BOM_CODE = { fatherCode: true, product: { select: { productCode: true } } } as const;
export const partCodeOf = (bom: { fatherCode: string; product?: { productCode: string } | null }) => bom.product?.productCode ?? bom.fatherCode;
export const codeContains = (term: string) => ({ OR: [{ fatherCode: { contains: term } }, { product: { is: { productCode: { contains: term } } } }] }) satisfies Prisma.BomWhereInput;

/** The customer code an Art No starts with; null for the older BOM-000001 codes. */
export async function customerOfArtNo(tx: DbOrTx, artNo: string): Promise<string | null> {
  const prefix = /^(.+)-\d+$/.exec(artNo)?.[1];
  return prefix ? ((await tx.customer.findUnique({ where: { code: prefix }, select: { code: true } }))?.code ?? null) : null;
}

/** Line number of a Component Code ("A012-00172-03" -> "03"). */
const lineOf = (sonCode: string) => sonCode.slice(sonCode.lastIndexOf("-") + 1);

/**
 * A card's Material Spec rows with the Component Codes of today. A released
 * card never changes, so after a renumbering its rows still hold the old code:
 * they are matched by line number, which is never reused within a Parent Code.
 */
export function withCurrentSonCodes<S extends { bomDetail?: { sonCode: string }[] }>(spec: S, sonCodes: string[]): S {
  if (!spec.bomDetail?.length) return spec;
  const current = new Map(sonCodes.map((c) => [lineOf(c), c]));
  return { ...spec, bomDetail: spec.bomDetail.map((b) => ({ ...b, sonCode: current.get(lineOf(b.sonCode)) ?? b.sonCode })) };
}

export interface RenumberResult {
  changed: { from: string; partFrom: string | null; to: string; label: string }[];
  /** Labels without a customer that is in the Customer Master: they keep their codes. */
  skipped: { artNo: string; partCode: string | null; label: string; customer: string | null }[];
}

/**
 * Give labels made before this rule their Art No, oldest first. Codes already
 * in the new form stay. Released cards, printed labels, movements and the audit
 * trail are not touched. `apply: false` works it out and rolls back.
 */
export async function renumberLabels(db: Db, now: Date, apply: boolean): Promise<RenumberResult> {
  const result: RenumberResult = { changed: [], skipped: [] };
  const dryRun = new Error("dry run");
  await db
    .$transaction(
      async (tx) => {
        const customers = await tx.customer.findMany({ select: { code: true, name: true } });
        const find = (text: string | null | undefined) => {
          const v = text?.trim().toLowerCase();
          return v ? customers.find((c) => c.code.toLowerCase() === v || c.name.toLowerCase() === v) : undefined;
        };
        const boms = await tx.bom.findMany({
          orderBy: [{ createdAt: "asc" }, { fatherCode: "asc" }],
          include: {
            finishedPart: { select: { id: true, code: true } },
            product: { select: { id: true, customerName: true, cards: { orderBy: { revisionNo: "desc" }, select: { status: true, spec: true } }, sampleRequests: { select: { customerName: true } } } },
            sonCodes: { select: { id: true, sonCode: true, seq: true } },
          },
        });
        for (const b of boms) {
          const cards = [...(b.product?.cards ?? [])].sort((x, y) => Number(y.status === "RELEASED") - Number(x.status === "RELEASED"));
          const named = [...cards.map((c) => ((c.spec ?? {}) as Prisma.JsonObject).customerCode as string | undefined), b.product?.customerName, ...(b.product?.sampleRequests ?? []).map((s) => s.customerName)].filter((x): x is string => !!x);
          const customer = named.map(find).find((x) => x);
          const partCode = b.finishedPart?.code ?? null;
          if (await customerOfArtNo(tx, b.fatherCode)) {
            if (!partCode || partCode === b.fatherCode) continue;
          } else if (!customer) {
            result.skipped.push({ artNo: b.fatherCode, partCode, label: b.labelDescription, customer: named[0] ?? null });
            continue;
          }
          const code = (await customerOfArtNo(tx, b.fatherCode)) ? b.fatherCode : await nextArtNo(tx, customer!.code, now);
          await tx.bom.update({ where: { id: b.id }, data: { fatherCode: code } });
          for (const s of b.sonCodes) await tx.bomSonCode.update({ where: { id: s.id }, data: { sonCode: sonCodeOf(code, s.seq) } });
          if (b.finishedPart) await tx.material.update({ where: { id: b.finishedPart.id }, data: { code } });
          if (b.product) await tx.product.update({ where: { id: b.product.id }, data: { productCode: code } });
          const change = { previous: { artNo: b.fatherCode, partCode }, next: { artNo: code, partCode: partCode ? code : null }, remarks: "Art No and Part Code follow the customer code" };
          await recordAudit(tx, null, { module: "bom", action: "ART_NO_RENUMBERED", entityType: "bom", entityId: b.id, recordRef: code, ...change });
          if (b.finishedPart) await recordAudit(tx, null, { module: "masterdata", action: "ART_NO_RENUMBERED", entityType: "material", entityId: b.finishedPart.id, recordRef: code, ...change });
          result.changed.push({ from: b.fatherCode, partFrom: partCode, to: code, label: b.labelDescription });
        }
        if (!apply) throw dryRun;
      },
      { timeout: 120_000, maxWait: 10_000 },
    )
    .catch((e: unknown) => {
      if (e !== dryRun) throw e;
    });
  return result;
}

export const sonCodeOf = (artNo: string, seq: number) => `${artNo}-${String(seq).padStart(2, "0")}`;
