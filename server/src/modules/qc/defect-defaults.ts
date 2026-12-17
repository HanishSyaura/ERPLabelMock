import type { DefectCategory, DefectSeverity } from "../../generated/prisma/client";

/**
 * Starter Defect Master for a label plant (decided 2026-12-17, end-user review).
 * db:seed inserts them only when the Defect Master is empty, so a factory that
 * keeps its own list is never changed. Edit them in Master Data › Defect Master.
 */
export const STARTER_DEFECTS: readonly { code: string; name: string; category: DefectCategory; severity: DefectSeverity }[] = [
  { code: "PRT-SMEAR", name: "Ink smear / set-off", category: "PRINT", severity: "MAJOR" },
  { code: "PRT-MISSING", name: "Missing print / void", category: "PRINT", severity: "MAJOR" },
  { code: "PRT-TEXT", name: "Wrong or broken text / barcode", category: "PRINT", severity: "CRITICAL" },
  { code: "PRT-HAZE", name: "Haze / dot gain / scumming", category: "PRINT", severity: "MINOR" },
  { code: "CLR-OFF", name: "Colour off standard", category: "COLOUR", severity: "MAJOR" },
  { code: "CLR-VAR", name: "Colour varies along the roll", category: "COLOUR", severity: "MAJOR" },
  { code: "REG-OFF", name: "Registration out", category: "REGISTRATION", severity: "MAJOR" },
  { code: "FOIL-MISS", name: "Foil missing / not transferred", category: "PRINT", severity: "MAJOR" },
  { code: "FOIL-FLAKE", name: "Foil flaking / fill-in", category: "PRINT", severity: "MINOR" },
  { code: "FOIL-REG", name: "Foil out of register", category: "REGISTRATION", severity: "MAJOR" },
  { code: "VAR-UNCURED", name: "Varnish / ink not cured", category: "PRINT", severity: "CRITICAL" },
  { code: "DIE-DEEP", name: "Die strike too deep (liner cut)", category: "DIE_CUT", severity: "MAJOR" },
  { code: "DIE-SHALLOW", name: "Die not cut through", category: "DIE_CUT", severity: "MAJOR" },
  { code: "DIE-POS", name: "Die cut off position", category: "DIE_CUT", severity: "MAJOR" },
  { code: "MAT-FLAG", name: "Matrix flagging / labels lifted", category: "DIE_CUT", severity: "MINOR" },
  { code: "ADH-BLEED", name: "Adhesive bleed / ooze", category: "ADHESIVE", severity: "MINOR" },
  { code: "LAM-BUBBLE", name: "Lamination bubbles / wrinkles", category: "LAMINATION", severity: "MAJOR" },
  { code: "SLT-EDGE", name: "Rough slit edge / dust", category: "SLITTING", severity: "MINOR" },
  { code: "WND-WRONG", name: "Wrong winding direction", category: "WINDING", severity: "CRITICAL" },
  { code: "WND-TELESCOPE", name: "Telescoped / loose roll", category: "WINDING", severity: "MINOR" },
  { code: "WND-SPLICE", name: "Splice not marked / too many splices", category: "WINDING", severity: "MINOR" },
  { code: "MISS-LABEL", name: "Missing labels on the roll", category: "WINDING", severity: "MAJOR" },
  { code: "CONTAM", name: "Dirt / hair / contamination", category: "CONTAMINATION", severity: "MAJOR" },
  { code: "PKG-LABEL", name: "Wrong carton / shipping label", category: "PACKAGING", severity: "MAJOR" },
];
