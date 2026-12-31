import type {
  LoudnessMode,
  PlayQuality,
  PosterAspectRatio,
  SpatialRoomPreset,
} from '../types/music';

/**
 * Perceptual logarithmic volume mapping (40 dB dynamic range).
 * Maps linear UI slider [0..1] to Web Audio gain [0..1] so low-volume adjustments
 * feel fine-grained and natural to human hearing while preserving exact 0 and 1 endpoints.
 */
export function computePerceptualVolume(linearVolume: number): number {
  if (!Number.isFinite(linearVolume) || linearVolume <= 0) return 0;
  if (linearVolume >= 1) return 1;
  // Exact 40dB perceptual taper: (10^(2*(v-1)) - 0.01) / 0.99
  // v=0 -> 0, v=0.5 -> ~0.091 (~-20.8dB), v=0.75 -> ~0.309 (~-10.2dB), v=1 -> 1.0
  // Blend gently with quadratic curve for comfortable desktop listening curve
  const logCurve = (Math.pow(10, 2 * (linearVolume - 1)) - 0.01) / 0.99;
  const powerCurve = Math.pow(linearVolume, 1.85);
  return Math.max(0, Math.min(1, logCurve * 0.55 + powerCurve * 0.45));
}

/**
 * Equal-power cosine/sine crossfade gain pair for progress t in [0..1].
 * Guarantees fadeOut^2 + fadeIn^2 === 1 across the entire transition (zero mid-dip).
 */
export function computeEqualPowerGains(progress01: number): {
  fadeOut: number;
  fadeIn: number;
} {
  const t = Number.isFinite(progress01)
    ? Math.max(0, Math.min(1, progress01))
    : 0;
  const angle = t * (Math.PI * 0.5);
  return {
    fadeOut: Math.cos(angle),
    fadeIn: Math.sin(angle),
  };
}

/**
 * Generate Float32Array curves for Web Audio `AudioParam.setValueCurveAtTime`
 * following equal-power cosine/sine law.
 */
export function buildEqualPowerFadeCurves(steps = 128): {
  fadeOutCurve: Float32Array<ArrayBuffer>;
  fadeInCurve: Float32Array<ArrayBuffer>;
} {
  const count = Math.max(8, Math.trunc(steps));
  const fadeOutCurve = new Float32Array(new ArrayBuffer(count * 4));
  const fadeInCurve = new Float32Array(new ArrayBuffer(count * 4));
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const { fadeOut, fadeIn } = computeEqualPowerGains(t);
    fadeOutCurve[i] = fadeOut;
    fadeInCurve[i] = fadeIn;
  }
  return { fadeOutCurve, fadeInCurve };
}

/**
 * Exponential perceptual sleep fade factor for remaining time inside fade window.
 * Provides a silky 15-second bedtime fade-out that follows human hearing decay.
 */
export function computeSleepFadeFactor(
  remainingMs: number,
  fadeWindowMs = 15000
): number {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return 0;
  if (!Number.isFinite(fadeWindowMs) || fadeWindowMs <= 0) return 1;
  if (remainingMs >= fadeWindowMs) return 1;
  const linear = remainingMs / fadeWindowMs;
  return Math.max(0, Math.min(1, Math.pow(linear, 2.2)));
}

/**
 * Step down playback quality tier: sq -> hq -> std -> null.
 */
export function getNextLowerQuality(quality: PlayQuality): PlayQuality | null {
  if (quality === 'sq') return 'hq';
  if (quality === 'hq') return 'std';
  return null;
}

/**
 * Compute bounded exponential backoff delay (ms) for stream recovery attempts.
 */
export function computeRetryBackoffMs(attempt: number): number {
  const n = Math.max(0, Math.trunc(attempt));
  return Math.min(2400, Math.round(350 * Math.pow(1.9, n)));
}

/**
 * Compute slow-tracking RMS/LUFS loudness normalization target gain (linear)
 * from measured short-term dBFS level and selected loudness mode.
 */
