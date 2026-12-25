import type { EpcTag, MaterialTxnType, MrsLine, Prisma } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import type { DbOrTx, Tx } from "../../lib/prisma";
import { D, q, ZERO } from "../../lib/qty";
import { recordAudit } from "../audit/audit.service";
import type { Actor } from "./orders.service";

/**
 * EPC: the label ID of one physical unit (roll, tin, box) of a Material Code,
 * given when the WMS receives it and scanned when it is issued.
 * - EPC no. = Material Code + a running number per material. Never reused.
 * - An issue takes from what is left on the unit, a return gives it back. A
 *   unit with nothing left can't be issued again until it comes back.
 * - Return, reject and scrap of a unit: at most what is out of it on that line.
 * - It follows single units only. Stock and locations stay in the WMS: never
 *   add units up to a stock figure.
 */
export const MAX_PER_RECEIPT = 200;
const SERIAL_DIGITS = 6;

/** Material Code as the WMS tracks it: a finished good has its own, next to its Part Code. */
export const wmsCode = (m: { code: string; materialCode: string | null }) => m.materialCode ?? m.code;
const epcNoOf = (m: { code: string; materialCode: string | null }, serial: number) => `${wmsCode(m)}-${String(serial).padStart(SERIAL_DIGITS, "0")}`;

export const nextSerial = async (db: DbOrTx, materialId: string) => ((await db.epcTag.aggregate({ where: { materialId }, _max: { serialNo: true } }))._max.serialNo ?? 0) + 1;
export const peekEpcNo = async (db: DbOrTx, m: { id: string; code: string; materialCode: string | null }) => epcNoOf(m, await nextSerial(db, m.id));

export interface ReceiveInput {
  materialId: string;
  /** On each unit. */
  qty: string | number;
  count: number;
  lotRef: string | null;
  supplierName: string | null;
  wmsReceiptRef: string | null;
  remarks: string | null;
}

/** One EPC per received unit, numbered on from the last one of the material. */
export async function receiveUnits(tx: Tx, a: Actor, input: ReceiveInput, now: Date) {
  // The material row serialises the running number.
  await tx.$queryRaw`SELECT id FROM materials WHERE id = ${input.materialId} FOR UPDATE`;
  const m = await tx.material.findUnique({ where: { id: input.materialId } });
  if (!m || m.status !== "ACTIVE") throw errors.validation([{ path: "materialId", message: "Choose an active product" }]);
  const first = await nextSerial(tx, m.id);
  const numbers = Array.from({ length: input.count }, (_, i) => ({ serialNo: first + i, epcNo: epcNoOf(m, first + i) }));
  // A Material Code given to another finished good could make the same number again.
  const taken = await tx.epcTag.findFirst({ where: { epcNo: { in: numbers.map((n) => n.epcNo) } }, select: { epcNo: true } });
  if (taken) throw errors.rule("EPC_TAKEN", `${taken.epcNo} already belongs to another product that had this Material Code.`);
  const { materialId, count, qty, ...rest } = input;
  await tx.epcTag.createMany({ data: numbers.map((n) => ({ ...n, ...rest, materialId, qty: D(qty), remainingQty: D(qty), uom: m.uom, createdAt: now, createdById: a.user.id })) });
  const units = await tx.epcTag.findMany({ where: { materialId, serialNo: { gte: first } }, orderBy: { serialNo: "asc" }, select: { id: true, epcNo: true } });
  const range = count === 1 ? units[0]!.epcNo : `${units[0]!.epcNo} to ${units.at(-1)!.epcNo}`;
  await recordAudit(tx, a.ctx, {
    module: "planning",
    action: "EPC_CREATED",
    entityType: "epc_tag",
    entityId: units[0]!.id,
    recordRef: range,
    next: { material: wmsCode(m), count, qtyEach: q(D(qty)), uom: m.uom, lotRef: rest.lotRef, supplierName: rest.supplierName, wmsReceiptRef: rest.wmsReceiptRef },
    remarks: rest.remarks,
  });
  return { range, units };
}

async function lockEpc(tx: Tx, where: Prisma.EpcTagWhereUniqueInput) {
  const found = await tx.epcTag.findUnique({ where, select: { id: true } });
  if (!found) return null;
  await tx.$queryRaw`SELECT id FROM epc_tags WHERE id = ${found.id} FOR UPDATE`;
  return tx.epcTag.findUniqueOrThrow({ where: { id: found.id }, include: { material: { select: { code: true, materialCode: true } } } });
}

