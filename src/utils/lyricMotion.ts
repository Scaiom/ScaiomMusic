import type {
  LyricLine,
  LyricMotionStyle,
  LyricStyle,
  ParsedLyrics,
} from '../types/music';

/**
 * Shared 6-preset GPU-composited lyric motion physics & timing engine.
 *
 * Orthogonal to both `playerStyle` (layout) and `lyricStyle` (visual typography/color),
 * every motion style defines its own distinct physical parameters:
 * 1. `amll-spring`: Velvet Apple-grade underdamped accordion stagger (slow ζ ≈ 0.72,
 *    fast ζ ≈ 0.76, ~2.5–3.8% poised velvet settle; stagger 62–48ms), buoyant ζ ≈ 0.68
 *    focus scale spring, and 1:1 official AMLL (`Steve-xmh/applemusic-like-lyrics`)
 *    word float (`0 -> -0.05em`, bg `-0.10em`, `ease-out`) + long-note emphasize engine
 *    (`>= 1000ms` raw sung duration, dual-bezier easing, center-outward push `offsetX`,
 *    `-400ms` anticipatory sine float, whole-word continuous mask).
 * 2. `silky-fluid`: Near-critical damping (ζ ≈ 0.96, zero overshoot, 24–18ms cohesive stagger)
 *    with softened AMLL long-note amplitudes (`0.72×` scale / `0.78×` float / `0.85×` glow).
 * 3. `jelly-bounce`: Lively yet collision-free elastic bounce (ζ ≈ 0.56–0.58, ~10–12% bounce)
 *    + controlled focal scale pulse + lively AMLL long-note amplitudes (`1.18×` / `1.25×` / `1.08×`).
 * 4. `cinema-focus`: Overdamped unhurried dolly push (ζ ≈ 1.02, zero jitter), refined
 *    far-field optical bokeh (1.18×, 520ms), true short-distance rack-focus pull
 *    (`blur(2.2px) -> 0` over 420ms) + slow dolly micro-zoom (`0.98 -> 1.015`), while
 *    sharing `amll-spring`'s exact lyric sweep mask, subtle word float (`0 -> -0.05em`,
 *    bg `-0.10em`, `ease-out`) and 1.0× AMLL long-note emphasize dynamics.
 * 5. `kinetic-slide`: Crisp editorial snap + safe inward horizontal wind glide (14px -> 0px,
 *    zero skewX distortion, zero left-edge clipping) + taut AMLL long-note amplitudes (`0.92×` / `0.90×` / `0.95×`).
 * 6. `ink-handwrite`: Calm rice-paper scroll (ζ ≈ 0.92), clear balanced draft (unsungAlpha = 0.19),
 *    unbroken whole-word 108° slanted soft-nib calligraphic mask, subtle -0.85° -> 0° pen-touch
 *    tilt, gentle nib press & soft ink emphasize radiance — without ever overriding user fonts.
 */

export const LYRIC_MOTION = {
  /** Minimum intro gap (ms) before line 0 to display breathing interlude dots from 0ms */
  introInterludeMinMs: 5000,
  /** Minimum mid-song instrumental gap (ms) to display breathing interlude dots */
  interludeMinMs: 5000,
  /** Post-vocal settle grace (ms) before mid-song interlude dots enter so outgoing tail glow finishes */
  interludeEntryGraceMs: 420,
  /** Minimum net visible display window (ms) required for mid-song interlude dots */
  interludeMinNetDisplayMs: 3800,
  /** Manual scroll browse timeout before smoothly refocusing */
  manualBrowseResetMs: 3000,
  /** Official AMLL long-note raw sung duration threshold (ms, no silence padding, no 800ms exception) */
  emphasizeMinMs: 1000,
  /** Max trimmed CJK grapheme length eligible for split-char emphasize (prevents long-phrase wrap overflow) */
  emphasizeMaxCjkLen: 4,
  /** Official AMLL max trimmed grapheme length for non-CJK emphasized words (`1 < len <= 7`) */
  emphasizeMaxNonCjkLen: 7,
  /** Official AMLL Layer-B sine float lead time (ms) ahead of Layer-A glow/scale */
  emphasizeFloatLeadMs: 400,
  /** Sustained word float duration floor (ms, official AMLL `dom/animation/float/index.ts`) */
  wordFloatMinMs: 1000,
  /** Sustained word vertical lift (em) for default `amll-spring` (official AMLL `-0.05em`) */
  wordFloatLiftEm: 0.05,
  /** Background vocal word vertical lift (em) for default `amll-spring` (official AMLL `-0.10em`) */
  bgWordFloatLiftEm: 0.1,
  /** Smooth settle duration (ms) when a line exits focus */
  wordExitSettleMs: 480,
  /** Extra overlap window (ms) to let an outgoing line's final syllable finish sweeping */
  outgoingFinishGraceMs: 240,
  /** Pre-advance lead window (ms) after current line truly ends (avoids long gray gap) */
  preAdvanceWindowMs: 720,
  /** Breath buffer (ms) after previous line's last effective word finishes before pre-advancing */
  postLineBreathMs: 80,
  /** Conservative post-end lead (ms) for tight back-to-back lines (strictly after curEnd) */
  tightLineLeadMs: 36,
  /** Default `amll-spring` slow/ballad spring (mass = 0.9, k = 150, c = 16.75 -> ζ ≈ 0.721) */
  slowSpringMass: 0.9,
  slowSpringStiffness: 150,
  slowSpringDamping: 16.75,
  /** Adaptive tempo interpolation bounds (ms between adjacent line starts) */
  minIntervalMs: 1100,
  maxIntervalMs: 3400,
  /** Default `amll-spring` fast spring (mass = 0.9, k = 225, c = 21.65 -> ζ ≈ 0.761) */
  fastSpringStiffness: 225,
  fastSpringDamping: 21.65,
  /** Default `amll-spring` focus scale spring (mass = 1.15, k = 155, c = 18.2 -> ζ ≈ 0.682) */
  scaleSpringMass: 1.15,
  scaleSpringStiffness: 155,
  scaleSpringDamping: 18.2,
  /** Default `amll-spring` cascade stagger bounds (ms) */
  staggerSlowBaseMs: 62,
  staggerFastBaseMs: 48,
  staggerDecay: 1.05,
  /** Max pixel jump animated with per-line cascade during playback */
  maxCascadeJumpRatio: 2.6,
  /** Extended jump ratio allowed on explicit lyric-line click seeks (smoothly covers 3–10 lines) */
  clickSeekCascadeJumpRatio: 4.4,
  /** Safe horizontal optical bleed gutter (px) inside LyricStreamViewport */
  opticalBleedPx: 44,
} as const;

export interface LyricMotionProfile {
  id: LyricMotionStyle;
  /** Vertical spring (ballad / slow) */
  slowMass: number;
  slowStiffness: number;
  slowDamping: number;
  /** Vertical spring (rapid / fast) */
  fastMass: number;
  fastStiffness: number;
  fastDamping: number;
  /** Accordion cascade stagger (ms) */
  staggerSlowBaseMs: number;
  staggerFastBaseMs: number;
  staggerDecay: number;
  /** Focus scale spring */
  scaleMass: number;
  scaleStiffness: number;
  scaleDamping: number;
  /** Optional positive initial velocity kick when a line becomes focal */
  scaleEntryVelocityKick: number;
  /** Cascade delay ratio applied to scale spring */
  scaleDelayFactor: number;
  /** Far-field depth-of-field blur multiplier */
  blurMultiplier: number;
  /** Row CSS transition duration for filter (ms) */
  filterTransitionMs: number;
  /** Row CSS transition duration for opacity (ms) */
  opacityTransitionMs: number;
  /** Optional transient cinema rack-focus blur (px) on focal entry */
  focusRackBlurPx: number;
  focusRackDurationMs: number;
  /** Optional cinema slow dolly micro-zoom bounds (`0.98 -> 1.015` for `cinema-focus`) */
  focusDollyStartScale: number | null;
  focusDollyEndScale: number | null;
  /** Kinetic horizontal slide / skew spring settings (used by `kinetic-slide`) */
  kineticMass: number;
  kineticStiffness: number;
  kineticDamping: number;
  kineticSlidePx: number;
  kineticSkewDeg: number;
  kineticCenterScaleXDelta: number;
  /** Word float & mask parameters */
  wordFloatLiftEm: number;
  bgWordFloatLiftEm: number;
  wordFloatMinMs: number;
  /** Official AMLL long-note emphasize amplitude multipliers for this motion preset */
  amllScaleMul: number;
  amllFloatMul: number;
  amllGlowMul: number;
  /** Gradient angle (deg) for word & LRC sweep (`108` for ink-handwrite, `90` otherwise) */
  maskAngleDeg: number;
  /** Feather softness multiplier for word mask sweep */
  maskFeatherScale: number;
  /** Override unsung alpha (e.g. `0.12` for ink-handwrite rice-paper draft); null uses lyricStyle default */
  unsungAlphaOverride: number | null;
}

