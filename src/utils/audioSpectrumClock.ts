import { playbackClock } from '../store/playerStore';

export interface LiveBeatInfo {
  /** Seconds elapsed since the most recent detected/tracked beat */
  since: number;
  /** Estimated inter-beat period in seconds (clamped >= 0.25s for JIZURA beat guards) */
  len: number;
  /** Monotonic beat index */
  index: number;
  /** Normalized transient beat pulse in [0, 1] */
  pulse: number;
}

export interface AudioSpectrumClockState {
  /** Sub-bass & kick energy (0..1) */
  bass: number;
  /** Vocal / snare / body mid-band energy (0..1) */
  mid: number;
  /** Hi-hat / shimmer / air high-band energy (0..1) */
  treble: number;
  /** 16 logarithmically-spaced spectrum bands (0..1) */
  bands16: Float32Array;
  /** Exponentially decaying beat onset pulse (0..1) */
  beatPulse: number;
  /** Seconds since last beat onset */
  beatSinceSec: number;
  /** Estimated beat interval in seconds */
  beatLenSec: number;
  /** Monotonic beat counter */
  beatIndex: number;
  /** Overall normalized energy (0..1) */
  energy: number;
  /** Whether real FFT bins have been supplied recently */
  hasLiveBins: boolean;
  /** Timestamp (ms) of the last real FFT bin push */
  lastBinsAtMs: number;
}

const BAND_COUNT = 16;
/** If no real FFT bins arrive within this window, gracefully synthesize from playbackClock.fftEnergy */
const LIVE_BINS_STALE_MS = 220;
const MIN_BEAT_GAP_SEC = 0.25;
const MAX_BEAT_LEN_SEC = 0.92;
const DEFAULT_BEAT_LEN_SEC = 0.5;

const FLUX_HISTORY_SIZE = 24;
const fluxHistory = new Float32Array(FLUX_HISTORY_SIZE);
const scratchRawBands = new Float32Array(BAND_COUNT);
let fluxWriteIdx = 0;
let fluxCount = 0;
let prevBassRaw = 0;
let prevLowMidRaw = 0;
let prevFallbackEnergy = 0;
let lastUpdateMs = 0;
let lastBeatPerfMs = 0;
let fallbackLastSongMs = -1;

/**
 * Zero-rerender multi-band FFT & real-time beat clock shared across theater visuals.
 * - Wave 2 `AudioEngine` feeds raw 256-bin FFT arrays via `updateAudioSpectrumFromBins(bins)`.
 * - Before Wave 2 connects (or when Web Audio AnalyserNode is unavailable), callers invoking
 *   `syncAudioSpectrumFallback()` / `readLiveAudioSpectrum()` seamlessly derive realistic
 *   multi-band & beat transients from `playbackClock.fftEnergy`.
 */
