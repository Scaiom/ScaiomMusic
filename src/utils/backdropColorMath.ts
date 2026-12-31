/**
 * Pure perceptual color-space (OKLab / OKLCh / HSL / sRGB) & monochrome-safe
 * palette harmonization utilities shared by artwork extraction, WebGL backdrop
 * theme-accent transitions, and wallpaper color blending.
 */

export type RGB = [number, number, number];
export type Oklab = [number, number, number];
export type Oklch = [number, number, number];
export type Palette4 = [RGB, RGB, RGB, RGB];

export const DEFAULT_DARK_PALETTE: Palette4 = [
  [34, 28, 52],
  [184, 96, 134],
  [104, 146, 214],
  [234, 186, 206],
];

export function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex([r, g, b]: RGB): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => clampByte(v).toString(16).padStart(2, '0'))
      .join('')
  );
}

const HEX_DARK_BACKING_RGB: RGB = [14, 18, 28];
const ACHROMATIC_SLATE_HUE_DEG = 250;

export function hexToRgb(hex: string): RGB | null {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '');
  if (!clean || !/^[0-9a-fA-F]+$/.test(clean)) return null;

  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }

  if (clean.length === 4) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    const a = parseInt(clean[3] + clean[3], 16) / 255;
    if (a < 0.08) return null;
    if (a >= 0.999) return [r, g, b];
    return [
      clampByte(r * a + HEX_DARK_BACKING_RGB[0] * (1 - a)),
      clampByte(g * a + HEX_DARK_BACKING_RGB[1] * (1 - a)),
      clampByte(b * a + HEX_DARK_BACKING_RGB[2] * (1 - a)),
    ];
  }

  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  if (clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = parseInt(clean.slice(6, 8), 16) / 255;
    if (a < 0.08) return null;
    if (a >= 0.999) return [r, g, b];
    return [
      clampByte(r * a + HEX_DARK_BACKING_RGB[0] * (1 - a)),
      clampByte(g * a + HEX_DARK_BACKING_RGB[1] * (1 - a)),
      clampByte(b * a + HEX_DARK_BACKING_RGB[2] * (1 - a)),
    ];
  }

  return null;
}

export function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb([h, s, l]: [number, number, number]): RGB {
  const hue = ((h % 1) + 1) % 1;
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    clampByte(hue2rgb(hue + 1 / 3) * 255),
    clampByte(hue2rgb(hue) * 255),
    clampByte(hue2rgb(hue - 1 / 3) * 255),
  ];
}

function srgbChannelToLinear(c: number): number {
  const n = Math.max(0, Math.min(1, c / 255));
  return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const v =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return clampByte(v * 255);
}

/**
 * Convert sRGB [0..255] to perceptual OKLab [L, a, b] (Björn Ottosson).
 */
export function rgbToOklab([r, g, b]: RGB): Oklab {
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, s));

  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