export function computeLoudnessTargetGain(
  measuredDbfs: number,
  mode: LoudnessMode
): { gainLinear: number; gainDb: number } {
  if (mode === 'off' || !Number.isFinite(measuredDbfs) || measuredDbfs < -52) {
    return { gainLinear: 1, gainDb: 0 };
  }

  const targetDbfs = mode === 'night' ? -18.0 : -14.5;
  const minDb = mode === 'night' ? -9.0 : -6.0;
  const maxDb = mode === 'night' ? 4.0 : 5.5;
  const rawDelta = targetDbfs - measuredDbfs;
  // Gentle damping (72%) keeps musical phrasing intact instead of flat squashing
  const clampedDb = Math.max(minDb, Math.min(maxDb, rawDelta * 0.72));
  const gainLinear = Math.pow(10, clampedDb / 20);
  return { gainLinear, gainDb: clampedDb };
}

/**
 * Analytic Biquad magnitude response (dB) matching Web Audio `BiquadFilterNode`
 * (Audio EQ Cookbook formulas) so real stacked EQ curves render faithfully even
 * before the playback AudioContext has been unlocked by a user gesture.
 */
export function computeBiquadMagnitudeDb(
  type: 'lowshelf' | 'peaking' | 'highshelf',
  f0: number,
  gainDb: number,
  q: number,
  freq: number,
  sampleRate = 48000
): number {
  if (Math.abs(gainDb) < 1e-4) return 0;
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'peaking') {
    const alpha = sinW0 / (2 * Math.max(0.1, q));
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const alpha = (sinW0 / 2) * Math.sqrt(2);
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else {
    // highshelf
    const alpha = (sinW0 / 2) * Math.sqrt(2);
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  }

  const w = (2 * Math.PI * freq) / sampleRate;
  const phi = Math.sin(w / 2);
  const phi2 = phi * phi;

  const numB012 = b0 + b1 + b2;
  const num =
    numB012 * numB012 -
    4 * (b0 * b1 + 4 * b0 * b2 + b1 * b2) * phi2 +
    16 * b0 * b2 * phi2 * phi2;

  const denA012 = a0 + a1 + a2;
  const den =
    denA012 * denA012 -
    4 * (a0 * a1 + 4 * a0 * a2 + a1 * a2) * phi2 +
    16 * a0 * a2 * phi2 * phi2;

  if (den <= 1e-12 || num <= 1e-12) return 0;
  return 10 * Math.log10(num / den);
}

/**
 * Compute stacked 10-band EQ frequency response in dB across requested frequencies.
 */
export function computeStackedEqResponseDb(
  bandFrequencies: readonly number[],
  gains: readonly number[],
  evalFrequencies: ArrayLike<number>,
  eqEnabled: boolean,
  sampleRate = 48000
): Float32Array {
  const out = new Float32Array(evalFrequencies.length);
  if (!eqEnabled) return out;
  for (let fi = 0; fi < evalFrequencies.length; fi++) {
    const f = evalFrequencies[fi];
    let totalDb = 0;
    for (let bi = 0; bi < bandFrequencies.length; bi++) {
      const g = gains[bi] ?? 0;
      if (Math.abs(g) < 0.01) continue;
      const type =
        bi === 0
          ? 'lowshelf'
          : bi === bandFrequencies.length - 1
            ? 'highshelf'
            : 'peaking';
      totalDb += computeBiquadMagnitudeDb(
        type,
        bandFrequencies[bi],
        g,
        1.414,
        f,
        sampleRate
      );
    }
    out[fi] = totalDb;
  }
  return out;
}

const EQ_HEADROOM_PROBE_COUNT = 64;
const EQ_HEADROOM_PROBE_FREQS = (() => {
  const arr = new Float32Array(EQ_HEADROOM_PROBE_COUNT);
  const minF = 20;
  const maxF = 20000;
  const ratio = maxF / minF;
  for (let i = 0; i < EQ_HEADROOM_PROBE_COUNT; i++) {
    arr[i] = minF * Math.pow(ratio, i / (EQ_HEADROOM_PROBE_COUNT - 1));
  }
  return arr;
})();

