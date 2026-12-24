import { Router, type Request } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { body, changes, idParam, ok, pageMeta, params, query } from "../../lib/http";
import { isQtyInput } from "../../lib/qty";
import { requirePermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { uomCode } from "../bom/uom";
import { checkUoms } from "../masterdata/references.routes";
import { refreshEstimates, suggestDelivery } from "../planning/estimate.service";
import { statusIn } from "../planning/orders.routes";
import type { Actor } from "../planning/orders.service";
import * as quotes from "./quotation.service";
import { SHOPFLOOR_TX } from "../shopfloor/session.service";
import * as deliveries from "./delivery-order.service";
import * as orders from "./sales-order.service";

/**
 * Demo Sales: quotation and sales order windows that stand in for the real
 * Sales module. They reach the MES only through the transfer buttons.
 */
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);
const qty = z.union([z.number(), z.string()]).refine((v) => isQtyInput(v) && Number(v) > 0, "Enter a quantity greater than 0");
const unitPrice = z.union([z.number(), z.string()]).refine((v) => /^\d{1,11}(\.\d{1,6})?$/.test(String(v).trim()) && Number(v) > 0, "Enter a price greater than 0 (at most 6 decimals)");
const customerId = z.uuid({ message: "Choose the customer" });
const reason = z.object({ reason: text(500) });

const quotationSchema = z.object({
  customerId,
  quoteDate: z.coerce.date({ message: "Enter the date" }),
  attn: text(120),
  tel: text(40),
  mobile: text(40),
  email: text(120),
  address: text(500),
  preparedBy: text(120),
  salesPerson: text(120),
  salesMobile: text(40),
  salesEmail: text(120),
  remarks: text(1000),
  items: z
    .array(
      z.object({
        bomId: z.uuid({ message: "Choose a Part Code" }),
        form: z.enum(["ROLL", "SHEET"]),
        uom: uomCode,
        remarks: text(500),
        prices: z.array(z.object({ moq: qty, unitPrice })).min(1, "Enter at least one MOQ and price").max(20),
      }),
    )
    .min(1, "Add at least one Part Code")
    .max(50),
});
const orderSchema = z.object({
  customerId,
  orderDate: z.coerce.date({ message: "Enter the date" }),
  customerPoNo: text(60),
  remarks: text(500),
  lines: z
    .array(z.object({ bomId: z.uuid({ message: "Choose a Part Code" }), quantity: qty, deliveryDate: z.coerce.date({ message: "Enter the delivery date" }), urgent: z.boolean().default(false), urgentReason: text(500), unitPrice: z.union([z.literal(""), unitPrice]).nullish() }))
    .min(1, "Add at least one Part Code")
    .max(50),
});
const listSchema = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25), q: z.string().trim().max(60).optional(), status: z.string().max(100).optional() });