export const LYRIC_MOTION_PROFILES: Record<
  LyricMotionStyle,
  LyricMotionProfile
> = {
  'amll-spring': {
    id: 'amll-spring',
    slowMass: 0.9,
    slowStiffness: 150,
    slowDamping: 16.75, // ζ = 0.721 (~3.8% poised velvet overshoot)
    fastMass: 0.9,
    fastStiffness: 225,
    fastDamping: 21.65, // ζ = 0.761 (~2.5% crisp velvet settle)
    staggerSlowBaseMs: 62,
    staggerFastBaseMs: 48,
    staggerDecay: 1.05,
    scaleMass: 1.15,
    scaleStiffness: 155,
    scaleDamping: 18.2, // ζ = 0.682 (supple velvet bloom without surge)
    scaleEntryVelocityKick: 0,
    scaleDelayFactor: 0.52,
    blurMultiplier: 1.0,
    filterTransitionMs: 460,
    opacityTransitionMs: 480,
    focusRackBlurPx: 0,
    focusRackDurationMs: 0,
    focusDollyStartScale: null,
    focusDollyEndScale: null,
    kineticMass: 0.85,
    kineticStiffness: 185,
    kineticDamping: 19.2,
    kineticSlidePx: 0,
    kineticSkewDeg: 0,
    kineticCenterScaleXDelta: 0,
    wordFloatLiftEm: 0.05,
    bgWordFloatLiftEm: 0.1,
    wordFloatMinMs: 1000,
    amllScaleMul: 1.0,
    amllFloatMul: 1.0,
    amllGlowMul: 1.0,
    maskAngleDeg: 90,
    maskFeatherScale: 1.0,
    unsungAlphaOverride: null,
  },
  'silky-fluid': {
    id: 'silky-fluid',
    slowMass: 1.0,
    slowStiffness: 92,
    slowDamping: 18.4, // ζ = 0.959 (zero overshoot satin ribbon)
    fastMass: 1.0,
    fastStiffness: 152,
    fastDamping: 23.7, // ζ = 0.961 (zero overshoot)
    staggerSlowBaseMs: 24,
    staggerFastBaseMs: 18,
    staggerDecay: 1.08,
    scaleMass: 1.1,
    scaleStiffness: 110,
    scaleDamping: 21.1, // ζ = 0.959 (calm steady bloom)
    scaleEntryVelocityKick: 0,
    scaleDelayFactor: 0.4,
    blurMultiplier: 0.96,
    filterTransitionMs: 520,
    opacityTransitionMs: 520,
    focusRackBlurPx: 0,
    focusRackDurationMs: 0,
    focusDollyStartScale: null,
    focusDollyEndScale: null,
    kineticMass: 0.85,
    kineticStiffness: 185,
    kineticDamping: 19.2,
    kineticSlidePx: 0,
    kineticSkewDeg: 0,
    kineticCenterScaleXDelta: 0,
    wordFloatLiftEm: 0.052,
    bgWordFloatLiftEm: 0.064,
    wordFloatMinMs: 900,
    amllScaleMul: 0.72,
    amllFloatMul: 0.78,
    amllGlowMul: 0.85,
    maskAngleDeg: 90,
    maskFeatherScale: 1.12,
    unsungAlphaOverride: null,
  },
  'jelly-bounce': {
    id: 'jelly-bounce',
    slowMass: 0.85,
    slowStiffness: 180,
    slowDamping: 14.0, // ζ = 0.566 (~11.6% lively bounce, zero row collision)
    fastMass: 0.85,
    fastStiffness: 245,
    fastDamping: 16.6, // ζ = 0.575 (~11.0% crisp Q-bounce)
    staggerSlowBaseMs: 74,
    staggerFastBaseMs: 56,
    staggerDecay: 1.03,
    scaleMass: 0.95,
    scaleStiffness: 195,
    scaleDamping: 15.6, // ζ = 0.573 (controlled elastic scale pulse)
    scaleEntryVelocityKick: 0.14,
    scaleDelayFactor: 0.56,
    blurMultiplier: 0.94,
    filterTransitionMs: 420,
    opacityTransitionMs: 440,
    focusRackBlurPx: 0,
    focusRackDurationMs: 0,
    focusDollyStartScale: null,
    focusDollyEndScale: null,
    kineticMass: 0.85,
    kineticStiffness: 185,
    kineticDamping: 19.2,
    kineticSlidePx: 0,
    kineticSkewDeg: 0,
    kineticCenterScaleXDelta: 0,
    wordFloatLiftEm: 0.118,
    bgWordFloatLiftEm: 0.135,
    wordFloatMinMs: 700,
    amllScaleMul: 1.18,
    amllFloatMul: 1.25,
    amllGlowMul: 1.08,
    maskAngleDeg: 90,
    maskFeatherScale: 0.92,
    unsungAlphaOverride: null,
  },
  'cinema-focus': {
    id: 'cinema-focus',
    slowMass: 1.35,
    slowStiffness: 62,
    slowDamping: 18.8, // ζ = 1.027 (overdamped 35mm cinema dolly, zero jitter)
    fastMass: 1.25,
    fastStiffness: 96,
    fastDamping: 22.4, // ζ = 1.022
    staggerSlowBaseMs: 34,
    staggerFastBaseMs: 24,
    staggerDecay: 1.12,
    scaleMass: 1.6,
    scaleStiffness: 78,
    scaleDamping: 22.8, // ζ = 1.020 (unhurried lens breathing)
    scaleEntryVelocityKick: 0,
    scaleDelayFactor: 0.35,
    blurMultiplier: 1.18,
    filterTransitionMs: 520,
    opacityTransitionMs: 540,
    focusRackBlurPx: 2.2,
    focusRackDurationMs: 420,
    focusDollyStartScale: 0.98,
    focusDollyEndScale: 1.015,
    kineticMass: 0.85,
    kineticStiffness: 185,
    kineticDamping: 19.2,
    kineticSlidePx: 0,
    kineticSkewDeg: 0,
    kineticCenterScaleXDelta: 0,
    wordFloatLiftEm: 0.05,
    bgWordFloatLiftEm: 0.1,
    wordFloatMinMs: 1000,
    amllScaleMul: 1.0,
    amllFloatMul: 1.0,
    amllGlowMul: 1.0,
    maskAngleDeg: 90,
    maskFeatherScale: 1.0,
    unsungAlphaOverride: null,
  },
  'kinetic-slide': {
    id: 'kinetic-slide',
    slowMass: 0.85,
    slowStiffness: 190,
    slowDamping: 20.6, // ζ = 0.810 (crisp magazine snap)
    fastMass: 0.85,
    fastStiffness: 260,
    fastDamping: 24.4, // ζ = 0.821
    staggerSlowBaseMs: 42,
    staggerFastBaseMs: 30,
    staggerDecay: 1.08,
    scaleMass: 1.0,
    scaleStiffness: 210,
    scaleDamping: 21.5, // ζ = 0.742
    scaleEntryVelocityKick: 0.06,
    scaleDelayFactor: 0.32,
    blurMultiplier: 0.94,
    filterTransitionMs: 380,
    opacityTransitionMs: 400,
    focusRackBlurPx: 0,
    focusRackDurationMs: 0,
    focusDollyStartScale: null,
    focusDollyEndScale: null,
    kineticMass: 0.85,
    kineticStiffness: 185,
    kineticDamping: 19.2, // ζ = 0.766 (safe inward wind glide, zero edge clipping)
    kineticSlidePx: 14,
    kineticSkewDeg: 0, // Strictly zero skewX distortion
    kineticCenterScaleXDelta: 0.032,
    wordFloatLiftEm: 0.06,
    bgWordFloatLiftEm: 0.074,
    wordFloatMinMs: 680,
    amllScaleMul: 0.92,
    amllFloatMul: 0.9,
    amllGlowMul: 0.95,
    maskAngleDeg: 90,
    maskFeatherScale: 0.72,
    unsungAlphaOverride: null,
  },
  'ink-handwrite': {
    id: 'ink-handwrite',
    slowMass: 1.15,
    slowStiffness: 88,
    slowDamping: 18.6, // ζ = 0.924 (gentle rice-paper scroll, zero wobble)
    fastMass: 1.1,
    fastStiffness: 135,
    fastDamping: 22.4, // ζ = 0.919
    staggerSlowBaseMs: 38,
    staggerFastBaseMs: 26,
    staggerDecay: 1.08,
    scaleMass: 1.3,
    scaleStiffness: 105,
    scaleDamping: 21.4, // ζ = 0.916
    scaleEntryVelocityKick: 0,
    scaleDelayFactor: 0.42,
    blurMultiplier: 1.08,
    filterTransitionMs: 540,
    opacityTransitionMs: 520,
    focusRackBlurPx: 0,
    focusRackDurationMs: 0,
    focusDollyStartScale: null,
    focusDollyEndScale: null,
    kineticMass: 0.85,
    kineticStiffness: 185,
    kineticDamping: 19.2,
    kineticSlidePx: 0,
    kineticSkewDeg: 0,
    kineticCenterScaleXDelta: 0,
    wordFloatLiftEm: 0,
    bgWordFloatLiftEm: 0,
    wordFloatMinMs: 640,
    amllScaleMul: 0,
    amllFloatMul: 0,
    amllGlowMul: 0.85,
    maskAngleDeg: 108,
    maskFeatherScale: 0.88,
    unsungAlphaOverride: 0.19,
  },
};