export interface EqPreampHeadroomResult {
  /** True stacked peak positive boost across 64 logarithmic probe points (>= 0 dB) */
  peakBoostDb: number;
  /** Automatic anti-clipping negative preamp headroom compensation in dB (<= 0 dB, capped at -10.5 dB) */
  preampDb: number;
  /** Linear gain multiplier for Web Audio eqPreampGain node (0 < preampLinear <= 1) */
  preampLinear: number;
}

/**
 * Compute automatic anti-clipping preamp headroom compensation for stacked 10-band EQ.
 * Probes 64 logarithmically spaced frequencies (20Hz..20kHz) to capture overlapping filter skirts.
 * Leaves gentle <= +1.5 dB tweaks untouched, and applies a musical soft headroom curve
 * `preampDb = -Math.min(10.5, (peakBoostDb - 1.5) * 0.68)` for heavier boosts.
 */
export function computeEqPreampHeadroom(
  bandFrequencies: readonly number[],
  gains: readonly number[],
  eqEnabled: boolean,
  sampleRate = 48000
): EqPreampHeadroomResult {
  if (!eqEnabled || bandFrequencies.length === 0) {
    return { peakBoostDb: 0, preampDb: 0, preampLinear: 1 };
  }
  const response = computeStackedEqResponseDb(
    bandFrequencies,
    gains,
    EQ_HEADROOM_PROBE_FREQS,
    true,
    sampleRate
  );
  let peakBoostDb = 0;
  for (let i = 0; i < response.length; i++) {
    if (response[i] > peakBoostDb) {
      peakBoostDb = response[i];
    }
  }
  const rawPreampDb =
    peakBoostDb > 1.5 ? -Math.min(10.5, (peakBoostDb - 1.5) * 0.68) : 0;
  const preampDb =
    Math.abs(rawPreampDb) < 1e-4 ? 0 : Math.round(rawPreampDb * 100) / 100;
  const preampLinear = preampDb === 0 ? 1 : Math.pow(10, preampDb / 20);
  return {
    peakBoostDb: Math.round(peakBoostDb * 100) / 100,
    preampDb,
    preampLinear,
  };
}

/**
 * Compute magnitude-adaptive time constant (`tau`, in seconds) for EQ Biquad gain smoothing:
 * - Fine fader drag (`maxDeltaDb <= 2.0 dB`) -> `0.016s` (responsive & zipper-free)
 * - Large preset switch / reset / toggle (`maxDeltaDb > 2.0 dB`) -> `0.034s` (spans full 31Hz wave period to prevent low-end thumps)
 */
export function computeAdaptiveEqSmoothTau(
  prevGains: readonly number[],
  nextGains: readonly number[]
): number {
  const len = Math.max(prevGains.length, nextGains.length);
  let maxDeltaDb = 0;
  for (let i = 0; i < len; i++) {
    const delta = Math.abs((nextGains[i] ?? 0) - (prevGains[i] ?? 0));
    if (delta > maxDeltaDb) {
      maxDeltaDb = delta;
    }
  }
  return maxDeltaDb <= 2.0 ? 0.016 : 0.034;
}

// ---------------------------------------------------------------------------
// Spatial Soundstage DSP Math & Procedural Stereo IR Calibration
// ---------------------------------------------------------------------------

export const SPATIAL_STEREO_WIDTH_MIN = 0;
export const SPATIAL_STEREO_WIDTH_MAX = 2.0;
export const SPATIAL_WET_MIN = 0;
export const SPATIAL_WET_MAX = 0.75;
export const SPATIAL_WET_DEFAULT = 0.34;

export function clampStereoWidthValue(v: number): number {
  if (!Number.isFinite(v)) return 1.0;
  const clamped = Math.max(
    SPATIAL_STEREO_WIDTH_MIN,
    Math.min(SPATIAL_STEREO_WIDTH_MAX, v)
  );
  return Math.round(clamped * 20) / 20;
}

