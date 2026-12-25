import type { DbOrTx } from "../../lib/prisma";
import { dec } from "../masterdata/fields";

/**
 * The customer of a Job Order and what they asked for (Customer Master quality
 * requirements). The customer is the code on the Master Card frozen on the order,
 * else the card's customer name. Shown on the Job Order, traveller and OQC;
 * nothing here blocks production (end-user review 2026-12-17).
 */
export async function customerRequirements(db: DbOrTx, workOrderId: string) {
  const wo = await db.workOrder.findUnique({
    where: { id: workOrderId },
    select: { pjo: { select: { customerRef: true, product: { select: { customerName: true, productCode: true } }, masterCardRevision: { select: { spec: true, revisionNo: true, artworkRevision: { select: { labelRound: true } } } } } } },
  });
  if (!wo) return null;
  const spec = (wo.pjo.masterCardRevision?.spec ?? {}) as LabelSpec;
  const name = wo.pjo.product?.customerName ?? null;
  // The label as the floor needs it, from the Master Card frozen on the order (null = no card).
  const die = spec.dieCutId ? await db.dieCut.findUnique({ where: { id: spec.dieCutId }, select: { code: true, repeatMm: true, across: true, around: true } }) : null;
  const card = wo.pjo.masterCardRevision
    ? {
        productCode: wo.pjo.product?.productCode ?? null,
        revisionNo: wo.pjo.masterCardRevision.revisionNo,
        customerPartCode: spec.customerPartCode ?? null,
        size: spec.labelWidthMm && spec.labelHeightMm && wo.pjo.masterCardRevision.artworkRevision.labelRound && spec.labelWidthMm === spec.labelHeightMm ? `${spec.labelWidthMm} mm diameter` : spec.labelWidthMm && spec.labelHeightMm ? `${spec.labelWidthMm} × ${spec.labelHeightMm} mm` : null,
        shape: spec.shape ?? null,
        across: spec.across ?? die?.across ?? null,
        die: die ? { code: die.code, repeatMm: dec(die.repeatMm), across: die.across, around: die.around } : (spec.dieRef ?? null) ? { code: spec.dieRef!, repeatMm: null, across: null, around: null } : null,
        plateRef: spec.plateRef ?? null,
        printMethod: spec.printMethod ?? null,
        colours: spec.colourSpec?.length ? spec.colourSpec.map((c) => c.name).filter(Boolean).join(", ") : (spec.colours ?? spec.afrfColor ?? null),
        varnish: spec.varnish ?? null,
        finishing: spec.finishing ?? null,
        coreMm: spec.coreMm ?? null,
        winding: spec.winding ?? null,
        labelsPerRoll: spec.labelsPerRoll ?? null,
        rollsPerCarton: spec.rollsPerCarton ?? null,
        maxRollDiameterMm: spec.maxRollDiameterMm ?? null,
        packingInstruction: spec.packingInstruction ?? null,
        specialInstruction: spec.specialInstruction ?? null,
      }
    : null;
  const customer = spec.customerCode
    ? await db.customer.findUnique({ where: { code: spec.customerCode.toUpperCase() } })
    : name
      ? await db.customer.findFirst({ where: { name } })
      : null;
  if (!customer) return { customer: null, customerName: name, customerRef: wo.pjo.customerRef, card, requirements: null };
  return {
    card,
    customer: { id: customer.id, code: customer.code, name: customer.name },
    customerName: customer.name,
    customerRef: wo.pjo.customerRef,
    requirements: {
      overDeliveryPct: dec(customer.overDeliveryPct),
      underDeliveryPct: dec(customer.underDeliveryPct),
      aql: customer.aql,
      coaRequired: customer.coaRequired,
      labelsPerRoll: customer.labelsPerRoll,
      coreMm: customer.coreMm,
      winding: customer.winding,
      maxSplicesPerRoll: customer.maxSplicesPerRoll,
      packingNote: customer.packingNote,
    },
  };
}

interface LabelSpec {
  customerCode?: string | null;
  customerPartCode?: string | null;
  labelWidthMm?: number;
  labelHeightMm?: number;
  shape?: string;
  across?: number;
  dieCutId?: string | null;
  dieRef?: string;
  plateRef?: string;
  printMethod?: string;
  colours?: string;
  colourSpec?: { name?: string }[];
  afrfColor?: string;
  varnish?: string;
  finishing?: string;
  coreMm?: number;
  winding?: string;
  labelsPerRoll?: number;
  rollsPerCarton?: number;
  maxRollDiameterMm?: number;
  packingInstruction?: string;
  specialInstruction?: string;
}