function clampRange(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function oklabToLinearRgb(
  L: number,
  a: number,
  b: number
): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function isLinearRgbInSrgbGamut(
  lr: number,
  lg: number,
  lb: number,
  eps = 0
): boolean {
  return (
    lr >= -eps &&
    lr <= 1 + eps &&
    lg >= -eps &&
    lg <= 1 + eps &&
    lb >= -eps &&
    lb <= 1 + eps
  );
}

/**
 * Convert sRGB [0..255] to perceptual OKLCh [L, C, hDeg] where L in [0..1], C >= 0, hDeg in [0..360).
 */
export function rgbToOklch(rgb: RGB): Oklch {
  const [L, a, b] = rgbToOklab(rgb);
  const C = Math.hypot(a, b);
  const hDeg =
    C < 1e-6 ? 0 : (((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360;
  return [L, C, hDeg];
}

/**
 * Convert perceptual OKLCh [L, C, hDeg] to sRGB [0..255] with constant-hue (|Δh| = 0)
 * 12-step binary-search chroma reduction whenever linear RGB exceeds [0, 1].
 */
export function oklchToRgbGamutMapped(
  L: number,
  C: number,
  hDeg: number
): RGB {
  if (!Number.isFinite(L) || L <= 0) return [0, 0, 0];
  if (L >= 1) return [255, 255, 255];

  const safeL = clampRange(L, 0, 1);
  const safeC = Number.isFinite(C) ? Math.max(0, C) : 0;
  const safeHDeg = Number.isFinite(hDeg) ? hDeg : ACHROMATIC_SLATE_HUE_DEG;
  const hRad = ((((safeHDeg % 360) + 360) % 360) * Math.PI) / 180;
  const cosH = Math.cos(hRad);
  const sinH = Math.sin(hRad);

  const [lr, lg, lb] = oklabToLinearRgb(safeL, safeC * cosH, safeC * sinH);
  if (
    Number.isFinite(lr) &&
    Number.isFinite(lg) &&
    Number.isFinite(lb) &&
    isLinearRgbInSrgbGamut(lr, lg, lb)
  ) {
    return [
      linearToSrgbChannel(lr),
      linearToSrgbChannel(lg),
      linearToSrgbChannel(lb),
    ];
  }

  let low = 0;
  let high = safeC;
  let [bestLr, bestLg, bestLb] = oklabToLinearRgb(safeL, 0, 0);

  for (let step = 0; step < 12; step++) {
    const mid = (low + high) * 0.5;
    const [mr, mg, mb] = oklabToLinearRgb(safeL, mid * cosH, mid * sinH);
    if (
      Number.isFinite(mr) &&
      Number.isFinite(mg) &&
      Number.isFinite(mb) &&
      isLinearRgbInSrgbGamut(mr, mg, mb)
    ) {
      low = mid;
      bestLr = mr;
      bestLg = mg;
      bestLb = mb;
    } else {
      high = mid;
    }
  }

  return [
    linearToSrgbChannel(bestLr),
    linearToSrgbChannel(bestLg),
    linearToSrgbChannel(bestLb),
  ];
}

/**
 * Convert perceptual OKLab [L, a, b] back to sRGB [0..255] with constant-hue gamut convergence.
 */
export function oklabToRgb([L, a, b]: Oklab): RGB {
  const [lr, lg, lb] = oklabToLinearRgb(L, a, b);
  if (isLinearRgbInSrgbGamut(lr, lg, lb, 1e-5)) {
    return [
      linearToSrgbChannel(lr),
      linearToSrgbChannel(lg),
      linearToSrgbChannel(lb),
    ];
  }
  const C = Math.hypot(a, b);
  const hDeg =
    C < 1e-6 ? 0 : (((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360;
  return oklchToRgbGamutMapped(L, C, hDeg);
}

/**
 * Perceptual OKLab/OKLCh chroma-preserving RGB mix.
 * Prevents muddy gray/brown midpoints when interpolating complementary warm/cool hues,
 * while staying smoothly Cartesian for near-achromatic grays.
 */
export function mixRgbPerceptual(from: RGB, to: RGB, t: number): RGB {
  const clampedT = Math.max(0, Math.min(1, t));
  if (clampedT <= 0) return [from[0], from[1], from[2]];
  if (clampedT >= 1) return [to[0], to[1], to[2]];

  const [L0, a0, b0] = rgbToOklab(from);
  const [L1, a1, b1] = rgbToOklab(to);

  const L = L0 + (L1 - L0) * clampedT;
  const c0 = Math.hypot(a0, b0);
  const c1 = Math.hypot(a1, b1);
  const aCart = a0 + (a1 - a0) * clampedT;
  const bCart = b0 + (b1 - b0) * clampedT;

  const cMin = Math.min(c0, c1);
  const polarWeight = Math.max(0, Math.min(1, (cMin - 0.02) / 0.07));
  if (polarWeight <= 0.001) {
    return oklabToRgb([L, aCart, bCart]);
  }

  const h0 = Math.atan2(b0, a0);
  const h1 = Math.atan2(b1, a1);
  let dh = h1 - h0;
  if (dh > Math.PI) dh -= Math.PI * 2;
  else if (dh < -Math.PI) dh += Math.PI * 2;
  const h = h0 + dh * clampedT;
  const c = c0 + (c1 - c0) * clampedT;
  const aPolar = Math.cos(h) * c;
  const bPolar = Math.sin(h) * c;

  return oklabToRgb([
    L,
    aCart + (aPolar - aCart) * polarWeight,
    bCart + (bPolar - bCart) * polarWeight,
  ]);
}

/**
 * Perceptually blend two 4-color palettes (used by F10 "专辑色 + 壁纸色融合" mode).
 */
export function blendPalettes(
  primary: Palette4,
  secondary: Palette4,
  secondaryWeight = 0.5
): Palette4 {
  const w = Math.max(0, Math.min(1, secondaryWeight));
  return [
    mixRgbPerceptual(primary[0], secondary[0], w),
    mixRgbPerceptual(primary[1], secondary[1], w),
    mixRgbPerceptual(primary[2], secondary[2], w),
    mixRgbPerceptual(primary[3], secondary[3], w),
  ];
}

export function colorDistSq(a: RGB, b: RGB): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

function capNeutralChromaForL(targetL: number, desiredC: number): number {
  const poleRoom = Math.sin(Math.PI * clampRange(targetL, 0.05, 0.95));
  const maxSafeC = clampRange(0.03 * poleRoom * poleRoom, 0.004, 0.028);
  return Math.min(desiredC, maxSafeC);
}

function mapNeutralOklchWithMaxHslSat(
  L: number,
  C: number,
  hDeg: number,
  maxHslSat = 0.17
): RGB {
  const rgb = oklchToRgbGamutMapped(L, capNeutralChromaForL(L, C), hDeg);
  const [h, s, l] = rgbToHsl(rgb);
  if (s <= maxHslSat) return rgb;
  return hslToRgb([h, maxHslSat, l]);
}

export function buildPaletteFromAccent(accentHex?: string): Palette4 {
  const baseRgb = (accentHex && hexToRgb(accentHex)) || DEFAULT_DARK_PALETTE[1];
  const [rawL, rawC, rawH] = rgbToOklch(baseRgb);
  const safeL = Number.isFinite(rawL) ? rawL : 0.62;
  const safeC = Number.isFinite(rawC) ? rawC : 0;
  const safeH = Number.isFinite(rawH) ? rawH : ACHROMATIC_SLATE_HUE_DEG;

  const isAchromatic = safeC < 0.004;
  const isNearNeutral = safeC < 0.028;
  const safeHue = isAchromatic
    ? ACHROMATIC_SLATE_HUE_DEG
    : isNearNeutral && safeH >= 75 && safeH <= 155
      ? 252
      : safeH;

  const baseC = isNearNeutral
    ? clampRange(safeC * 1.05 + 0.012, 0.014, 0.028)
    : clampRange(safeC > 0 ? safeC : 0.135, 0.085, 0.215);

  const deepL = clampRange(
    safeL * 0.52,
    isNearNeutral ? 0.18 : 0.24,
    0.36
  );
  const primaryL = clampRange(
    safeL,
    isNearNeutral ? 0.3 : 0.52,
    0.68
  );
  const analogL = clampRange(
    safeL + (isNearNeutral ? 0.08 : 0.04),
    isNearNeutral ? 0.38 : 0.54,
    0.7
  );
  const highlightL = isNearNeutral
    ? clampRange(Math.max(0.58, safeL + 0.28), 0.58, 0.8)
    : 0.78;

  const deepHue = (safeHue - 14 + 360) % 360;
  const analogHue = (safeHue + (isNearNeutral ? 14 : 32)) % 360;
  const highlightHue = (safeHue - 10 + 360) % 360;

  const deep = isNearNeutral
    ? mapNeutralOklchWithMaxHslSat(deepL, Math.min(0.016, baseC * 0.82), deepHue)
    : oklchToRgbGamutMapped(deepL, baseC * 0.78, deepHue);
  const primary = isNearNeutral
    ? mapNeutralOklchWithMaxHslSat(primaryL, baseC, safeHue)
    : oklchToRgbGamutMapped(primaryL, Math.min(0.225, baseC * 1.05), safeHue);
  const analog = isNearNeutral
    ? mapNeutralOklchWithMaxHslSat(analogL, baseC * 0.94, analogHue)
    : oklchToRgbGamutMapped(analogL, Math.min(0.205, baseC * 0.94), analogHue);
  const highlight = isNearNeutral
    ? mapNeutralOklchWithMaxHslSat(
        highlightL,
        Math.min(0.018, baseC * 0.86),
        highlightHue
      )
    : oklchToRgbGamutMapped(
        highlightL,
        Math.min(0.165, baseC * 0.82),
        highlightHue
      );
  return [deep, primary, analog, highlight];
}

export function buildMonochromePalette(
  avgLuma: number,
  warmBias: number
): Palette4 {
  // Keep B&W / silver / charcoal covers refined neutral slate-silver (or subtle warm-graphite if truly sepia),
  // strictly preventing yellow/green noise tint amplification while preserving deep obsidian hierarchy.
  const safeLuma = Number.isFinite(avgLuma) ? clampRange(avgLuma, 0, 1) : 0.45;
  const safeWarm = Number.isFinite(warmBias) ? warmBias : 0;
  const isTrueSepia = safeWarm > 12;
  const hue = isTrueSepia ? 0.075 : 0.615;
  const sat = isTrueSepia ? 0.14 : 0.11;
  const midL = clampRange(safeLuma * 0.85 + 0.12, 0.3, 0.64);
  return [
    hslToRgb([hue, sat * 0.85, Math.max(0.14, midL * 0.36)]),
    hslToRgb([hue, sat * 1.15, midL]),
    hslToRgb([(hue + 0.035) % 1, sat, Math.min(0.7, midL + 0.08)]),
    hslToRgb([(hue - 0.02 + 1) % 1, sat * 0.9, Math.min(0.8, midL + 0.2)]),
  ];
}

export function harmonizePalette(
  raw: Palette4,
  isLowChromaImage = false
): Palette4 {
  const adjusted = raw.map((rgb, idx) => {
    const [rawL, rawC, rawH] = rgbToOklch(rgb);
    const L = Number.isFinite(rawL) ? rawL : 0.5;
    const C = Number.isFinite(rawC) ? rawC : 0;
    const h = Number.isFinite(rawH) ? rawH : ACHROMATIC_SLATE_HUE_DEG;
    const isAchromatic = C < 0.004;
    const inYellowGreenBand = h >= 75 && h <= 155;

    let targetL: number;
    if (idx === 0) targetL = clampRange(L, 0.24, 0.38);
    else if (idx === 3) targetL = clampRange(L, 0.7, 0.84);
    else targetL = clampRange(L, 0.48, 0.7);

    let targetH = isAchromatic ? ACHROMATIC_SLATE_HUE_DEG : h;
    let targetC: number;

    if (isLowChromaImage || C < 0.028) {
      // Protect near-monochrome / low-chroma swatches from noisy yellow-green or 0° magenta drift
      if (!isAchromatic && inYellowGreenBand && C < 0.045) {
        targetH = 252;
      }
      const poleRoom = Math.sin(Math.PI * targetL);
      const maxNeutralC = clampRange(
        0.034 * poleRoom * (isLowChromaImage ? 0.82 : 0.96),
        0.011,
        isLowChromaImage ? 0.028 : 0.034
      );
      targetC = clampRange(C * 1.04 + 0.01, 0.011, maxNeutralC);
      return mapNeutralOklchWithMaxHslSat(targetL, targetC, targetH);
    }

    const minChroma = idx === 0 ? 0.05 : 0.075;
    targetC = clampRange(C * 1.05, minChroma, 0.23);
    return oklchToRgbGamutMapped(targetL, targetC, targetH);
  }) as Palette4;

  // Ensure primary (palette[1]) & secondary (palette[2]) accents maintain distinct perceptual layering
  const lab1 = rgbToOklab(adjusted[1]);
  const lab2 = rgbToOklab(adjusted[2]);
  const dist12 = Math.hypot(
    lab1[0] - lab2[0],
    lab1[1] - lab2[1],
    lab1[2] - lab2[2]
  );

  if (dist12 < 0.035) {
    const [l1, c1, h1] = rgbToOklch(adjusted[1]);
    const [l2, c2, h2] = rgbToOklch(adjusted[2]);
    const midL = (l1 + l2) * 0.5;
    const lowChromaPair = isLowChromaImage || Math.max(c1, c2) < 0.04;

    const nextL1 =
      l1 <= l2
        ? clampRange(midL - 0.032, 0.46, 0.65)
        : clampRange(Math.max(midL + 0.032, 0.52), 0.52, 0.71);
    const nextL2 =
      l1 <= l2
        ? clampRange(Math.max(nextL1 + 0.062, midL + 0.032), 0.52, 0.71)
        : clampRange(Math.min(nextL1 - 0.062, midL - 0.032), 0.46, 0.65);

    const safeBaseH1 = c1 < 0.004 ? ACHROMATIC_SLATE_HUE_DEG : h1;
    const safeBaseH2 = c2 < 0.004 ? ACHROMATIC_SLATE_HUE_DEG : h2;
    let nextH2 = (lowChromaPair ? safeBaseH2 + 14 : safeBaseH1 + 22) % 360;
    if (lowChromaPair && nextH2 >= 75 && nextH2 <= 155) {
      nextH2 = 256;
    }

    if (lowChromaPair) {
      adjusted[1] = mapNeutralOklchWithMaxHslSat(nextL1, c1, safeBaseH1);
      adjusted[2] = mapNeutralOklchWithMaxHslSat(
        nextL2,
        Math.max(0.012, c2 * 0.96),
        nextH2
      );
    } else {
      const nextC2 = clampRange(c2 * 0.96, 0.075, 0.22);
      adjusted[1] = oklchToRgbGamutMapped(nextL1, c1, safeBaseH1);
      adjusted[2] = oklchToRgbGamutMapped(nextL2, nextC2, nextH2);
    }
  }

  return adjusted;
}