export function salesRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const actor = (req: Request): Actor => ({ user: requireUser(req), ctx: req.ctx });
  const estimate = () => refreshEstimates(db, deps.now()).catch((err: unknown) => deps.logger.error({ err }, "estimate of Production Job Orders failed"));

  // ----- Quotation ----------------------------------------------------------
  const units = (input: z.infer<typeof quotationSchema>) => checkUoms(db, input.items.map((i, k) => ({ path: `items.${k}.uom`, uom: i.uom })));

  r.get("/quotations", requirePermission("sales.quotation.view"), async (req, res) => {
    const f = query(req, listSchema);
    const status = statusIn(f.status, ["DRAFT", "ISSUED", "SUPERSEDED", "CANCELLED"] as const);
    const { total, rows } = await quotes.listQuotations(db, { ...f, status: status ? { in: status } : undefined });
    res.json(ok(rows, pageMeta(f.page, f.pageSize, total)));
  });
  r.get("/quotations/:id", requirePermission("sales.quotation.view"), async (req, res) => {
    res.json(ok(await quotes.quotationView(db, params(req, idParam).id)));
  });
  r.post("/quotations", requirePermission("sales.quotation.manage"), async (req, res) => {
    const input = body(req, quotationSchema);
    await units(input);
    const x = await db.$transaction((tx) => quotes.createQuotation(tx, actor(req), input, deps.now()));
    res.status(201).json(ok({ id: x.id, quotationNo: x.quotationNo }));
  });
  r.put("/quotations/:id", requirePermission("sales.quotation.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, quotationSchema);
    await units(input);
    await db.$transaction((tx) => quotes.updateQuotation(tx, actor(req), id, input));
    res.json(ok({ id }));
  });
  r.post("/quotations/:id/issue", requirePermission("sales.quotation.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    await db.$transaction((tx) => quotes.issueQuotation(tx, actor(req), id, deps.now()));
    res.json(ok({ status: "ISSUED" }));
  });
  r.post("/quotations/:id/revise", requirePermission("sales.quotation.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const x = await db.$transaction((tx) => quotes.reviseQuotation(tx, actor(req), id, deps.now()));
    res.status(201).json(ok({ id: x.id, revisionNo: x.revisionNo }));
  });
  r.post("/quotations/:id/cancel", requirePermission("sales.quotation.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, reason);
    await db.$transaction((tx) => quotes.cancelQuotation(tx, actor(req), id, input.reason));
    res.json(ok({ status: "CANCELLED" }));
  });
  r.post("/quotations/:id/transfer", requirePermission("sales.quotation.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    res.json(ok(await db.$transaction((tx) => quotes.transferToMasterCard(tx, actor(req), id, deps.now()), { timeout: 30_000 })));
  });

  // ----- Sales order --------------------------------------------------------
  /** Labels of a customer: Part Code, released Master Card and quoted prices. */
  r.get("/labels", requirePermission("sales.order.view"), async (req, res) => {
    const f = query(req, z.object({ customerId }));
    res.json(ok((await orders.customerLabels(db, f.customerId)).map(({ quoted: _q, ...l }) => l)));
  });
  /** When production can be ready with these quantities; nothing is stored. */
  r.post("/delivery-dates", requirePermission("sales.order.manage"), async (req, res) => {
    const input = body(req, z.object({ lines: z.array(z.object({ bomId: z.uuid(), quantity: qty })).min(1).max(50) }));
    res.json(ok(await suggestDelivery(db, deps.now(), input.lines, true)));
  });
  r.get("/orders", requirePermission("sales.order.view"), async (req, res) => {
    const f = query(req, listSchema);
    const status = statusIn(f.status, ["DRAFT", "CONFIRMED", "CANCELLED"] as const);
    const { total, rows } = await orders.listSalesOrders(db, { ...f, status: status ? { in: status } : undefined });
    res.json(ok(rows, pageMeta(f.page, f.pageSize, total)));
  });
  r.get("/orders/:id", requirePermission("sales.order.view"), async (req, res) => {
    res.json(ok(await orders.salesOrderView(db, params(req, idParam).id)));
  });
  r.post("/orders", requirePermission("sales.order.manage"), async (req, res) => {
    const input = body(req, orderSchema);
    const ready = await suggestDelivery(db, deps.now(), input.lines);
    const x = await db.$transaction((tx) => orders.createSalesOrder(tx, actor(req), input, ready, deps.now()));
    res.status(201).json(ok({ id: x.id, soNo: x.soNo }));
  });
  r.put("/orders/:id", requirePermission("sales.order.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, orderSchema);
    const ready = await suggestDelivery(db, deps.now(), input.lines);
    await db.$transaction((tx) => orders.updateSalesOrder(tx, actor(req), id, input, ready, deps.now()));
    res.json(ok({ id }));
  });
  r.post("/orders/:id/send", requirePermission("sales.order.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const lines = await orders.linesToSend(db, id);
    const dates = lines.length ? await suggestDelivery(db, deps.now(), lines.map((l) => ({ bomId: l.bomId, quantity: l.quantity.toString() }))) : [];
    const ready = new Map(lines.map((l, i) => [l.lineNo, dates[i]!]));
    const made = await db.$transaction((tx) => orders.sendToProduction(tx, actor(req), id, ready, deps.now()), { timeout: 30_000 });
    await estimate();
    res.json(ok({ status: "CONFIRMED", productionJobOrders: made }));
  });
  r.post("/orders/:id/cancel", requirePermission("sales.order.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, reason);
    await db.$transaction((tx) => orders.cancelSalesOrder(tx, actor(req), id, input.reason, deps.now()));
    await estimate();
    res.json(ok({ status: "CANCELLED" }));
  });

  // ----- Delivery order -----------------------------------------------------
  r.get("/delivery-orders", requirePermission("sales.delivery.view"), async (req, res) => {
    const f = query(req, listSchema);
    const status = statusIn(f.status, ["DRAFT", "ISSUED", "CANCELLED"] as const);
    const { total, rows } = await deliveries.listDeliveries(db, { ...f, status: status ? { in: status } : undefined });
    res.json(ok(rows, pageMeta(f.page, f.pageSize, total)));
  });
  r.get("/delivery-orders/:id", requirePermission("sales.delivery.view"), async (req, res) => {
    res.json(ok(await deliveries.deliveryView(db, params(req, idParam).id)));
  });
  r.put("/delivery-orders/:id", requirePermission("sales.delivery.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = changes(req, z.object({ deliveryDate: z.preprocess((v) => v || null, z.coerce.date({ message: "Enter the delivery date" }).nullable()), address: text(500), attn: text(120), tel: text(40), remarks: text(500) }).partial());
    await db.$transaction((tx) => deliveries.updateDelivery(tx, actor(req), id, input), SHOPFLOOR_TX);
    res.json(ok({ id }));
  });
  r.post("/delivery-orders/:id/issue", requirePermission("sales.delivery.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    await db.$transaction((tx) => deliveries.issueDelivery(tx, actor(req), id, deps.now()), SHOPFLOOR_TX);
    res.json(ok({ status: "ISSUED" }));
  });
  r.post("/delivery-orders/:id/cancel", requirePermission("sales.delivery.manage"), async (req, res) => {
    const { id } = params(req, idParam);
    const input = body(req, reason);
    res.json(ok({ status: "CANCELLED", ...(await db.$transaction((tx) => deliveries.cancelDelivery(tx, actor(req), id, input.reason, deps.now()), SHOPFLOOR_TX)) }));
  });
  return r;
}