export function getLyricMotionProfile(
  motionStyle: LyricMotionStyle = 'amll-spring'
): LyricMotionProfile {
  return (
    LYRIC_MOTION_PROFILES[motionStyle] ?? LYRIC_MOTION_PROFILES['amll-spring']
  );
}

/** Compute exact analytical damping ratio ζ = c / (2 * sqrt(k * m)) */
export function computeDampingRatio(
  mass: number,
  stiffness: number,
  damping: number
): number {
  return damping / (2 * Math.sqrt(Math.max(0.0001, stiffness * mass)));
}

export interface InterludeMeta {
  /** Render before this line index (-1 means intro before line 0, k means after line k) */
  afterIndex: number;
  startMs: number;
  endMs: number;
}

export interface SpringPhysicsParams {
  mass: number;
  stiffness: number;
  damping: number;
  staggerBaseMs: number;
  staggerDecay: number;
}

export interface LineSpringState {
  /** Current residual visual Y offset in px (0 = resting in layout flow) */
  y: number;
  /** Current vertical velocity in px/s */
  v: number;
  /** Remaining cascade delay (seconds) before spring releases */
  delaySec: number;
  /** Active spring parameters captured at transition start */
  mass: number;
  stiffness: number;
  damping: number;
}

export interface ScaleSpringState {
  /** Current scale value (e.g. 0.60 .. 1.02) */
  value: number;
  /** Target scale value */
  target: number;
  /** Current scale velocity (units/s) */
  v: number;
  /** Remaining cascade delay (seconds) */
  delaySec: number;
  /** Active scale spring parameters (optional for legacy callers) */
  mass?: number;
  stiffness?: number;
  damping?: number;
}

export interface KineticSpringState {
  /** Residual horizontal displacement in px (0 = settled) */
  x: number;
  vx: number;
  /** Residual shear angle in degrees (0 = upright) */
  skewDeg: number;
  vSkew: number;
  /** Residual centered wing scaleX delta (e.g. -0.058 -> 0) */
  scaleXDelta: number;
  vScaleX: number;
  /** Remaining cascade delay (seconds) */
  delaySec: number;
  mass: number;
  stiffness: number;
  damping: number;
}

export interface WordSweepSpec {
  maskImage: string;
  maskSize: string;
  /** Optional estimated raw glyph width units (attached on 90deg regular word specs for bleed compensation) */
  rawUnits?: number;
  /** Optional resolved horizontal mask feather ratio `f` (`total = 2 + f`) */
  feather?: number;
}

export interface PaddedWordSweepSpec extends WordSweepSpec {
  /** Feather width as a fraction of the padded (`padding: 1em`) border-box width */
  featherFraction: number;
  /** Pure-math fallback horizontal padding ratio `1 / (rawUnits + 2)` */
  estimatedPadRatio: number;
}

export function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * Zero-dependency exact CSS `cubic-bezier(x1, y1, x2, y2)` solver
 * (matches `bezier-easing` / Chromium `UnitBezier` to < 1e-7 precision).
 */
export function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): (x: number) => number {
  const cx1 = Math.max(0, Math.min(1, x1));
  const cx2 = Math.max(0, Math.min(1, x2));
  if (cx1 === y1 && cx2 === y2) {
    return (x: number) => clamp01(x);
  }

  const aX = 1 - 3 * cx2 + 3 * cx1;
  const bX = 3 * cx2 - 6 * cx1;
  const cX = 3 * cx1;

  const aY = 1 - 3 * y2 + 3 * y1;
  const bY = 3 * y2 - 6 * y1;
  const cY = 3 * y1;

  const calcBezierX = (t: number) => ((aX * t + bX) * t + cX) * t;
  const calcBezierY = (t: number) => ((aY * t + bY) * t + cY) * t;
  const calcSlopeX = (t: number) => (3 * aX * t + 2 * bX) * t + cX;

  const TABLE_SIZE = 11;
  const STEP = 1 / (TABLE_SIZE - 1);
  const sampleValues = new Float64Array(TABLE_SIZE);
  for (let i = 0; i < TABLE_SIZE; i++) {
    sampleValues[i] = calcBezierX(i * STEP);
  }

  const getTForX = (x: number): number => {
    let intervalStart = 0;
    let currentSample = 1;
    const lastSample = TABLE_SIZE - 1;
    while (currentSample !== lastSample && sampleValues[currentSample] <= x) {
      intervalStart += STEP;
      currentSample += 1;
    }
    currentSample -= 1;

    const denom = sampleValues[currentSample + 1] - sampleValues[currentSample];
    const dist = denom > 1e-12 ? (x - sampleValues[currentSample]) / denom : 0;
    let guessT = intervalStart + dist * STEP;

    const initialSlope = calcSlopeX(guessT);
    if (initialSlope >= 0.001) {
      for (let i = 0; i < 6; i++) {
        const currentSlope = calcSlopeX(guessT);
        if (Math.abs(currentSlope) < 1e-7) break;
        const currentX = calcBezierX(guessT) - x;
        guessT -= currentX / currentSlope;
        if (Math.abs(currentX) < 1e-7) {
          return guessT;
        }
      }
      if (Math.abs(calcBezierX(guessT) - x) < 1e-6) {
        return guessT;
      }
    }

    // Binary subdivision fallback guarantees exact convergence even at flat slopes
    let a = intervalStart;
    let b = intervalStart + STEP;
    let t = guessT;
    for (let i = 0; i < 16; i++) {
      t = a + (b - a) * 0.5;
      const currentX = calcBezierX(t) - x;
      if (Math.abs(currentX) < 1e-7) break;
      if (currentX > 0) b = t;
      else a = t;
    }
    return t;
  };

  return (x: number): number => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    return calcBezierY(getTForX(x));
  };
}

/** Official AMLL emphasize attack curve: `cubic-bezier(0.2, 0.4, 0.58, 1.0)` */
export const AMLL_BEZ_IN = cubicBezier(0.2, 0.4, 0.58, 1.0);
/** Official AMLL emphasize release curve: `cubic-bezier(0.3, 0.0, 0.58, 1.0)` */
export const AMLL_BEZ_OUT = cubicBezier(0.3, 0.0, 0.58, 1.0);
/** Standard CSS `ease-out`: `cubic-bezier(0, 0, 0.58, 1.0)` (official AMLL word float) */
export const CSS_EASE_OUT = cubicBezier(0, 0, 0.58, 1.0);

/**
 * Exact official AMLL dual-bezier emphasize envelope (`dom/animation/emphasize/index.ts`):
 * `x < 0.5 ? bezIn(x * 2) : 1 - bezOut((x - 0.5) * 2)`.
 */
export function amllEmpEasing(x: number): number {
  const t = clamp01(x);
  if (t <= 0 || t >= 1) return 0;
  return t < 0.5 ? AMLL_BEZ_IN(t * 2) : 1 - AMLL_BEZ_OUT((t - 0.5) * 2);
}

/**
 * Official AMLL word-level regular float (`dom/animation/float/index.ts`):
 * Uniform `translateY(0 -> -0.05em)` (background vocals `-0.10em`) over `Math.max(1000, rawDurMs)`
 * using CSS `ease-out`. Returns CSS Y offset in `em` (<= 0, negative = upward).
 */
export function evaluateAmllWordFloatYEm(
  elapsedMs: number,
  rawDurMs: number,
  isBgVocal: boolean
): number {
  if (elapsedMs <= 0) return 0;
  const dur = Math.max(LYRIC_MOTION.wordFloatMinMs, rawDurMs);
  const prog = clamp01(elapsedMs / dur);
  const maxLiftEm = isBgVocal
    ? LYRIC_MOTION.bgWordFloatLiftEm
    : LYRIC_MOTION.wordFloatLiftEm;
  return -maxLiftEm * CSS_EASE_OUT(prog);
}

export function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

export function easeOutQuart(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv * inv;
}

/**
 * Elastic buoyant wave curve for `amll-spring` word & letter float:
 * lifts cleanly past 1.0 to a subtle ~1.09× velvet crest around t ≈ 0.48,
 * then cushions smoothly to 1.0 sustained float (zero discontinuity at endpoints).
 */
export function evaluateElasticWordLift(t: number): number {
  const x = clamp01(t);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const raw = 1 - Math.exp(-5.0 * x) * Math.cos(5.8 * x);
  const endVal = 1 - Math.exp(-5.0) * Math.cos(5.8);
  return raw + (1 - endVal) * x * x;
}

