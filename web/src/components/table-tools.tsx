import { Children, Fragment, isValidElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Checkbox, Input, Select } from "./ui";

/* Helpers of DataTable (common.tsx): what its toolbar holds, the text of a cell, the download. */

type El = ReactElement<Record<string, unknown>>;
const isEl = (n: unknown): n is El => isValidElement(n);
const kids = (n: ReactNode): ReactNode[] => Children.toArray(n).flatMap((c) => (isEl(c) && c.type === Fragment ? kids(c.props.children as ReactNode) : [c]));

/** One labelled filter of a list, always behind the Filter button. `active`: it narrows the list now. */
export function Filter({ label, children }: { label: string; active: boolean; children: ReactNode }) {
  return (
    <div className="w-full min-w-0 space-y-1 sm:w-44">
      <span className="block text-xs font-medium text-muted">{label}</span>
      {children}
    </div>
  );
}

/** Text of a filter, sent when typing pauses. `whole`: digits only. */
export function FilterText({ label, value, onChange, whole }: { label: string; value: string; onChange: (v: string) => void; whole?: boolean }) {
  const [text, setText] = useState(value);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    const t = setTimeout(() => text.trim() !== value && change.current(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text, value]);
  // Only digits for a number: the server refuses anything else.
  return <Input value={text} inputMode={whole ? "numeric" : undefined} onChange={(e) => setText(whole ? e.target.value.replace(/\D|^0+/g, "") : e.target.value)} aria-label={label} />;
}

/** A choice with an "All …" first option is a filter; one that always has a value stays in sight. */
const isOptional = (el: El) => {
  const first = kids(el.props.children as ReactNode)[0];
  return isEl(first) && first.props.value === "";
};
const fieldsOf = (n: ReactNode): El[] =>
  kids(n).flatMap((c) => (!isEl(c) ? [] : c.type === Input || c.type === Checkbox || (c.type === Select && isOptional(c)) ? [c] : c.type === "div" ? fieldsOf(c.props.children as ReactNode) : []));
const isSet = (el: El) => (el.type === Checkbox ? !!el.props.checked : !!el.props.value);

/** Splits a list's toolbar: search and choices stay, filters go behind the Filter button, buttons to the right. */
export function splitToolbar(toolbar: ReactNode) {
  const main: ReactNode[] = [];
  const filters: ReactNode[] = [];
  const actions: ReactNode[] = [];
  let right = false;
  let active = 0;
  for (const c of kids(toolbar)) {
    if (isEl(c) && c.type === "div" && c.props.children === undefined) {
      right = true; // the spacer: what follows is an action
      continue;
    }
    if (isEl(c) && c.type === Filter) {
      filters.push(c);
      active += Number(!!c.props.active);
      continue;
    }
    const fields = right ? [] : fieldsOf(c);
    if (fields.length) {
      filters.push(c);
      active += fields.filter(isSet).length;
    } else (right ? actions : main).push(c);
  }
  return { main, filters, actions, active };
}

/** The words of a cell without drawing it, to sort and group the rows by. */
export function nodeText(n: ReactNode): string {
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join("");
  if (!isEl(n)) return "";
  const inner = nodeText(n.props.children as ReactNode);
  if (inner) return inner + (typeof n.type === "string" && n.type !== "span" ? " " : "");
  const v = n.props.value ?? n.props.label ?? n.props.name;
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

const NUMBER = /^-?\d+(\.\d+)?(?=$|\s|%)/;
const DATE = /^\d{1,2} [A-Za-z]{3} \d{4}/;
/** Numbers and dates by value, words by letter; blanks last. */
export function compareText(a: string, b: string, dir: 1 | -1): number {
  const [x, y] = [a.trim(), b.trim()];
  const blank = (t: string) => !t || t === "—" || t === "-";
  if (blank(x) || blank(y)) return Number(blank(x)) - Number(blank(y));
  if (DATE.test(x) && DATE.test(y)) {
    const d = Date.parse(x) - Date.parse(y);
    if (!Number.isNaN(d)) return d * dir;
  }
  const [p, q] = [x.replace(/,(?=\d{3})/g, ""), y.replace(/,(?=\d{3})/g, "")];
  const [m, n] = [NUMBER.exec(p), NUMBER.exec(q)];
  if (m && n && Number(m[0]) !== Number(n[0])) return (Number(m[0]) - Number(n[0])) * dir;
  return p.localeCompare(q, undefined, { numeric: true, sensitivity: "base" }) * dir;
}

/** The words of a drawn cell, as they read on screen. */
export function domText(el: Element): string {
  let out = "";
  el.childNodes.forEach((c) => {
    if (c.nodeType === Node.TEXT_NODE) out += c.textContent;
    else if (c instanceof HTMLElement) out += /^(P|DIV|LI|UL|DD|DT|DL|BR)$/.test(c.tagName) || c.classList.contains("block") ? ` ${domText(c)} ` : domText(c);
  });
  return out.replace(/\s+/g, " ").trim();
}

/** CSV that opens in Excel; a text that looks like a formula is kept as text. */
export function downloadCsv(name: string, rows: string[][]) {
  const cell = (t: string) => `"${(/^[=+@\t]|^-(?!\d)/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
  const url = URL.createObjectURL(new Blob(["\ufeff", rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface GridPrefs {
  hidden: string[];
  pinned: string | null;
}
const prefsKey = (id: string) => `mes.table.${id}`;
export function readPrefs(id: string): GridPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(prefsKey(id)) ?? "null") as Partial<GridPrefs> | null;
    return { hidden: Array.isArray(v?.hidden) ? v.hidden : [], pinned: typeof v?.pinned === "string" ? v.pinned : null };
  } catch {
    return { hidden: [], pinned: null };
  }
}
export function savePrefs(id: string, p: GridPrefs) {
  try {
    localStorage.setItem(prefsKey(id), JSON.stringify(p));
  } catch {
    /* storage unavailable: kept until the page is left */
  }
}
