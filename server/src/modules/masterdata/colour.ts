/**
 * Colour difference (CIEDE2000) and the words that go with it. The only place
 * a ΔE is calculated; the web and later the colour approvals show the result.
 *
 * ΔE00 follows ISO/CIE 11664-6 with kL = kC = kH = 1 (graphic arts), checked
 * against the 34 published pairs of Sharma, Wu and Dalal in the tests. Two
 * readings can only be compared when both were taken under the same conditions
 * (illuminant, observer, mode, backing): the maths can't see a difference in them.
 */
export interface Lab {
  l: number;
  a: number;
  b: number;
}

const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const POW25_7 = 25 ** 7;

/** Standard = the target, sample = the reading. */
export function deltaE2000(standard: Lab, sample: Lab) {
  const c1 = Math.hypot(standard.a, standard.b);
  const c2 = Math.hypot(sample.a, sample.b);
  const cMean7 = ((c1 + c2) / 2) ** 7;
  const g = 0.5 * (1 - Math.sqrt(cMean7 / (cMean7 + POW25_7)));
  const a1 = (1 + g) * standard.a;
  const a2 = (1 + g) * sample.a;
  const cp1 = Math.hypot(a1, standard.b);
  const cp2 = Math.hypot(a2, sample.b);
  const hue = (a: number, b: number) => (a === 0 && b === 0 ? 0 : (deg(Math.atan2(b, a)) + 360) % 360);
  const h1 = hue(a1, standard.b);
  const h2 = hue(a2, sample.b);

  const dL = sample.l - standard.l;
  const dC = cp2 - cp1;
  const grey = cp1 * cp2 === 0;
  let dh = grey ? 0 : h2 - h1;
  if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dH = 2 * Math.sqrt(cp1 * cp2) * Math.sin(rad(dh / 2));

  const lMean = (standard.l + sample.l) / 2;
  const cMean = (cp1 + cp2) / 2;
  const hMean = grey ? h1 + h2 : Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;

  const t = 1 - 0.17 * Math.cos(rad(hMean - 30)) + 0.24 * Math.cos(rad(2 * hMean)) + 0.32 * Math.cos(rad(3 * hMean + 6)) - 0.2 * Math.cos(rad(4 * hMean - 63));
  const rotation = 30 * Math.exp(-(((hMean - 275) / 25) ** 2));
  const cMeanP7 = cMean ** 7;
  const rc = 2 * Math.sqrt(cMeanP7 / (cMeanP7 + POW25_7));
  const sl = 1 + (0.015 * (lMean - 50) ** 2) / Math.sqrt(20 + (lMean - 50) ** 2);
  const sc = 1 + 0.045 * cMean;
  const sh = 1 + 0.015 * cMean * t;
  const rt = -Math.sin(rad(2 * rotation)) * rc;

  const dE = Math.sqrt((dL / sl) ** 2 + (dC / sc) ** 2 + (dH / sh) ** 2 + rt * (dC / sc) * (dH / sh));
  return { dE, dL, dC, dH };
}

const round2 = (n: number) => {
  const r = Math.round((n + Number.EPSILON) * 100) / 100;
  return r === 0 ? 0 : r; // no "-0"
};

/**
 * A reading against a target: ΔE00 to 2 decimals, the plain differences and
 * what they mean. The tolerance is compared with the rounded figure, so the
 * verdict always matches what is on the screen. No tolerance = no verdict.
 */
export function compareColour(standard: Lab, sample: Lab, tolerance: number | null) {
  const raw = deltaE2000(standard, sample);
  const dE = round2(raw.dE);
  const dL = round2(sample.l - standard.l);
  const da = round2(sample.a - standard.a);
  const db = round2(sample.b - standard.b);
  const direction = [
    dL && (dL > 0 ? "lighter" : "darker"),
    da && (da > 0 ? "redder" : "greener"),
    db && (db > 0 ? "yellower" : "bluer"),
  ].filter((x): x is string => !!x);
  return { deltaE: dE, dL, da, db, dC: round2(raw.dC), dH: round2(raw.dH), direction, tolerance, pass: tolerance === null ? null : dE <= tolerance };
}

/**
 * Approximate screen colour for a swatch (L*a*b* taken relative to its own
 * white, shown as sRGB). For recognising a row only, never for judging colour.
 */
export function screenPreview({ l, a, b }: Lab) {
  const fy = (l + 16) / 116;
  const inv = (f: number) => (f ** 3 > 0.008856 ? f ** 3 : (f - 16 / 116) / 7.787);
  const x = 0.95047 * inv(fy + a / 500);
  const y = inv(fy);
  const z = 1.08883 * inv(fy - b / 200);
  const linear = [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
  const channel = (v: number) => {
    const c = Math.min(1, Math.max(0, v));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  return { rgb: `rgb(${linear.map(channel).join(", ")})`, inGamut: linear.every((v) => v >= -0.001 && v <= 1.001) };
}