/**
 * Controlled high-elasticity beat-sync bounce kinematics for `jelly-bounce`:
 * clear lively leap peaking around ~0.125em (bg: 0.142em) + safe ~1.052 micro-scale pop,
 * settling cleanly into buoyant float without colliding with translation lines.
 */
export function evaluateJellyWordKinematics(
  elapsedMs: number,
  durMs: number,
  isBgVocal: boolean
): { liftEm: number; scaleDelta: number } {
  if (elapsedMs <= 0) return { liftEm: 0, scaleDelta: 0 };

  const cycleMs = Math.max(460, Math.min(durMs * 1.1, 740));
  const t = clamp01(elapsedMs / cycleMs);
  const peakLift = isBgVocal ? 0.142 : 0.125;
  const restLift = isBgVocal ? 0.072 : 0.062;

  const env = Math.exp(-3.8 * t);
  const crestNorm = (Math.sin(t * Math.PI * 1.85) * env) / 0.43;
  const baseEase = easeOutCubic(clamp01(t * 2.2));
  const liftEm = Math.max(
    0,
    restLift * baseEase +
      (peakLift - restLift * 0.72) * crestNorm * (1 - t * 0.35)
  );

  // Safe ~1.052 elastic scale pop on vocal attack, rebounding cleanly to 1.0
  const scaleDur = Math.max(320, Math.min(durMs, 520));
  const scaleT = clamp01(elapsedMs / scaleDur);
  const scalePulse =
    (Math.sin(scaleT * Math.PI * 1.55) * Math.exp(-4.9 * scaleT)) / 0.322;
  const scaleDelta = Math.max(-0.01, Math.min(0.056, 0.052 * scalePulse));

  return { liftEm, scaleDelta };
}

/**
 * Calligraphic brush kinematics for `ink-handwrite`:
 * - Subtle poised pen touch-down slant: `-0.85deg -> 0deg` straightening cleanly across the stroke
 * - Refined micro ink-press & paper settle (`liftEm` stays within ±0.025em, never colliding with baseline)
 * - Focused nib-tip gleam mid-stroke + luminous dry-ink afterimage
 */
export function evaluateInkHandwriteWordKinematics(
  elapsedMs: number,
  durMs: number,
  prog: number
): {
  liftEm: number;
  scaleDelta: number;
  rotateDeg: number;
  nibGlowBoost: number;
} {
  if (elapsedMs <= 0) {
    return { liftEm: 0, scaleDelta: 0, rotateDeg: 0, nibGlowBoost: 0 };
  }

  const strokeDur = Math.max(260, durMs);
  const t = clamp01(elapsedMs / strokeDur);
  const rotateDeg = -0.85 * (1 - easeOutCubic(t));

  // Delicate nib dip & gentle paper settle (never disrupts line baseline)
  const pressWave =
    -Math.sin(t * Math.PI * 2) * Math.exp(-2.65 * t) * (1 - t * 0.88);
  const liftEm = pressWave * 0.028;
  const scaleDelta = pressWave * 0.022;

  // Nib-tip gleam peaks mid-stroke, drying into quiet steady ink radiance
  const p = clamp01(prog);
  const activeNibGlow = p > 0 && p < 1 ? 0.46 * Math.sin(p * Math.PI) : 0;
  const settledInkGlow = 0.24 * easeOutCubic(p);
  const nibGlowBoost = activeNibGlow + settledInkGlow;

  return { liftEm, scaleDelta, rotateDeg, nibGlowBoost };
}

/**
 * Smooth asymmetric emphasis bell curve matching AMLL's dual-bezier `empEasing`:
 * swift expressive rise on vocal attack (0 -> 0.44), velvety breath release (0.44 -> 1.0).
 */
export function evaluateEmphasizeCurve(t: number): number {
  const x = clamp01(t);
  const mid = 0.44;
  if (x <= mid) {
    const u = x / mid;
    return 1 - (1 - u) * (1 - u) * (1 - u);
  }
  const u = (x - mid) / (1 - mid);
  return 1 - u * u * (3 - 2 * u);
}

const REAL_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
/** Official AMLL CJK script characters: Han, Hiragana, Katakana, Hangul */
const AMLL_CJK_RE =
  /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;

type GraphemeSegmenterLike = {
  segment(input: string): Iterable<{ segment: string }>;
};

let cachedGraphemeSegmenter: GraphemeSegmenterLike | null | undefined;

function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (cachedGraphemeSegmenter === undefined) {
    const SegCtor = (
      Intl as unknown as {
        Segmenter?: new (
          locale?: string,
          options?: { granularity: 'grapheme' }
        ) => GraphemeSegmenterLike;
      }
    ).Segmenter;
    cachedGraphemeSegmenter = SegCtor
      ? new SegCtor(undefined, { granularity: 'grapheme' })
      : null;
  }
  if (cachedGraphemeSegmenter) {
    const out: string[] = [];
    for (const part of cachedGraphemeSegmenter.segment(text)) {
      out.push(part.segment);
    }
    return out;
  }
  return Array.from(text);
}

