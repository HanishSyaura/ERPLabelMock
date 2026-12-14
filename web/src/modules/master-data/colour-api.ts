import { useQuery } from "@tanstack/react-query";
import { api, qs } from "@/lib/api";
import type { RecordStatus } from "./api";

/** Colour Standard Master. ΔE and swatch colours are calculated by the server. */
export interface Swatch {
  /** Approximate screen colour, for recognising a row only. */
  rgb: string;
  inGamut: boolean;
}
export interface ColourRevision {
  id: string;
  revisionNo: number;
  labL: string;
  labA: string;
  labB: string;
  tolerance: string | null;
  illuminant: string;
  observer: string;
  geometry: string | null;
  measureMode: string | null;
  backing: string | null;
  instrument: string | null;
  targetSource: string | null;
  substrate: { id: string; code: string; description: string } | null;
  changeNote: string | null;
  createdAt: string;
  createdBy?: string | null;
  preview: Swatch;
}
export interface ColourStandard {
  id: string;
  code: string;
  name: string;
  reference: string | null;
  customerName: string | null;
  remarks: string | null;
  status: RecordStatus;
  currentRevNo: number;
  updatedAt: string;
  current: ColourRevision;
}
export type ColourStandardDetail = ColourStandard & { revisions: ColourRevision[] };
export interface ColourComparison {
  code: string;
  revisionNo: number;
  deltaE: number;
  dL: number;
  da: number;
  db: number;
  dC: number;
  dH: number;
  direction: string[];
  tolerance: number | null;
  /** null = no tolerance agreed, so no verdict. */
  pass: boolean | null;
  preview: Swatch;
}

export const ILLUMINANTS: Record<string, string> = { D50: "D50 (graphic arts)", D65: "D65 (daylight)", A: "A (tungsten)", C: "C", F2: "F2 (cool white)", F7: "F7", F11: "F11 (store light)" };
export const OBSERVERS: Record<string, string> = { "2": "2°", "10": "10°" };
export const GEOMETRIES: Record<string, string> = { "45_0": "45°/0°", SPHERE_SPIN: "Sphere d/8, gloss included (SPIN)", SPHERE_SPEX: "Sphere d/8, gloss excluded (SPEX)" };
export const MEASURE_MODES: Record<string, string> = { M0: "M0", M1: "M1 (with UV, D50)", M2: "M2 (UV cut)", M3: "M3 (polarised)" };
export const BACKINGS: Record<string, string> = { WHITE: "White backing", BLACK: "Black backing", SELF: "Self backing" };

export const labText = (r: Pick<ColourRevision, "labL" | "labA" | "labB">) => `${r.labL} / ${r.labA} / ${r.labB}`;
/** "D50 · 2° · M1 · Black backing" */
export const conditionsText = (r: ColourRevision) => [r.illuminant, OBSERVERS[r.observer], r.measureMode, r.geometry && GEOMETRIES[r.geometry], r.backing && BACKINGS[r.backing]].filter(Boolean).join(" · ");

export const useColourStandards = (p: { page: number; q?: string; status?: string }) =>
  useQuery({ queryKey: ["colour-standards", p], queryFn: () => api.list<ColourStandard>(`/colour-standards${qs(p)}`), placeholderData: (prev) => prev });
export const useColourStandard = (id: string) => useQuery({ queryKey: ["colour-standards", "detail", id], queryFn: () => api.get<ColourStandardDetail>(`/colour-standards/${id}`) });