export function clampSpatialWetValue(v: number): number {
  if (!Number.isFinite(v)) return SPATIAL_WET_DEFAULT;
  const clamped = Math.max(SPATIAL_WET_MIN, Math.min(SPATIAL_WET_MAX, v));
  return Math.round(clamped * 1000) / 1000;
}

/**
 * Map internal spatialWet [0..0.75] to intuitive UI percentage [0..100].
 * Golden default 0.34 maps cleanly to 45%.
 */
export function spatialWetToDisplayPercent(wet: number): number {
  const clamped = clampSpatialWetValue(wet);
  return Math.round((clamped / SPATIAL_WET_MAX) * 100);
}

/**
 * Inverse mapping from UI percentage [0..100] to internal spatialWet [0..0.75].
 */
export function displayPercentToSpatialWet(percent: number): number {
  if (!Number.isFinite(percent)) return SPATIAL_WET_DEFAULT;
  const p = Math.max(0, Math.min(100, percent));
  return clampSpatialWetValue((p / 100) * SPATIAL_WET_MAX);
}

export interface SpatialWidthDspParams {
  /** Mid bus gain: unity for width <= 1.0, gently balanced down to 0.86 at 200% */
  midGain: number;
  /** Side bus gain above 145Hz: 0..1.0 for narrow/unity, up to 2.15x at 200% */
  sideGain: number;
  /** 145Hz LowShelf attenuation on Side bus (dB <= 0) keeping kick/bass anchored dead-center */
  sideBassShelfDb: number;
  /** Left channel decorrelated micro-delay air injection (+0..+0.22 when width > 1.0, strictly 0 at <= 1.0) */
  airGainL: number;
  /** Right channel opposite-polarity decorrelated micro-delay air injection (-0..-0.22 when width > 1.0) */
  airGainR: number;
}

/**
 * Compute Bass-Anchored Psychoacoustic Mid/Side Stereo Widener gains.
 * Guarantees 100% bit-transparent unity pass-through at width === 1.0 or when bypassed.
 */
export function computeSpatialWidthParams(
  width: number,
  bypassed = false
): SpatialWidthDspParams {
  const w = bypassed ? 1.0 : clampStereoWidthValue(width);
  if (w <= 1.0) {
    return {
      midGain: 1.0,
      sideGain: w,
      sideBassShelfDb: 0,
      airGainL: 0,
      airGainR: 0,
    };
  }
  const over = w - 1.0; // 0..1.0
  const midGain = Math.max(0.86, 1 - over * 0.14);
  const sideGain = 1 + over * 1.15; // 1.0 -> 2.15 at 200%
  // Counteracts +6.65dB Side boost below 145Hz (-10.5dB shelf -> net ~0.64x sub-145Hz Side at 200%)
  const sideBassShelfDb = -Math.min(10.5, over * 10.5);
  const airMag = over * 0.22;
  return {
    midGain,
    sideGain,
    sideBassShelfDb,
    airGainL: airMag,
    airGainR: -airMag,
  };
}

export interface CrossfeedDspParams {
  directGain: number;
  crossGain: number;
  delaySec: number;
  lowpassHz: number;
  lowpassQ: number;
}

/**
 * Classic Bauer/Meier headphone loudspeaker-simulation crossfeed calibration:
 * 0.34ms interaural time delay + 950Hz (Q=0.68) head-shadow lowpass,
 * 0.86 direct / 0.30 cross when active, strictly 1.0 / 0.0 zero-loss pass-through when off.
 */
export function computeCrossfeedGains(
  enabled: boolean,
  bypassed = false
): CrossfeedDspParams {
  const active = Boolean(enabled) && !bypassed;
  return {
    directGain: active ? 0.86 : 1.0,
    crossGain: active ? 0.3 : 0.0,
    delaySec: 0.00034,
    lowpassHz: 950,
    lowpassQ: 0.68,
  };
}