function isCjkOrKanaOrHangul(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

/**
 * Locate the index of the last effective spoken word in a lyric line,
 * skipping trailing whitespace-only or pure punctuation tokens (e.g. `" "`, `"?"`, `","`).
 * Falls back to the last non-empty trimmed token if a line consists solely of symbols.
 */
export function findEffectiveLastWordIndex(
  words: ReadonlyArray<{ text: string }>
): number {
  for (let i = words.length - 1; i >= 0; i--) {
    if (REAL_WORD_CHAR_RE.test(words[i].text)) {
      return i;
    }
  }
  for (let i = words.length - 1; i >= 0; i--) {
    if (words[i].text.trim().length > 0) {
      return i;
    }
  }
  return -1;
}

/**
 * Estimate a word's effective vocal sustain duration (ms) for long-note emphasis &
 * per-letter wave triggering while keeping `word.durationMs` intact for true mask sweep sync.
 * Accounts for musical sustain breath after a phrase-ending word or mid-line vocal hold gap
 * without ever encroaching on the next word or next line.
 */
export function computeEffectiveWordDurationMs(
  line: LyricLine,
  wordIdx: number,
  nextLine?: LyricLine
): number {
  const word = line.words[wordIdx];
  if (!word) return 0;

  const rawDur = Math.max(0, word.durationMs);
  if (word.text.trim().length === 0) return rawDur;

  const wordEnd = word.startMs + rawDur;
  const effectiveLastIdx = findEffectiveLastWordIndex(line.words);

  if (wordIdx === effectiveLastIdx) {
    let rawGap = 0;
    if (nextLine && nextLine.startMs > wordEnd) {
      rawGap = nextLine.startMs - wordEnd;
    } else if (!nextLine) {
      // Final line of the track naturally carries a concluding vocal tail
      rawGap = 420;
    }
    if (line.durationMs > 200) {
      const lineDeclaredEnd = line.startMs + line.durationMs;
      if (lineDeclaredEnd > wordEnd) {
        const declaredTail = lineDeclaredEnd - wordEnd;
        rawGap =
          nextLine && nextLine.startMs > wordEnd
            ? Math.min(nextLine.startMs - wordEnd, Math.max(rawGap, declaredTail))
            : Math.max(rawGap, declaredTail);
      }
    }
    const carryMs = rawGap >= 40 ? Math.min(rawGap, 420) : 0;
    return rawDur + carryMs;
  }

  // Find the next real spoken word in this line (skipping trailing punctuation/space tokens)
  let nextRealStartMs: number | null = null;
  for (let j = wordIdx + 1; j < line.words.length; j++) {
    if (REAL_WORD_CHAR_RE.test(line.words[j].text)) {
      nextRealStartMs = line.words[j].startMs;
      break;
    }
  }

  if (nextRealStartMs !== null && nextRealStartMs > wordEnd) {
    const midGap = nextRealStartMs - wordEnd;
    const carryMs = midGap >= 60 ? Math.min(midGap, 320) : 0;
    return rawDur + carryMs;
  }

  return rawDur;
}

export interface AmllWordCharsSplitResult {
  leadingSpace: string;
  coreText: string;
  chars: string[];
  trailingSpace: string;
}

export interface AmllEmphasizeParams {
  /** Emphasize glow/scale/push duration (ms) */
  du: number;
  /** Scale & displacement intensity [0..1.2] */
  amount: number;
  /** Glow intensity [0..0.8] */
  blur: number;
  /** Soft glow blur radius (em): `Math.min(0.3, blur * 0.3)` */
  blurRadiusEm: number;
  /** Layer-B anticipatory sine float duration (ms): `du * 1.4` */
  floatDurMs: number;
  /** Per-character stagger step compressed into the first 40%: `(du / 2.5) / charCount` */
  charDelayStepMs: number;
  /** Total grapheme count (>= 1) */
  charCount: number;
}

export interface AmllCharEmphasizePose {
  /** Layer-A dual-bezier envelope [0..1] */
  transX: number;
  /** Layer-A horizontal center-outward push (em, CSS coordinate: negative = left, positive = right) */
  offsetXEm: number;
  /** Layer-A vertical lift (em, CSS coordinate: negative = upward) */
  offsetYEm: number;
  /** Layer-B anticipatory sine float (em, CSS coordinate: negative = upward) */
  floatYEm: number;
  /** Combined CSS translateY (em): `offsetYEm + floatYEm` */
  totalYEm: number;
  /** Scale delta added to 1.0 */
  scaleDelta: number;
  /** Luminous glow alpha [0..1] */
  glowAlpha: number;
  /** Soft glow blur radius (em) */
  blurRadiusEm: number;
}

/**
 * Official AMLL long-note emphasize predicate (1:1 port of `Steve-xmh/applemusic-like-lyrics` `base/line.ts`):
 * - Evaluates ONLY raw sung duration (`rawDurMs = word.durationMs`), never padded with trailing silence
 *   and with no 800ms last-word exception.
 * - CJK words (Han / Kana / Hangul): `rawDurMs >= 1000` (including single CJK characters like "梦").
 * - Non-CJK words: `rawDurMs >= 1000 && trimmedLen <= 7 && trimmedLen > 1`.
 * - Multi-word phrases containing internal whitespace and pure punctuation tokens are excluded.
 */
export function shouldEmphasizeAmll(
  wordText: string,
  rawDurMs: number
): boolean {
  if (!(rawDurMs >= LYRIC_MOTION.emphasizeMinMs)) return false;

  const trimmed = wordText.trim();
  if (!trimmed) return false;
  if (/\s/.test(trimmed)) return false;
  if (!REAL_WORD_CHAR_RE.test(trimmed)) return false;

  const trimmedLen = splitGraphemes(trimmed).length;
  if (AMLL_CJK_RE.test(trimmed)) {
    return trimmedLen >= 1 && trimmedLen <= LYRIC_MOTION.emphasizeMaxCjkLen;
  }

  return trimmedLen > 1 && trimmedLen <= LYRIC_MOTION.emphasizeMaxNonCjkLen;
}

/**
 * Split a word into leading whitespace, individual core graphemes (preserving exact glyph
 * order with zero dropped characters), and trailing whitespace for the AMLL `mainWordEl > charEl[]` DOM.
 */
export function splitWordIntoAmllChars(
  wordText: string
): AmllWordCharsSplitResult {
  const leadMatch = wordText.match(/^\s*/);
  const leadingSpace = leadMatch ? leadMatch[0] : '';
  const remainder = wordText.slice(leadingSpace.length);
  const trailMatch = remainder.match(/\s*$/);
  const trailingSpace = trailMatch ? trailMatch[0] : '';
  const coreText = remainder.slice(0, remainder.length - trailingSpace.length);

  return {
    leadingSpace,
    coreText,
    chars: coreText ? splitGraphemes(coreText) : [],
    trailingSpace,
  };
}

/**
 * Exact official AMLL emphasize parameter formula
 * (1:1 port of `Steve-xmh/applemusic-like-lyrics` `dom/animation/emphasize/index.ts`).
 */
export function calculateAmllEmphasizeParams(
  rawDurMs: number,
  charCount: number,
  isLastWord: boolean
): AmllEmphasizeParams {
  let du = Math.max(
    LYRIC_MOTION.emphasizeMinMs,
    Number.isFinite(rawDurMs) ? rawDurMs : LYRIC_MOTION.emphasizeMinMs
  );

  let amount = du / 2000;
  amount = amount > 1 ? Math.sqrt(amount) : amount ** 3;
  amount *= 0.6;

  let blur = du / 3000;
  blur = blur > 1 ? Math.sqrt(blur) : blur ** 3;
  blur *= 0.5;

  if (isLastWord) {
    amount *= 1.6;
    blur *= 1.5;
    du *= 1.2;
  }

  amount = Math.min(1.2, amount);
  blur = Math.min(0.8, blur);

  const safeChars = Math.max(1, Math.floor(charCount));
  const blurRadiusEm = Math.min(0.3, blur * 0.3);
  const floatDurMs = du * 1.4;
  const charDelayStepMs = du / 2.5 / safeChars;

  return {
    du,
    amount,
    blur,
    blurRadiusEm,
    floatDurMs,
    charDelayStepMs,
    charCount: safeChars,
  };
}

/**
 * Evaluate the exact official AMLL per-character emphasize pose (Layer A + Layer B)
 * with motion-style amplitude layering across all 6 motion styles & 3 visual styles:
 *
 * - Layer A (duration `du`, delay `charDelayMs = (du / 2.5 / totalChars) * charIndex`):
 *   - `transX = amllEmpEasing(clamp01((elapsedMs - charDelayMs) / du))` (0 before `charDelayMs`)
 *   - `scaleDelta = transX * 0.1 * amount * scaleMul * editorialCap`
 *   - `offsetXEm = -transX * 0.03 * amount * (totalChars / 2 - charIndex) * scaleMul * editorialCap`
 *     (0 for single-char CJK words with no intra-word siblings)
 *   - `offsetYEm = -transX * 0.025 * amount * floatMul`
 *   - `glowAlpha = transX * blur * glowMul`, radius `Math.min(0.3, blur * 0.3)`em
 * - Layer B (duration `du * 1.4`, starts 400ms early: `floatDelayMs = charDelayMs - 400`):
 *   - Clamps line-relative float start `wordOffsetInLineMs + charDelayMs - 400` to `>= 0`
 *     so frame 0 of the line (and any pre-line window) has ZERO abrupt jump.
 *   - `floatYEm = -Math.sin(floatX * Math.PI) * 0.05 * (isBgVocal ? 2 : 1) * floatMul`
 */
export function evaluateAmllCharEmphasizePose(
  params: AmllEmphasizeParams,
  charIndex: number,
  elapsedMs: number,
  wordOffsetInLineMs: number,
  isBgVocal: boolean,
  motionStyle: LyricMotionStyle = 'amll-spring',
  lyricStyle: LyricStyle = 'apple-glow'
): AmllCharEmphasizePose {
  const profile = getLyricMotionProfile(motionStyle);
  const totalChars = Math.max(1, params.charCount);
  const charDelayMs = (params.du / 2.5 / totalChars) * charIndex;
  const editorialScaleCap = lyricStyle === 'editorial-bold' ? 0.72 : 1.0;

  // Layer A: dual-bezier glow, scale, center-outward push & subtle lift
  const empElapsedMs = elapsedMs - charDelayMs;
  const transX =
    empElapsedMs > 0 && empElapsedMs < params.du
      ? amllEmpEasing(clamp01(empElapsedMs / params.du))
      : 0;

  const effScaleMul = profile.amllScaleMul * editorialScaleCap;
  const rawScaleDelta = transX * 0.1 * params.amount * effScaleMul;
  const rawOffsetX =
    totalChars <= 1 || effScaleMul === 0
      ? 0
      : -transX *
        0.03 *
        params.amount *
        (totalChars / 2 - charIndex) *
        effScaleMul;
  const rawOffsetY = -transX * 0.025 * params.amount * profile.amllFloatMul;
  const glowAlpha = clamp01(transX * params.blur * profile.amllGlowMul);

  // Layer B: anticipatory sine float starting 400ms ahead of Layer A,
  // smoothly clamped at line start (`wordOffsetInLineMs + charDelayMs - 400 < 0` -> starts cleanly at 0)
  const safeWordOffsetMs = Math.max(0, wordOffsetInLineMs);
  const rawFloatStartInLineMs =
    safeWordOffsetMs + charDelayMs - LYRIC_MOTION.emphasizeFloatLeadMs;
  const effectiveFloatStartInLineMs = Math.max(0, rawFloatStartInLineMs);
  const effectiveFloatDelayMs = effectiveFloatStartInLineMs - safeWordOffsetMs;
  const floatElapsedMs = elapsedMs - effectiveFloatDelayMs;

  let rawFloatY = 0;
  if (
    profile.amllFloatMul !== 0 &&
    floatElapsedMs > 0 &&
    floatElapsedMs < params.floatDurMs
  ) {
    const floatX = clamp01(floatElapsedMs / params.floatDurMs);
    rawFloatY =
      -Math.sin(floatX * Math.PI) *
      0.05 *
      (isBgVocal ? 2 : 1) *
      profile.amllFloatMul;
  }

  const offsetXEm = Math.abs(rawOffsetX) < 1e-12 ? 0 : rawOffsetX;
  const offsetYEm = Math.abs(rawOffsetY) < 1e-12 ? 0 : rawOffsetY;
  const floatYEm = Math.abs(rawFloatY) < 1e-12 ? 0 : rawFloatY;
  const totalYEm = offsetYEm + floatYEm;
  const scaleDelta = Math.abs(rawScaleDelta) < 1e-12 ? 0 : rawScaleDelta;

  return {
    transX,
    offsetXEm,
    offsetYEm,
    floatYEm,
    totalYEm: Math.abs(totalYEm) < 1e-12 ? 0 : totalYEm,
    scaleDelta,
    glowAlpha,
    blurRadiusEm: params.blurRadiusEm,
  };
}

/**
 * Exact end timestamp (ms) of a lyric line based on its effective word timings or fallback duration.
 */
export function getLineEndMs(line: LyricLine, nextLine?: LyricLine): number {
  if (line.words.length > 0) {
    let maxEffectiveWordEnd = 0;
    for (let i = 0; i < line.words.length; i++) {
      const w = line.words[i];
      if (w.text.trim().length === 0 && w.durationMs <= 0) continue;
      const wEnd = w.startMs + Math.max(0, w.durationMs);
      if (wEnd > maxEffectiveWordEnd) {
        maxEffectiveWordEnd = wEnd;
      }
    }
    if (maxEffectiveWordEnd > line.startMs) return maxEffectiveWordEnd;
    const last = line.words[line.words.length - 1];
    const wordEnd = last.startMs + Math.max(0, last.durationMs);
    if (wordEnd > line.startMs) return wordEnd;
  }
  if (line.durationMs > 200) {
    return line.startMs + line.durationMs;
  }
  if (nextLine && nextLine.startMs > line.startMs) {
    return Math.min(nextLine.startMs, line.startMs + 4200);
  }
  return line.startMs + 4000;
}

/**
 * Tempo-adaptive vertical spring policy parameterized by the active `LyricMotionStyle`.
 * Ballads receive the profile's slower, wider-staggered physics; rapid pop/rap interpolates
 * smoothly toward its nimbler fast bounds.
 */
export function getAdaptiveLineSpring(
  intervalMs?: number,
  motionStyle: LyricMotionStyle = 'amll-spring'
): SpringPhysicsParams {
  const profile = getLyricMotionProfile(motionStyle);

  if (intervalMs == null || !Number.isFinite(intervalMs)) {
    return {
      mass: profile.slowMass,
      stiffness: profile.slowStiffness,
      damping: profile.slowDamping,
      staggerBaseMs: profile.staggerSlowBaseMs,
      staggerDecay: profile.staggerDecay,
    };
  }

  const clamped = Math.min(
    Math.max(intervalMs, LYRIC_MOTION.minIntervalMs),
    LYRIC_MOTION.maxIntervalMs
  );
  // 0 = slow/ballad, 1 = fast/tight
  const fastRatio =
    1 -
    (clamped - LYRIC_MOTION.minIntervalMs) /
      (LYRIC_MOTION.maxIntervalMs - LYRIC_MOTION.minIntervalMs);

  return {
    mass: profile.slowMass + fastRatio * (profile.fastMass - profile.slowMass),
    stiffness:
      profile.slowStiffness +
      fastRatio * (profile.fastStiffness - profile.slowStiffness),
    damping:
      profile.slowDamping +
      fastRatio * (profile.fastDamping - profile.slowDamping),
    staggerBaseMs:
      profile.staggerSlowBaseMs +
      fastRatio * (profile.staggerFastBaseMs - profile.staggerSlowBaseMs),
    staggerDecay: profile.staggerDecay,
  };
}

/**
 * Compute breathing interlude gaps using a monotonic `runningMaxEndMs` envelope so
 * short sandwiched backing vocals (`x-bg`) inside a longer main vocal phrase NEVER
 * falsely trigger 3-dot interludes while the main vocal is still singing.
 */
export function computeInterludes(lines: LyricLine[]): InterludeMeta[] {
  if (lines.length === 0) return [];
  const gaps: InterludeMeta[] = [];

  if (lines[0].startMs >= LYRIC_MOTION.introInterludeMinMs) {
    gaps.push({
      afterIndex: -1,
      startMs: 0,
      endMs: lines[0].startMs,
    });
  }

  let runningMaxEndMs = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    const cur = lines[i];
    const next = lines[i + 1];
    const curEnd = getLineEndMs(cur, next);
    runningMaxEndMs = Math.max(runningMaxEndMs, curEnd);
    const gapMs = next.startMs - runningMaxEndMs;
    if (gapMs >= LYRIC_MOTION.interludeMinMs) {
      const startMs = runningMaxEndMs + LYRIC_MOTION.interludeEntryGraceMs;
      const endMs = next.startMs;
      if (endMs - startMs >= LYRIC_MOTION.interludeMinNetDisplayMs) {
        gaps.push({
          afterIndex: i,
          startMs,
          endMs,
        });
      }
    }
  }
  return gaps;
}

