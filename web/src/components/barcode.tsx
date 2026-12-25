import { useEffect, useRef } from "react";

/**
 * Code 128 (default) or QR barcode drawn on a canvas. The value is only the
 * identifier (machine code / Work Order number): never editable production data.
 */
export function Barcode({ value, kind = "code128", scale = 3, height = 14, text = true }: { value: string; kind?: "code128" | "qrcode"; scale?: number; height?: number; text?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    // The barcode library is large: load it only when a barcode is shown.
    void import("bwip-js/browser").then(({ toCanvas }) => {
      if (cancelled || !ref.current) return;
      try {
        toCanvas(ref.current, { bcid: kind, text: value, scale, height: kind === "qrcode" ? undefined : height, includetext: text && kind !== "qrcode", textxalign: "center", backgroundcolor: "FFFFFF" });
      } catch {
        /* invalid value: leave blank */
      }
    });
    return () => {
      cancelled = true;
    };
  }, [value, kind, scale, height, text]);
  return <canvas ref={ref} className="max-w-full" aria-label={`Barcode ${value}`} />;
}
