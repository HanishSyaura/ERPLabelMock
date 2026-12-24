import type { Prisma } from "../../generated/prisma/client";
import { errors, type FieldIssue } from "../../lib/errors";
import { nextNumber } from "../../lib/numbering";
import type { Db, Tx } from "../../lib/prisma";
import { D, q } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import { BOM_CODE, partCodeOf } from "../bom/art-no";
import { addSonCodes, artworkDetails, measurementText } from "../bom/bom.service";
import { createDraft, createProduct, updateDraft, type CardSpec } from "../bom/product.service";
import type { Actor } from "../planning/orders.service";
import { price, quotationRef } from "./price";
import { logTransfer, transferLog } from "./transfer-log";

/**
 * Demo quotation (user request 2026-12-23): what the customer's quotation sheet
 * shows and a price list by MOQ. Everything about the label comes from its Part
 * Code; nothing is taken from the Master Card and no price ever goes to it.
 */
export interface QuotationInput {
  customerId: string;
  quoteDate: Date;
  attn: string | null;
  tel: string | null;
  mobile: string | null;
  email: string | null;
  address: string | null;
  preparedBy: string | null;
  salesPerson: string | null;
  salesMobile: string | null;
  salesEmail: string | null;
  remarks: string | null;
  items: { bomId: string; form: "ROLL" | "SHEET"; uom: string; remarks: string | null; prices: { moq: string | number; unitPrice: string | number }[] }[];
}

const audit = (tx: Tx, a: Actor, x: { id: string; quotationNo: string; revisionNo: number }, action: string, extra: { previous?: unknown; next?: unknown; remarks?: string | null } = {}) =>
  recordAudit(tx, a.ctx, { module: "sales", action, entityType: "quotation", entityId: x.id, recordRef: quotationRef(x), ...extra });