/** What of a unit is out on Job Orders (on one MRS line, or everywhere). */
export async function outOfEpc(db: DbOrTx, epcId: string, mrsLineId?: string) {
  const sums = await db.materialTransaction.groupBy({ by: ["type"], where: { epcId, ...(mrsLineId ? { mrsLineId } : {}) }, _sum: { qty: true } });
  return sums.reduce((t, s) => (s.type === "ISSUE" || s.type === "ADDITIONAL_ISSUE" ? t.plus(D(s._sum.qty)) : t.minus(D(s._sum.qty))), ZERO);
}

/**
 * The unit a material movement names, locked and checked against the line. A
 * scan into the lot field counts when it is an EPC. Null = no EPC given.
 */
export async function epcForMovement(tx: Tx, type: MaterialTxnType, line: MrsLine, input: { qty: string | number; epcNo?: string | null; lotRef?: string | null }) {
  const code = input.epcNo ?? input.lotRef;
  if (!code) return null;
  const path = input.epcNo ? "epcNo" : "lotRef";
  const fail = (message: string, at = path) => errors.validation([{ path: at, message }]);
  const x = await lockEpc(tx, { epcNo: code });
  if (!x) {
    if (input.epcNo) throw fail(`EPC ${code} was not found`);
    return null;
  }
  if (x.materialId !== line.materialId) throw fail(`${x.epcNo} is ${wmsCode(x.material)}, not ${line.materialCode}`);
  if (x.status === "VOID") throw fail(`${x.epcNo} is void: ${x.voidReason}`);
  if (x.uom !== line.uom) throw fail(`${x.epcNo} is counted in ${x.uom}, this requisition in ${line.uom}. Enter the movement without the EPC`);
  const typedLot = input.epcNo ? (input.lotRef ?? null) : null;
  if (typedLot && x.lotRef && typedLot.toUpperCase() !== x.lotRef.toUpperCase()) throw fail(`${x.epcNo} is of lot ${x.lotRef}, not ${typedLot}`, "lotRef");
  const qty = D(input.qty);
  if (type === "ISSUE" || type === "ADDITIONAL_ISSUE") {
    if (D(x.remainingQty).isZero()) {
      const last = await tx.materialTransaction.findFirst({ where: { epcId: x.id, type: { in: ["ISSUE", "ADDITIONAL_ISSUE"] } }, orderBy: { id: "desc" }, select: { mrs: { select: { mrsNo: true, workOrder: { select: { woNo: true } } } } } });
      throw errors.rule("EPC_ISSUED", `${x.epcNo} is already issued${last ? ` to ${last.mrs.workOrder.woNo} (${last.mrs.mrsNo})` : ""}. Return it first.`);
    }
    if (qty.greaterThan(x.remainingQty)) throw fail(`Only ${q(x.remainingQty)} ${x.uom} is left on ${x.epcNo}`, "qty");
  } else {
    const out = await outOfEpc(tx, x.id, line.id);
    if (!out.greaterThan(0)) throw errors.rule("EPC_NOT_OUT", `Nothing of ${x.epcNo} is out on this requisition line.`);
    if (qty.greaterThan(out)) throw fail(`Only ${q(out)} ${x.uom} of ${x.epcNo} is out on this line`, "qty");
  }
  return { ...x, typedLot };
}

/** Keep what is left on the unit in step with its movement (same transaction). */
export async function applyEpc(tx: Tx, type: MaterialTxnType, x: EpcTag, qty: Prisma.Decimal) {
  // Reject and scrap happen to what is already out: nothing comes back to the unit.
  if (type === "REJECT" || type === "SCRAP") return;
  const remainingQty = type === "RETURN" ? D(x.remainingQty).plus(qty) : D(x.remainingQty).minus(qty);
  await tx.epcTag.update({ where: { id: x.id }, data: { remainingQty, status: remainingQty.isZero() ? "ISSUED" : "AVAILABLE" } });
}

/** A label made by mistake or lost. Only while nothing of the unit is with a Job Order. */
export async function voidEpc(tx: Tx, a: Actor, id: string, reason: string, now: Date) {
  const x = await lockEpc(tx, { id });
  if (!x) throw errors.notFound("EPC");
  if (x.status === "VOID") throw errors.rule("EPC_VOID", `${x.epcNo} is already void.`);
  if (D(x.remainingQty).isZero() || (await outOfEpc(tx, id)).greaterThan(0)) throw errors.rule("EPC_ISSUED", `${x.epcNo} is issued to a Job Order. Return what is unused before voiding it.`);
  await tx.epcTag.update({ where: { id }, data: { status: "VOID", voidReason: reason, voidedAt: now, voidedById: a.user.id } });
  await recordAudit(tx, a.ctx, { module: "planning", action: "EPC_VOIDED", entityType: "epc_tag", entityId: id, recordRef: x.epcNo, previous: { status: x.status }, next: { status: "VOID" }, remarks: reason });
}
