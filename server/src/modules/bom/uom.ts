import { z } from "zod";

/**
 * Units of measure live in the Unit of Measure master (Master Data ›
 * Unit of Measure, table `units_of_measure`). No single unit is imposed: each
 * part / Component Code / order line carries its own. These defaults are inserted
 * once by `db:seed` when missing (open question D in the plan); after that the
 * factory maintains the list. Routes validate codes with `checkUoms()`.
 */
export const DEFAULT_UOMS = [
  { code: "PCS", name: "Pieces", kind: "COUNT", decimals: 0 },
  { code: "ROLL", name: "Rolls", kind: "PACK", decimals: 0 },
  { code: "M", name: "Metres", kind: "LENGTH", decimals: 2 },
  { code: "RM", name: "Running metres", kind: "LENGTH", decimals: 2 },
  { code: "M2", name: "Square metres", kind: "AREA", decimals: 3 },
  { code: "SHEET", name: "Sheets", kind: "COUNT", decimals: 0 },
  { code: "KG", name: "Kilograms", kind: "WEIGHT", decimals: 3 },
  { code: "G", name: "Grams", kind: "WEIGHT", decimals: 1 },
  { code: "L", name: "Litres", kind: "VOLUME", decimals: 3 },
  { code: "SET", name: "Sets", kind: "COUNT", decimals: 0 },
  { code: "BOX", name: "Boxes", kind: "PACK", decimals: 0 },
  { code: "CTN", name: "Cartons", kind: "PACK", decimals: 0 },
] as const;

/** A unit code as typed (checked against the master in the route). */
export const uomCode = z
  .string({ message: "Choose a unit" })
  .trim()
  .min(1, "Choose a unit")
  .max(10, "Choose a unit")
  .transform((v) => v.toUpperCase());
