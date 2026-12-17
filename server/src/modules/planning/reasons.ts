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
  // Label press breakdowns (added 2026-12-17)
  { code: "UV_LAMP", description: "UV lamp / curing unit failure" },
  { code: "ANILOX", description: "Anilox roll damaged" },
  { code: "WEB_BREAK", description: "Web break" },
  { code: "DIE_STATION", description: "Die-cut station / magnetic cylinder" },
  { code: "TENSION", description: "Web tension / guiding failure" },
  { code: "PNEUMATIC", description: "Pneumatic / air supply" },
] as const;

/**
 * Starter reasons for a label plant (decided 2026-12-17, end-user review). db:seed
 * inserts them only into a category that has no reason yet, so a factory that
 * already keeps its own list is never changed. Edit them in Master Data › Reason Code.
 */
export const STARTER_REASONS: Partial<Record<ReasonCategory, readonly { code: string; description: string }[]>> = {
  DOWNTIME: [
    { code: "WAIT_INK", description: "Waiting for ink / colour match" },
    { code: "WAIT_MATERIAL", description: "Waiting for material" },
    { code: "WAIT_PLATE", description: "Waiting for plate / die / tool" },
    { code: "WAIT_QC", description: "Waiting for QC / first article approval" },
    { code: "COLOUR_ADJUST", description: "Colour adjustment" },
    { code: "REGISTER_ADJUST", description: "Registration adjustment" },
    { code: "ROLL_CHANGE", description: "Roll change / splice" },
    { code: "PLATE_CLEAN", description: "Plate / anilox cleaning" },
    { code: "NO_OPERATOR", description: "No operator" },
    { code: "MEETING_BREAK", description: "Meeting / unplanned break" },
  ],
  HOLD: [
    { code: "QUALITY", description: "Quality problem" },
    { code: "CUSTOMER_REQUEST", description: "Customer asked to hold" },
    { code: "ARTWORK_CHANGE", description: "Artwork / approval pending" },
    { code: "MATERIAL_SHORT", description: "Material not available" },
    { code: "TOOL_NOT_READY", description: "Plate / die not ready" },
  ],
  MACHINE_CHANGE: [
    { code: "BREAKDOWN", description: "Machine broke down" },
    { code: "LOAD_BALANCE", description: "Move to a free machine" },
    { code: "WIDTH_COLOURS", description: "Web width / colours fit another machine" },
  ],
  ADDITIONAL_ISSUE: [
    { code: "SETUP_OVER", description: "Set-up waste above allowance" },
    { code: "MATERIAL_DEFECT", description: "Defective roll / material" },
    { code: "RERUN", description: "Rerun after reject" },
  ],
  REJECT: [
    { code: "SUPPLIER_DEFECT", description: "Supplier defect on the material" },
    { code: "DAMAGED", description: "Damaged in handling" },
  ],
  SCRAP: [
    { code: "EXPIRED", description: "Material past its shelf life" },
    { code: "DAMAGED", description: "Damaged beyond use" },
    { code: "OBSOLETE", description: "Old artwork / no longer used" },
  ],
};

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