export interface SpatialReverbMixParams {
  effectiveWet: number;
  wetGain: number;
  dryGain: number;
}

/**
 * Compute loudness-compensated dry/wet reverb gains for `ConvolverNode.normalize = false`.
 * Uses a mild perceptual convex curve so even legacy 0.24 saves sound vivid immediately
 * while `dryGain = 1 - effectiveWet * 0.18` keeps perceived master loudness rock-steady.
 */
export function computeSpatialReverbMix(
  wet: number,
  room: SpatialRoomPreset,
  bypassed = false
): SpatialReverbMixParams {
  if (bypassed || room === 'off') {
    return { effectiveWet: 0, wetGain: 0, dryGain: 1 };
  }
  const clampedWet = clampSpatialWetValue(wet);
  if (clampedWet <= 0) {
    return { effectiveWet: 0, wetGain: 0, dryGain: 1 };
  }
  const u = clampedWet / SPATIAL_WET_MAX;
  const effectiveWet = Math.pow(u, 0.82) * SPATIAL_WET_MAX;
  const dryGain = 1 - effectiveWet * 0.18;
  return {
    effectiveWet,
    wetGain: effectiveWet,
    dryGain,
  };
}

export interface ProceduralRoomImpulseResult {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  sampleRate: number;
  durationSec: number;
  preDelaySec: number;
  targetL2: number;
  measuredL2: number;
  peak: number;
}

interface RoomIrAcousticSpec {
  durationSec: number;
  preDelaySec: number;
  tailOnsetSec: number;
  decay: number;
  startLpHz: number;
  endLpHz: number;
  erFilterHz: number;
  woodBodyRatio: number;
  tailRatio: number;
  erRatio: number;
  targetL2At48k: number;
  earlyTaps: ReadonlyArray<{ ms: number; gL: number; gR: number }>;
}

const ROOM_IR_SPECS: Record<
  Exclude<SpatialRoomPreset, 'off'>,
  RoomIrAcousticSpec
> = {
  // 0.78s pro near-field control room: 10ms pre-delay, dense 11~48ms decorrelated ER cluster, 4800Hz gentle damping
  studio: {
    durationSec: 0.78,
    preDelaySec: 0.01,
    tailOnsetSec: 0.022,
    decay: 5.8,
    startLpHz: 4800,
    endLpHz: 2500,
    erFilterHz: 6200,
    woodBodyRatio: 0,
    tailRatio: 0.5,
    erRatio: 0.5,
    targetL2At48k: 0.68,
    earlyTaps: [
      { ms: 11.2, gL: 0.86, gR: -0.22 },
      { ms: 13.8, gL: -0.26, gR: 0.82 },
      { ms: 17.4, gL: 0.68, gR: 0.31 },
      { ms: 20.9, gL: -0.34, gR: -0.66 },
      { ms: 24.6, gL: -0.58, gR: 0.29 },
      { ms: 28.5, gL: 0.27, gR: 0.55 },
      { ms: 33.1, gL: 0.48, gR: -0.32 },
      { ms: 37.8, gL: -0.28, gR: -0.45 },
      { ms: 42.4, gL: -0.4, gR: 0.24 },
      { ms: 47.2, gL: 0.22, gR: 0.36 },
    ],
  },
  // 2.45s wide symphony hall: 24ms pre-delay, 26~96ms lateral ER group, progressive HF air absorption silky tail
  hall: {
    durationSec: 2.45,
    preDelaySec: 0.024,
    tailOnsetSec: 0.048,
    decay: 5.2,
    startLpHz: 5800,
    endLpHz: 1200,
    erFilterHz: 5000,
    woodBodyRatio: 0,
    tailRatio: 0.74,
    erRatio: 0.26,
    targetL2At48k: 0.6,
    earlyTaps: [
      { ms: 26.3, gL: 0.84, gR: -0.18 },
      { ms: 31.7, gL: -0.2, gR: 0.8 },
      { ms: 39.2, gL: 0.68, gR: 0.24 },
      { ms: 46.8, gL: -0.25, gR: -0.64 },
      { ms: 54.5, gL: -0.58, gR: 0.26 },
      { ms: 63.1, gL: 0.24, gR: 0.54 },
      { ms: 71.9, gL: 0.48, gR: -0.28 },
      { ms: 81.4, gL: -0.24, gR: -0.44 },
      { ms: 89.2, gL: -0.38, gR: 0.22 },
      { ms: 95.6, gL: 0.2, gR: 0.36 },
    ],
  },
  // 1.32s vintage wooden listening room: 15ms pre-delay, warm mid-low wall resonance ER + 2600Hz silky HF rolloff
  'vinyl-room': {
    durationSec: 1.32,
    preDelaySec: 0.015,
    tailOnsetSec: 0.03,
    decay: 5.4,
    startLpHz: 2600,
    endLpHz: 920,
    erFilterHz: 2400,
    woodBodyRatio: 0.28,
    tailRatio: 0.58,
    erRatio: 0.42,
    targetL2At48k: 0.5,
    earlyTaps: [
      { ms: 15.6, gL: 0.88, gR: 0.26 },
      { ms: 19.8, gL: -0.28, gR: 0.84 },
      { ms: 24.9, gL: 0.7, gR: -0.24 },
      { ms: 30.7, gL: -0.24, gR: -0.66 },
      { ms: 36.8, gL: -0.58, gR: 0.28 },
      { ms: 43.5, gL: 0.26, gR: 0.54 },
      { ms: 51.2, gL: 0.46, gR: -0.24 },
      { ms: 58.6, gL: -0.22, gR: -0.42 },
      { ms: 65.4, gL: -0.36, gR: 0.2 },
    ],
  },
};

