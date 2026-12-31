import type { LyricStyle } from '../types/music';

/** Default far-field lyric depth-of-field blur scale (1.0 = 100%, identical to historical baseline) */
export const DEFAULT_DEPTH_BLUR_AMOUNT = 1;
export const MIN_DEPTH_BLUR_AMOUNT = 0;
export const MAX_DEPTH_BLUR_AMOUNT = 2;
export const DEPTH_BLUR_STEP = 0.05;

/** Default WebGL stage ambient background blur radius (px) */
export const DEFAULT_BG_BLUR = 68;
export const MIN_BG_BLUR = 16;
export const MAX_BG_BLUR = 120;
export const BG_BLUR_STEP = 2;

/** Maximum Gaussian blur radius (px) applied to far inactive lyric lines (safely inside 44px optical bleed) */
export const MAX_LYRIC_DEPTH_BLUR_PX = 10.4;

export function clampDepthBlurAmount(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_DEPTH_BLUR_AMOUNT;
  return (
    Math.round(
      Math.max(MIN_DEPTH_BLUR_AMOUNT, Math.min(MAX_DEPTH_BLUR_AMOUNT, value)) *
        100
    ) / 100
  );
}

export function clampBgBlur(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BG_BLUR;
  return Math.round(Math.max(MIN_BG_BLUR, Math.min(MAX_BG_BLUR, value)));
}

export function resolveEffectiveDepthBlurAmount(
  enabled: boolean,
  amount: number
): number {
  if (!enabled) return 0;
  return clampDepthBlurAmount(amount);
}

export interface LyricDepthBlurInput {
  distance: number;
  isActive: boolean;
  isHoveredOrBrowsing: boolean;
  lyricStyle: LyricStyle;
  motionBlurMultiplier: number;
  /** Effective blur multiplier: 0 = crisp/off, 1 = default baseline, 2 = 200% strong bokeh */
  depthBlurStrength: number;
  /** Optional current row index for multi-line concurrent active checks */
  lineIndex?: number;
  /** Optional concurrently active line indices (every line inside forces 0px blur) */
  activeIndices?: readonly number[];
  /**
   * Optional directional depth-corridor hint:
   * - `false` (upcoming lines): crisper lookahead curve (`distance=1`: `0.66 / 0.80 / 0.52`, `distance=2`: `1.55 / 1.85 / 1.15`)
   * - `true` (already sung lines): soft `1.08×` recession multiplier over the directional curve
   * - `undefined`: preserves historical symmetric baseline curve for backward compatibility
   */
  isPast?: boolean;
  /**
   * Optional user lyric font scale (e.g. 0.75..1.60); values > 1.15 smoothly damp max blur cap
   * so 3σ Gaussian halo stays strictly within the 44px horizontal optical bleed gutter.
   */
  lyricFontScale?: number;
}

/**
 * Minimum optical row distance from `lineIndex` to the nearest concurrently active lyric line.
 * Returns `0` for every index in `activeIndices`.
 */
export function computeMinDistanceToActiveLines(
  lineIndex: number,
  activeIndices: readonly number[],
  fallbackPrimaryIndex: number
): number {
  if (activeIndices.length === 0) {
    return Math.abs(lineIndex - fallbackPrimaryIndex);
  }
  let minDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < activeIndices.length; i++) {
    const d = Math.abs(lineIndex - activeIndices[i]);
    if (d === 0) return 0;
    if (d < minDist) minDist = d;
  }
  return Number.isFinite(minDist)
    ? minDist
    : Math.abs(lineIndex - fallbackPrimaryIndex);
}

/**
 * Calibrated optical depth-of-field blur radius (px) for inactive lyric rows.
 * Preserves per-style distance curves (editorial-bold / amll-duet / apple-glow) and
 * per-motion multipliers while scaling cleanly with the user's `depthBlurStrength` (0..2).
 * Forces 0px for every concurrently active line (`isActive` or member of `activeIndices`).
 */
export function computeLyricLineDepthBlurPx({
  distance,
  isActive,
  isHoveredOrBrowsing,
  lyricStyle,
  motionBlurMultiplier,
  depthBlurStrength,
  lineIndex,
  activeIndices,
  isPast,
  lyricFontScale,
}: LyricDepthBlurInput): number {
  if (
    depthBlurStrength <= 0 ||
    isHoveredOrBrowsing ||
    isActive ||
    distance <= 0 ||
    (lineIndex !== undefined &&
      activeIndices !== undefined &&
      activeIndices.includes(lineIndex))
  ) {
    return 0;
  }

  let base: number;
  if (isPast !== undefined) {
    // Asymmetric "crisp upcoming lookahead / soft sung recession" depth corridor
    if (lyricStyle === 'editorial-bold') {
      if (distance === 1) base = 0.52;
      else if (distance === 2) base = 1.15;
      else if (distance === 3) base = 1.95;
      else base = Math.min(2.6, 1.95 + (distance - 3) * 0.3);
    } else if (lyricStyle === 'amll-duet') {
      if (distance === 1) base = 0.8;
      else if (distance === 2) base = 1.85;
      else if (distance === 3) base = 3.0;
      else base = Math.min(3.85, 3.0 + (distance - 3) * 0.4);
    } else {
      if (distance === 1) base = 0.66;
      else if (distance === 2) base = 1.55;
      else if (distance === 3) base = 2.6;
      else base = Math.min(3.35, 2.6 + (distance - 3) * 0.35);
    }
    if (isPast) {
      base *= 1.08;
    }
    // Softly attenuate inactive rows sandwiched strictly between concurrently active duet/BG lines
    // so compact multi-voice conversation clusters never develop a jarring mid-cluster fog blotch.
    if (
      lineIndex !== undefined &&
      activeIndices !== undefined &&
      activeIndices.length >= 2
    ) {
      let minActive = activeIndices[0];
      let maxActive = activeIndices[0];
      for (let i = 1; i < activeIndices.length; i++) {
        const idx = activeIndices[i];
        if (idx < minActive) minActive = idx;
        if (idx > maxActive) maxActive = idx;
      }
      if (lineIndex > minActive && lineIndex < maxActive) {
        base *= 0.55;
      }
    }
  } else if (lyricStyle === 'editorial-bold') {
    if (distance === 1) base = 0.65;
    else if (distance === 2) base = 1.3;
    else if (distance === 3) base = 1.95;
    else base = Math.min(2.6, 1.95 + (distance - 3) * 0.3);
  } else if (lyricStyle === 'amll-duet') {
    if (distance === 1) base = 1.15;
    else if (distance === 2) base = 2.15;
    else if (distance === 3) base = 3.0;
    else base = Math.min(3.85, 3.0 + (distance - 3) * 0.4);
  } else {
    if (distance === 1) base = 1.0;
    else if (distance === 2) base = 1.85;
    else if (distance === 3) base = 2.6;
    else base = Math.min(3.35, 2.6 + (distance - 3) * 0.35);
  }

  const effectiveMaxBlurPx =
    lyricFontScale !== undefined &&
    Number.isFinite(lyricFontScale) &&
    lyricFontScale > 1.15
      ? MAX_LYRIC_DEPTH_BLUR_PX / Math.sqrt(lyricFontScale / 1.15)
      : MAX_LYRIC_DEPTH_BLUR_PX;

  const baseline = Math.min(5.2, base * motionBlurMultiplier);
  return Math.min(effectiveMaxBlurPx, baseline * depthBlurStrength);
}