async function lockQuotation(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM quotations WHERE id = ${id} FOR UPDATE`;
  const x = await tx.quotation.findUnique({ where: { id } });
  if (!x) throw errors.notFound("Quotation");
  return x;
}

/** The items as rows, on the artwork revision of today. */
async function itemRows(tx: Tx, input: QuotationInput) {
  const boms = new Map((await tx.bom.findMany({ where: { id: { in: input.items.map((i) => i.bomId) } }, include: { artworkRevisions: { orderBy: { revisionNo: "desc" }, take: 1, select: { id: true } } } })).map((b) => [b.id, b]));
  const issues: FieldIssue[] = [];
  input.items.forEach((it, i) => {
    const b = boms.get(it.bomId);
    if (!b || b.status !== "ACTIVE") issues.push({ path: `items.${i}.bomId`, message: "Choose an active Part Code" });
    if (input.items.findIndex((x) => x.bomId === it.bomId && x.form === it.form) !== i) issues.push({ path: `items.${i}.bomId`, message: "This Part Code is already on the quotation in this form" });
    it.prices.forEach((p, k) => {
      if (it.prices.findIndex((x) => D(x.moq).equals(D(p.moq))) !== k) issues.push({ path: `items.${i}.prices.${k}.moq`, message: "This MOQ already has a price" });
    });
  });
  if (issues.length) throw errors.validation(issues);
  return input.items.map((it, i) => ({
    lineNo: i + 1,
    bomId: it.bomId,
    artworkRevisionId: boms.get(it.bomId)!.artworkRevisions[0]!.id,
    form: it.form,
    uom: it.uom,
    remarks: it.remarks,
    prices: { create: it.prices.map((p) => ({ moq: D(p.moq), unitPrice: D(p.unitPrice) })) },
  }));
}

async function header(tx: Tx, input: QuotationInput) {
  const c = await tx.customer.findUnique({ where: { id: input.customerId } });
  if (!c || c.status !== "ACTIVE") throw errors.validation([{ path: "customerId", message: "Choose an active customer" }]);
  const { items: _items, ...fields } = input;
  return { ...fields, customerName: c.name };
}

export async function createQuotation(tx: Tx, a: Actor, input: QuotationInput, now: Date) {
  const data = await header(tx, input);
  const items = await itemRows(tx, input);
  const x = await tx.quotation.create({ data: { ...data, quotationNo: await nextNumber(tx, "QT", now), createdById: a.user.id, updatedById: a.user.id, items: { create: items } } });
  await audit(tx, a, x, "QUOTATION_CREATED", { next: { customer: data.customerName, items: items.length } });
  return x;
}

export async function updateQuotation(tx: Tx, a: Actor, id: string, input: QuotationInput) {
  const x = await lockQuotation(tx, id);
  if (x.status !== "DRAFT") throw errors.rule("QUOTATION_NOT_DRAFT", "Only a draft quotation can be edited. Make a new revision to change it.");
  const data = await header(tx, input);
  const items = await itemRows(tx, input);
  await tx.quotationItem.deleteMany({ where: { quotationId: id } });
  await tx.quotation.update({ where: { id }, data: { ...data, updatedById: a.user.id, items: { create: items } } });
  await audit(tx, a, x, "QUOTATION_UPDATED", { next: { customer: data.customerName, items: items.length } });
}

/** Issued = as given to the customer; the revision before it is no longer valid. */
export async function issueQuotation(tx: Tx, a: Actor, id: string, now: Date) {
  const x = await lockQuotation(tx, id);
  if (x.status !== "DRAFT") throw errors.rule("QUOTATION_NOT_DRAFT", "Only a draft quotation can be issued.");
  await tx.quotation.updateMany({ where: { quotationNo: x.quotationNo, status: "ISSUED" }, data: { status: "SUPERSEDED", updatedById: a.user.id } });
  await tx.quotation.update({ where: { id }, data: { status: "ISSUED", issuedAt: now, issuedById: a.user.id, updatedById: a.user.id } });
  await audit(tx, a, x, "QUOTATION_ISSUED", { previous: { status: "DRAFT" }, next: { status: "ISSUED" } });
}

export async function reviseQuotation(tx: Tx, a: Actor, id: string, now: Date) {
  const x = await lockQuotation(tx, id);
  if (x.status !== "ISSUED") throw errors.rule("QUOTATION_NOT_ISSUED", "Only the issued revision of a quotation can be revised.");
  const draft = await tx.quotation.findFirst({ where: { quotationNo: x.quotationNo, status: "DRAFT" } });
  if (draft) throw errors.rule("DRAFT_EXISTS", `${quotationRef(draft)} is already a draft. Edit or cancel it first.`);
  const { _max } = await tx.quotation.aggregate({ where: { quotationNo: x.quotationNo }, _max: { revisionNo: true } });
  const items = await tx.quotationItem.findMany({ where: { quotationId: id }, orderBy: { lineNo: "asc" }, include: { prices: true, bom: { select: { artworkRevisions: { orderBy: { revisionNo: "desc" }, take: 1, select: { id: true } } } } } });
  const { id: _id, issuedAt: _at, issuedById: _by, createdAt: _c, updatedAt: _u, ...copy } = x;
  const next = await tx.quotation.create({
    data: {
      ...copy,
      revisionNo: _max.revisionNo! + 1,
      status: "DRAFT",
      quoteDate: new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())),
      createdById: a.user.id,
      updatedById: a.user.id,
      items: { create: items.map((i) => ({ lineNo: i.lineNo, bomId: i.bomId, artworkRevisionId: i.bom.artworkRevisions[0]!.id, form: i.form, uom: i.uom, remarks: i.remarks, prices: { create: i.prices.map((p) => ({ moq: p.moq, unitPrice: p.unitPrice })) } })) },
    },
  });
  await audit(tx, a, next, "QUOTATION_REVISED", { next: { basedOn: quotationRef(x) } });
  return next;
}

export async function cancelQuotation(tx: Tx, a: Actor, id: string, reason: string | null) {
  const x = await lockQuotation(tx, id);
  if (x.status !== "DRAFT" && x.status !== "ISSUED") throw errors.rule("QUOTATION_CLOSED", "This quotation is already closed.");
  await tx.quotation.update({ where: { id }, data: { status: "CANCELLED", updatedById: a.user.id } });
  await audit(tx, a, x, "QUOTATION_CANCELLED", { previous: { status: x.status }, next: { status: "CANCELLED" }, remarks: reason });
}

/** Product Master items named by the materials of an artwork ("CODE description"); words stay words. */
async function namedMaterials(tx: Tx, materials: string[]) {
  const starts = (text: string) => text.toUpperCase().split(/\s+/).map((_, i, words) => words.slice(0, i + 1).join(" "));
  const rows = await tx.material.findMany({ where: { code: { in: materials.flatMap(starts) }, status: "ACTIVE", partType: { not: "FINISHED_GOOD" } }, select: { id: true, code: true } });
  const found = materials.map((m) => rows.filter((r) => starts(m).includes(r.code.toUpperCase())).sort((x, y) => y.code.length - x.code.length)[0]);
  return [...new Map(found.flatMap((m) => (m ? [[m.id, m] as const] : []))).values()];
}

/**
 * Transfer to the Master Card: one card per Part Code. A Part Code with a card
 * keeps it; the others get their finished-good part and a first draft with what
 * the Part Code says and the quoted form. Engineering completes and releases it.
 */
export async function transferToMasterCard(tx: Tx, a: Actor, id: string, now: Date) {
  const x = await lockQuotation(tx, id);
  if (x.status !== "ISSUED") throw errors.rule("QUOTATION_NOT_ISSUED", "Issue the quotation first.");
  const items = await tx.quotationItem.findMany({ where: { quotationId: id }, orderBy: { lineNo: "asc" }, include: { artworkRevision: true } });
  const out: { partCode: string; productId: string; created: boolean }[] = [];
  for (const it of items) {
    if (items.find((i) => i.bomId === it.bomId) !== it) continue;
    await tx.$queryRaw`SELECT id FROM boms WHERE id = ${it.bomId} FOR UPDATE`;
    const bom = await tx.bom.findUniqueOrThrow({ where: { id: it.bomId }, include: { product: { include: { cards: { select: { id: true }, take: 1 } } } } });
    const partCode = partCodeOf(bom);
    let product = bom.product as { id: string } | null;
    const created = !bom.product?.cards.length;
    if (created) {
      if (!product) {
        const description = bom.labelDescription.slice(0, 200);
        const part = await tx.material.create({ data: { code: partCode, description, uom: it.uom, partType: "FINISHED_GOOD", bomId: bom.id, source: "Manufactured", createdById: a.user.id, updatedById: a.user.id } });
        await recordAudit(tx, a.ctx, { module: "masterdata", action: "PART_CREATED", entityType: "material", entityId: part.id, recordRef: partCode, next: { code: partCode, description, uom: it.uom, partType: "FINISHED_GOOD", fromQuotation: quotationRef(x) } });
        product = await createProduct(tx, a, { productCode: partCode, name: description, uom: it.uom, bomId: bom.id, partId: part.id });
      }
      if (!bom.currentComponentRevNo) {
        const materials = await namedMaterials(tx, artworkDetails(it.artworkRevision).materials);
        if (materials.length) await addSonCodes(tx, a, bom.id, { lines: materials.map((m) => ({ materialId: m.id })), changeNote: `From quotation ${quotationRef(x)}` });
      }
      const card = await createDraft(tx, a, product.id);
      await updateDraft(tx, a, product.id, card.id, { spec: { ...(card.spec as CardSpec), afrfForm: it.form === "ROLL" ? "Roll" : "Sheet" }, changeNote: `From quotation ${quotationRef(x)}` });
    }
    await logTransfer(tx, a, { from: "SALES", to: "MES", message: "Quotation to Master Card", source: { type: "quotation", id: x.id, ref: quotationRef(x) }, target: { type: "product", id: product!.id, ref: partCode }, detail: created ? "Draft Master Card made" : "Already has a Master Card: nothing changed" }, now);
    out.push({ partCode, productId: product!.id, created });
  }
  await audit(tx, a, x, "QUOTATION_TRANSFERRED", { next: { masterCards: out.map((o) => `${o.partCode}${o.created ? " (new draft)" : ""}`) } });
  return out;
}

// ----- read ---------------------------------------------------------------

export async function listQuotations(db: Db, f: { page: number; pageSize: number; q?: string; status?: Prisma.QuotationWhereInput["status"] }) {
  const where: Prisma.QuotationWhereInput = {
    ...(f.status ? { status: f.status } : { status: { not: "SUPERSEDED" } }),
    ...(f.q ? { OR: [{ quotationNo: { contains: f.q } }, { customerName: { contains: f.q } }, { items: { some: { bom: { OR: [{ fatherCode: { contains: f.q } }, { labelDescription: { contains: f.q } }] } } } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    db.quotation.count({ where }),
    db.quotation.findMany({ where, orderBy: [{ createdAt: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize, include: { items: { orderBy: { lineNo: "asc" }, select: { bom: { select: BOM_CODE } } } } }),
  ]);
  return { total, rows: rows.map((x) => ({ id: x.id, quotationNo: x.quotationNo, revisionNo: x.revisionNo, status: x.status, quoteDate: x.quoteDate, customerName: x.customerName, salesPerson: x.salesPerson, partCodes: x.items.map((i) => partCodeOf(i.bom)) })) };
}

export async function quotationView(db: Db, id: string) {
  const x = await db.quotation.findUnique({
    where: { id },
    include: {
      customer: { select: { code: true } },
      items: {
        orderBy: { lineNo: "asc" },
        include: {
          artworkRevision: true,
          prices: { orderBy: { moq: "asc" } },
          bom: { select: { id: true, ...BOM_CODE, currentArtworkRevNo: true, product: { select: { id: true, productCode: true, currentCardRevNo: true, cards: { where: { status: "DRAFT" }, select: { id: true } } } } } },
        },
      },
    },
  });
  if (!x) throw errors.notFound("Quotation");
  const revisions = await db.quotation.findMany({ where: { quotationNo: x.quotationNo }, orderBy: { revisionNo: "desc" }, select: { id: true, revisionNo: true, status: true, quoteDate: true } });
  const { items, customer, ...head } = x;
  return {
    ...head,
    customerCode: customer.code,
    revisions,
    items: items.map((i) => {
      const d = artworkDetails(i.artworkRevision);
      const p = i.bom.product;
      return {
        id: i.id,
        lineNo: i.lineNo,
        bomId: i.bomId,
        partCode: partCodeOf(i.bom),
        labelDescription: i.artworkRevision.labelDescription,
        materials: d.materials,
        colourCount: d.colourCount,
        measurement: measurementText(d),
        artworkChanged: i.artworkRevision.revisionNo !== i.bom.currentArtworkRevNo,
        form: i.form,
        uom: i.uom,
        remarks: i.remarks,
        prices: i.prices.map((t) => ({ moq: q(t.moq), unitPrice: price(t.unitPrice) })),
        masterCard: p ? { productId: p.id, state: p.currentCardRevNo ? "RELEASED" : p.cards.length ? "DRAFT" : "NONE" } : null,
      };
    }),
    log: await transferLog(db, id),
  };
}