export interface ResolvedLyricCursor {
  /** Primary focal line index used for viewport scrolling & center anchoring */
  primaryIndex: number;
  /** Backwards-compatible alias of `primaryIndex` */
  activeIndex: number;
  /** All concurrently active line indices covering `timeMs` (duet overlap + x-bg vocals), sorted ascending */
  activeIndices: number[];
  /** Active interlude gap `afterIndex`, or `null` when singing */
  activeInterludeAfter: number | null;
}

/**
 * Resolve multi-line concurrent active lyrics, primary scroll focal line & interludes
 * with Apple Music / AMLL pre-advance transitions and strict tail-word protection.
 */
export function resolveLyricCursorWithPreAdvance(
  lines: LyricLine[],
  interludes: InterludeMeta[],
  timeMs: number
): ResolvedLyricCursor {
  if (lines.length === 0) {
    return {
      primaryIndex: -1,
      activeIndex: -1,
      activeIndices: [],
      activeInterludeAfter: null,
    };
  }

  for (let i = 0; i < interludes.length; i++) {
    const gap = interludes[i];
    const gapDur = Math.max(0, gap.endMs - gap.startMs);
    const exitLeadMs = Math.min(
      LYRIC_MOTION.preAdvanceWindowMs,
      Math.max(520, gapDur * 0.18)
    );
    const interludeExitMs = Math.max(gap.startMs, gap.endMs - exitLeadMs);
    if (timeMs >= gap.startMs && timeMs < interludeExitMs) {
      const anchorIdx = gap.afterIndex < 0 ? 0 : gap.afterIndex;
      return {
        primaryIndex: anchorIdx,
        activeIndex: anchorIdx,
        activeIndices: [],
        activeInterludeAfter: gap.afterIndex,
      };
    }
    if (timeMs >= interludeExitMs && timeMs < gap.endMs) {
      const nextIdx = Math.min(lines.length - 1, gap.afterIndex + 1);
      return {
        primaryIndex: nextIdx,
        activeIndex: nextIdx,
        activeIndices: [nextIdx],
        activeInterludeAfter: null,
      };
    }
  }

  if (timeMs < lines[0].startMs) {
    return {
      primaryIndex: 0,
      activeIndex: 0,
      activeIndices: [0],
      activeInterludeAfter: null,
    };
  }

  let lo = 0;
  let hi = lines.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= timeMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Scan bounded recent window back from `best` to capture all concurrently singing lines
  // (overlapping duet voices + x-bg backing vocals) and track the true cluster end envelope.
  const scanFloor = Math.max(0, best - 16);
  const activeIndices: number[] = [];
  let clusterMaxEndMs = 0;

  for (let k = scanFloor; k <= best; k++) {
    const candidate = lines[k];
    const hasExplicitTiming =
      candidate.words.length > 0 || candidate.durationMs > 200;
    const endMs = getLineEndMs(candidate, lines[k + 1]);
    if (endMs > clusterMaxEndMs) {
      clusterMaxEndMs = endMs;
    }

    if (hasExplicitTiming) {
      if (candidate.startMs <= timeMs && timeMs < endMs) {
        activeIndices.push(k);
      }
    } else if (candidate.startMs === lines[best].startMs) {
      // Plain LRC lines without explicit duration only overlap on identical timestamps (LRC duet)
      if (timeMs < endMs) {
        activeIndices.push(k);
      }
    }
  }

  if (activeIndices.length > 0) {
    // Prefer latest non-background line as primary scroll anchor so short sandwiched
    // `x-bg` echoes never yank the viewport away from the main vocalist.
    let primaryIndex = activeIndices[activeIndices.length - 1];
    for (let i = activeIndices.length - 1; i >= 0; i--) {
      const idx = activeIndices[i];
      if (!lines[idx].isBackground) {
        primaryIndex = idx;
        break;
      }
    }
    return {
      primaryIndex,
      activeIndex: primaryIndex,
      activeIndices,
      activeInterludeAfter: null,
    };
  }

  // All lines up to `best` have finished (`timeMs >= clusterMaxEndMs`): check pre-advance
  if (best + 1 < lines.length) {
    const next = lines[best + 1];
    const gapToNext = next.startMs - timeMs;

    if (timeMs >= clusterMaxEndMs && gapToNext > 0) {
      const finishedAndNextSoon =
        timeMs >= clusterMaxEndMs + LYRIC_MOTION.postLineBreathMs &&
        gapToNext <= LYRIC_MOTION.preAdvanceWindowMs;

      const tightBackToBack = gapToNext <= LYRIC_MOTION.tightLineLeadMs;

      if (finishedAndNextSoon || tightBackToBack) {
        return {
          primaryIndex: best + 1,
          activeIndex: best + 1,
          activeIndices: [best + 1],
          activeInterludeAfter: null,
        };
      }
    }
  }

  return {
    primaryIndex: best,
    activeIndex: best,
    activeIndices: [best],
    activeInterludeAfter: null,
  };
}

