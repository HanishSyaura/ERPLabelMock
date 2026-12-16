import type { ReasonCategory } from "../../generated/prisma/client";
import { errors } from "../../lib/errors";
import type { DbOrTx } from "../../lib/prisma";

/**
 * Reason Code master lookups shared by every form that picks a reason.
 * The breakdown reasons below are the ones the handheld always offered; db:seed
 * inserts the missing ones once (creator null). After that the factory keeps
 * the list in Master Data › Reason Code (deactivate, never delete).
 */
export const DEFAULT_BREAKDOWN_REASONS = [
  { code: "MECHANICAL", description: "Mechanical failure" },
  { code: "ELECTRICAL", description: "Electrical failure" },
  { code: "SENSOR_CONTROL", description: "Sensor / control failure" },
  { code: "MATERIAL_JAM", description: "Material jam" },
  { code: "SETUP_ISSUE", description: "Machine setup issue" },
  { code: "OTHER", description: "Other" },
] as const;

const LABEL: Record<ReasonCategory, string> = {
  ADDITIONAL_ISSUE: "additional issue",
  REJECT: "reject",
  SCRAP: "scrap",
  DOWNTIME: "machine stop",
  BREAKDOWN: "breakdown",
  MACHINE_CHANGE: "machine change",
  HOLD: "hold",
};

/** Active reasons of a category, for pick lists. */
export function activeReasons(db: DbOrTx, category: ReasonCategory) {
  return db.reasonCode.findMany({ where: { category, status: "ACTIVE" }, orderBy: { code: "asc" }, select: { id: true, code: true, description: true } });
}

/** A picked reason by id: must exist, be of the category and active. Null / undefined = none picked. */
export async function checkReasonId(db: DbOrTx, category: ReasonCategory, id: string | null | undefined, path = "reasonCodeId") {
  if (!id) return null;
  const r = await db.reasonCode.findUnique({ where: { id } });
  if (!r || r.category !== category) throw errors.validation([{ path, message: `Choose a ${LABEL[category]} reason from the Reason Code master` }]);
  if (r.status !== "ACTIVE") throw errors.validation([{ path, message: `Reason ${r.code} is inactive` }]);
  return r;
}

/** A reason given by its code (breakdowns store the code): must be an active code of the category. */
export async function checkReasonCode(db: DbOrTx, category: ReasonCategory, code: string, path = "reason") {
  const r = await db.reasonCode.findUnique({ where: { category_code: { category, code: code.toUpperCase() } } });
  if (!r) throw errors.validation([{ path, message: `Choose a ${LABEL[category]} reason from the Reason Code master` }]);
  if (r.status !== "ACTIVE") throw errors.validation([{ path, message: `Reason ${r.code} is inactive` }]);
  return r;
}