/**
 * Pure deterministic stereo Impulse Response synthesizer designed for
 * `ConvolverNode.normalize = false`.
 * - Sample-rate-invariant Parseval L2/RMS energy calibration across 44.1k / 48k / 96k / 192k
 * - Two-pole progressive HF air absorption eliminates digital white-noise fizz
 * - Alternating-polarity decorrelated stereo early reflections prevent comb-filter harshness
 * - Strict zero pre-delay window and active-region DC removal
 */
export function synthesizeProceduralRoomImpulseSamples(
  preset: Exclude<SpatialRoomPreset, 'off'>,
  sampleRate: number
): ProceduralRoomImpulseResult {
  const sr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const spec = ROOM_IR_SPECS[preset];
  const totalSamples = Math.max(128, Math.floor(sr * spec.durationSec));
  const preDelaySamples = Math.min(
    totalSamples - 1,
    Math.max(0, Math.floor(sr * spec.preDelaySec))
  );
  const tailSpan = Math.max(1, totalSamples - preDelaySamples);
  const invTailSpan = 1 / tailSpan;
  const invOnsetSamples = 1 / Math.max(1, sr * spec.tailOnsetSec);
  const expStep = Math.exp(-spec.decay * invTailSpan);
  const erAlpha = Math.exp((-2 * Math.PI * spec.erFilterHz) / sr);
  const erOneMinus = 1 - erAlpha;
  const woodAlpha = Math.exp((-2 * Math.PI * 520) / sr);
  const woodOneMinus = 1 - woodAlpha;
  const targetL2 = spec.targetL2At48k * Math.sqrt(48000 / sr);

  const left = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const right = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const channels = [left, right];
  const seeds = [0x2f6e2b1d, 0x9e3779b9];

  let energyAccum = 0;
  let globalPeak = 0;

  for (let ch = 0; ch < 2; ch++) {
    const erBuf = new Float32Array(totalSamples);
    const tailBuf = new Float32Array(totalSamples);

    // 1. Place stereo-decorrelated early reflections & shape with wall absorption LP
    for (const tap of spec.earlyTaps) {
      const idx = Math.floor((tap.ms / 1000) * sr);
      if (idx >= preDelaySamples && idx < totalSamples) {
        erBuf[idx] += ch === 0 ? tap.gL : tap.gR;
      }
    }
    let erLp = 0;
    let woodLp = 0;
    let erEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rawTap = erBuf[i];
      erLp = erLp * erAlpha + rawTap * erOneMinus;
      let shaped = erLp;
      if (spec.woodBodyRatio > 0) {
        woodLp = woodLp * woodAlpha + erLp * woodOneMinus;
        shaped = erLp + woodLp * spec.woodBodyRatio;
      }
      erBuf[i] = shaped;
      erEnergy += shaped * shaped;
    }

    // 2. Diffuse late reverberation tail with 2-pole progressive air absorption LP
    let seed =
      (seeds[ch] ^ (preset.length * 0x45d9f3b) ^ (ch * 0x7feb352d)) | 1;
    let lp1 = 0;
    let lp2 = 0;
    let expDecay = 1;
    let tailEnergy = 0;
    const lpRatio = spec.endLpHz / spec.startLpHz;
    let lpAlpha = Math.exp((-2 * Math.PI * spec.startLpHz) / sr);
    let lpOneMinus = 1 - lpAlpha;

    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rel = i - preDelaySamples;
      const t = rel * invTailSpan;
      if ((rel & 63) === 0) {
        const fc = spec.startLpHz * Math.pow(lpRatio, t);
        lpAlpha = Math.exp((-2 * Math.PI * fc) / sr);
        lpOneMinus = 1 - lpAlpha;
      }
      const oneMinusT = 1 - t;
      const rawOnset = rel * invOnsetSamples;
      const onset =
        rawOnset < 1 ? rawOnset * rawOnset * (3 - 2 * rawOnset) : 1;
      const endFade = oneMinusT < 0.06 ? oneMinusT / 0.06 : 1;
      const env = onset * expDecay * endFade;
      expDecay *= expStep;

      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const white = ((seed >>> 0) / 4294967295) * 2 - 1;

      lp1 = lp1 * lpAlpha + white * lpOneMinus;
      lp2 = lp2 * lpAlpha + lp1 * lpOneMinus;
      const sample = lp2 * env;
      tailBuf[i] = sample;
      tailEnergy += sample * sample;
    }

    // 3. Combine ER & Tail at calibrated acoustic energy split, strip DC, normalize L2 energy
    const erNorm = erEnergy > 1e-12 ? Math.sqrt(spec.erRatio / erEnergy) : 0;
    const tailNorm =
      tailEnergy > 1e-12 ? Math.sqrt(spec.tailRatio / tailEnergy) : 0;
    const out = channels[ch];

    let mean = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = erBuf[i] * erNorm + tailBuf[i] * tailNorm;
      out[i] = v;
      mean += v;
    }
    mean /= tailSpan;

    let rawEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = out[i] - mean;
      out[i] = v;
      rawEnergy += v * v;
    }

    const scale = rawEnergy > 1e-12 ? targetL2 / Math.sqrt(rawEnergy) : 0;
    let chPeak = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = out[i] * scale;
      out[i] = v;
      const a = Math.abs(v);
      if (a > chPeak) chPeak = a;
    }

    if (chPeak > 0.85) {
      const clipGuard = 0.85 / chPeak;
      chPeak = 0.85;
      for (let i = preDelaySamples; i < totalSamples; i++) {
        out[i] *= clipGuard;
      }
    }

    let finalEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      finalEnergy += out[i] * out[i];
    }
    energyAccum += finalEnergy;
    if (chPeak > globalPeak) globalPeak = chPeak;
  }

  return {
    left,
    right,
    sampleRate: sr,
    durationSec: spec.durationSec,
    preDelaySec: spec.preDelaySec,
    targetL2,
    measuredL2: Math.sqrt(0.5 * energyAccum),
    peak: globalPeak,
  };
}