/**
 * Compute staggered cascade delays (seconds) for visible lines when
 * scrolling forward (`+1`: top-to-bottom) or backward (`-1`: bottom-to-top).
 */
export function computeCascadeDelaySec(
  lineIndex: number,
  firstVisibleIndex: number,
  lastVisibleIndex: number,
  focalIndex: number,
  direction: 1 | -1,
  staggerBaseMs: number = LYRIC_MOTION.staggerSlowBaseMs,
  staggerDecay: number = LYRIC_MOTION.staggerDecay
): number {
  const rank =
    direction >= 0
      ? Math.max(0, lineIndex - firstVisibleIndex)
      : Math.max(0, lastVisibleIndex - lineIndex);

  let delayMs = 0;
  let stepMs = staggerBaseMs;
  const focalRank =
    direction >= 0
      ? Math.max(0, focalIndex - firstVisibleIndex)
      : Math.max(0, lastVisibleIndex - focalIndex);

  for (let r = 0; r < rank; r++) {
    delayMs += stepMs;
    if (r >= focalRank) {
      stepMs /= staggerDecay;
    }
  }
  return Math.min(0.54, delayMs / 1000);
}

/**
 * Frame-rate-independent mass-spring-damper stepper (sub-stepped at max 6ms so
 * 60Hz / 120Hz / 144Hz / 240Hz displays share identical physical trajectories).
 */
export function stepLineSpring(state: LineSpringState, dtSec: number): boolean {
  let remainingDt = Math.min(0.05, Math.max(0.0005, dtSec));

  if (state.delaySec > 0) {
    if (remainingDt <= state.delaySec) {
      state.delaySec -= remainingDt;
      return true;
    }
    remainingDt -= state.delaySec;
    state.delaySec = 0;
  }

  const maxSubStep = 0.006;
  const invMass = 1 / Math.max(0.1, state.mass);
  while (remainingDt > 0) {
    const h = Math.min(remainingDt, maxSubStep);
    const accel =
      (-state.y * state.stiffness - state.v * state.damping) * invMass;
    state.v += accel * h;
    state.y += state.v * h;
    remainingDt -= h;
  }

  if (Math.abs(state.y) < 0.05 && Math.abs(state.v) < 0.25) {
    state.y = 0;
    state.v = 0;
    return false;
  }
  return true;
}

/**
 * Frame-rate-independent per-line focus scale spring stepper.
 */
export function stepScaleSpring(
  state: ScaleSpringState,
  dtSec: number
): boolean {
  let remainingDt = Math.min(0.05, Math.max(0.0005, dtSec));

  if (state.delaySec > 0) {
    if (remainingDt <= state.delaySec) {
      state.delaySec -= remainingDt;
      return true;
    }
    remainingDt -= state.delaySec;
    state.delaySec = 0;
  }

  const maxSubStep = 0.006;
  const mass = state.mass ?? LYRIC_MOTION.scaleSpringMass;
  const stiffness = state.stiffness ?? LYRIC_MOTION.scaleSpringStiffness;
  const damping = state.damping ?? LYRIC_MOTION.scaleSpringDamping;
  const invMass = 1 / Math.max(0.1, mass);

  while (remainingDt > 0) {
    const h = Math.min(remainingDt, maxSubStep);
    const displacement = state.value - state.target;
    const accel = (-displacement * stiffness - state.v * damping) * invMass;
    state.v += accel * h;
    state.value += state.v * h;
    remainingDt -= h;
  }

  if (
    Math.abs(state.value - state.target) < 0.0003 &&
    Math.abs(state.v) < 0.002
  ) {
    state.value = state.target;
    state.v = 0;
    return false;
  }
  return true;
}

/**
 * Frame-rate-independent horizontal slide, shear angle & centered wing-unfold spring
 * powering `kinetic-slide` focal entrances.
 */
export function stepKineticSpring(
  state: KineticSpringState,
  dtSec: number
): boolean {
  let remainingDt = Math.min(0.05, Math.max(0.0005, dtSec));

  if (state.delaySec > 0) {
    if (remainingDt <= state.delaySec) {
      state.delaySec -= remainingDt;
      return true;
    }
    remainingDt -= state.delaySec;
    state.delaySec = 0;
  }

  const maxSubStep = 0.006;
  const invMass = 1 / Math.max(0.1, state.mass);
  const k = state.stiffness;
  const c = state.damping;

  while (remainingDt > 0) {
    const h = Math.min(remainingDt, maxSubStep);

    const ax = (-state.x * k - state.vx * c) * invMass;
    state.vx += ax * h;
    state.x += state.vx * h;

    const aSkew = (-state.skewDeg * k - state.vSkew * c) * invMass;
    state.vSkew += aSkew * h;
    state.skewDeg += state.vSkew * h;

    const aSx = (-state.scaleXDelta * k - state.vScaleX * c) * invMass;
    state.vScaleX += aSx * h;
    state.scaleXDelta += state.vScaleX * h;

    remainingDt -= h;
  }

  const settledX = Math.abs(state.x) < 0.05 && Math.abs(state.vx) < 0.25;
  const settledSkew =
    Math.abs(state.skewDeg) < 0.01 && Math.abs(state.vSkew) < 0.06;
  const settledSx =
    Math.abs(state.scaleXDelta) < 0.0003 && Math.abs(state.vScaleX) < 0.002;

  if (settledX && settledSkew && settledSx) {
    state.x = 0;
    state.vx = 0;
    state.skewDeg = 0;
    state.vSkew = 0;
    state.scaleXDelta = 0;
    state.vScaleX = 0;
    return false;
  }
  return true;
}

/**
 * Estimate visual width units of a word/syllable so CJK/Hangul 1-char glyphs get a lush
 * feathered ramp while multi-letter English words get a proportional feathered edge.
 */
const NARROW_LATIN_RE = /[ilIjtfr1.,'!|:;()[\]]/;

function estimateRawVisualUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      units += 1.22;
    } else if (code <= 0x20) {
      units += 0.32;
    } else if (NARROW_LATIN_RE.test(ch)) {
      units += 0.32;
    } else {
      units += 0.58;
    }
  }
  return Math.max(0.28, units);
}

function estimateVisualUnits(text: string): number {
  return Math.max(0.75, estimateRawVisualUnits(text));
}

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Adaptive alpha `mask-image` sweep spec for a word or single letter rendered in solid foreground:
 * - Horizontal modes (`90deg`): exact AMLL feathered mask (`mask-position: 100% -> 0%`)
 *   with motion-specific & optional duration-adaptive feather sharpness (`<= 180ms` staccato crispness,
 *   `>= 850ms` lush lyrical glide; `kinetic-slide` crisp slice).
 * - Calligraphic mode (`ink-handwrite`, `108deg`): exact aspect-compensated oblique nib math
 *   (`M = 2 + f + a * |cot(108°)|`) covering even narrow split single-letter glyphs (`i`/`l`/`!`,
 *   real H/W up to 5.6) so `prog = 0` has ZERO bright ink leak and `prog = 1` reaches 100% full ink!
 */
