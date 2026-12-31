/**
 * Physical-Acoustics Procedural Ambient Soundscape Engine
 * 100% offline local synthesis (ZERO external URLs), time-sliced <= 1.6ms per chunk
 * so enabling or switching ambient presets never stalls UI frames.
 *
 * Four physically modeled stereo soundscapes:
 * - rain: 12.0s seamless broadband courtyard rain curtain + ~4,200 micro-droplet patter bed
 *   + dual incommensurate wind-gust LFOs (0.067Hz & 0.173Hz) + 3-type low-Q near-field drops.
 * - ocean: Tri-layer mutually-prime stereo surf (15.7s deep horizon bed + 9.7s left-shore
 *   asymmetric breaker + 13.1s right-shore asymmetric breaker; combined phase period > 33 min)
 *   with ~28% surge climb / ~72% whitewater-foam & receding-sand fizz envelope.
 * - fireplace: 11.0s seamless warm hearth convection + ~1,600 glowing ember sizzle/micro-pops
 *   + dual aperiodic thermal-draft LFOs + sub-ms dry wood-fiber snaps with 320..620Hz wood
 *   cavity resonance & pine-resin spark clusters.
 * - vinyl: 10.8s (exact 6 revolutions @ 33 1/3 RPM) analog turntable plinth warmth (52..115Hz)
 *   + silky groove floor rolling off naturally above 5.2kHz + embedded surface grain
 *   + damped sub-ms bipolar dust micro-ticks.
 */

export type AmbientSoundscapeTrackId = 'rain' | 'ocean' | 'fireplace' | 'vinyl';

export interface StereoPcmBuffer {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  durationSec: number;
  peak: number;
  rms: number;
}

export interface MonoPcmBuffer {
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
  peak: number;
}

export interface AmbientSynthesisOptions {
  /** Override base seed for deterministic testing */
  seed?: number;
  /** Time-slice budget in ms when running asynchronously (default 1.5ms, <= 1.6ms target) */
  sliceBudgetMs?: number;
  /** Whether to yield asynchronously between time slices (default true in async APIs) */
  allowYield?: boolean;
}

export interface AmbientMountCallbacks {
  isAudible: () => boolean;
  onImpulse: (strength: number) => void;
}

export interface MountedAmbientTrackGroup {
  gain: GainNode;
  timers: Set<number>;
  cleanup: () => void;
}

export interface OceanWaveSpec {
  durationSec: number;
  basePan: number;
  sweepPanDelta: number;
  riseRatio: number;
  foamPeakOffset: number;
  bodyCutoffMinHz: number;
  bodyCutoffMaxHz: number;
  foamCutoffMaxHz: number;
  seedOffset: number;
}

export const AMBIENT_TRACK_SPECS = {
  rain: {
    durationSec: 12.0,
    maxSampleRate: 32000,
    microDropletCount: 4200,
    windLfoHzA: 0.067,
    windLfoHzB: 0.173,
    nearDropQRange: [1.35, 2.55] as const,
  },
  ocean: {
    horizonDurationSec: 15.7,
    waveADurationSec: 9.7,
    waveBDurationSec: 13.1,
    maxSampleRate: 24000,
    waveGroupLfoHzA: 0.037,
    waveGroupLfoHzB: 0.029,
  },
  fireplace: {
    durationSec: 11.0,
    maxSampleRate: 32000,
    emberMicroPopCount: 1650,
    convectionLfoHzA: 0.23,
    convectionLfoHzB: 0.61,
  },
  vinyl: {
    rpm: 33 + 1 / 3,
    revolutions: 6,
    durationSec: 10.8, // 6 * 1.8s exact integer 33 1/3 RPM loop
    maxSampleRate: 32000,
    surfaceGrainCount: 280,
    softDustTickCount: 18,
  },
} as const;

export const OCEAN_WAVE_A_SPEC: OceanWaveSpec = {
  durationSec: AMBIENT_TRACK_SPECS.ocean.waveADurationSec,
  basePan: -0.54,
  sweepPanDelta: 0.38,
  riseRatio: 0.27,
  foamPeakOffset: 0.035,
  bodyCutoffMinHz: 135,
  bodyCutoffMaxHz: 690,
  foamCutoffMaxHz: 5600,
  seedOffset: 0x1a2b3c4d,
};

export const OCEAN_WAVE_B_SPEC: OceanWaveSpec = {
  durationSec: AMBIENT_TRACK_SPECS.ocean.waveBDurationSec,
  basePan: 0.56,
  sweepPanDelta: -0.4,
  riseRatio: 0.29,
  foamPeakOffset: 0.032,
  bodyCutoffMinHz: 120,
  bodyCutoffMaxHz: 620,
  foamCutoffMaxHz: 5100,
  seedOffset: 0x5e6f7a8b,
};

const DEFAULT_SLICE_BUDGET_MS = 1.45;
const SAMPLE_SLICE_STEP = 4096;
const GRAIN_SLICE_STEP = 128;

// ---------------------------------------------------------------------------
// 1. Core Deterministic PRNG, Filters, Slicing & Seamless Loop Utilities
// ---------------------------------------------------------------------------

function nowPerfMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function yieldMainThreadSlice(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      window.setTimeout(resolve, 0);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

class XorShift32 {
  private state: number;

  constructor(seed: number) {
    this.state = (seed | 0) || 0x6d2b79f5;
  }

  /** Uniform float in [0, 1) */
  nextUnit(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x;
    return (x >>> 0) / 4294967296;
  }

  /** Uniform float in [-1, 1) */
  nextBipolar(): number {
    return this.nextUnit() * 2 - 1;
  }

  /** Uniform float in [min, max) */
  range(min: number, max: number): number {
    return min + this.nextUnit() * (max - min);
  }
}

class PinkNoiseGenerator {
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private b3 = 0;
  private b4 = 0;
  private b5 = 0;
  private b6 = 0;

  next(white: number): number {
    this.b0 = 0.99886 * this.b0 + white * 0.0555179;
    this.b1 = 0.99332 * this.b1 + white * 0.0750759;
    this.b2 = 0.969 * this.b2 + white * 0.153852;
    this.b3 = 0.8665 * this.b3 + white * 0.3104856;
    this.b4 = 0.55 * this.b4 + white * 0.5329522;
    this.b5 = -0.7616 * this.b5 - white * 0.016898;
    const pink =
      this.b0 +
      this.b1 +
      this.b2 +
      this.b3 +
      this.b4 +
      this.b5 +
      this.b6 +
      white * 0.5362;
    this.b6 = white * 0.115926;
    return pink * 0.115;
  }
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

class BiquadState {
  private z1 = 0;
  private z2 = 0;
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(coeffs: BiquadCoeffs) {
    this.b0 = coeffs.b0;
    this.b1 = coeffs.b1;
    this.b2 = coeffs.b2;
    this.a1 = coeffs.a1;
    this.a2 = coeffs.a2;
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

function clampFilterFreq(fc: number, sampleRate: number): number {
  return Math.max(16, Math.min(sampleRate * 0.44, fc));
}

function designBiquad(
  type: 'lowpass' | 'highpass' | 'bandpass' | 'peaking' | 'lowshelf' | 'highshelf',
  fc: number,
  sampleRate: number,
  q = 0.7071,
  gainDb = 0
): BiquadCoeffs {
  const safeFc = clampFilterFreq(fc, sampleRate);
  const safeQ = Math.max(0.25, Math.min(18, q));
  const w0 = (2 * Math.PI * safeFc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * safeQ);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'lowpass') {
    b0 = (1 - cosW0) * 0.5;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosW0) * 0.5;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'bandpass') {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    const A = Math.pow(10, gainDb / 40);
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const A = Math.pow(10, gainDb / 40);
    const shelfAlpha = (sinW0 * 0.5) * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * shelfAlpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else {
    // highshelf
    const A = Math.pow(10, gainDb / 40);
    const shelfAlpha = (sinW0 * 0.5) * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * shelfAlpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  }

  const invA0 = 1 / a0;
  return {
    b0: b0 * invA0,
    b1: b1 * invA0,
    b2: b2 * invA0,
    a1: a1 * invA0,
    a2: a2 * invA0,
  };
}

function onePoleCoeff(fc: number, sampleRate: number): number {
  const safeFc = clampFilterFreq(fc, sampleRate);
  return 1 - Math.exp((-2 * Math.PI * safeFc) / sampleRate);
}

/**
 * Transparent safety soft-clipper: 100% linear below 0.80, asymptotically bounded < 0.96
 * so synthesized soundscapes never suffer harsh digital clipping (> 0.98).
 */
function softLimitSample(x: number): number {
  const absX = Math.abs(x);
  if (absX <= 0.8) return x;
  const excess = absX - 0.8;
  const limited = 0.8 + 0.16 * Math.tanh(excess / 0.16);
  return x < 0 ? -limited : limited;
}

/**
 * Fold an extended buffer `[0 .. length + fadeLen)` into `[0 .. length)` via
 * equal-power cosine/sine overlap-add. Because `raw[length - 1]` and `raw[length]`
 * are consecutive samples of the exact same continuous signal and `out[0] = raw[length]`,
 * the loop boundary has mathematically ZERO step discontinuity and ZERO -3dB power dip.
 */
function foldEqualPowerSeamlessLoop(
  raw: Float32Array,
  targetLength: number,
  fadeSamples: number
): Float32Array {
  const out = new Float32Array(targetLength);
  const fade = Math.min(
    fadeSamples,
    Math.floor(targetLength * 0.25),
    Math.max(0, raw.length - targetLength)
  );
  for (let i = fade; i < targetLength; i++) {
    out[i] = raw[i];
  }
  const invFade = fade > 0 ? 1 / fade : 0;
  for (let i = 0; i < fade; i++) {
    const angle = i * invFade * (Math.PI * 0.5);
    out[i] = raw[i] * Math.sin(angle) + raw[targetLength + i] * Math.cos(angle);
  }
  return out;
}

/**
 * Equal-power stereo panner gains for pan in [-1, 1].
 */
function equalPowerPanGains(pan: number): { left: number; right: number } {
  const clamped = Math.max(-1, Math.min(1, pan));
  const angle = (clamped + 1) * (Math.PI * 0.25);
  return { left: Math.cos(angle), right: Math.sin(angle) };
}

/**
 * Strip DC offset, calibrate stereo RMS to `targetRms`, and apply transparent soft limiter.
 */
function finalizeStereoBuffer(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  targetRms: number,
  peakCeiling = 0.94
): StereoPcmBuffer {
  const len = left.length;
  let meanL = 0;
  let meanR = 0;
  for (let i = 0; i < len; i++) {
    meanL += left[i];
    meanR += right[i];
  }
  meanL /= Math.max(1, len);
  meanR /= Math.max(1, len);

  let energy = 0;
  for (let i = 0; i < len; i++) {
    const l = left[i] - meanL;
    const r = right[i] - meanR;
    left[i] = l;
    right[i] = r;
    energy += l * l + r * r;
  }

  const rawRms = Math.sqrt(energy / Math.max(1, len * 2));
  const gain = rawRms > 1e-7 ? targetRms / rawRms : 1;

  let peak = 0;
  let finalEnergy = 0;
  for (let i = 0; i < len; i++) {
    let l = softLimitSample(left[i] * gain);
    let r = softLimitSample(right[i] * gain);
    if (l > peakCeiling) l = peakCeiling;
    else if (l < -peakCeiling) l = -peakCeiling;
    if (r > peakCeiling) r = peakCeiling;
    else if (r < -peakCeiling) r = -peakCeiling;
    left[i] = l;
    right[i] = r;
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    finalEnergy += l * l + r * r;
  }

  return {
    left,
    right,
    sampleRate,
    durationSec: len / sampleRate,
    peak,
    rms: Math.sqrt(finalEnergy / Math.max(1, len * 2)),
  };
}

// ---------------------------------------------------------------------------
// 2. Asymmetric Fluid-Dynamics Ocean Envelope Model (Pure Math, Exported for Tests)
// ---------------------------------------------------------------------------

/**
 * C1-smooth periodic asymmetric pulse over phase u in [0, 1).
 * Climbs quickly over `riseRatio` (e.g. 27% of cycle), then recedes gracefully over `1 - riseRatio` (~73%).
 */
export function evaluateAsymmetricWavePulse(
  phase01: number,
  startOffset: number,
  riseRatio: number,
  fallExponent: number
): number {
  const u = ((phase01 - startOffset) % 1 + 1) % 1;
  const rise = Math.max(0.05, Math.min(0.45, riseRatio));
  if (u < rise) {
    const r = u / rise;
    return 0.5 - 0.5 * Math.cos(Math.PI * Math.pow(r, 1.12));
  }
  const f = (u - rise) / (1 - rise);
  const tail = 0.5 + 0.5 * Math.cos(Math.PI * f);
  return Math.pow(tail, fallExponent);
}

export interface OceanPhaseEnvelopes {
  body: number;
  foam: number;
  fizz: number;
  pan: number;
}

export function evaluateOceanWaveEnvelopes(
  phase01: number,
  spec: OceanWaveSpec
): OceanPhaseEnvelopes {
  const bodyPulse = evaluateAsymmetricWavePulse(
    phase01,
    0.02,
    spec.riseRatio,
    1.55
  );
  const foamPulse = evaluateAsymmetricWavePulse(
    phase01,
    0.13,
    Math.max(0.14, spec.riseRatio - 0.09 + spec.foamPeakOffset),
    2.75
  );
  const fizzPulse = evaluateAsymmetricWavePulse(
    phase01,
    0.2,
    0.18,
    1.7
  );
  // Smooth coastal shoreline pan glide: starts toward outer flank, washes slightly inward at break
  const washDrift = evaluateAsymmetricWavePulse(
    phase01,
    0.12,
    0.24,
    1.6
  );
  const pan = Math.max(
    -0.85,
    Math.min(0.85, spec.basePan + spec.sweepPanDelta * washDrift)
  );

  return {
    body: 0.14 + 0.86 * bodyPulse,
    foam: 0.03 + 0.97 * foamPulse,
    fizz: 0.02 + 0.98 * fizzPulse,
    pan,
  };
}

// ---------------------------------------------------------------------------
// 3. Track 1 — Rain (12s Broadband Curtain + 4,200 Micro-Droplet Stereo Patter Bed)
// ---------------------------------------------------------------------------

export async function synthesizeRainBedSamplesAsync(
  sampleRate: number = AMBIENT_TRACK_SPECS.rain.maxSampleRate,
  options: AmbientSynthesisOptions = {}
): Promise<StereoPcmBuffer> {
  const sr = Math.max(16000, Math.round(sampleRate));
  const durationSec = AMBIENT_TRACK_SPECS.rain.durationSec;
  const length = Math.round(sr * durationSec);
  const fadeLen = Math.round(sr * 0.45);
  const rawLen = length + fadeLen;
  const allowYield = options.allowYield ?? true;
  const budgetMs = options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS;
  const baseSeed = options.seed ?? 0x31a9f0c7;

  const rawL = new Float32Array(rawLen);
  const rawR = new Float32Array(rawLen);

  const rngL = new XorShift32(baseSeed ^ 0x9e3779b9);
  const rngR = new XorShift32(baseSeed ^ 0x85ebca6b);
  const rngMid = new XorShift32(baseSeed ^ 0xc2b2ae35);

  const pinkL = new PinkNoiseGenerator();
  const pinkR = new PinkNoiseGenerator();
  const pinkMid = new PinkNoiseGenerator();

  // Broadband natural outdoor rain curtain filters (fresh liquid rain, zero hollow bandpass or AC-vent rumble)
  const hpL = new BiquadState(designBiquad('highpass', 225, sr, 0.62));
  const hpR = new BiquadState(designBiquad('highpass', 225, sr, 0.62));
  const presenceL = new BiquadState(designBiquad('peaking', 1950, sr, 0.55, 2.8));
  const presenceR = new BiquadState(designBiquad('peaking', 1950, sr, 0.55, 2.8));
  const mistL = new BiquadState(designBiquad('peaking', 4400, sr, 0.68, 1.8));
  const mistR = new BiquadState(designBiquad('peaking', 4400, sr, 0.68, 1.8));
  const airRollL = new BiquadState(designBiquad('lowpass', 8600, sr, 0.55));
  const airRollR = new BiquadState(designBiquad('lowpass', 8600, sr, 0.55));
  const airSilkL = new BiquadState(designBiquad('highshelf', 7600, sr, 0.7, -5.0));
  const airSilkR = new BiquadState(designBiquad('highshelf', 7600, sr, 0.7, -5.0));

  // Subtle distant courtyard low-mid cushion (130..380Hz, restrained so rain stays fresh & airy)
  const courtLpL = new BiquadState(designBiquad('lowpass', 380, sr, 0.68));
  const courtLpR = new BiquadState(designBiquad('lowpass', 380, sr, 0.68));
  const courtHpL = new BiquadState(designBiquad('highpass', 130, sr, 0.72));
  const courtHpR = new BiquadState(designBiquad('highpass', 130, sr, 0.72));

  // Smooth integer-cycle slow spatial breeze modulation baked seamlessly into the 12s bed
  const twoPiOverLen = (2 * Math.PI) / length;
  let sliceStart = nowPerfMs();

  for (let offset = 0; offset < rawLen; offset += SAMPLE_SLICE_STEP) {
    const end = Math.min(rawLen, offset + SAMPLE_SLICE_STEP);
    for (let i = offset; i < end; i++) {
      const pMid = pinkMid.next(rngMid.nextBipolar());
      const pL = pinkL.next(rngL.nextBipolar());
      const pR = pinkR.next(rngR.nextBipolar());

      // Natural outdoor acoustic correlation: ~24% shared courtyard ambience + 76% decorrelated stereo rain
      const inL = pL * 0.86 + pMid * 0.28;
      const inR = pR * 0.86 + pMid * 0.28;

      const curtainL = airSilkL.process(
        airRollL.process(mistL.process(presenceL.process(hpL.process(inL))))
      );
      const curtainR = airSilkR.process(
        airRollR.process(mistR.process(presenceR.process(hpR.process(inR))))
      );

      const weightL = courtLpL.process(courtHpL.process(inL));
      const weightR = courtLpR.process(courtHpR.process(inR));

      // Gentle cyclic breeze wash across L/R (1 cycle + 2 cycles + 3 cycles over 12s)
      const ph = i * twoPiOverLen;
      const breezeL =
        1 + 0.08 * Math.sin(ph + 0.4) + 0.045 * Math.sin(2 * ph + 1.9);
      const breezeR =
        1 + 0.08 * Math.sin(ph + 2.1) + 0.045 * Math.sin(3 * ph + 0.6);

      rawL[i] = (curtainL * 0.78 + weightL * 0.1) * breezeL;
      rawR[i] = (curtainR * 0.78 + weightR * 0.1) * breezeR;
    }

    if (allowYield && end < rawLen && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  const outL = foldEqualPowerSeamlessLoop(rawL, length, fadeLen);
  const outR = foldEqualPowerSeamlessLoop(rawR, length, fadeLen);

  // Layer B: Dense circularly-wrapped Micro-Droplet Patter Bed (~4,200 droplets over 12s = ~350 drops/s)
  const dropRng = new XorShift32(baseSeed ^ 0x27d4eb2d);
  const dropCount = AMBIENT_TRACK_SPECS.rain.microDropletCount;
  const maxItdSamples = Math.round(sr * 0.00042);

  for (let dOffset = 0; dOffset < dropCount; dOffset += GRAIN_SLICE_STEP) {
    const dEnd = Math.min(dropCount, dOffset + GRAIN_SLICE_STEP);
    for (let d = dOffset; d < dEnd; d++) {
      // Slightly uneven organic timing with subtle gust clustering
      const basePos = Math.floor(dropRng.nextUnit() * length);
      const isWindowTap = dropRng.nextUnit() < 0.34;
      const pan = dropRng.range(-0.92, 0.92);
      const { left: panL, right: panR } = equalPowerPanGains(pan);
      const itd = Math.round(pan * maxItdSamples);
      const delayL = itd > 0 ? itd : 0;
      const delayR = itd < 0 ? -itd : 0;

      // Distance attenuation (power-law: many distant soft drops, fewer close crisp ones)
      const closeness = Math.pow(dropRng.nextUnit(), 2.25);
      const amp = (0.055 + closeness * 0.44) * (isWindowTap ? 1.08 : 0.96);

      const durSec = isWindowTap
        ? dropRng.range(0.0032, 0.0095)
        : dropRng.range(0.0022, 0.0068);
      const durSamples = Math.max(24, Math.round(sr * durSec));
      const attackSamples = Math.max(3, Math.round(sr * dropRng.range(0.00025, 0.00085)));
      const decayRate = dropRng.range(4.8, 7.2) / durSamples;

      // Broadband low-Q damped splash resonator (zero high-Q metallic ringing!)
      const splashFc = isWindowTap
        ? dropRng.range(1600, 4600)
        : dropRng.range(1350, 6200);
      const splashQ = dropRng.range(1.15, 2.15);
      const splashFilter = new BiquadState(
        designBiquad('bandpass', splashFc, sr, splashQ)
      );

      // Optional warm body thump for windowpane/broad-leaf impact
      const bodyFc = dropRng.range(310, 740);
      const bodyOmega = (2 * Math.PI * bodyFc) / sr;
      const bodyMix = isWindowTap ? dropRng.range(0.18, 0.34) : 0.06;
      const bodyDecay = 8.5 / durSamples;

      let envDecay = 1;
      const decayStep = Math.exp(-decayRate);
      let bodyEnv = 1;
      const bodyStep = Math.exp(-bodyDecay);
      let phase = dropRng.range(0, Math.PI * 2);

      for (let k = 0; k < durSamples; k++) {
        const atk = k < attackSamples ? k / attackSamples : 1;
        const n = dropRng.nextBipolar();
        const splash = splashFilter.process(n) * atk * envDecay;
        const thump =
          bodyMix > 0
            ? Math.sin(phase) * bodyMix * atk * bodyEnv * 0.42
            : 0;
        const sample = (splash + thump) * amp;

        const idxL = (basePos + k + delayL) % length;
        const idxR = (basePos + k + delayR) % length;
        outL[idxL] += sample * panL;
        outR[idxR] += sample * panR;

        envDecay *= decayStep;
        bodyEnv *= bodyStep;
        phase += bodyOmega;
      }
    }

    if (allowYield && dEnd < dropCount && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  return finalizeStereoBuffer(outL, outR, sr, 0.145, 0.92);
}

// ---------------------------------------------------------------------------
// 4. Track 2 — Ocean (Deep Horizon Bed + Dual Mutually-Prime Asymmetric Waves)
// ---------------------------------------------------------------------------

export async function synthesizeOceanHorizonBedSamplesAsync(
  sampleRate: number = AMBIENT_TRACK_SPECS.ocean.maxSampleRate,
  options: AmbientSynthesisOptions = {}
): Promise<StereoPcmBuffer> {
  const sr = Math.max(16000, Math.round(sampleRate));
  const durationSec = AMBIENT_TRACK_SPECS.ocean.horizonDurationSec;
  const length = Math.round(sr * durationSec);
  const fadeLen = Math.round(sr * 0.75);
  const rawLen = length + fadeLen;
  const allowYield = options.allowYield ?? true;
  const budgetMs = options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS;
  const baseSeed = options.seed ?? 0x41c64e6d;

  const rawL = new Float32Array(rawLen);
  const rawR = new Float32Array(rawLen);

  const rngL = new XorShift32(baseSeed ^ 0x517cc1b7);
  const rngR = new XorShift32(baseSeed ^ 0x85ebca6b);
  const pinkL = new PinkNoiseGenerator();
  const pinkR = new PinkNoiseGenerator();

  const brownAlpha = onePoleCoeff(26, sr);
  const hpL = new BiquadState(designBiquad('highpass', 46, sr, 0.65));
  const hpR = new BiquadState(designBiquad('highpass', 46, sr, 0.65));
  const deepLpL = new BiquadState(designBiquad('lowpass', 250, sr, 0.68));
  const deepLpR = new BiquadState(designBiquad('lowpass', 250, sr, 0.68));

  const mistHpL = new BiquadState(designBiquad('highpass', 240, sr, 0.65));
  const mistHpR = new BiquadState(designBiquad('highpass', 240, sr, 0.65));
  const mistLpL = new BiquadState(designBiquad('lowpass', 1800, sr, 0.58));
  const mistLpR = new BiquadState(designBiquad('lowpass', 1800, sr, 0.58));

  let brL = 0;
  let brR = 0;
  const twoPiOverLen = (2 * Math.PI) / length;
  let sliceStart = nowPerfMs();

  for (let offset = 0; offset < rawLen; offset += SAMPLE_SLICE_STEP) {
    const end = Math.min(rawLen, offset + SAMPLE_SLICE_STEP);
    for (let i = offset; i < end; i++) {
      const wL = rngL.nextBipolar();
      const wR = rngR.nextBipolar();
      brL += brownAlpha * (wL - brL);
      brR += brownAlpha * (wR - brR);

      // Gentle shared ocean depth + wide stereo horizon surf mist
      const deepL = deepLpL.process(hpL.process((brL * 0.78 + brR * 0.22) * 4.4));
      const deepR = deepLpR.process(hpR.process((brR * 0.78 + brL * 0.22) * 4.4));

      const mistL = mistLpL.process(mistHpL.process(pinkL.next(wL)));
      const mistR = mistLpR.process(mistHpR.process(pinkR.next(wR)));

      const ph = i * twoPiOverLen;
      const breathL = 1 + 0.12 * Math.sin(ph + 0.3) + 0.06 * Math.sin(2 * ph + 1.4);
      const breathR = 1 + 0.12 * Math.sin(ph + 2.2) + 0.06 * Math.sin(3 * ph + 0.5);

      rawL[i] = (deepL * 0.62 + mistL * 0.38) * breathL;
      rawR[i] = (deepR * 0.62 + mistR * 0.38) * breathR;
    }
    if (allowYield && end < rawLen && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  const outL = foldEqualPowerSeamlessLoop(rawL, length, fadeLen);
  const outR = foldEqualPowerSeamlessLoop(rawR, length, fadeLen);
  return finalizeStereoBuffer(outL, outR, sr, 0.095, 0.75);
}

export async function synthesizeOceanWaveLayerSamplesAsync(
  spec: OceanWaveSpec,
  sampleRate: number = AMBIENT_TRACK_SPECS.ocean.maxSampleRate,
  options: AmbientSynthesisOptions = {}
): Promise<StereoPcmBuffer> {
  const sr = Math.max(16000, Math.round(sampleRate));
  const length = Math.round(sr * spec.durationSec);
  const fadeLen = Math.round(sr * 0.55);
  const rawLen = length + fadeLen;
  const allowYield = options.allowYield ?? true;
  const budgetMs = options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS;
  const baseSeed = (options.seed ?? 0x243f6a88) ^ spec.seedOffset;

  const rawL = new Float32Array(rawLen);
  const rawR = new Float32Array(rawLen);

  const rngA = new XorShift32(baseSeed ^ 0x6c078965);
  const rngB = new XorShift32(baseSeed ^ 0x9e3779b9);
  const pinkA = new PinkNoiseGenerator();
  const pinkB = new PinkNoiseGenerator();

  const brownAlpha = onePoleCoeff(30, sr);
  const bodyHpA = new BiquadState(designBiquad('highpass', 46, sr, 0.68));
  const bodyHpB = new BiquadState(designBiquad('highpass', 46, sr, 0.68));
  const foamHpA = new BiquadState(designBiquad('highpass', 520, sr, 0.62));
  const foamHpB = new BiquadState(designBiquad('highpass', 520, sr, 0.62));
  const fizzHpA = new BiquadState(designBiquad('highpass', 1750, sr, 0.7));
  const fizzHpB = new BiquadState(designBiquad('highpass', 1750, sr, 0.7));
  const fizzLpA = new BiquadState(designBiquad('lowpass', 6200, sr, 0.65));
  const fizzLpB = new BiquadState(designBiquad('lowpass', 6200, sr, 0.65));

  // Unconditionally stable cascaded 1-pole time-varying filters (zero zipper artifacts)
  let brA = 0;
  let brB = 0;
  let bodyLp1A = 0;
  let bodyLp2A = 0;
  let bodyLp1B = 0;
  let bodyLp2B = 0;
  let foamLp1A = 0;
  let foamLp2A = 0;
  let foamLp1B = 0;
  let foamLp2B = 0;

  let sliceStart = nowPerfMs();
  // Control-rate envelope & filter-coeff update every 32 samples (~750Hz) -> ~9x faster, zero stepping
  let envBody = 0.14;
  let envFoam = 0.03;
  let envFizz = 0.02;
  let gBody = onePoleCoeff(spec.bodyCutoffMinHz, sr);
  let gFoam = onePoleCoeff(1150, sr);
  let panL = 0.7071;
  let panR = 0.7071;
  const invLen = 1 / length;

  for (let offset = 0; offset < rawLen; offset += SAMPLE_SLICE_STEP) {
    const end = Math.min(rawLen, offset + SAMPLE_SLICE_STEP);
    for (let i = offset; i < end; i++) {
      if ((i & 31) === 0) {
        const phase01 = (i % length) * invLen;
        const env = evaluateOceanWaveEnvelopes(phase01, spec);
        envBody = env.body;
        envFoam = env.foam;
        envFizz = env.fizz;
        const bodyFc =
          spec.bodyCutoffMinHz +
          (spec.bodyCutoffMaxHz - spec.bodyCutoffMinHz) * envBody;
        const foamFc =
          1200 + (spec.foamCutoffMaxHz - 1200) * Math.pow(envFoam, 0.72);
        gBody = onePoleCoeff(bodyFc, sr);
        gFoam = onePoleCoeff(foamFc, sr);
        const pg = equalPowerPanGains(env.pan);
        panL = pg.left;
        panR = pg.right;
      }

      const wA = rngA.nextBipolar();
      const wB = rngB.nextBipolar();
      brA += brownAlpha * (wA - brA);
      brB += brownAlpha * (wB - brB);

      const pA = pinkA.next(wA);
      const pB = pinkB.next(wB);

      // 1. Swell & rolling body with fluid-coupled cutoff climb/recede
      const bInA = bodyHpA.process(brA * 3.4 + pA * 0.52);
      const bInB = bodyHpB.process(brB * 3.4 + pB * 0.52);
      bodyLp1A += gBody * (bInA - bodyLp1A);
      bodyLp2A += gBody * (bodyLp1A - bodyLp2A);
      bodyLp1B += gBody * (bInB - bodyLp1B);
      bodyLp2B += gBody * (bodyLp1B - bodyLp2B);

      // 2. Breaking whitewater foam burst (broadband 550Hz..5600Hz, brighter at break, darker as it recedes)
      const fInA = foamHpA.process(pA * 0.85 + wA * 0.16);
      const fInB = foamHpB.process(pB * 0.85 + wB * 0.16);
      foamLp1A += gFoam * (fInA - foamLp1A);
      foamLp2A += gFoam * (foamLp1A - foamLp2A);
      foamLp1B += gFoam * (fInB - foamLp1B);
      foamLp2B += gFoam * (foamLp1B - foamLp2B);

      // 3. Delicate receding sand/bubble fizz
      const fizzA = fizzLpA.process(fizzHpA.process(pA * 0.78 + wA * 0.22));
      const fizzB = fizzLpB.process(fizzHpB.process(pB * 0.78 + wB * 0.22));

      const sigA =
        bodyLp2A * envBody * 0.64 +
        foamLp2A * envFoam * 0.88 +
        fizzA * envFizz * 0.24;
      const sigB =
        bodyLp2B * envBody * 0.64 +
        foamLp2B * envFoam * 0.88 +
        fizzB * envFizz * 0.24;

      // Stereo shoreline localization: wave leans toward its shore side while preserving natural width
      rawL[i] = sigA * (0.28 + 0.72 * panL) + sigB * (0.14 * panL);
      rawR[i] = sigB * (0.28 + 0.72 * panR) + sigA * (0.14 * panR);
    }

    if (allowYield && end < rawLen && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  const outL = foldEqualPowerSeamlessLoop(rawL, length, fadeLen);
  const outR = foldEqualPowerSeamlessLoop(rawR, length, fadeLen);

  // Subtle receding shore bubble/pebble micro-effervescence scattered mainly during the backwash phase
  const fizzRng = new XorShift32(baseSeed ^ 0x1b873593);
  const bubbleCount = Math.round(spec.durationSec * 42);
  for (let bOffset = 0; bOffset < bubbleCount; bOffset += GRAIN_SLICE_STEP) {
    const bEnd = Math.min(bubbleCount, bOffset + GRAIN_SLICE_STEP);
    for (let b = bOffset; b < bEnd; b++) {
      // Concentrate micro-bubbles in [0.24 .. 0.84] breaking & receding backwash phase
      const phase01 = (0.24 + Math.pow(fizzRng.nextUnit(), 1.35) * 0.6) % 1;
      const env = evaluateOceanWaveEnvelopes(phase01, spec);
      const pos = Math.floor(phase01 * length);
      const { left: panL, right: panR } = equalPowerPanGains(
        env.pan + fizzRng.range(-0.22, 0.22)
      );

      const durSamples = Math.max(16, Math.round(sr * fizzRng.range(0.0012, 0.0038)));
      const amp = (0.015 + fizzRng.nextUnit() * 0.045) * (0.35 + 0.65 * env.fizz);
      const bp = new BiquadState(
        designBiquad('bandpass', fizzRng.range(1900, 5600), sr, fizzRng.range(1.3, 2.4))
      );
      let dEnv = 1;
      const dStep = Math.exp(-5.5 / durSamples);

      for (let k = 0; k < durSamples; k++) {
        const s = bp.process(fizzRng.nextBipolar()) * dEnv * amp;
        const idx = (pos + k) % length;
        outL[idx] += s * panL;
        outR[idx] += s * panR;
        dEnv *= dStep;
      }
    }
    if (allowYield && bEnd < bubbleCount && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  return finalizeStereoBuffer(outL, outR, sr, 0.125, 0.88);
}

/**
 * Composite dual-wave ocean mix synthesizer (used for standalone PCM inspection & unit tests;
 * live Web Audio graph runs the 3 mutually-prime buffers independently for >33 min non-repetition).
 */
export async function synthesizeOceanCompositeSamplesAsync(
  sampleRate: number = AMBIENT_TRACK_SPECS.ocean.maxSampleRate,
  options: AmbientSynthesisOptions = {}
): Promise<StereoPcmBuffer> {
  const [horizon, waveA, waveB] = await Promise.all([
    synthesizeOceanHorizonBedSamplesAsync(sampleRate, options),
    synthesizeOceanWaveLayerSamplesAsync(OCEAN_WAVE_A_SPEC, sampleRate, options),
    synthesizeOceanWaveLayerSamplesAsync(OCEAN_WAVE_B_SPEC, sampleRate, options),
  ]);

  const len = horizon.left.length;
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);
  const lenA = waveA.left.length;
  const lenB = waveB.left.length;
  const offsetB = Math.floor(lenB * 0.52);

  for (let i = 0; i < len; i++) {
    const idxA = i % lenA;
    const idxB = (i + offsetB) % lenB;
    outL[i] = horizon.left[i] * 0.55 + waveA.left[i % lenA] * 0.72 + waveB.left[idxB] * 0.68;
    outR[i] = horizon.right[i] * 0.55 + waveA.right[idxA] * 0.72 + waveB.right[idxB] * 0.68;
  }

  return finalizeStereoBuffer(outL, outR, horizon.sampleRate, 0.16, 0.92);
}

// ---------------------------------------------------------------------------
// 5. Track 3 — Fireplace (11s Warm Hearth Convection + 1,650 Glowing Ember Sizzles)
// ---------------------------------------------------------------------------

export async function synthesizeFireplaceBedSamplesAsync(
  sampleRate: number = AMBIENT_TRACK_SPECS.fireplace.maxSampleRate,
  options: AmbientSynthesisOptions = {}
): Promise<StereoPcmBuffer> {
  const sr = Math.max(16000, Math.round(sampleRate));
  const durationSec = AMBIENT_TRACK_SPECS.fireplace.durationSec;
  const length = Math.round(sr * durationSec);
  const fadeLen = Math.round(sr * 0.45);
  const rawLen = length + fadeLen;
  const allowYield = options.allowYield ?? true;
  const budgetMs = options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS;
  const baseSeed = options.seed ?? 0x7f4a7c15;

  const rawL = new Float32Array(rawLen);
  const rawR = new Float32Array(rawLen);

  const rngL = new XorShift32(baseSeed ^ 0x1b873593);
  const rngR = new XorShift32(baseSeed ^ 0xcc9e2d51);
  const rngTurb = new XorShift32(baseSeed ^ 0x85ebca6b);
  const pinkL = new PinkNoiseGenerator();
  const pinkR = new PinkNoiseGenerator();

  const brownAlpha = onePoleCoeff(28, sr);
  const turbAlpha = onePoleCoeff(3.4, sr); // Organic 2..6Hz flame-draft convection flicker

  // Warm hearth rumble (65..245Hz, clean & cozy without sub-bass chimney boom)
  const hearthHpL = new BiquadState(designBiquad('highpass', 65, sr, 0.72));
  const hearthHpR = new BiquadState(designBiquad('highpass', 65, sr, 0.72));
  const hearthLpL = new BiquadState(designBiquad('lowpass', 245, sr, 0.7));
  const hearthLpR = new BiquadState(designBiquad('lowpass', 245, sr, 0.7));

  // Cozy wood-cavity warmth & flame-licking air whisper (320..2200Hz)
  const flameBpL = new BiquadState(designBiquad('bandpass', 640, sr, 0.62));
  const flameBpR = new BiquadState(designBiquad('bandpass', 640, sr, 0.62));

  // Continuous fine glowing ember heat-hiss base (2100..7800Hz, intimate & crispy)
  const emberHpL = new BiquadState(designBiquad('highpass', 2100, sr, 0.65));
  const emberHpR = new BiquadState(designBiquad('highpass', 2100, sr, 0.65));
  const emberLpL = new BiquadState(designBiquad('lowpass', 7800, sr, 0.6));
  const emberLpR = new BiquadState(designBiquad('lowpass', 7800, sr, 0.6));

  let brL = 0;
  let brR = 0;
  let turb = 0;
  const twoPiOverLen = (2 * Math.PI) / length;
  let sliceStart = nowPerfMs();

  for (let offset = 0; offset < rawLen; offset += SAMPLE_SLICE_STEP) {
    const end = Math.min(rawLen, offset + SAMPLE_SLICE_STEP);
    for (let i = offset; i < end; i++) {
      const wL = rngL.nextBipolar();
      const wR = rngR.nextBipolar();
      brL += brownAlpha * (wL - brL);
      brR += brownAlpha * (wR - brR);

      // Turbulent convection envelope (chaotic low-rate flicker + slow hearth swell)
      turb += turbAlpha * (rngTurb.nextBipolar() - turb);
      const ph = i * twoPiOverLen;
      const draftEnv =
        0.84 +
        0.11 * Math.sin(2 * ph + 0.5) +
        0.07 * Math.sin(5 * ph + 1.7) +
        Math.max(-0.24, Math.min(0.32, turb * 5.2));

      // Keep hearth bass warm & mostly centered while flame tongues dance subtly across L/R
      const midBrown = (brL + brR) * 0.5;
      const hearthL = hearthLpL.process(hearthHpL.process((midBrown * 0.64 + brL * 0.36) * 4.2));
      const hearthR = hearthLpR.process(hearthHpR.process((midBrown * 0.64 + brR * 0.36) * 4.2));

      const pL = pinkL.next(wL);
      const pR = pinkR.next(wR);
      const flameL = flameBpL.process(pL);
      const flameR = flameBpR.process(pR);

      const sizzleBaseL = emberLpL.process(emberHpL.process(pL));
      const sizzleBaseR = emberLpR.process(emberHpR.process(pR));

      rawL[i] =
        hearthL * draftEnv * 0.62 +
        flameL * (0.24 + Math.max(0, draftEnv - 0.72) * 0.42) +
        sizzleBaseL * 0.145;
      rawR[i] =
        hearthR * draftEnv * 0.62 +
        flameR * (0.24 + Math.max(0, draftEnv - 0.72) * 0.42) +
        sizzleBaseR * 0.145;
    }

    if (allowYield && end < rawLen && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  const outL = foldEqualPowerSeamlessLoop(rawL, length, fadeLen);
  const outR = foldEqualPowerSeamlessLoop(rawR, length, fadeLen);

  // Layer 2: Continuous glowing ember sizzles & tiny sap micro-pops (~1,650 events over 11s)
  const popRng = new XorShift32(baseSeed ^ 0x45d9f3b);
  const popCount = AMBIENT_TRACK_SPECS.fireplace.emberMicroPopCount;

  for (let pOffset = 0; pOffset < popCount; pOffset += GRAIN_SLICE_STEP) {
    const pEnd = Math.min(popCount, pOffset + GRAIN_SLICE_STEP);
    for (let p = pOffset; p < pEnd; p++) {
      const pos = Math.floor(popRng.nextUnit() * length);
      const pan = popRng.range(-0.52, 0.52);
      const { left: panL, right: panR } = equalPowerPanGains(pan);

      const isWoodMicroSnap = popRng.nextUnit() < 0.22;
      const durSec = isWoodMicroSnap
        ? popRng.range(0.0009, 0.0024)
        : popRng.range(0.0006, 0.0036);
      const durSamples = Math.max(12, Math.round(sr * durSec));
      const amp = isWoodMicroSnap
        ? Math.pow(popRng.nextUnit(), 1.8) * 0.58 + 0.08
        : Math.pow(popRng.nextUnit(), 2.2) * 0.24 + 0.025;

      const fc = isWoodMicroSnap
        ? popRng.range(2600, 7600)
        : popRng.range(2200, 8800);
      const q = isWoodMicroSnap ? popRng.range(1.2, 2.2) : popRng.range(1.0, 1.8);
      const bp = new BiquadState(designBiquad('bandpass', fc, sr, q));

      // Warm wood-cavity mini-body (350..620Hz) accompanying micro-snaps
      const bodyLen = isWoodMicroSnap ? Math.round(sr * popRng.range(0.009, 0.017)) : 0;
      const bodyOmega = (2 * Math.PI * popRng.range(350, 620)) / sr;
      const bodyAmp = isWoodMicroSnap ? amp * 0.16 : 0;

      let sEnv = 1;
      const sStep = Math.exp(-5.8 / durSamples);
      const totalSpan = Math.max(durSamples, bodyLen);
      let bEnv = 1;
      const bStep = bodyLen > 0 ? Math.exp(-4.6 / bodyLen) : 0;
      let bPhase = 0;

      for (let k = 0; k < totalSpan; k++) {
        let sample = 0;
        if (k < durSamples) {
          // Sharp bipolar dry-fiber fracture pulse on first 2 samples + crisp noise tail
          const spike = k === 0 ? 0.85 : k === 1 ? -0.55 : popRng.nextBipolar();
          sample += bp.process(spike) * sEnv * amp;
          sEnv *= sStep;
        }
        if (k < bodyLen) {
          sample += Math.sin(bPhase) * bEnv * bodyAmp;
          bEnv *= bStep;
          bPhase += bodyOmega;
        }
        const idx = (pos + k) % length;
        outL[idx] += sample * panL;
        outR[idx] += sample * panR;
      }
    }

    if (allowYield && pEnd < popCount && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  return finalizeStereoBuffer(outL, outR, sr, 0.145, 0.92);
}

// ---------------------------------------------------------------------------
// 6. Track 4 — Vinyl (10.8s = 6 Revs @ 33⅓ RPM Plinth Warmth + Silky Groove + Grain)
// ---------------------------------------------------------------------------

export async function synthesizeVinylBedSamplesAsync(
  sampleRate: number = AMBIENT_TRACK_SPECS.vinyl.maxSampleRate,
  options: AmbientSynthesisOptions = {}
): Promise<StereoPcmBuffer> {
  const sr = Math.max(16000, Math.round(sampleRate));
  const durationSec = AMBIENT_TRACK_SPECS.vinyl.durationSec;
  const length = Math.round(sr * durationSec);
  const fadeLen = Math.round(sr * 0.36);
  const rawLen = length + fadeLen;
  const allowYield = options.allowYield ?? true;
  const budgetMs = options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS;
  const baseSeed = options.seed ?? 0x5f3759df;

  const rawL = new Float32Array(rawLen);
  const rawR = new Float32Array(rawLen);

  const rngL = new XorShift32(baseSeed ^ 0x6d2b79f5);
  const rngR = new XorShift32(baseSeed ^ 0x9e3779b9);
  const rngPlinth = new XorShift32(baseSeed ^ 0x27d4eb2d);

  const pinkL = new PinkNoiseGenerator();
  const pinkR = new PinkNoiseGenerator();
  const brownAlpha = onePoleCoeff(24, sr);

  // Layer 1: Analog Turntable Plinth & Platter Warmth (52Hz..115Hz, gentle 120Hz transition)
  const plinthHp = new BiquadState(designBiquad('highpass', 48, sr, 0.72));
  const plinthLp1 = new BiquadState(designBiquad('lowpass', 120, sr, 0.7));
  const plinthLp2 = new BiquadState(designBiquad('lowpass', 135, sr, 0.65));

  // Layer 2: Silky Diamond Stylus-in-Groove Noise Floor (warm body, smooth >5.2kHz analog rolloff)
  const grooveHpL = new BiquadState(designBiquad('highpass', 130, sr, 0.65));
  const grooveHpR = new BiquadState(designBiquad('highpass', 130, sr, 0.65));
  const grooveWarmL = new BiquadState(designBiquad('lowshelf', 480, sr, 0.7, 2.5));
  const grooveWarmR = new BiquadState(designBiquad('lowshelf', 480, sr, 0.7, 2.5));
  const grooveLpL = new BiquadState(designBiquad('lowpass', 5150, sr, 0.62));
  const grooveLpR = new BiquadState(designBiquad('lowpass', 5150, sr, 0.62));
  const grooveSilkL = new BiquadState(designBiquad('highshelf', 5600, sr, 0.7, -7.5));
  const grooveSilkR = new BiquadState(designBiquad('highshelf', 5600, sr, 0.7, -7.5));

  // Exact 6 revolutions in 10.8s -> 0.5555... Hz (1.8s/rev)
  const revOmega = (2 * Math.PI * AMBIENT_TRACK_SPECS.vinyl.revolutions) / length;
  let plinthBrown = 0;
  let sliceStart = nowPerfMs();

  for (let offset = 0; offset < rawLen; offset += SAMPLE_SLICE_STEP) {
    const end = Math.min(rawLen, offset + SAMPLE_SLICE_STEP);
    for (let i = offset; i < end; i++) {
      const wP = rngPlinth.nextBipolar();
      plinthBrown += brownAlpha * (wP - plinthBrown);

      // Warm platter mechanical floor (52..115Hz) with subtle platter bearing micro-hum
      const revPhase = i * revOmega;
      const bearingBreath = 1 + 0.06 * Math.sin(revPhase + 0.8);
      const plinth =
        plinthLp2.process(plinthLp1.process(plinthHp.process(plinthBrown * 7.8))) *
        bearingBreath;

      const pL = pinkL.next(rngL.nextBipolar());
      const pR = pinkR.next(rngR.nextBipolar());

      // Slight stereo cross-coupling (~18%) like a moving-magnet phono cartridge
      const gInL = pL * 0.9 + pR * 0.18;
      const gInR = pR * 0.9 + pL * 0.18;

      const grooveL = grooveSilkL.process(
        grooveLpL.process(grooveWarmL.process(grooveHpL.process(gInL)))
      );
      const grooveR = grooveSilkR.process(
        grooveLpR.process(grooveWarmR.process(grooveHpR.process(gInR)))
      );

      // Gentle 33 1/3 RPM eccentric groove swish (±8.5% subtle breathing, zero tremolo feel)
      const swishL = 1 + 0.085 * Math.sin(revPhase) + 0.028 * Math.sin(2 * revPhase + 1.1);
      const swishR = 1 + 0.085 * Math.sin(revPhase + 0.22) + 0.028 * Math.sin(2 * revPhase + 1.4);

      // Blend restrained analog plinth warmth (52..115Hz) + silky vinyl groove bed
      rawL[i] = plinth * 0.24 + grooveL * 0.76 * swishL;
      rawR[i] = plinth * 0.24 + grooveR * 0.76 * swishR;
    }

    if (allowYield && end < rawLen && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  const outL = foldEqualPowerSeamlessLoop(rawL, length, fadeLen);
  const outR = foldEqualPowerSeamlessLoop(rawR, length, fadeLen);

  // Layer 3: Subtle PVC surface grain & sub-ms bipolar dust micro-ticks (with tonearm damping)
  const grainRng = new XorShift32(baseSeed ^ 0x165667b1);
  const totalMicroEvents =
    AMBIENT_TRACK_SPECS.vinyl.surfaceGrainCount +
    AMBIENT_TRACK_SPECS.vinyl.softDustTickCount;

  for (let gOffset = 0; gOffset < totalMicroEvents; gOffset += GRAIN_SLICE_STEP) {
    const gEnd = Math.min(totalMicroEvents, gOffset + GRAIN_SLICE_STEP);
    for (let g = gOffset; g < gEnd; g++) {
      const isDustTick = g >= AMBIENT_TRACK_SPECS.vinyl.surfaceGrainCount;
      const pos = Math.floor(grainRng.nextUnit() * length);
      // Groove walls carry L/R slightly independently
      const pan = grainRng.range(-0.55, 0.55);
      const { left: panL, right: panR } = equalPowerPanGains(pan);

      const durSec = isDustTick
        ? grainRng.range(0.00055, 0.00125)
        : grainRng.range(0.00035, 0.00095);
      const durSamples = Math.max(8, Math.round(sr * durSec));
      const polarity = grainRng.nextUnit() < 0.5 ? 1 : -1;
      const amp = isDustTick
        ? grainRng.range(0.16, 0.42)
        : Math.pow(grainRng.nextUnit(), 2.0) * 0.14 + 0.015;

      // Damped stylus transient + soft analog lowpass so ticks are warm, never harsh/spiky
      const tickLp = new BiquadState(
        designBiquad('lowpass', grainRng.range(3600, 5600), sr, 0.72)
      );
      const dampLen = isDustTick ? Math.round(sr * 0.0045) : 0;
      const dampOmega = (2 * Math.PI * grainRng.range(160, 320)) / sr;
      const span = Math.max(durSamples, dampLen);

      let env = 1;
      const step = Math.exp(-5.4 / durSamples);
      let dEnv = 1;
      const dStep = dampLen > 0 ? Math.exp(-4.5 / dampLen) : 0;
      let dPhase = 0;

      for (let k = 0; k < span; k++) {
        let s = 0;
        if (k < durSamples) {
          // Authentic bipolar stylus impulse: positive excursion -> negative recovery -> micro-tail
          const rawPulse =
            k === 0
              ? polarity * 0.9
              : k === 1
                ? -polarity * 0.75
                : k === 2
                  ? polarity * 0.35
                  : grainRng.nextBipolar() * 0.35;
          s += tickLp.process(rawPulse) * env * amp;
          env *= step;
        }
        if (k < dampLen) {
          s += Math.sin(dPhase) * dEnv * amp * 0.12;
          dEnv *= dStep;
          dPhase += dampOmega;
        }
        const idx = (pos + k) % length;
        outL[idx] += s * panL;
        outR[idx] += s * panR;
      }
    }

    if (allowYield && gEnd < totalMicroEvents && nowPerfMs() - sliceStart >= budgetMs) {
      await yieldMainThreadSlice();
      sliceStart = nowPerfMs();
    }
  }

  return finalizeStereoBuffer(outL, outR, sr, 0.095, 0.86);
}

// ---------------------------------------------------------------------------
// 7. Specialized Short Transient Impulse Buffers (Rain / Wood Snap / Vinyl Tick)
// ---------------------------------------------------------------------------

/**
 * Broadband soft raindrop splash burst buffer (used with low-Q filtering in live graph).
 */
export function synthesizeRainSplashBurstSamples(
  sampleRate = 32000,
  seed = 0xa341316c
): MonoPcmBuffer {
  const sr = Math.max(16000, Math.round(sampleRate));
  const durationSec = 0.065;
  const length = Math.max(64, Math.round(sr * durationSec));
  const samples = new Float32Array(length);
  const rng = new XorShift32(seed);
  const lp = new BiquadState(designBiquad('lowpass', 7800, sr, 0.65));

  const attackLen = Math.max(4, Math.round(sr * 0.0007));
  let env = 1;
  const step = Math.exp(-5.8 / length);
  let peak = 0;

  for (let i = 0; i < length; i++) {
    const atk = i < attackLen ? i / attackLen : 1;
    const v = softLimitSample(lp.process(rng.nextBipolar()) * atk * env);
    samples[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    env *= step;
  }
  return { samples, sampleRate: sr, durationSec: length / sr, peak };
}

/**
 * Crisp sub-ms dry wood-fiber fracture burst buffer (sharp initial snap + fast dry decay).
 */
export function synthesizeWoodCrackleBurstSamples(
  sampleRate = 32000,
  seed = 0x91e10da5
): MonoPcmBuffer {
  const sr = Math.max(16000, Math.round(sampleRate));
  const durationSec = 0.036;
  const length = Math.max(64, Math.round(sr * durationSec));
  const samples = new Float32Array(length);
  const rng = new XorShift32(seed);
  const hp = new BiquadState(designBiquad('highpass', 1200, sr, 0.7));

  let fastEnv = 1;
  const fastStep = Math.exp(-1 / Math.max(4, sr * 0.0011)); // ~1.1ms dry snap core
  let tailEnv = 1;
  const tailStep = Math.exp(-1 / Math.max(12, sr * 0.0055));
  let peak = 0;

  for (let i = 0; i < length; i++) {
    const fracture =
      i === 0
        ? 0.95
        : i === 1
          ? -0.78
          : i === 2
            ? 0.42
            : rng.nextBipolar();
    const shaped = hp.process(fracture) * (0.72 * fastEnv + 0.28 * tailEnv);
    const v = softLimitSample(shaped);
    samples[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    fastEnv *= fastStep;
    tailEnv *= tailStep;
  }
  return { samples, sampleRate: sr, durationSec: length / sr, peak };
}

/**
 * Sub-millisecond bipolar vinyl dust tick burst buffer (zero-mean, warm analog rolloff).
 */
export function synthesizeVinylTickBurstSamples(
  sampleRate = 32000,
  seed = 0xd1b54a32
): MonoPcmBuffer {
  const sr = Math.max(16000, Math.round(sampleRate));
  const durationSec = 0.016;
  const length = Math.max(48, Math.round(sr * durationSec));
  const samples = new Float32Array(length);
  const rng = new XorShift32(seed);
  const lp = new BiquadState(designBiquad('lowpass', 5400, sr, 0.72));

  let env = 1;
  const step = Math.exp(-1 / Math.max(3, sr * 0.00075)); // < 1ms tight analog tick
  let mean = 0;

  for (let i = 0; i < length; i++) {
    const impulse =
      i === 0
        ? 0.96
        : i === 1
          ? -0.84
          : i === 2
            ? 0.36
            : i === 3
              ? -0.18
              : rng.nextBipolar() * 0.25;
    const v = lp.process(impulse) * env;
    samples[i] = v;
    mean += v;
    env *= step;
  }

  mean /= length;
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const v = softLimitSample(samples[i] - mean);
    samples[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  return { samples, sampleRate: sr, durationSec: length / sr, peak };
}

/**
 * Unified async sample synthesizer entry point (ideal for testing & tooling).
 */
export async function synthesizeAmbientBedSamplesAsync(
  track: AmbientSoundscapeTrackId,
  sampleRate?: number,
  options: AmbientSynthesisOptions = {}
): Promise<StereoPcmBuffer> {
  switch (track) {
    case 'rain':
      return synthesizeRainBedSamplesAsync(
        sampleRate ?? AMBIENT_TRACK_SPECS.rain.maxSampleRate,
        options
      );
    case 'ocean':
      return synthesizeOceanCompositeSamplesAsync(
        sampleRate ?? AMBIENT_TRACK_SPECS.ocean.maxSampleRate,
        options
      );
    case 'fireplace':
      return synthesizeFireplaceBedSamplesAsync(
        sampleRate ?? AMBIENT_TRACK_SPECS.fireplace.maxSampleRate,
        options
      );
    case 'vinyl':
      return synthesizeVinylBedSamplesAsync(
        sampleRate ?? AMBIENT_TRACK_SPECS.vinyl.maxSampleRate,
        options
      );
  }
}

// ---------------------------------------------------------------------------
// 8. Per-AudioContext WeakMap Cache & Time-Sliced Web Audio Buffer Conversion
// ---------------------------------------------------------------------------

interface AmbientContextBank {
  rainBed?: AudioBuffer;
  rainSplashBurst?: AudioBuffer;
  oceanHorizonBed?: AudioBuffer;
  oceanWaveA?: AudioBuffer;
  oceanWaveB?: AudioBuffer;
  fireplaceBed?: AudioBuffer;
  woodSnapBurst?: AudioBuffer;
  vinylBed?: AudioBuffer;
  vinylTickBurst?: AudioBuffer;
  inflight: Partial<Record<AmbientSoundscapeTrackId, Promise<void>>>;
}

const contextBankCache = new WeakMap<AudioContext, AmbientContextBank>();

function getOrCreateContextBank(ctx: AudioContext): AmbientContextBank {
  let bank = contextBankCache.get(ctx);
  if (!bank) {
    bank = { inflight: {} };
    contextBankCache.set(ctx, bank);
  }
  return bank;
}

function resolveTargetSampleRate(ctx: AudioContext, maxSr: number): number {
  const nativeSr =
    Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;
  return Math.max(16000, Math.min(nativeSr, maxSr));
}

function pcmStereoToAudioBuffer(
  ctx: AudioContext,
  pcm: StereoPcmBuffer
): AudioBuffer {
  let buf: AudioBuffer;
  try {
    buf = ctx.createBuffer(2, pcm.left.length, pcm.sampleRate);
  } catch {
    const fallbackSr =
      Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;
    buf = ctx.createBuffer(2, pcm.left.length, fallbackSr);
  }
  buf.getChannelData(0).set(pcm.left);
  buf.getChannelData(1).set(pcm.right);
  return buf;
}

function pcmMonoToAudioBuffer(
  ctx: AudioContext,
  pcm: MonoPcmBuffer
): AudioBuffer {
  let buf: AudioBuffer;
  try {
    buf = ctx.createBuffer(1, pcm.samples.length, pcm.sampleRate);
  } catch {
    const fallbackSr =
      Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;
    buf = ctx.createBuffer(1, pcm.samples.length, fallbackSr);
  }
  buf.getChannelData(0).set(pcm.samples);
  return buf;
}

export function isAmbientSoundscapeReady(
  ctx: AudioContext,
  track: AmbientSoundscapeTrackId
): boolean {
  const bank = contextBankCache.get(ctx);
  if (!bank) return false;
  switch (track) {
    case 'rain':
      return Boolean(bank.rainBed && bank.rainSplashBurst);
    case 'ocean':
      return Boolean(bank.oceanHorizonBed && bank.oceanWaveA && bank.oceanWaveB);
    case 'fireplace':
      return Boolean(bank.fireplaceBed && bank.woodSnapBurst);
    case 'vinyl':
      return Boolean(bank.vinylBed && bank.vinylTickBurst);
  }
}

export function prepareAmbientSoundscapeTrackAsync(
  ctx: AudioContext,
  track: AmbientSoundscapeTrackId
): Promise<void> {
  if (isAmbientSoundscapeReady(ctx, track)) {
    return Promise.resolve();
  }
  const bank = getOrCreateContextBank(ctx);
  const existing = bank.inflight[track];
  if (existing) return existing;

  const sessionSalt = (Date.now() & 0xffff) * 0x45d9f3b;

  const task = (async () => {
    await yieldMainThreadSlice();
    if (track === 'rain') {
      const sr = resolveTargetSampleRate(ctx, AMBIENT_TRACK_SPECS.rain.maxSampleRate);
      const bedPcm = await synthesizeRainBedSamplesAsync(sr, {
        seed: 0x31a9f0c7 ^ sessionSalt,
        sliceBudgetMs: DEFAULT_SLICE_BUDGET_MS,
        allowYield: true,
      });
      const burstPcm = synthesizeRainSplashBurstSamples(sr, 0xa341316c ^ sessionSalt);
      bank.rainBed = pcmStereoToAudioBuffer(ctx, bedPcm);
      bank.rainSplashBurst = pcmMonoToAudioBuffer(ctx, burstPcm);
    } else if (track === 'ocean') {
      const sr = resolveTargetSampleRate(ctx, AMBIENT_TRACK_SPECS.ocean.maxSampleRate);
      // Synthesize sequentially so main-thread slices never overlap
      const horizonPcm = await synthesizeOceanHorizonBedSamplesAsync(sr, {
        seed: 0x41c64e6d ^ sessionSalt,
        sliceBudgetMs: DEFAULT_SLICE_BUDGET_MS,
        allowYield: true,
      });
      const waveAPcm = await synthesizeOceanWaveLayerSamplesAsync(OCEAN_WAVE_A_SPEC, sr, {
        seed: 0x243f6a88 ^ sessionSalt,
        sliceBudgetMs: DEFAULT_SLICE_BUDGET_MS,
        allowYield: true,
      });
      const waveBPcm = await synthesizeOceanWaveLayerSamplesAsync(OCEAN_WAVE_B_SPEC, sr, {
        seed: 0x73e91b25 ^ sessionSalt,
        sliceBudgetMs: DEFAULT_SLICE_BUDGET_MS,
        allowYield: true,
      });
      bank.oceanHorizonBed = pcmStereoToAudioBuffer(ctx, horizonPcm);
      bank.oceanWaveA = pcmStereoToAudioBuffer(ctx, waveAPcm);
      bank.oceanWaveB = pcmStereoToAudioBuffer(ctx, waveBPcm);
    } else if (track === 'fireplace') {
      const sr = resolveTargetSampleRate(ctx, AMBIENT_TRACK_SPECS.fireplace.maxSampleRate);
      const bedPcm = await synthesizeFireplaceBedSamplesAsync(sr, {
        seed: 0x7f4a7c15 ^ sessionSalt,
        sliceBudgetMs: DEFAULT_SLICE_BUDGET_MS,
        allowYield: true,
      });
      const snapPcm = synthesizeWoodCrackleBurstSamples(sr, 0x91e10da5 ^ sessionSalt);
      bank.fireplaceBed = pcmStereoToAudioBuffer(ctx, bedPcm);
      bank.woodSnapBurst = pcmMonoToAudioBuffer(ctx, snapPcm);
    } else {
      const sr = resolveTargetSampleRate(ctx, AMBIENT_TRACK_SPECS.vinyl.maxSampleRate);
      const bedPcm = await synthesizeVinylBedSamplesAsync(sr, {
        seed: 0x5f3759df ^ sessionSalt,
        sliceBudgetMs: DEFAULT_SLICE_BUDGET_MS,
        allowYield: true,
      });
      const tickPcm = synthesizeVinylTickBurstSamples(sr, 0xd1b54a32 ^ sessionSalt);
      bank.vinylBed = pcmStereoToAudioBuffer(ctx, bedPcm);
      bank.vinylTickBurst = pcmMonoToAudioBuffer(ctx, tickPcm);
    }
  })()
    .catch((err) => {
      throw err;
    })
    .finally(() => {
      if (bank.inflight[track] === task) {
        delete bank.inflight[track];
      }
    });

  bank.inflight[track] = task;
  return task;
}

// ---------------------------------------------------------------------------
// 9. Live Web Audio Track Graphs (Natural Spatial Motion + Organic Transients)
// ---------------------------------------------------------------------------

function scheduleTimeout(fn: () => void, delayMs: number): number {
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    return window.setTimeout(fn, delayMs);
  }
  return setTimeout(fn, delayMs) as unknown as number;
}

function cancelTimeout(id: number): void {
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(id);
  } else {
    clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  }
}

function safeDisconnect(node: AudioNode | null | undefined): void {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // ignore already-disconnected nodes
  }
}

function safeStop(node: AudioScheduledSourceNode | null | undefined): void {
  if (!node) return;
  try {
    node.stop();
  } catch {
    // ignore already-stopped sources
  }
}

function mountRainGraph(
  ctx: AudioContext,
  dest: AudioNode,
  bank: AmbientContextBank,
  callbacks: AmbientMountCallbacks
): MountedAmbientTrackGroup {
  const outGain = ctx.createGain();
  outGain.gain.value = 0.0001;
  outGain.connect(dest);

  const bedSrc = ctx.createBufferSource();
  bedSrc.buffer = bank.rainBed ?? null;
  bedSrc.loop = true;

  // Gentle breeze-responsive air contour (wide natural slope, never narrow hollow bandpass!)
  const breezeFilter = ctx.createBiquadFilter();
  breezeFilter.type = 'lowpass';
  breezeFilter.frequency.value = 6400;
  breezeFilter.Q.value = 0.55;

  const showerGain = ctx.createGain();
  showerGain.gain.value = 0.86;

  // Dual incommensurate slow wind-gust LFOs (0.067Hz & 0.173Hz -> never mechanically repeats!)
  const gustLfoA = ctx.createOscillator();
  gustLfoA.type = 'sine';
  gustLfoA.frequency.value = AMBIENT_TRACK_SPECS.rain.windLfoHzA;

  const gustLfoB = ctx.createOscillator();
  gustLfoB.type = 'sine';
  gustLfoB.frequency.value = AMBIENT_TRACK_SPECS.rain.windLfoHzB;

  const filterModA = ctx.createGain();
  filterModA.gain.value = 950;
  const filterModB = ctx.createGain();
  filterModB.gain.value = 520;

  const gainModA = ctx.createGain();
  gainModA.gain.value = 0.085;
  const gainModB = ctx.createGain();
  gainModB.gain.value = 0.045;

  gustLfoA.connect(filterModA);
  filterModA.connect(breezeFilter.frequency);
  gustLfoB.connect(filterModB);
  filterModB.connect(breezeFilter.frequency);

  gustLfoA.connect(gainModA);
  gainModA.connect(showerGain.gain);
  gustLfoB.connect(gainModB);
  gainModB.connect(showerGain.gain);

  bedSrc.connect(breezeFilter);
  breezeFilter.connect(showerGain);
  showerGain.connect(outGain);

  const randomStartOffset = bank.rainBed
    ? Math.random() * Math.max(0, bank.rainBed.duration - 0.5)
    : 0;
  bedSrc.start(ctx.currentTime, randomStartOffset);
  gustLfoA.start();
  gustLfoB.start();

  const timers = new Set<number>();
  let alive = true;

  const spawnNearFieldDrop = (panCenter?: number, scale = 1.0) => {
    if (!bank.rainSplashBurst) return;
    try {
      const now = ctx.currentTime;
      const roll = Math.random();
      const panVal =
        typeof panCenter === 'number'
          ? Math.max(-0.85, Math.min(0.85, panCenter + (Math.random() - 0.5) * 0.22))
          : (Math.random() * 2 - 1) * 0.78;
      const panner = ctx.createStereoPanner();
      panner.pan.value = panVal;
      panner.connect(outGain);

      if (roll < 0.26) {
        // Type 2: Eave / puddle drop — subtle Minnaert upward bubble glide (650->1150Hz, 14ms) + soft splash
        const bubbleOsc = ctx.createOscillator();
        bubbleOsc.type = 'sine';
        const fStart = 620 + Math.random() * 140;
        const fEnd = 1040 + Math.random() * 260;
        const glideDur = 0.013 + Math.random() * 0.006;
        bubbleOsc.frequency.setValueAtTime(fStart, now);
        bubbleOsc.frequency.exponentialRampToValueAtTime(fEnd, now + glideDur);

        const bubbleEnv = ctx.createGain();
        const bubblePeak = (0.012 + Math.random() * 0.016) * scale;
        bubbleEnv.gain.setValueAtTime(0.0001, now);
        bubbleEnv.gain.linearRampToValueAtTime(bubblePeak, now + 0.0022);
        bubbleEnv.gain.exponentialRampToValueAtTime(0.0001, now + glideDur + 0.006);

        const splash = ctx.createBufferSource();
        splash.buffer = bank.rainSplashBurst;
        const splashBp = ctx.createBiquadFilter();
        splashBp.type = 'bandpass';
        splashBp.frequency.setValueAtTime(2200 + Math.random() * 2100, now);
        splashBp.Q.value = 1.4 + Math.random() * 0.8;

        const splashEnv = ctx.createGain();
        const splashPeak = (0.022 + Math.random() * 0.032) * scale;
        splashEnv.gain.setValueAtTime(0.0001, now);
        splashEnv.gain.linearRampToValueAtTime(splashPeak, now + 0.0012);
        splashEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.012);

        bubbleOsc.connect(bubbleEnv);
        bubbleEnv.connect(panner);
        splash.connect(splashBp);
        splashBp.connect(splashEnv);
        splashEnv.connect(panner);

        callbacks.onImpulse(Math.min(1, (bubblePeak + splashPeak) / 0.055));

        bubbleOsc.start(now);
        bubbleOsc.stop(now + glideDur + 0.012);
        splash.start(now);
        splash.stop(now + 0.018);

        bubbleOsc.onended = () => {
          safeDisconnect(bubbleOsc);
          safeDisconnect(bubbleEnv);
          safeDisconnect(splash);
          safeDisconnect(splashBp);
          safeDisconnect(splashEnv);
          safeDisconnect(panner);
        };
      } else {
        // Type 1: Soft windowpane / broad-leaf diffuse drop (low Q 1.4..2.5 + warm 280..500Hz pane micro-thump)
        const burst = ctx.createBufferSource();
        burst.buffer = bank.rainSplashBurst;

        const splashBp = ctx.createBiquadFilter();
        splashBp.type = 'bandpass';
        splashBp.frequency.setValueAtTime(1450 + Math.random() * 2400, now);
        splashBp.Q.value = 1.4 + Math.random() * 1.1;

        const dur = 0.004 + Math.random() * 0.0065;
        const peak = (0.032 + Math.random() * 0.052) * scale;
        const splashEnv = ctx.createGain();
        splashEnv.gain.setValueAtTime(0.0001, now);
        splashEnv.gain.linearRampToValueAtTime(peak, now + 0.0012);
        splashEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.008);

        // Soft warm glass/leaf low-mid thud (280..500Hz, low Q)
        const bodyBp = ctx.createBiquadFilter();
        bodyBp.type = 'bandpass';
        bodyBp.frequency.setValueAtTime(280 + Math.random() * 220, now);
        bodyBp.Q.value = 1.3;
        const bodyEnv = ctx.createGain();
        bodyEnv.gain.setValueAtTime(0.0001, now);
        bodyEnv.gain.linearRampToValueAtTime(peak * 0.48, now + 0.002);
        bodyEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.016);

        burst.connect(splashBp);
        splashBp.connect(splashEnv);
        splashEnv.connect(panner);

        burst.connect(bodyBp);
        bodyBp.connect(bodyEnv);
        bodyEnv.connect(panner);

        callbacks.onImpulse(Math.min(1, peak / 0.085));

        burst.start(now);
        burst.stop(now + 0.024);
        burst.onended = () => {
          safeDisconnect(burst);
          safeDisconnect(splashBp);
          safeDisconnect(splashEnv);
          safeDisconnect(bodyBp);
          safeDisconnect(bodyEnv);
          safeDisconnect(panner);
        };
      }
    } catch {
      // ignore transient audio errors
    }
  };

  const scheduleNextDrop = () => {
    if (!alive) return;
    const delay = 95 + Math.random() * 240;
    const tid = scheduleTimeout(() => {
      timers.delete(tid);
      if (!alive) return;
      if (callbacks.isAudible()) {
        if (Math.random() < 0.24) {
          // Type 3: Leaf-edge cascading micro-droplet cluster (2..4 drops near same branch azimuth)
          const branchPan = (Math.random() * 2 - 1) * 0.72;
          const count = 2 + Math.floor(Math.random() * 3);
          let accumMs = 0;
          spawnNearFieldDrop(branchPan, 0.88);
          for (let c = 1; c < count; c++) {
            accumMs += 20 + Math.random() * 52;
            const subScale = Math.max(0.45, 0.85 - c * 0.14);
            const subId = scheduleTimeout(() => {
              timers.delete(subId);
              if (alive && callbacks.isAudible()) {
                spawnNearFieldDrop(branchPan, subScale);
              }
            }, accumMs);
            timers.add(subId);
          }
        } else {
          spawnNearFieldDrop();
        }
      }
      scheduleNextDrop();
    }, delay);
    timers.add(tid);
  };
  scheduleNextDrop();

  return {
    gain: outGain,
    timers,
    cleanup: () => {
      alive = false;
      for (const t of timers) cancelTimeout(t);
      timers.clear();
      safeStop(bedSrc);
      safeStop(gustLfoA);
      safeStop(gustLfoB);
      safeDisconnect(bedSrc);
      safeDisconnect(gustLfoA);
      safeDisconnect(gustLfoB);
      safeDisconnect(filterModA);
      safeDisconnect(filterModB);
      safeDisconnect(gainModA);
      safeDisconnect(gainModB);
      safeDisconnect(breezeFilter);
      safeDisconnect(showerGain);
      safeDisconnect(outGain);
    },
  };
}

function mountOceanGraph(
  ctx: AudioContext,
  dest: AudioNode,
  bank: AmbientContextBank,
  callbacks: AmbientMountCallbacks
): MountedAmbientTrackGroup {
  const outGain = ctx.createGain();
  outGain.gain.value = 0.0001;
  outGain.connect(dest);

  // Layer 1: Continuous deep ocean horizon swell bed (15.7s)
  const horizonSrc = ctx.createBufferSource();
  horizonSrc.buffer = bank.oceanHorizonBed ?? null;
  horizonSrc.loop = true;
  const horizonGain = ctx.createGain();
  horizonGain.gain.value = 0.52;

  // Layer 2: Left-biased asymmetric coastal breaker (9.7s)
  const waveASrc = ctx.createBufferSource();
  waveASrc.buffer = bank.oceanWaveA ?? null;
  waveASrc.loop = true;
  const waveAGain = ctx.createGain();
  waveAGain.gain.value = 0.72;

  // Layer 3: Right-biased asymmetric coastal breaker (13.1s)
  const waveBSrc = ctx.createBufferSource();
  waveBSrc.buffer = bank.oceanWaveB ?? null;
  waveBSrc.loop = true;
  const waveBGain = ctx.createGain();
  waveBGain.gain.value = 0.68;

  // Slow wave-group intensity modulation (makes consecutive waves vary naturally in size!)
  const groupLfoA = ctx.createOscillator();
  groupLfoA.type = 'sine';
  groupLfoA.frequency.value = AMBIENT_TRACK_SPECS.ocean.waveGroupLfoHzA;
  const groupModA = ctx.createGain();
  groupModA.gain.value = 0.14;
  groupLfoA.connect(groupModA);
  groupModA.connect(waveAGain.gain);

  const groupLfoB = ctx.createOscillator();
  groupLfoB.type = 'sine';
  groupLfoB.frequency.value = AMBIENT_TRACK_SPECS.ocean.waveGroupLfoHzB;
  const groupModB = ctx.createGain();
  groupModB.gain.value = 0.15;
  groupLfoB.connect(groupModB);
  groupModB.connect(waveBGain.gain);

  // Gentle master coastal air ceiling to keep foam velvety and natural
  const coastalSilk = ctx.createBiquadFilter();
  coastalSilk.type = 'lowpass';
  coastalSilk.frequency.value = 6400;
  coastalSilk.Q.value = 0.55;

  horizonSrc.connect(horizonGain);
  horizonGain.connect(coastalSilk);
  waveASrc.connect(waveAGain);
  waveAGain.connect(coastalSilk);
  waveBSrc.connect(waveBGain);
  waveBGain.connect(coastalSilk);
  coastalSilk.connect(outGain);

  const now = ctx.currentTime;
  const horizonOffset = bank.oceanHorizonBed
    ? Math.random() * Math.max(0, bank.oceanHorizonBed.duration - 0.5)
    : 0;
  // Offset Wave A near climb onset (~0.08) and Wave B in gentle backwash (~0.56) for immediate dual-wave immersion
  const waveAOffset = bank.oceanWaveA ? bank.oceanWaveA.duration * 0.08 : 0;
  const waveBOffset = bank.oceanWaveB ? bank.oceanWaveB.duration * 0.56 : 0;

  horizonSrc.start(now, horizonOffset);
  waveASrc.start(now, waveAOffset);
  waveBSrc.start(now, waveBOffset);
  groupLfoA.start(now);
  groupLfoB.start(now);

  // Sync subtle UI tide-crest telemetry pulses to both breaking wave schedules
  const timers = new Set<number>();
  let alive = true;

  const scheduleCrestPulse = (periodSec: number, initialDelaySec: number, strength: number) => {
    const firstId = scheduleTimeout(() => {
      timers.delete(firstId);
      if (!alive) return;
      if (callbacks.isAudible()) {
        callbacks.onImpulse(strength);
      }
      const repeat = () => {
        if (!alive) return;
        const nextId = scheduleTimeout(() => {
          timers.delete(nextId);
          if (!alive) return;
          if (callbacks.isAudible()) {
            callbacks.onImpulse(strength * (0.75 + Math.random() * 0.25));
          }
          repeat();
        }, Math.round(periodSec * 1000));
        timers.add(nextId);
      };
      repeat();
    }, Math.max(150, Math.round(initialDelaySec * 1000)));
    timers.add(firstId);
  };

  // Wave A breaks around phase 0.30 (0.22 * 9.7s ≈ 2.13s after start)
  scheduleCrestPulse(AMBIENT_TRACK_SPECS.ocean.waveADurationSec, 2.15, 0.78);
  // Wave B breaks around phase 0.31 ((1 - 0.56 + 0.31) * 13.1s ≈ 9.8s after start)
  scheduleCrestPulse(AMBIENT_TRACK_SPECS.ocean.waveBDurationSec, 9.8, 0.66);

  return {
    gain: outGain,
    timers,
    cleanup: () => {
      alive = false;
      for (const t of timers) cancelTimeout(t);
      timers.clear();
      safeStop(horizonSrc);
      safeStop(waveASrc);
      safeStop(waveBSrc);
      safeStop(groupLfoA);
      safeStop(groupLfoB);
      safeDisconnect(horizonSrc);
      safeDisconnect(waveASrc);
      safeDisconnect(waveBSrc);
      safeDisconnect(groupLfoA);
      safeDisconnect(groupLfoB);
      safeDisconnect(groupModA);
      safeDisconnect(groupModB);
      safeDisconnect(horizonGain);
      safeDisconnect(waveAGain);
      safeDisconnect(waveBGain);
      safeDisconnect(coastalSilk);
      safeDisconnect(outGain);
    },
  };
}

function mountFireplaceGraph(
  ctx: AudioContext,
  dest: AudioNode,
  bank: AmbientContextBank,
  callbacks: AmbientMountCallbacks
): MountedAmbientTrackGroup {
  const outGain = ctx.createGain();
  outGain.gain.value = 0.0001;
  outGain.connect(dest);

  const bedSrc = ctx.createBufferSource();
  bedSrc.buffer = bank.fireplaceBed ?? null;
  bedSrc.loop = true;

  // Modulate hearth warmth via lowshelf so crisp baked ember sizzles remain sparkling & unobstructed
  const hearthWarmthShelf = ctx.createBiquadFilter();
  hearthWarmthShelf.type = 'lowshelf';
  hearthWarmthShelf.frequency.value = 235;
  hearthWarmthShelf.gain.value = 1.2;

  const bedGain = ctx.createGain();
  bedGain.gain.value = 0.88;

  // Dual aperiodic thermal-convection LFOs (0.23Hz & 0.61Hz)
  const convLfoA = ctx.createOscillator();
  convLfoA.type = 'sine';
  convLfoA.frequency.value = AMBIENT_TRACK_SPECS.fireplace.convectionLfoHzA;

  const convLfoB = ctx.createOscillator();
  convLfoB.type = 'sine';
  convLfoB.frequency.value = AMBIENT_TRACK_SPECS.fireplace.convectionLfoHzB;

  const shelfModA = ctx.createGain();
  shelfModA.gain.value = 2.0;
  const shelfModB = ctx.createGain();
  shelfModB.gain.value = 1.1;

  const draftGainMod = ctx.createGain();
  draftGainMod.gain.value = 0.075;

  convLfoA.connect(shelfModA);
  shelfModA.connect(hearthWarmthShelf.gain);
  convLfoB.connect(shelfModB);
  shelfModB.connect(hearthWarmthShelf.gain);
  convLfoA.connect(draftGainMod);
  draftGainMod.connect(bedGain.gain);

  bedSrc.connect(hearthWarmthShelf);
  hearthWarmthShelf.connect(bedGain);
  bedGain.connect(outGain);

  const startOffset = bank.fireplaceBed
    ? Math.random() * Math.max(0, bank.fireplaceBed.duration - 0.5)
    : 0;
  bedSrc.start(ctx.currentTime, startOffset);
  convLfoA.start();
  convLfoB.start();

  const timers = new Set<number>();
  let alive = true;

  const spawnWoodCrackleEvent = (
    kind: 'fiber-snap' | 'spark' | 'deep-pop',
    panOverride?: number,
    scale = 1.0
  ) => {
    if (!bank.woodSnapBurst) return;
    try {
      const now = ctx.currentTime;
      const burst = ctx.createBufferSource();
      burst.buffer = bank.woodSnapBurst;

      const panner = ctx.createStereoPanner();
      panner.pan.value =
        typeof panOverride === 'number'
          ? Math.max(-0.54, Math.min(0.54, panOverride + (Math.random() - 0.5) * 0.14))
          : (Math.random() * 2 - 1) * 0.5;
      panner.connect(outGain);

      if (kind === 'spark') {
        // Tiny high-crest pine-resin spark (0.8..2.0ms)
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(3200 + Math.random() * 4800, now);
        bp.Q.value = 1.5 + Math.random() * 1.4;

        const env = ctx.createGain();
        const peak = (0.09 + Math.random() * 0.16) * scale;
        const dur = 0.0014 + Math.random() * 0.0016;
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(peak, now + 0.0003);
        env.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.003);

        burst.connect(bp);
        bp.connect(env);
        env.connect(panner);

        callbacks.onImpulse(Math.min(1, peak / 0.24));

        burst.start(now);
        burst.stop(now + dur + 0.008);
        burst.onended = () => {
          safeDisconnect(burst);
          safeDisconnect(bp);
          safeDisconnect(env);
          safeDisconnect(panner);
        };
      } else {
        // Dry wood fiber snap (0.8..2.5ms crisp peak) + 320..620Hz 18ms wood-cavity warm resonance
        const isDeep = kind === 'deep-pop';
        const snapBp = ctx.createBiquadFilter();
        snapBp.type = 'bandpass';
        snapBp.frequency.setValueAtTime(
          isDeep ? 2200 + Math.random() * 2200 : 2800 + Math.random() * 4200,
          now
        );
        snapBp.Q.value = 1.4 + Math.random() * 1.2;

        const snapPeak = (isDeep ? 0.11 + Math.random() * 0.12 : 0.13 + Math.random() * 0.22) * scale;
        const snapDur = 0.0012 + Math.random() * 0.0015;
        const snapEnv = ctx.createGain();
        snapEnv.gain.setValueAtTime(0.0001, now);
        snapEnv.gain.linearRampToValueAtTime(snapPeak, now + 0.00035);
        snapEnv.gain.exponentialRampToValueAtTime(0.0001, now + snapDur + 0.004);

        // Warm hollow wood cavity resonance (320..620Hz, ~18ms decay)
        const cavityOsc = ctx.createOscillator();
        cavityOsc.type = 'triangle';
        cavityOsc.frequency.setValueAtTime(
          isDeep ? 320 + Math.random() * 140 : 380 + Math.random() * 240,
          now
        );
        const cavityLp = ctx.createBiquadFilter();
        cavityLp.type = 'lowpass';
        cavityLp.frequency.value = 780;

        const cavityEnv = ctx.createGain();
        const cavityPeak = snapPeak * (isDeep ? 0.45 : 0.24);
        const cavityDur = isDeep ? 0.024 : 0.018;
        cavityEnv.gain.setValueAtTime(0.0001, now);
        cavityEnv.gain.linearRampToValueAtTime(cavityPeak, now + 0.0012);
        cavityEnv.gain.exponentialRampToValueAtTime(0.0001, now + cavityDur);

        burst.connect(snapBp);
        snapBp.connect(snapEnv);
        snapEnv.connect(panner);

        cavityOsc.connect(cavityLp);
        cavityLp.connect(cavityEnv);
        cavityEnv.connect(panner);

        callbacks.onImpulse(Math.min(1, snapPeak / 0.28));

        burst.start(now);
        burst.stop(now + 0.014);
        cavityOsc.start(now);
        cavityOsc.stop(now + cavityDur + 0.006);
        cavityOsc.onended = () => {
          safeDisconnect(burst);
          safeDisconnect(snapBp);
          safeDisconnect(snapEnv);
          safeDisconnect(cavityOsc);
          safeDisconnect(cavityLp);
          safeDisconnect(cavityEnv);
          safeDisconnect(panner);
        };
      }
    } catch {
      // ignore transient audio errors
    }
  };

  const scheduleNextCrackle = () => {
    if (!alive) return;
    const delay = 110 + Math.random() * 360;
    const tid = scheduleTimeout(() => {
      timers.delete(tid);
      if (!alive) return;
      if (callbacks.isAudible()) {
        const roll = Math.random();
        if (roll < 0.3) {
          // Pine-resin spark cluster (3..5 rapid sparks from one glowing log spot)
          const logPan = (Math.random() * 2 - 1) * 0.44;
          const count = 3 + Math.floor(Math.random() * 3);
          let accumMs = 0;
          spawnWoodCrackleEvent('spark', logPan, 0.95);
          for (let c = 1; c < count; c++) {
            accumMs += 11 + Math.random() * 36;
            const subScale = Math.max(0.45, 0.9 - c * 0.12);
            const subId = scheduleTimeout(() => {
              timers.delete(subId);
              if (alive && callbacks.isAudible()) {
                spawnWoodCrackleEvent('spark', logPan, subScale);
              }
            }, accumMs);
            timers.add(subId);
          }
        } else if (roll < 0.52) {
          spawnWoodCrackleEvent('deep-pop');
        } else {
          spawnWoodCrackleEvent('fiber-snap');
        }
      }
      scheduleNextCrackle();
    }, delay);
    timers.add(tid);
  };
  scheduleNextCrackle();

  return {
    gain: outGain,
    timers,
    cleanup: () => {
      alive = false;
      for (const t of timers) cancelTimeout(t);
      timers.clear();
      safeStop(bedSrc);
      safeStop(convLfoA);
      safeStop(convLfoB);
      safeDisconnect(bedSrc);
      safeDisconnect(convLfoA);
      safeDisconnect(convLfoB);
      safeDisconnect(shelfModA);
      safeDisconnect(shelfModB);
      safeDisconnect(draftGainMod);
      safeDisconnect(hearthWarmthShelf);
      safeDisconnect(bedGain);
      safeDisconnect(outGain);
    },
  };
}

function mountVinylGraph(
  ctx: AudioContext,
  dest: AudioNode,
  bank: AmbientContextBank,
  callbacks: AmbientMountCallbacks
): MountedAmbientTrackGroup {
  const outGain = ctx.createGain();
  outGain.gain.value = 0.0001;
  outGain.connect(dest);

  const bedSrc = ctx.createBufferSource();
  bedSrc.buffer = bank.vinylBed ?? null;
  bedSrc.loop = true;

  // Silky phono preamp master rolloff (>5.8kHz warm analog ceiling, zero harsh digital hiss)
  const analogCeiling = ctx.createBiquadFilter();
  analogCeiling.type = 'lowpass';
  analogCeiling.frequency.value = 5800;
  analogCeiling.Q.value = 0.6;

  const bedGain = ctx.createGain();
  bedGain.gain.value = 0.68;

  // Ultra-subtle 33 1/3 RPM platter breathing (0.5556Hz)
  const rpmLfo = ctx.createOscillator();
  rpmLfo.type = 'sine';
  rpmLfo.frequency.value = AMBIENT_TRACK_SPECS.vinyl.rpm / 60;
  const rpmDepth = ctx.createGain();
  rpmDepth.gain.value = 0.024;
  rpmLfo.connect(rpmDepth);
  rpmDepth.connect(bedGain.gain);

  bedSrc.connect(analogCeiling);
  analogCeiling.connect(bedGain);
  bedGain.connect(outGain);

  const startOffset = bank.vinylBed
    ? Math.random() * Math.max(0, bank.vinylBed.duration - 0.5)
    : 0;
  bedSrc.start(ctx.currentTime, startOffset);
  rpmLfo.start();

  const timers = new Set<number>();
  let alive = true;

  const spawnVinylMicroTick = (panOverride?: number, scale = 1.0) => {
    if (!bank.vinylTickBurst) return;
    try {
      const now = ctx.currentTime;
      const burst = ctx.createBufferSource();
      burst.buffer = bank.vinylTickBurst;

      // Warm analog click contour (no shrill 7kHz needle spike)
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1950 + Math.random() * 2850, now);
      bp.Q.value = 1.35 + Math.random() * 0.85;

      const peak = (0.04 + Math.random() * 0.095) * scale;
      const dur = 0.0007 + Math.random() * 0.0009; // 0.7..1.6ms authentic micro-tick
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peak, now + 0.00025);
      env.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.0022);

      // Subtle tonearm/cartridge low-mid damping micro-thump (150..290Hz) for analog weight
      const dampLp = ctx.createBiquadFilter();
      dampLp.type = 'bandpass';
      dampLp.frequency.setValueAtTime(160 + Math.random() * 140, now);
      dampLp.Q.value = 1.2;
      const dampEnv = ctx.createGain();
      dampEnv.gain.setValueAtTime(0.0001, now);
      dampEnv.gain.linearRampToValueAtTime(peak * 0.28, now + 0.0008);
      dampEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.0065);

      const panner = ctx.createStereoPanner();
      panner.pan.value =
        typeof panOverride === 'number'
          ? panOverride
          : (Math.random() * 2 - 1) * 0.42;

      burst.connect(bp);
      bp.connect(env);
      env.connect(panner);

      burst.connect(dampLp);
      dampLp.connect(dampEnv);
      dampEnv.connect(panner);

      panner.connect(analogCeiling);

      callbacks.onImpulse(Math.min(1, peak / 0.13));

      burst.start(now);
      burst.stop(now + 0.011);
      burst.onended = () => {
        safeDisconnect(burst);
        safeDisconnect(bp);
        safeDisconnect(env);
        safeDisconnect(dampLp);
        safeDisconnect(dampEnv);
        safeDisconnect(panner);
      };
    } catch {
      // ignore transient audio errors
    }
  };

  const scheduleNextTick = () => {
    if (!alive) return;
    const delay = 360 + Math.random() * 1180;
    const tid = scheduleTimeout(() => {
      timers.delete(tid);
      if (!alive) return;
      if (callbacks.isAudible()) {
        const pan = (Math.random() * 2 - 1) * 0.42;
        spawnVinylMicroTick(pan, 1.0);
        // Occasional soft double-wall dust brush (18..42ms apart)
        if (Math.random() < 0.22) {
          const subId = scheduleTimeout(() => {
            timers.delete(subId);
            if (alive && callbacks.isAudible()) {
              spawnVinylMicroTick(-pan * 0.6, 0.65);
            }
          }, 18 + Math.random() * 26);
          timers.add(subId);
        }
      }
      scheduleNextTick();
    }, delay);
    timers.add(tid);
  };
  scheduleNextTick();

  return {
    gain: outGain,
    timers,
    cleanup: () => {
      alive = false;
      for (const t of timers) cancelTimeout(t);
      timers.clear();
      safeStop(bedSrc);
      safeStop(rpmLfo);
      safeDisconnect(bedSrc);
      safeDisconnect(rpmLfo);
      safeDisconnect(rpmDepth);
      safeDisconnect(analogCeiling);
      safeDisconnect(bedGain);
      safeDisconnect(outGain);
    },
  };
}

export function mountAmbientSoundscapeTrack(
  track: AmbientSoundscapeTrackId,
  ctx: AudioContext,
  dest: AudioNode,
  callbacks: AmbientMountCallbacks
): MountedAmbientTrackGroup {
  const bank = getOrCreateContextBank(ctx);
  switch (track) {
    case 'rain':
      return mountRainGraph(ctx, dest, bank, callbacks);
    case 'ocean':
      return mountOceanGraph(ctx, dest, bank, callbacks);
    case 'fireplace':
      return mountFireplaceGraph(ctx, dest, bank, callbacks);
    case 'vinyl':
      return mountVinylGraph(ctx, dest, bank, callbacks);
  }
}
