import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLetterhead } from "@/modules/documents/api";
import { fieldDef, type LabelContent, type LabelSize } from "./config";

/** Text below this is hard to read; bars thinner than this often don't scan (203 dpi printers). */
export const MIN_TEXT_PT = 6;
const MIN_BAR_MM = 0.19;
/** White space a barcode needs on each side, in bars. */
const QUIET = 10;

/** `bars` = modules across: thinnest bars of a Code 128, squares of a QR code. */
type Code = { svg: string; bars: number };

/** Barcode as SVG: stays sharp at any printer resolution. */
function useCode(kind: LabelContent["barcode"], value: string) {
  const [code, setCode] = useState<Code | null>(null);
  useEffect(() => {
    let live = true;
    setCode(null);
    if (kind === "NONE" || !value) return;
    void import("bwip-js/browser").then(({ toSVG }) => {
      try {
        const svg = toSVG(kind === "QR" ? { bcid: "qrcode", text: value, scale: 1 } : { bcid: "code128", text: value, scale: 1, height: 10 });
        // At scale 1 bwip-js draws a Code 128 bar 1 unit wide and a QR square 2.
        const bars = Number(/viewBox="0 0 ([\d.]+)/.exec(svg)?.[1] ?? 0) / (kind === "QR" ? 2 : 1);
        if (live) setCode({ svg: kind === "QR" ? svg : svg.replace("<svg ", '<svg preserveAspectRatio="none" '), bars });
      } catch {
        /* a value the barcode can't hold: nothing is drawn */
      }
    });
    return () => {
      live = false;
    };
  }, [kind, value]);
  return code;
}

const LARGE = new Set<LabelSize>(["halfLarge", "fullLarge"]);
const FULL = new Set<LabelSize>(["full", "fullLarge"]);

/** Lines break between words only: a code such as JO-2026-00045 stays in one piece. */
const words = (text: string) =>
  text.split(" ").map((w, i) => (
    <Fragment key={i}>
      {i > 0 && " "}
      {w.length <= 20 ? <span className="whitespace-nowrap">{w}</span> : w}
    </Fragment>
  ));

/** Rows of two columns: a half-width field with nothing beside it takes the whole row. */
function layout(fields: { key: string; size: LabelSize }[]) {
  const rows: (typeof fields)[] = [];
  for (const f of fields) {
    const row = rows.at(-1);
    if (!FULL.has(f.size) && row?.length === 1 && !FULL.has(row[0]!.size)) row.push(f);
    else rows.push([f]);
  }
  return rows.flatMap((row, i) => row.map((f) => ({ ...f, full: row.length === 1, last: i === rows.length - 1 })));
}

/**
 * One label at its real size, black on white only (thermal printers have no
 * grey). The text is as large as the label allows; `onProblem` tells the
 * template editor when it gets too small or the barcode too dense.
 */
export function LabelPaper({ label, onProblem }: { label: LabelContent; onProblem?: (problems: string[]) => void }) {
  const { widthMm: w, heightMm: h, options: o, barcode, barcodeValue } = label;
  const letterhead = useLetterhead();
  const logo = o.showLogo ? letterhead.data?.logo : null;
  const company = o.showCompany ? (label.companyName ?? letterhead.data?.companyName) : null;
  const code = useCode(barcode, barcodeValue);
  const body = useRef<HTMLDivElement>(null);
  const pad = Math.min(4, Math.max(1.5, Math.min(w, h) * 0.04));
  const qr = Math.min((w - pad * 2) * 0.36, (h - pad * 2) * 0.5);
  const barHeight = Math.min(16, Math.max(6, h * 0.16));
  const fields = label.fields.filter((k) => fieldDef(label.type, k) && (!o.hideEmpty || label.values[k]));

  // Largest text that fits; run after every change.
  const report = useRef(onProblem);
  report.current = onProblem;
  const key = JSON.stringify([label, !!logo, company, code?.bars]);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    let cancelled = false;
    const fit = () => {
      if (cancelled) return;
      let [lo, hi] = [2, Math.max(9, Math.min(18, h * 0.32))];
      const fits = (pt: number) => {
        el.style.fontSize = `${pt}pt`;
        return el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll("dd")].every((d) => d.scrollWidth <= d.clientWidth + 1);
      };
      if (!fits(hi)) {
        for (let i = 0; i < 7; i++) {
          const mid = (lo + hi) / 2;
          if (fits(mid)) lo = mid;
          else hi = mid;
        }
        el.style.fontSize = `${lo}pt`;
        hi = lo;
      }
      const bar = code ? (barcode === "QR" ? qr / code.bars : (w - pad * 2) / (code.bars + QUIET * 2)) : 1;
      report.current?.([
        ...(hi < MIN_TEXT_PT ? ["The text gets too small to read. Print fewer fields or use a larger label."] : []),
        ...(bar < MIN_BAR_MM ? [barcode === "QR" ? "The QR code may be too small to scan. Use a larger label." : "The barcode may be too dense to scan. Use a QR code or a wider label."] : []),
      ]);
    };
    fit();
    void document.fonts?.ready.then(fit);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const head = logo || company || o.title;
  return (
    <div className="label-paper" data-size={`${w}x${h}`} style={{ width: `${w}mm`, height: `${h}mm`, padding: `${pad}mm` }}>
      <div ref={body} className="label-body">
        {head && (
          <div className="label-head">
            {logo && <img src={logo} alt="" />}
            {company && <span className="label-company">{company}</span>}
            {o.title && <span className="label-title">{o.title}</span>}
          </div>
        )}
        <div className="label-main">
          <dl className="label-fields">
            {layout(fields.map((k) => ({ key: k, size: o.fields[k]?.size ?? fieldDef(label.type, k)![3] ?? "half" }))).map((f) => (
              <div key={f.key} className={`${f.full ? "label-full" : ""} ${f.last ? "label-last" : ""} ${LARGE.has(f.size) ? "label-large" : ""}`}>
                <dt>{o.fields[f.key]?.caption || fieldDef(label.type, f.key)![1]}</dt>
                <dd>{words(label.values[f.key] || "—")}</dd>
              </div>
            ))}
          </dl>
          {barcode === "QR" && (
            <div className="label-qr" style={{ width: `${qr}mm` }}>
              <div role="img" aria-label={`QR code ${barcodeValue}`} style={{ width: `${qr}mm`, height: `${qr}mm` }} dangerouslySetInnerHTML={{ __html: code?.svg ?? "" }} />
              {o.barcodeText && <p>{barcodeValue}</p>}
            </div>
          )}
        </div>
        {barcode === "CODE128" && (
          <div className="label-bar">
            {/* Sized so that the quiet zones always stay white. */}
            <div role="img" aria-label={`Barcode ${barcodeValue}`} style={{ height: `${barHeight}mm`, width: code ? `${Math.min(w - pad * 2, (code.bars + QUIET * 2) * 0.5) * (code.bars / (code.bars + QUIET * 2))}mm` : undefined }} dangerouslySetInnerHTML={{ __html: code?.svg ?? "" }} />
            {o.barcodeText && <p>{barcodeValue}</p>}
          </div>
        )}
        {o.footer && <p className="label-foot">{o.footer}</p>}
      </div>
    </div>
  );
}

/** Prints the labels inside `source`, one per page, each page at the size of its label. */
export function printLabels(source: HTMLElement) {
  const papers = [...source.querySelectorAll<HTMLElement>(".label-paper")];
  const box = document.createElement("div");
  box.className = "print-docs";
  for (const p of papers) {
    const copy = p.cloneNode(true) as HTMLElement;
    copy.style.setProperty("page", `label-${p.dataset.size}`);
    box.appendChild(copy);
  }
  const style = document.createElement("style");
  style.textContent = [...new Set(papers.map((p) => p.dataset.size!))].map((s) => `@page label-${s} { size: ${s.replace("x", "mm ")}mm; margin: 0; }`).join("\n");
  document.head.appendChild(style);
  document.body.appendChild(box);
  document.body.classList.add("printing-doc");
  const done = () => {
    document.body.classList.remove("printing-doc");
    box.remove();
    style.remove();
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  void Promise.all([...box.querySelectorAll("img")].map((i) => i.decode().catch(() => undefined))).then(() => window.print());
}