export function buildWordMaskSweepSpec(
  text: string,
  unsungAlpha: number,
  motionStyle: LyricMotionStyle = 'amll-spring',
  durationMs?: number
): WordSweepSpec {
  const profile = getLyricMotionProfile(motionStyle);
  const resolvedUnsung = profile.unsungAlphaOverride ?? unsungAlpha;
  const rawUnits = estimateRawVisualUnits(text);
  const units = Math.max(0.75, rawUnits);
  const baseF = Math.max(0.16, Math.min(0.54, 0.72 / units));
  let f: number;
  if (
    durationMs !== undefined &&
    Number.isFinite(durationMs) &&
    profile.maskAngleDeg === 90
  ) {
    const durFactor =
      durationMs <= 180
        ? 0.76
        : durationMs >= 850
          ? 1.22
          : 0.76 + 0.46 * smoothstepRange(180, 850, durationMs);
    f = Math.max(
      0.12,
      Math.min(0.64, baseF * profile.maskFeatherScale * durFactor)
    );
  } else {
    f = Math.max(0.12, Math.min(0.62, baseF * profile.maskFeatherScale));
  }
  const dim = `rgba(0, 0, 0, ${resolvedUnsung.toFixed(2)})`;

  if (profile.maskAngleDeg !== 90) {
    const rad = (profile.maskAngleDeg * Math.PI) / 180;
    const sinA = Math.abs(Math.sin(rad));
    const cosA = Math.abs(Math.cos(rad));
    // Word/letter span box height is line-height (~1.25em) + 2 * 0.54em vertical padding (~2.33em).
    // Narrow single-letter spans (`i`, `l`, `!`, `'`) require generous H/W coverage (up to 5.6)
    // so `startTopLeftPct >= dimStartPct` holds strictly at `prog = 0` with zero top-edge leak!
    const trimmed = text.trim();
    const isSingleGrapheme = trimmed.length > 0 && splitGraphemes(trimmed).length === 1;
    let aspectHOverW: number;
    if (isSingleGrapheme && NARROW_LATIN_RE.test(trimmed)) {
      aspectHOverW = 5.6;
    } else if (isSingleGrapheme && !isCjkOrKanaOrHangul(trimmed)) {
      aspectHOverW = 4.4;
    } else {
      aspectHOverW = Math.max(0.95, Math.min(5.6, (2.5 / rawUnits) * 1.35));
    }
    const anglePad = aspectHOverW * (cosA / Math.max(0.1, sinA));
    const totalM = 2 + f + anglePad;
    const gradLenNorm = totalM * sinA + aspectHOverW * cosA;
    const brightEndPct =
      ((sinA + aspectHOverW * cosA) / gradLenNorm) * 100;
    const dimStartPct =
      (((1 + f) * sinA + aspectHOverW * cosA) / gradLenNorm) * 100;

    return {
      maskImage: `linear-gradient(${profile.maskAngleDeg}deg, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) ${brightEndPct.toFixed(2)}%, ${dim} ${dimStartPct.toFixed(2)}%, ${dim} 100%)`,
      maskSize: `${(totalM * 100).toFixed(1)}% 100%`,
    };
  }

  const total = 2 + f;
  const brightEndPct = (1 / total) * 100;
  const dimStartPct = ((1 + f) / total) * 100;

  return {
    maskImage: `linear-gradient(90deg, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) ${brightEndPct.toFixed(2)}%, ${dim} ${dimStartPct.toFixed(2)}%, ${dim} 100%)`,
    maskSize: `${(total * 100).toFixed(1)}% 100%`,
    rawUnits,
    feather: f,
  };
}

export function computeWordMaskPosPct(progress: number): number {
  return (1 - clamp01(progress)) * 100;
}

/**
 * Bleed-compensated `mask-position-x` percentage for regular `< 1000ms` horizontal (`90deg`) word spans
 * carrying `padding: 0.54em 0.26em; margin: -0.54em -0.26em;`, eliminating the ~15% empty-bleed vocal
 * attack lag while preserving 0% pre-leak at `prog = 0` and 100% ink completion at `prog = 1`.
 */
export function computeBleedWordMaskPosPct(
  progress: number,
  rawUnits: number,
  feather: number,
  bleedEm = 0.26
): number {
  const p = clamp01(progress);
  if (p <= 0) return 100;
  const safeRaw = Math.max(0.28, rawUnits);
  const safeBleed = Math.max(0, bleedEm);
  const padRatio = Math.max(
    0,
    Math.min(0.34, safeBleed / (safeRaw + 2 * safeBleed) - 0.012)
  );
  const denom = 1 + Math.max(0.0001, feather);
  const pStart = 100 * (1 - padRatio / denom);
  const pEnd = 100 * (padRatio / denom);
  return pStart + (pEnd - pStart) * p;
}

/**
 * Whole-word continuous alpha `mask-image` sweep spec calibrated for official AMLL
 * `mainWordEl` spans with `padding: 1em; margin: -1em;` so `prog ∈ [0..1]` sweeps strictly
 * across the visible glyph bounds without wasting timing in the 1em bleed padding or clipping glow.
 */
export function buildPaddedWordMaskSweepSpec(
  text: string,
  unsungAlpha: number,
  motionStyle: LyricMotionStyle = 'amll-spring'
): PaddedWordSweepSpec {
  const profile = getLyricMotionProfile(motionStyle);
  const resolvedUnsung = profile.unsungAlphaOverride ?? unsungAlpha;
  const rawUnits = estimateRawVisualUnits(text);
  const paddedUnits = rawUnits + 2; // 1em left + 1em right bleed padding
  const estimatedPadRatio = 1 / paddedUnits;
  const physicalFeatherEm = Math.max(
    0.34,
    Math.min(0.75, 0.62 * profile.maskFeatherScale)
  );
  const featherFraction = Math.max(
    0.08,
    Math.min(0.38, physicalFeatherEm / paddedUnits)
  );
  const total = 2 + featherFraction;
  const brightEndPct = (1 / total) * 100;
  const dimStartPct = ((1 + featherFraction) / total) * 100;
  const dim = `rgba(0, 0, 0, ${resolvedUnsung.toFixed(2)})`;

  return {
    maskImage: `linear-gradient(90deg, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) ${brightEndPct.toFixed(2)}%, ${dim} ${dimStartPct.toFixed(2)}%, ${dim} 100%)`,
    maskSize: `${(total * 100).toFixed(1)}% 100%`,
    featherFraction,
    estimatedPadRatio,
  };
}

/**
 * Map vocal sweep progress `prog ∈ [0..1]` onto the exact `mask-position-x` percentage
 * inside a `padding: 1em; margin: -1em;` border-box so the gradient edge enters the first
 * glyph right at `prog > 0` (zero pre-leak) and exits the last glyph right at `prog = 1`.
 */
export function computePaddedWordMaskPosPct(
  progress: number,
  padRatio: number,
  featherFraction: number
): number {
  const p = clamp01(progress);
  if (p <= 0) return 100;
  const safeAlpha = Math.max(0, Math.min(0.45, padRatio - 0.015));
  const denom = 1 + Math.max(0.0001, featherFraction);
  const pStart = 100 * (1 - safeAlpha / denom);
  const pEnd = 100 * (safeAlpha / denom);
  return pStart + (pEnd - pStart) * p;
}

/**
 * Fallback 300% feathered background-clip gradient for plain LRC lines (no word timing).
 */
export function buildLrcSweepGradient(
  unsungAlpha: number,
  motionStyle: LyricMotionStyle = 'amll-spring'
): string {
  const profile = getLyricMotionProfile(motionStyle);
  const resolvedUnsung = profile.unsungAlphaOverride ?? unsungAlpha;
  const dim = `rgba(255,255,255,${resolvedUnsung.toFixed(2)})`;
  if (motionStyle === 'ink-handwrite') {
    return `linear-gradient(108deg, rgba(255,255,255,1) 0%, rgba(255,255,255,1) 35%, ${dim} 49%, ${dim} 100%)`;
  }
  if (motionStyle === 'kinetic-slide') {
    return `linear-gradient(90deg, rgba(255,255,255,1) 0%, rgba(255,255,255,1) 33.33%, ${dim} 39%, ${dim} 100%)`;
  }
  return `linear-gradient(90deg, rgba(255,255,255,1) 0%, rgba(255,255,255,1) 33.33%, ${dim} 44%, ${dim} 100%)`;
}

export function computeLrcSweepBgPosPct(
  progress: number,
  motionStyle: LyricMotionStyle = 'amll-spring'
): number {
  const inv = 1 - clamp01(progress);
  if (motionStyle === 'ink-handwrite') return inv * 76;
  if (motionStyle === 'kinetic-slide') return inv * 60;
  return inv * 66;
}

const CREDIT_LINE_PREFIX_RE =
  /^(?:作?词|作?曲|编曲|制作人?|演唱|歌手|和声|混音|母带|录音|监制|出品|发行|原唱|翻唱|统筹|文案|吉他|贝斯|鼓|钢琴|弦乐|合音|词曲|词|曲)\s*[:：]/;

/**
 * Detect whether a track's main lyrics are predominantly Chinese (Simplified or Traditional),
 * excluding Japanese (Kana) and Korean (Hangul) songs as well as credit lines on foreign songs.
 */
export function isPredominantlyChineseLyrics(
  lyrics: ParsedLyrics | null | undefined
): boolean {
  if (!lyrics || lyrics.lines.length === 0) return false;

  let hanCount = 0;
  let kanaCount = 0;
  let hangulCount = 0;
  let latinCount = 0;

  for (let i = 0; i < lyrics.lines.length; i++) {
    const raw = lyrics.lines[i].text.trim();
    if (!raw || CREDIT_LINE_PREFIX_RE.test(raw)) continue;

    for (let j = 0; j < raw.length; j++) {
      const code = raw.charCodeAt(j);
      if (
        (code >= 0x3040 && code <= 0x309f) || // Hiragana
        (code >= 0x30a0 && code <= 0x30ff) // Katakana
      ) {
        kanaCount++;
      } else if (
        (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
        (code >= 0x1100 && code <= 0x11ff) // Hangul Jamo
      ) {
        hangulCount++;
      } else if (code >= 0x4e00 && code <= 0x9fff) {
        hanCount++;
      } else if (
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a)
      ) {
        latinCount++;
      }
    }
  }

  if (kanaCount >= 3 || hangulCount >= 3) return false;
  if (hanCount < 4) return false;

  const totalLangChars = hanCount + latinCount;
  return totalLangChars > 0 && hanCount / totalLangChars >= 0.45;
}