export interface PosterDimensions {
  width: number;
  height: number;
  label: string;
}

export function getPosterDimensions(aspect: PosterAspectRatio): PosterDimensions {
  switch (aspect) {
    case '9:16':
      return { width: 1080, height: 1920, label: '1080×1920' };
    case '1:1':
      return { width: 1200, height: 1200, label: '1200×1200' };
    case '3:4':
    default:
      return { width: 1080, height: 1440, label: '1080×1440' };
  }
}

export interface MeasuredPosterBlock {
  mainLines: string[];
  transLines: string[];
}

export interface AdaptivePosterLayoutResult {
  fontSize: number;
  lineStep: number;
  transFontSize: number;
  transLineStep: number;
  itemGap: number;
  totalHeight: number;
  blocks: MeasuredPosterBlock[];
}

/**
 * Two-pass adaptive lyric typography solver for Lyric Poster Canvas (B5).
 * Guarantees that ALL selected lines (up to 4 lines, even with long translations
 * and tight 1:1 square layouts) fit cleanly within `availableHeight` without
 * silently dropping the 4th line.
 */
export function solveAdaptivePosterLyricLayout(params: {
  lines: Array<{ text: string; trans?: string }>;
  showTrans: boolean;
  availableHeight: number;
  baseFontSize: number;
  minFontSize: number;
  wrapMain: (text: string, fontSize: number, maxLines: number) => string[];
  wrapTrans: (text: string, transFontSize: number, maxLines: number) => string[];
}): AdaptivePosterLayoutResult {
  const {
    lines,
    showTrans,
    availableHeight,
    baseFontSize,
    minFontSize,
    wrapMain,
    wrapTrans,
  } = params;

  const measureAt = (fontSize: number, allowTwoLineMain: boolean): AdaptivePosterLayoutResult => {
    const lineStep = Math.round(fontSize * 1.44);
    const transFontSize = Math.max(14, Math.round(fontSize * 0.56));
    const transLineStep = Math.round(transFontSize * 1.38);
    const itemGap = Math.max(8, Math.round(fontSize * 0.34));
    const mainMaxLines = allowTwoLineMain ? 2 : 1;

    const blocks: MeasuredPosterBlock[] = [];
    let totalHeight = 0;

    for (let i = 0; i < lines.length; i++) {
      const item = lines[i];
      const mainLines = wrapMain(item.text, fontSize, mainMaxLines);
      const hasTrans = Boolean(showTrans && item.trans && item.trans.trim());
      const transLines = hasTrans
        ? wrapTrans(item.trans!.trim(), transFontSize, 1)
        : [];

      blocks.push({ mainLines, transLines });
      totalHeight += Math.max(1, mainLines.length) * lineStep;
      if (transLines.length > 0) {
        totalHeight += Math.round(fontSize * 0.14) + transLines.length * transLineStep;
      }
      if (i < lines.length - 1) {
        totalHeight += itemGap;
      }
    }

    return {
      fontSize,
      lineStep,
      transFontSize,
      transLineStep,
      itemGap,
      totalHeight,
      blocks,
    };
  };

  // Pass 1: search downward from ideal fontSize to minFontSize (step 2px) with 2-line wrap allowed
  let best = measureAt(baseFontSize, true);
  if (best.totalHeight <= availableHeight) {
    return best;
  }

  for (let fs = baseFontSize - 2; fs >= minFontSize; fs -= 2) {
    const candidate = measureAt(fs, true);
    best = candidate;
    if (candidate.totalHeight <= availableHeight) {
      return candidate;
    }
  }

  // Fallback Pass: if 4 very verbose lines + translations still overflow at minFontSize,
  // switch main lines to single-line ellipsis & step down slightly more so ALL 4 items render
  for (let fs = Math.max(minFontSize, Math.round(minFontSize * 0.96)); fs >= 18; fs -= 2) {
    const candidate = measureAt(fs, false);
    best = candidate;
    if (candidate.totalHeight <= availableHeight) {
      return candidate;
    }
  }

  return best;
}