export const audioSpectrumClock: AudioSpectrumClockState = {
  bass: 0,
  mid: 0,
  treble: 0,
  bands16: new Float32Array(BAND_COUNT),
  beatPulse: 0,
  beatSinceSec: 0,
  beatLenSec: DEFAULT_BEAT_LEN_SEC,
  beatIndex: 0,
  energy: 0,
  hasLiveBins: false,
  lastBinsAtMs: 0,
};

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function getNowMs(explicitMs?: number): number {
  if (typeof explicitMs === 'number' && Number.isFinite(explicitMs)) {
    return explicitMs;
  }
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function recordFluxAndDetectBeat(
  flux: number,
  onsetStrength: number,
  nowMs: number,
  dtSec: number,
  playing: boolean
): void {
  if (!playing) {
    audioSpectrumClock.beatPulse *= Math.pow(0.06, dtSec);
    if (audioSpectrumClock.beatPulse < 0.002) {
      audioSpectrumClock.beatPulse = 0;
    }
    return;
  }

  fluxHistory[fluxWriteIdx] = flux;
  fluxWriteIdx = (fluxWriteIdx + 1) % FLUX_HISTORY_SIZE;
  if (fluxCount < FLUX_HISTORY_SIZE) fluxCount += 1;

  let fluxMean = 0;
  for (let i = 0; i < fluxCount; i++) {
    fluxMean += fluxHistory[i];
  }
  fluxMean = fluxCount > 0 ? fluxMean / fluxCount : 0;

  audioSpectrumClock.beatSinceSec += dtSec;

  const sinceLastBeat =
    lastBeatPerfMs > 0
      ? Math.max(0, (nowMs - lastBeatPerfMs) / 1000)
      : Number.POSITIVE_INFINITY;

  const adaptiveThreshold = Math.max(0.032, fluxMean * 1.48 + 0.018);
  const strongOnset =
    flux > adaptiveThreshold &&
    onsetStrength > 0.14 &&
    sinceLastBeat >= MIN_BEAT_GAP_SEC;

  // Gentle soft-beat continuation during steady rhythmic passages so JIZURA beat animations never stall
  const softBeatDue =
    audioSpectrumClock.energy > 0.12 &&
    audioSpectrumClock.beatSinceSec >= audioSpectrumClock.beatLenSec * 1.02 &&
    sinceLastBeat >= MIN_BEAT_GAP_SEC;

  if (strongOnset) {
    if (
      lastBeatPerfMs > 0 &&
      sinceLastBeat >= MIN_BEAT_GAP_SEC &&
      sinceLastBeat <= MAX_BEAT_LEN_SEC * 1.5
    ) {
      // Fold double-time/half-time intervals gently into [0.28, 0.92]
      let candidateLen = sinceLastBeat;
      while (candidateLen > MAX_BEAT_LEN_SEC) candidateLen *= 0.5;
      while (candidateLen < 0.28) candidateLen *= 2;
      audioSpectrumClock.beatLenSec =
        audioSpectrumClock.beatLenSec * 0.72 + candidateLen * 0.28;
    }
    lastBeatPerfMs = nowMs;
    audioSpectrumClock.beatSinceSec = 0;
    audioSpectrumClock.beatIndex += 1;
    audioSpectrumClock.beatPulse = Math.max(
      audioSpectrumClock.beatPulse,
      clamp01(0.58 + onsetStrength * 0.45)
    );
  } else if (softBeatDue) {
    lastBeatPerfMs = nowMs;
    audioSpectrumClock.beatSinceSec =
      audioSpectrumClock.beatSinceSec % Math.max(0.25, audioSpectrumClock.beatLenSec);
    audioSpectrumClock.beatIndex += 1;
    audioSpectrumClock.beatPulse = Math.max(
      audioSpectrumClock.beatPulse,
      clamp01(0.32 + audioSpectrumClock.bass * 0.42)
    );
  } else {
    audioSpectrumClock.beatPulse = clamp01(
      audioSpectrumClock.beatPulse * Math.exp(-dtSec * 7.8)
    );
  }
}

/**
 * Push raw Web Audio `AnalyserNode.getByteFrequencyData(bins)` (typically 128 or 256 bins)
 * or normalized float bins `[0..1]` into the zero-rerender spectrum & beat clock.
 */
export function updateAudioSpectrumFromBins(
  bins: ArrayLike<number>,
  nowMs?: number
): void {
  const len = bins.length;
  if (!len) return;

  const ts = getNowMs(nowMs);
  const wokeFromDormancy =
    audioSpectrumClock.lastBinsAtMs > 0 &&
    ts - audioSpectrumClock.lastBinsAtMs > 500;
  const dtSec =
    lastUpdateMs > 0 ? Math.min(0.1, Math.max(0.001, (ts - lastUpdateMs) / 1000)) : 1 / 60;
  lastUpdateMs = ts;

  // Detect byte (0..255) vs normalized (0..1) input automatically
  let maxSample = 0;
  const probeStep = Math.max(1, Math.floor(len / 32));
  for (let i = 0; i < len; i += probeStep) {
    const v = bins[i];
    if (v > maxSample) maxSample = v;
  }
  const invNorm = maxSample > 1.05 ? 1 / 255 : 1;

  // Logarithmic 16-band aggregation spanning [bin 1 .. bin len-1]
  const usableBins = Math.max(BAND_COUNT, len - 1);
  const minBin = Math.min(1, len - 1);
  const maxBin = len;
  const ratio = maxBin / Math.max(1, minBin);

  const bands = audioSpectrumClock.bands16;
  const rawBands = scratchRawBands;

  for (let b = 0; b < BAND_COUNT; b++) {
    const f0 = b / BAND_COUNT;
    const f1 = (b + 1) / BAND_COUNT;
    let start = Math.floor(minBin * Math.pow(ratio, f0));
    let end = Math.ceil(minBin * Math.pow(ratio, f1));
    if (end <= start) end = start + 1;
    start = Math.max(0, Math.min(usableBins - 1, start));
    end = Math.max(start + 1, Math.min(len, end));

    let sum = 0;
    for (let i = start; i < end; i++) {
      sum += bins[i] * invNorm;
    }
    const avg = sum / Math.max(1, end - start);
    // Slight perceptual treble lift so upper bands stay expressive on real music mixes
    const tilt = 1 + (b / (BAND_COUNT - 1)) * 0.42;
    const shaped = clamp01(Math.pow(avg * tilt * 1.18, 1.08));
    rawBands[b] = shaped;

    const prev = bands[b];
    const alpha = shaped > prev ? Math.min(1, dtSec * 28) : Math.min(1, dtSec * 11);
    bands[b] = prev + (shaped - prev) * alpha;
  }

  const bassRaw =
    rawBands[0] * 0.34 +
    rawBands[1] * 0.32 +
    rawBands[2] * 0.22 +
    rawBands[3] * 0.12;
  const midRaw =
    (rawBands[4] +
      rawBands[5] +
      rawBands[6] +
      rawBands[7] +
      rawBands[8] +
      rawBands[9]) /
    6;
  const trebleRaw =
    (rawBands[10] +
      rawBands[11] +
      rawBands[12] +
      rawBands[13] +
      rawBands[14] +
      rawBands[15]) /
    6;

  const smoothBand = (cur: number, next: number) => {
    const k = next > cur ? Math.min(1, dtSec * 24) : Math.min(1, dtSec * 10);
    return cur + (next - cur) * k;
  };

  audioSpectrumClock.bass = clamp01(smoothBand(audioSpectrumClock.bass, bassRaw));
  audioSpectrumClock.mid = clamp01(smoothBand(audioSpectrumClock.mid, midRaw));
  audioSpectrumClock.treble = clamp01(smoothBand(audioSpectrumClock.treble, trebleRaw));
  audioSpectrumClock.energy = clamp01(
    audioSpectrumClock.bass * 0.46 +
      audioSpectrumClock.mid * 0.36 +
      audioSpectrumClock.treble * 0.18
  );

  // Align flux baseline on wake from background/tray dormancy (>500ms) to avoid false beat flash
  if (wokeFromDormancy) {
    prevBassRaw = bassRaw;
    prevLowMidRaw = midRaw;
  }

  // Half-wave rectified spectral flux weighted toward kick + snare body
  const bassFlux = Math.max(0, bassRaw - prevBassRaw);
  const lowMidFlux = Math.max(0, midRaw - prevLowMidRaw);
  const flux = bassFlux * 0.72 + lowMidFlux * 0.28;
  prevBassRaw = bassRaw;
  prevLowMidRaw = midRaw;

  audioSpectrumClock.hasLiveBins = true;
  audioSpectrumClock.lastBinsAtMs = ts;

  const playing = playbackClock.isPlaying || audioSpectrumClock.energy > 0.02;
  recordFluxAndDetectBeat(flux, Math.max(bassRaw, bassFlux * 2.2), ts, dtSec, playing);
}

/**
 * Fallback helper when Wave 2 multi-bin FFT has not pushed fresh bins yet:
 * smoothly derives realistic 16-band spectrum, bass/mid/treble split, and beat pulses
 * from `playbackClock.fftEnergy` + `playbackClock.currentTimeMs`.
 */
export function syncAudioSpectrumFallback(
  nowMs?: number
): AudioSpectrumClockState {
  const ts = getNowMs(nowMs);
  const playing = playbackClock.isPlaying;
  if (
    playing &&
    audioSpectrumClock.hasLiveBins &&
    ts - audioSpectrumClock.lastBinsAtMs <= LIVE_BINS_STALE_MS
  ) {
    return audioSpectrumClock;
  }

  audioSpectrumClock.hasLiveBins = false;
  const dtSec =
    lastUpdateMs > 0 ? Math.min(0.1, Math.max(0.001, (ts - lastUpdateMs) / 1000)) : 1 / 60;
  lastUpdateMs = ts;

  const bands = audioSpectrumClock.bands16;

  if (!playing) {
    const decay = Math.pow(0.04, dtSec);
    audioSpectrumClock.bass *= decay;
    audioSpectrumClock.mid *= decay;
    audioSpectrumClock.treble *= decay;
    audioSpectrumClock.energy *= decay;
    for (let i = 0; i < BAND_COUNT; i++) {
      bands[i] *= decay;
      if (bands[i] < 0.002) bands[i] = 0;
    }
    if (audioSpectrumClock.bass < 0.002) audioSpectrumClock.bass = 0;
    if (audioSpectrumClock.mid < 0.002) audioSpectrumClock.mid = 0;
    if (audioSpectrumClock.treble < 0.002) audioSpectrumClock.treble = 0;
    if (audioSpectrumClock.energy < 0.002) audioSpectrumClock.energy = 0;
    prevBassRaw = audioSpectrumClock.bass;
    prevLowMidRaw = audioSpectrumClock.mid;
    prevFallbackEnergy = 0;
    recordFluxAndDetectBeat(0, 0, ts, dtSec, false);
    return audioSpectrumClock;
  }

  const songMs = playbackClock.currentTimeMs;
  // Detect large seek/track jump and reset flux baseline cleanly
  if (fallbackLastSongMs >= 0 && Math.abs(songMs - fallbackLastSongMs) > 1500) {
    prevFallbackEnergy = playbackClock.fftEnergy;
    audioSpectrumClock.beatSinceSec = 0;
  }
  fallbackLastSongMs = songMs;

  const e = clamp01(playbackClock.fftEnergy);
  const tSec = songMs * 0.001;
  const deltaE = Math.max(0, e - prevFallbackEnergy);
  prevFallbackEnergy = prevFallbackEnergy * 0.65 + e * 0.35;

  // Synthesize differentiated low / mid / high response anchored to real fftEnergy
  const kickWave = 0.5 + 0.5 * Math.sin(tSec * (Math.PI * 2 / audioSpectrumClock.beatLenSec));
  const midMod = 0.52 + 0.48 * Math.sin(tSec * 3.1 + 0.9);
  const trebleMod = 0.45 + 0.55 * Math.sin(tSec * 6.7 + 2.1);

  const bassTarget = clamp01(e * (0.85 + 0.35 * kickWave) + deltaE * 1.8);
  const midTarget = clamp01(e * (0.68 + 0.42 * midMod) + deltaE * 0.9);
  const trebleTarget = clamp01(e * (0.42 + 0.58 * trebleMod) + deltaE * 1.15);

  const kUp = Math.min(1, dtSec * 22);
  const kDn = Math.min(1, dtSec * 9);
  const blend = (cur: number, nxt: number) => cur + (nxt - cur) * (nxt > cur ? kUp : kDn);

  audioSpectrumClock.bass = clamp01(blend(audioSpectrumClock.bass, bassTarget));
  audioSpectrumClock.mid = clamp01(blend(audioSpectrumClock.mid, midTarget));
  audioSpectrumClock.treble = clamp01(blend(audioSpectrumClock.treble, trebleTarget));
  audioSpectrumClock.energy = clamp01(
    audioSpectrumClock.bass * 0.46 +
      audioSpectrumClock.mid * 0.36 +
      audioSpectrumClock.treble * 0.18
  );

  for (let i = 0; i < BAND_COUNT; i++) {
    const u = i / (BAND_COUNT - 1);
    const bandBase =
      u < 0.25
        ? audioSpectrumClock.bass
        : u < 0.65
          ? audioSpectrumClock.mid
          : audioSpectrumClock.treble;
    // Per-band organic harmonic ripple so 16-band bars look vivid even on fallback energy
    const harmonic =
      0.56 +
      0.44 *
        Math.abs(
          Math.sin(tSec * (2.4 + i * 0.53) + i * 0.77) *
            Math.cos(tSec * (1.1 + i * 0.19) - i * 0.31)
        );
    const target = clamp01(bandBase * (0.48 + harmonic * 0.72));
    bands[i] = blend(bands[i], target);
  }

  recordFluxAndDetectBeat(
    deltaE * 1.45,
    Math.max(bassTarget, deltaE * 2.5),
    ts,
    dtSec,
    true
  );

  return audioSpectrumClock;
}

/**
 * Convenience reader for rAF consumers: automatically uses live 256-bin FFT when present,
 * otherwise smoothly steps the fallback model from `playbackClock.fftEnergy`.
 */
export function readLiveAudioSpectrum(nowMs?: number): AudioSpectrumClockState {
  return syncAudioSpectrumFallback(nowMs);
}

/**
 * Build the `liveBeat` payload consumed by `jizuraCore.js` `renderer.frame()`
 * to awaken all 30+ `env.beat` choreography effects across layouts, backgrounds & decor.
 */
export function getLiveJizuraBeatInfo(nowMs?: number): LiveBeatInfo | null {
  const spec = syncAudioSpectrumFallback(nowMs);
  if (!playbackClock.isPlaying && spec.energy < 0.01) {
    return null;
  }
  return {
    since: Math.max(0, spec.beatSinceSec),
    len: Math.max(0.25, Math.min(1.2, spec.beatLenSec || DEFAULT_BEAT_LEN_SEC)),
    index: spec.beatIndex,
    pulse: clamp01(spec.beatPulse),
  };
}

/** Reset internal beat/spectrum state (useful on song switch or unit tests). */
export function resetAudioSpectrumClock(): void {
  audioSpectrumClock.bass = 0;
  audioSpectrumClock.mid = 0;
  audioSpectrumClock.treble = 0;
  audioSpectrumClock.bands16.fill(0);
  audioSpectrumClock.beatPulse = 0;
  audioSpectrumClock.beatSinceSec = 0;
  audioSpectrumClock.beatLenSec = DEFAULT_BEAT_LEN_SEC;
  audioSpectrumClock.beatIndex = 0;
  audioSpectrumClock.energy = 0;
  audioSpectrumClock.hasLiveBins = false;
  audioSpectrumClock.lastBinsAtMs = 0;
  fluxHistory.fill(0);
  scratchRawBands.fill(0);
  fluxWriteIdx = 0;
  fluxCount = 0;
  prevBassRaw = 0;
  prevLowMidRaw = 0;
  prevFallbackEnergy = 0;
  lastUpdateMs = 0;
  lastBeatPerfMs = 0;
  fallbackLastSongMs = -1;
}
