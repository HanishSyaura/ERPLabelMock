import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

const dateTime = new Intl.DateTimeFormat("en-MY", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const dateOnly = new Intl.DateTimeFormat("en-MY", { day: "2-digit", month: "short", year: "numeric" });

export const formatDateTime = (v: string | Date | null | undefined) => (v ? dateTime.format(new Date(v)) : "—");
export const formatDate = (v: string | Date | null | undefined) => (v ? dateOnly.format(new Date(v)) : "—");

/** "USER_CREATED" -> "User created". Stored codes keep FATHER / SON; screens say Parent Code / Component Code. */
export const humanize = (code: string) => {
  const c = code.replace(/FATHER_CODE/g, "PARENT_CODE").replace(/SON_CODE/g, "COMPONENT_CODE");
  return c.charAt(0) + c.slice(1).toLowerCase().replace(/_/g, " ");
};

/** Quantity for reading: thousands separated, recorded decimals kept ("150000" -> "150,000"). Not for inputs or printed labels. */
export const formatQty = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString("en-MY", { maximumFractionDigits: 6 }) : String(v);
};
