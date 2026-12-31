/**
 * Scaiom Studio Audio Engine Service (F3 Dual-Deck + F6 Acoustic DSP)
 * - Dual-Deck Music Signal Chain (Deck A/B -> MixBus -> 30ms Transition Gate ->
 *   External Duck -> 10-Band Biquad EQ -> Spatial DSP [Mid/Side Width + Headphone
 *   Natural Crossfeed + Procedural ConvolverNode Room Reverb] -> Slow RMS/LUFS
 *   Loudness Normalizer -> Perceptual Log Master Volume -> Independent Sleep Master
 *   Gain -> Safety Soft-Limiter -> 256-Bin AnalyserNode -> Destination).
 * - 100% Procedural Local Web Audio 4-Track Ambient White Noise Synthesizer (ZERO external URLs)
 *   with music-playback auto-ducking & live phase/impulse telemetry for UI micro-animations.
 */

import type {
  CustomEqPreset,
  LoudnessMode,
  SpatialRoomPreset,
} from '../types/music';
import {
  SPATIAL_WET_DEFAULT,
  buildEqualPowerFadeCurves,
  clampSpatialWetValue,
  clampStereoWidthValue,
  computeAdaptiveEqSmoothTau,
  computeCrossfeedGains,
  computeEqPreampHeadroom,
  computeLoudnessTargetGain,
  computePerceptualVolume,
  computeSpatialReverbMix,
  computeSpatialWidthParams,
  computeStackedEqResponseDb,
  synthesizeProceduralRoomImpulseSamples,
} from '../utils/audioDspMath';
import { isAmbientSoundscapeReady, mountAmbientSoundscapeTrack, prepareAmbientSoundscapeTrackAsync } from '../utils/ambientSoundscapeEngine';
import {
  CONCERT_ACOUSTIC_PROFILES,
  CONCERT_MODE_DEFAULTS,
  CONCERT_VENUES,
  clampConcertUnit,
  formatConcertSeatLabel,
  isConcertAcousticProfile,
  isConcertVenueId,
  normalizeConcertSettings,
  type ConcertAcousticProfile,
  type ConcertAcousticProfileMeta,
  type ConcertModeSettings,
  type ConcertVenueId,
  type ConcertVenueMeta,
} from '../utils/concertModeEngine';
import {
  clampSeatToVenue,
  getDefaultSeatForVenue,
  resolveConcertSeatTelemetry,
  seatCoordFromLegacyDistance,
  type ConcertSeatCoord,
  type ConcertSeatTelemetry,
} from '../utils/concertSeatGeometry';
import { ConcertWebAudioSubgraph } from '../utils/concertWebAudioGraph';
import { scheduleIdleStorageWrite } from '../utils/stageScenePreset';

export {
  CONCERT_ACOUSTIC_PROFILES,
  CONCERT_MODE_DEFAULTS,
  CONCERT_VENUES,
  formatConcertSeatLabel,
  getDefaultSeatForVenue,
  isConcertAcousticProfile,
  resolveConcertSeatTelemetry,
};
export type {
  ConcertAcousticProfile,
  ConcertAcousticProfileMeta,
  ConcertModeSettings,
  ConcertSeatCoord,
  ConcertSeatTelemetry,
  ConcertVenueId,
  ConcertVenueMeta,
};

export const EQ_FREQUENCIES = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

export const EQ_LABELS = [
  '31',
  '62',
  '125',
  '250',
  '500',
  '1k',
  '2k',
  '4k',
  '8k',
  '16k',
] as const;

import {
  BUILTIN_EQ_PRESETS,
  MAX_CUSTOM_EQ_PRESETS_LIMIT,
  buildEqExportFilename,
  normalizeEqGains10,
  parseEqPresetsFromText,
  sanitizeEqPresetName,
  serializeEqPresetToApoText,
  serializeEqPresetsToJson,
  type BuiltinEqPresetId,
  type EqPreset,
  type EqPresetImportFormat,
} from '../utils/eqPresetCodec';

export type { BuiltinEqPresetId, EqPreset, EqPresetImportFormat };

export type EqPresetId = BuiltinEqPresetId | 'custom' | `custom:${string}`;

export interface EqPresetImportResult {
  ok: boolean;
  format: EqPresetImportFormat | null;
  importedCount: number;
  updatedCount: number;
  appliedPreset: CustomEqPreset | null;
  warnings: string[];
  meta?: string;
  error?: string;
}

export interface EqPresetExportPayload {
  content: string;
  filename: string;
  mimeType: string;
  presetCount: number;
  label: string;
  format: 'json' | 'apo';
}

export const EQ_PRESETS: readonly EqPreset[] = BUILTIN_EQ_PRESETS;

export const SPATIAL_ROOM_PRESETS: readonly Array<{
  id: SpatialRoomPreset;
  name: string;
  desc: string;
}>[number][] = [
  { id: 'off', name: '直通', desc: '关闭空间混响' },
  { id: 'studio', name: '录音棚', desc: '紧致早反射，贴耳清晰' },
  { id: 'hall', name: '音乐厅', desc: '宽广自然堂音与空气延展' },
  { id: 'vinyl-room', name: '黑胶房', desc: '暖木听音室与温润高频' },
];

export const LOUDNESS_MODES: readonly Array<{
  id: LoudnessMode;
  name: string;
  desc: string;
}>[number][] = [
  { id: 'off', name: '关闭', desc: '保留原始动态范围' },
  { id: 'gentle', name: '温和均衡', desc: '慢速对齐 -14.5 LUFS，切歌音量一致' },
  { id: 'night', name: '夜间护耳', desc: '收敛大动态峰值，深夜不突兀' },
];

export type AmbientTrackId = 'rain' | 'ocean' | 'fireplace' | 'vinyl';
export type DeckId = 'A' | 'B';

export interface AmbientTrackMeta {
  id: AmbientTrackId;
  name: string;
  subtitle: string;
  accentHex: string;
}

export const AMBIENT_TRACKS: readonly AmbientTrackMeta[] = [
  {
    id: 'rain',
    name: '雨声',
    subtitle: '细雨落窗',
    accentHex: '#60a5fa',
  },
  {
    id: 'ocean',
    name: '海浪',
    subtitle: '潮汐涌动',
    accentHex: '#2dd4bf',
  },
  {
    id: 'fireplace',
    name: '壁炉',
    subtitle: '柴火微响',
    accentHex: '#fb923c',
  },
  {
    id: 'vinyl',
    name: '黑胶',
    subtitle: '唱针底噪',
    accentHex: '#c084fc',
  },
];

export interface AmbientScenePreset {
  id: string;
  name: string;
  tracks: Partial<Record<AmbientTrackId, number>>;
}

export const AMBIENT_SCENE_PRESETS: readonly AmbientScenePreset[] = [
  {
    id: 'rainy-study',
    name: '雨夜读书',
    tracks: { rain: 0.68, fireplace: 0.36 },
  },
  {
    id: 'midnight-shore',
    name: '深夜听海',
    tracks: { ocean: 0.72, rain: 0.24 },
  },
  {
    id: 'retro-vinyl',
    name: '复古唱片房',
    tracks: { vinyl: 0.56, fireplace: 0.28, rain: 0.26 },
  },
];

export interface AmbientTrackState {
  enabled: boolean;
  volume: number; // 0..1
}

export interface AmbientTelemetryEntry {
  /** Normalized audible activity 0..1 */
  level: number;
  /** Transient impulse intensity 0..1 (raindrops, wood crackles, vinyl pops) */
  pulse: number;
  /** Continuous oscillator/tide phase in radians */
  phase: number;
}

export interface AudioStudioSnapshot {
  eqEnabled: boolean;
  eqPresetId: EqPresetId;
  eqGains: number[]; // length 10, -12..+12
  eqPreampDb: number; // <= 0, automatic anti-clipping preamp headroom in dB
  customEqPresets: CustomEqPreset[];
  musicGraphConnected: boolean;
  masterBypassed: boolean;
  hasActiveDsp: boolean;
  loudnessMode: LoudnessMode;
  spatialRoom: SpatialRoomPreset;
  spatialWet: number; // 0..0.75
  stereoWidth: number; // 0..2.0 (1.0 = original stereo)
  crossfeedEnabled: boolean;
  concertModeEnabled: boolean;
  concertVenue: ConcertVenueId;
  concertProfile: ConcertAcousticProfile;
  concertPresence: number; // 0..1
  concertBassPunch: number; // 0..1
  concertSeatDistance: number; // 0..1
  concertSeatX: number; // -1..1
  concertSeatY: number; // -1..1
  concertCrowdLevel: number; // 0..1
  ambientMasterVolume: number; // 0..1
  ambientMuted: boolean;
  ambientAutoDuck: boolean;
  ambientDuckingActive: boolean;
  ambientTracks: Record<AmbientTrackId, AmbientTrackState>;
  activeAmbientCount: number;
}

const EQ_STORAGE_KEY = 'scaiom:audio-studio-eq-v1';
const CUSTOM_EQ_STORAGE_KEY = 'scaiom:audio-studio-custom-eq-v1';
const DSP_STORAGE_KEY = 'scaiom:audio-studio-dsp-v1';
const CONCERT_STORAGE_KEY = 'scaiom:audio-studio-concert-v1';
const AMBIENT_STORAGE_KEY = 'scaiom:audio-studio-ambient-v1';
const MAX_CUSTOM_EQ_PRESETS = MAX_CUSTOM_EQ_PRESETS_LIMIT;

const DEFAULT_AMBIENT_VOLUMES: Record<AmbientTrackId, number> = {
  rain: 0.62,
  ocean: 0.58,
  fireplace: 0.52,
  vinyl: 0.48,
};

function clampGain(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.round(Math.max(-12, Math.min(12, db)) * 2) / 2;
}

function clampUnit(v: number, fallback = 0.5): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(1, v));
}

function clampStereoWidth(v: number): number {
  return clampStereoWidthValue(v);
}

function clampSpatialWet(v: number): number {
  return clampSpatialWetValue(v);
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext ||
    null
  );
}

/**
 * Apply short equal-power edge crossfade to make a noise buffer loop seamlessly without clicks.
 */
function crossfadeLoopTail(data: Float32Array, fadeSamples: number): void {
  const len = data.length;
  const count = Math.min(fadeSamples, Math.floor(len / 8));
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const endIdx = len - count + i;
    data[endIdx] = data[endIdx] * (1 - t) + data[i] * t;
  }
}

const NOISE_SLICE_BUDGET_MS = 1.6;
const NOISE_SLICE_STEP = 16384;

function yieldNoiseSlice(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined') {
      window.setTimeout(resolve, 0);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function nowPerfMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function createCappedAudioBuffer(
  ctx: AudioContext,
  channels: number,
  seconds: number,
  maxSampleRate: number
): { buffer: AudioBuffer; sampleRate: number; length: number } {
  const nativeSr =
    Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0
      ? ctx.sampleRate
      : 48000;
  const targetSr = Math.max(8000, Math.min(nativeSr, maxSampleRate));
  const targetLen = Math.max(64, Math.floor(targetSr * seconds));
  try {
    const buffer = ctx.createBuffer(channels, targetLen, targetSr);
    return { buffer, sampleRate: targetSr, length: targetLen };
  } catch {
    const fallbackLen = Math.max(64, Math.floor(nativeSr * seconds));
    const buffer = ctx.createBuffer(channels, fallbackLen, nativeSr);
    return { buffer, sampleRate: nativeSr, length: fallbackLen };
  }
}

/**
 * Time-sliced non-blocking stereo Pink Noise AudioBuffer synthesizer (Paul Kellet 7-pole filter).
 * Caps buffer sample rate at 48kHz (avoiding 4x main-thread stalls on 192kHz DACs while Web Audio's
 * native C++ resampler upsamples seamlessly) and yields whenever a slice reaches ~1.6ms.
 */
async function synthesizePinkNoiseBufferAsync(
  ctx: AudioContext,
  seconds = 3.4
): Promise<AudioBuffer> {
  await yieldNoiseSlice();
  const { buffer, sampleRate, length } = createCappedAudioBuffer(
    ctx,
    2,
    seconds,
    48000
  );
  const seeds = [0x6d2b79f5, 0x9e3779b9];
  let sliceStart = nowPerfMs();

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = (seeds[ch] ^ ((Date.now() & 0xffff) * 0x45d9f3b)) | 1;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    for (let offset = 0; offset < length; offset += NOISE_SLICE_STEP) {
      const end = Math.min(length, offset + NOISE_SLICE_STEP);
      for (let i = offset; i < end; i++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const white = ((seed >>> 0) / 2147483647.5) - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        b4 = 0.55 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.016898;
        const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
        b6 = white * 0.115926;
        const scaled = pink * 0.11;
        data[i] = scaled > 1 ? 1 : scaled < -1 ? -1 : scaled;
      }
      if (end < length && nowPerfMs() - sliceStart >= NOISE_SLICE_BUDGET_MS) {
        await yieldNoiseSlice();
        sliceStart = nowPerfMs();
      }
    }
    crossfadeLoopTail(data, Math.floor(sampleRate * 0.08));
  }
  return buffer;
}

/**
 * Time-sliced non-blocking stereo Brown (Red) Noise AudioBuffer synthesizer.
 * Since Ocean (340Hz LP) and Fireplace (205Hz LP) only utilize sub-600Hz energy, capping buffer
 * sample rate at 24kHz (12kHz Nyquist, >20x cutoff) with rate-compensated pole & RMS scaling
 * eliminates >80% of redundant main-thread math with 100% identical acoustic spectrum.
 */
async function synthesizeBrownNoiseBufferAsync(
  ctx: AudioContext,
  seconds = 4.0
): Promise<AudioBuffer> {
  await yieldNoiseSlice();
  const { buffer, sampleRate, length } = createCappedAudioBuffer(
    ctx,
    2,
    seconds,
    24000
  );
  const alpha = 0.024 * (48000 / sampleRate);
  const invDenom = 1 / (1 + alpha);
  const ampScale = 3.1 * Math.sqrt(0.024 / alpha);
  const seeds = [0x517cc1b7, 0x85ebca6b];
  let sliceStart = nowPerfMs();

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = (seeds[ch] ^ ((Date.now() & 0xffff) * 0x27d4eb2d)) | 1;
    let lastOut = 0;
    let sum = 0;

    for (let offset = 0; offset < length; offset += NOISE_SLICE_STEP) {
      const end = Math.min(length, offset + NOISE_SLICE_STEP);
      for (let i = offset; i < end; i++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const white = ((seed >>> 0) / 2147483647.5) - 1;
        lastOut = (lastOut + alpha * white) * invDenom;
        const raw = lastOut * ampScale;
        const clamped = raw > 1 ? 1 : raw < -1 ? -1 : raw;
        data[i] = clamped;
        sum += clamped;
      }
      if (end < length && nowPerfMs() - sliceStart >= NOISE_SLICE_BUDGET_MS) {
        await yieldNoiseSlice();
        sliceStart = nowPerfMs();
      }
    }

    const mean = sum / length;
    if (Math.abs(mean) > 1e-5) {
      for (let i = 0; i < length; i++) {
        const centered = data[i] - mean;
        data[i] = centered > 1 ? 1 : centered < -1 ? -1 : centered;
      }
    }
    crossfadeLoopTail(data, Math.floor(sampleRate * 0.12));
  }
  return buffer;
}

/**
 * Generate short mono transient burst buffer used for organic raindrops, fire crackles, and vinyl dust pops.
 */
function createImpulseNoiseBuffer(
  ctx: AudioContext,
  durationSec = 0.06
): AudioBuffer {
  const length = Math.max(32, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let env = 1;
  const envStep = Math.exp(-6.5 / length);
  let seed = 0xa341316c;
  for (let i = 0; i < length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const white = ((seed >>> 0) / 2147483647.5) - 1;
    data[i] = white * env;
    env *= envStep;
  }
  return buffer;
}

/**
 * 100% Procedural Stereo Impulse Response synthesizer for local ConvolverNode spatial rooms
 * (`ConvolverNode.normalize = false`, exact sample-rate-invariant RMS/L2 energy calibration).
 */
function createProceduralRoomImpulseBuffer(
  ctx: AudioContext,
  preset: Exclude<SpatialRoomPreset, 'off'>
): AudioBuffer {
  const ir = synthesizeProceduralRoomImpulseSamples(preset, ctx.sampleRate);
  const buffer = ctx.createBuffer(2, ir.left.length, ctx.sampleRate);
  buffer.getChannelData(0).set(ir.left);
  buffer.getChannelData(1).set(ir.right);
  return buffer;
}

interface AmbientTrackNodeGroup {
  gain: GainNode;
  timers: Set<number>;
  cleanup: () => void;
}

type StudioListener = () => void;

class AudioStudioController {
  // Persisted & reactive state
  private eqEnabled = false;
  private eqPresetId: EqPresetId = 'flat';
  private eqGains: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  private eqPreampDb = 0;
  private lastAppliedEqGains: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  private customEqPresets: CustomEqPreset[] = [];

  // Session-level non-destructive A/B master bypass (never overwrites persisted storage)
  private masterBypassed = false;

  // Acoustic DSP prefs
  private loudnessMode: LoudnessMode = 'off';
  private spatialRoom: SpatialRoomPreset = 'off';
  private spatialWet = SPATIAL_WET_DEFAULT;
  private stereoWidth = 1.0;
  private crossfeedEnabled = false;

  // Live Concert 5-Stage Physical Acoustics prefs (with 2D venue seat coordinates)
  private concertSettings: ConcertModeSettings =
    this.resolveNormalizedConcertSettings(CONCERT_MODE_DEFAULTS);
  private concertVenuePickedInSession = false;
  private concertProfilePickedInSession = false;

  // Master music volume / sleep / duck state
  private musicLinearVolume = 0.78;
  private musicMuted = false;
  private musicSleepFadeFactor = 1;
  private ambientSleepFadeFactor = 1;
  private externalDuckFactor = 1;
  private musicPlayingState = false;

  // Ambient synthesizer state
  private ambientMasterVolume = 0.72;
  private ambientMuted = false;
  private ambientAutoDuck = false;
  private ambientTracks: Record<AmbientTrackId, AmbientTrackState> = {
    rain: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.rain },
    ocean: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.ocean },
    fireplace: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.fireplace },
    vinyl: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.vinyl },
  };

  // Live ambient telemetry for UI micro-animations
  private ambientPulseState: Record<
    AmbientTrackId,
    { intensity: number; atMs: number }
  > = {
    rain: { intensity: 0, atMs: 0 },
    ocean: { intensity: 0, atMs: 0 },
    fireplace: { intensity: 0, atMs: 0 },
    vinyl: { intensity: 0, atMs: 0 },
  };
  private ambientOceanOriginMs =
    typeof performance !== 'undefined' ? performance.now() : Date.now();

  // Dual-Deck Music Web Audio graph refs
  private musicCtx: AudioContext | null = null;
  private deckGainA: GainNode | null = null;
  private deckGainB: GainNode | null = null;
  private transitionGain: GainNode | null = null;
  private externalDuckGain: GainNode | null = null;
  private eqPreampGain: GainNode | null = null;
  private musicFilters: BiquadFilterNode[] = [];
  private msMidGain: GainNode | null = null;
  private msSideGain: GainNode | null = null;
  private msSideBassAnchor: BiquadFilterNode | null = null;
  private msAirGainL: GainNode | null = null;
  private msAirGainR: GainNode | null = null;
  private cfDirectGainL: GainNode | null = null;
  private cfDirectGainR: GainNode | null = null;
  private crossfeedGainL: GainNode | null = null;
  private crossfeedGainR: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbDryGain: GainNode | null = null;
  private reverbWetGain: GainNode | null = null;
  private reverbSwapTimer: number | null = null;
  private reverbSwapSeq = 0;
  private activeCurveMeta = new WeakMap<
    AudioParam,
    { startTime: number; duration: number; curve: Float32Array }
  >();
  private roomIrCache = new Map<
    Exclude<SpatialRoomPreset, 'off'>,
    AudioBuffer
  >();

  // 7-Stage Deep Binaural Live Concert Web Audio subgraph controller (true zero-phase parallel bypass when off)
  private concertGraph: ConcertWebAudioSubgraph | null = null;

  private loudnessGainNode: GainNode | null = null;
  private musicMasterGain: GainNode | null = null;
  private musicSleepGain: GainNode | null = null;
  private musicLimiter: DynamicsCompressorNode | null = null;
  private musicAnalyser: AnalyserNode | null = null;

  // Loudness metering state
  private timeDomainBuffer: Float32Array<ArrayBuffer> | null = null;
  private smoothedLufsDb = -16;
  private currentLoudnessGainDb = 0;

  // Dedicated procedural ambient synthesizer AudioContext (100% local, zero external URLs)
  private ambientCtx: AudioContext | null = null;
  private ambientMasterGain: GainNode | null = null;
  private ambientDuckGain: GainNode | null = null;
  private ambientSleepGain: GainNode | null = null;
  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;
  private impulseBuffer: AudioBuffer | null = null;
  private pinkBufferPromise: Promise<AudioBuffer> | null = null;
  private brownBufferPromise: Promise<AudioBuffer> | null = null;
  private trackPendingInit = new Set<AmbientTrackId>();
  private trackNodes: Partial<Record<AmbientTrackId, AmbientTrackNodeGroup>> = {};
  private trackCleanupTimers: Partial<Record<AmbientTrackId, number>> = {};
  private suspendTimer: number | null = null;

  // Listeners & memoized snapshot for React useSyncExternalStore
  private listeners = new Set<StudioListener>();
  private snapshot: AudioStudioSnapshot;

  constructor() {
    this.hydrateFromStorage();
    this.eqPreampDb = computeEqPreampHeadroom(
      EQ_FREQUENCIES,
      this.eqGains,
      this.eqEnabled,
      48000
    ).preampDb;
    this.lastAppliedEqGains = this.eqEnabled
      ? [...this.eqGains]
      : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    this.snapshot = this.buildSnapshot();
  }

  /**
   * Clickless AudioParam anchor: legally truncates any in-flight linearRamp, setTargetAtTime,
   * or `setValueCurveAtTime` curve at `now` and holds its instantaneous interpolated value,
   * preventing `NotSupportedError` and zipper-noise jumps.
   */
  private anchorAudioParam(
    param: AudioParam,
    now: number,
    fallbackValue = 0
  ): number {
    const ext = param as AudioParam & {
      cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
    };
    const curveInfo = this.activeCurveMeta.get(param);
    this.activeCurveMeta.delete(param);

    if (typeof ext.cancelAndHoldAtTime === 'function') {
      try {
        ext.cancelAndHoldAtTime(now);
        return Number.isFinite(param.value) ? param.value : fallbackValue;
      } catch {
        // Fall through to explicit curve/time anchor
      }
    }

    if (curveInfo && curveInfo.curve.length >= 2) {
      const elapsed = now - curveInfo.startTime;
      const u = Math.max(
        0,
        Math.min(1, elapsed / Math.max(0.001, curveInfo.duration))
      );
      const pos = u * (curveInfo.curve.length - 1);
      const idx0 = Math.floor(pos);
      const idx1 = Math.min(curveInfo.curve.length - 1, idx0 + 1);
      const frac = pos - idx0;
      const interpolated =
        curveInfo.curve[idx0] * (1 - frac) + curveInfo.curve[idx1] * frac;
      try {
        param.cancelScheduledValues(Math.min(now, curveInfo.startTime));
        param.setValueAtTime(interpolated, now);
      } catch {
        param.value = interpolated;
      }
      return interpolated;
    }

    const current = Number.isFinite(param.value) ? param.value : fallbackValue;
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(current, now);
    } catch {
      param.value = current;
    }
    return current;
  }

  private computeHasActiveDsp(): boolean {
    const hasEqColor =
      this.eqEnabled &&
      (this.eqPresetId !== 'flat' ||
        this.eqGains.some((g) => Math.abs(g) >= 0.05));
    return (
      hasEqColor ||
      this.concertSettings.enabled ||
      this.spatialRoom !== 'off' ||
      Math.abs(this.stereoWidth - 1.0) >= 0.02 ||
      this.crossfeedEnabled ||
      this.loudnessMode !== 'off'
    );
  }

  private hydrateFromStorage(): void {
    if (typeof window === 'undefined') return;

    try {
      const rawCustom = window.localStorage.getItem(CUSTOM_EQ_STORAGE_KEY);
      if (rawCustom) {
        const parsed = JSON.parse(rawCustom);
        if (Array.isArray(parsed)) {
          const valid: CustomEqPreset[] = [];
          for (const item of parsed) {
            if (
              item &&
              typeof item.id === 'string' &&
              item.id.trim() &&
              typeof item.name === 'string' &&
              item.name.trim() &&
              Array.isArray(item.gains) &&
              item.gains.length === 10
            ) {
              valid.push({
                id: item.id.trim(),
                name: item.name.trim().slice(0, 24),
                gains: item.gains.map((g: number) => clampGain(g)),
                createdAt:
                  typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
              });
              if (valid.length >= MAX_CUSTOM_EQ_PRESETS) break;
            }
          }
          this.customEqPresets = valid;
        }
      }
    } catch {
      // Ignore malformed custom presets
    }

    try {
      const rawEq = window.localStorage.getItem(EQ_STORAGE_KEY);
      if (rawEq) {
        const parsed = JSON.parse(rawEq) as {
          eqEnabled?: boolean;
          eqPresetId?: EqPresetId;
          eqGains?: number[];
        };
        // EQ defaults to OFF on launch; preserve saved curve & preset selection.
        this.eqEnabled = false;
        if (Array.isArray(parsed.eqGains) && parsed.eqGains.length === 10) {
          this.eqGains = parsed.eqGains.map((g) => clampGain(g));
        }
        const builtinIds = new Set<string>([
          ...EQ_PRESETS.map((p) => p.id),
          'custom',
        ]);
        if (typeof parsed.eqPresetId === 'string') {
          if (builtinIds.has(parsed.eqPresetId)) {
            this.eqPresetId = parsed.eqPresetId as EqPresetId;
          } else if (
            parsed.eqPresetId.startsWith('custom:') &&
            this.customEqPresets.some(
              (p) => `custom:${p.id}` === parsed.eqPresetId
            )
          ) {
            this.eqPresetId = parsed.eqPresetId as EqPresetId;
          } else {
            this.eqPresetId = this.detectMatchingPreset(this.eqGains);
          }
        } else if (Array.isArray(parsed.eqGains) && parsed.eqGains.length === 10) {
          this.eqPresetId = this.detectMatchingPreset(this.eqGains);
        }
      }
    } catch {
      // Ignore malformed storage
    }

    try {
      const rawDsp = window.localStorage.getItem(DSP_STORAGE_KEY);
      if (rawDsp) {
        const parsed = JSON.parse(rawDsp) as {
          loudnessMode?: LoudnessMode;
          spatialRoom?: SpatialRoomPreset;
          spatialWet?: number;
          stereoWidth?: number;
          crossfeedEnabled?: boolean;
        };
        // All studio acoustic enhancements default to OFF on launch; preserve wet preference.
        this.loudnessMode = 'off';
        this.spatialRoom = 'off';
        this.stereoWidth = 1.0;
        this.crossfeedEnabled = false;
        if (typeof parsed.spatialWet === 'number') {
          this.spatialWet = clampSpatialWet(parsed.spatialWet);
        }
      }
    } catch {
      // Ignore malformed DSP prefs
    }

    try {
      const rawConcert = window.localStorage.getItem(CONCERT_STORAGE_KEY);
      if (rawConcert) {
        const parsed = JSON.parse(rawConcert) as Partial<ConcertModeSettings>;
        const defaultSoFiSeat = getDefaultSeatForVenue('stadium');
        // Concert mode defaults to OFF on launch with SoFi Stadium + Classic Original preferred.
        this.concertSettings = this.resolveNormalizedConcertSettings({
          ...parsed,
          enabled: false,
          venue: 'stadium',
          profile: 'classic',
          seatX: defaultSoFiSeat.seatX,
          seatY: defaultSoFiSeat.seatY,
        });
      }
    } catch {
      // Ignore malformed concert mode prefs
    }

    try {
      const rawAmb = window.localStorage.getItem(AMBIENT_STORAGE_KEY);
      if (rawAmb) {
        const parsed = JSON.parse(rawAmb) as {
          masterVolume?: number;
          autoDuck?: boolean;
          volumes?: Partial<Record<AmbientTrackId, number>>;
        };
        if (typeof parsed.masterVolume === 'number') {
          this.ambientMasterVolume = clampUnit(parsed.masterVolume, 0.72);
        }
        if (typeof parsed.autoDuck === 'boolean') {
          this.ambientAutoDuck = parsed.autoDuck;
        }
        if (parsed.volumes && typeof parsed.volumes === 'object') {
          for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as const) {
            if (typeof parsed.volumes[id] === 'number') {
              this.ambientTracks[id].volume = clampUnit(
                parsed.volumes[id] as number,
                DEFAULT_AMBIENT_VOLUMES[id]
              );
            }
          }
        }
      }
    } catch {
      // Ignore malformed storage
    }
  }

  private persistEq(): void {
    const eqSnapshot = {
      eqEnabled: this.eqEnabled,
      eqPresetId: this.eqPresetId,
      eqGains: [...this.eqGains],
    };
    scheduleIdleStorageWrite(EQ_STORAGE_KEY, () => JSON.stringify(eqSnapshot));
  }

  private persistCustomEqPresets(): void {
    const presetsSnapshot = this.customEqPresets.map((p) => ({
      ...p,
      gains: [...p.gains],
    }));
    scheduleIdleStorageWrite(CUSTOM_EQ_STORAGE_KEY, () =>
      JSON.stringify(presetsSnapshot)
    );
  }

  private persistDsp(): void {
    const dspSnapshot = {
      loudnessMode: this.loudnessMode,
      spatialRoom: this.spatialRoom,
      spatialWet: this.spatialWet,
      stereoWidth: this.stereoWidth,
      crossfeedEnabled: this.crossfeedEnabled,
    };
    scheduleIdleStorageWrite(DSP_STORAGE_KEY, () => JSON.stringify(dspSnapshot));
  }

  private persistConcert(): void {
    const concertProfile: ConcertAcousticProfile = isConcertAcousticProfile(
      this.concertSettings.profile
    )
      ? this.concertSettings.profile
      : CONCERT_MODE_DEFAULTS.profile ?? 'classic';
    const concertSnapshot: ConcertModeSettings = {
      ...this.concertSettings,
      profile: concertProfile,
    };
    scheduleIdleStorageWrite(CONCERT_STORAGE_KEY, () =>
      JSON.stringify(concertSnapshot)
    );
  }

  private persistAmbient(): void {
    const ambientSnapshot = {
      masterVolume: this.ambientMasterVolume,
      autoDuck: this.ambientAutoDuck,
      volumes: {
        rain: this.ambientTracks.rain.volume,
        ocean: this.ambientTracks.ocean.volume,
        fireplace: this.ambientTracks.fireplace.volume,
        vinyl: this.ambientTracks.vinyl.volume,
      },
    };
    scheduleIdleStorageWrite(AMBIENT_STORAGE_KEY, () =>
      JSON.stringify(ambientSnapshot)
    );
  }

  private buildSnapshot(): AudioStudioSnapshot {
    const activeAmbientCount = (
      ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]
    ).filter((id) => this.ambientTracks[id].enabled).length;

    const fallbackSeat = getDefaultSeatForVenue(this.concertSettings.venue);
    const concertSeatX =
      typeof this.concertSettings.seatX === 'number' &&
      Number.isFinite(this.concertSettings.seatX)
        ? this.concertSettings.seatX
        : fallbackSeat.seatX;
    const concertSeatY =
      typeof this.concertSettings.seatY === 'number' &&
      Number.isFinite(this.concertSettings.seatY)
        ? this.concertSettings.seatY
        : fallbackSeat.seatY;
    const concertProfile: ConcertAcousticProfile = isConcertAcousticProfile(
      this.concertSettings.profile
    )
      ? this.concertSettings.profile
      : CONCERT_MODE_DEFAULTS.profile ?? 'classic';

    return {
      eqEnabled: this.eqEnabled,
      eqPresetId: this.eqPresetId,
      eqGains: [...this.eqGains],
      eqPreampDb: this.masterBypassed ? 0 : this.eqPreampDb,
      customEqPresets: this.customEqPresets.map((p) => ({
        ...p,
        gains: [...p.gains],
      })),
      musicGraphConnected: Boolean(
        this.musicAnalyser && this.musicFilters.length === 10
      ),
      masterBypassed: this.masterBypassed,
      hasActiveDsp: this.computeHasActiveDsp(),
      loudnessMode: this.loudnessMode,
      spatialRoom: this.spatialRoom,
      spatialWet: this.spatialWet,
      stereoWidth: this.stereoWidth,
      crossfeedEnabled: this.crossfeedEnabled,
      concertModeEnabled: this.concertSettings.enabled,
      concertVenue: this.concertSettings.venue,
      concertProfile,
      concertPresence: this.concertSettings.presence,
      concertBassPunch: this.concertSettings.bassPunch,
      concertSeatDistance: this.concertSettings.seatDistance,
      concertSeatX,
      concertSeatY,
      concertCrowdLevel: this.concertSettings.crowdLevel,
      ambientMasterVolume: this.ambientMasterVolume,
      ambientMuted: this.ambientMuted,
      ambientAutoDuck: this.ambientAutoDuck,
      ambientDuckingActive:
        this.ambientAutoDuck && this.musicPlayingState && activeAmbientCount > 0,
      ambientTracks: {
        rain: { ...this.ambientTracks.rain },
        ocean: { ...this.ambientTracks.ocean },
        fireplace: { ...this.ambientTracks.fireplace },
        vinyl: { ...this.ambientTracks.vinyl },
      },
      activeAmbientCount,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  public subscribe = (listener: StudioListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): AudioStudioSnapshot => {
    return this.snapshot;
  };

  // -------------------------------------------------------------------------
  // 1. Dual-Deck Music Signal Chain (EQ + Spatial + Loudness + Limiter + FFT)
  // -------------------------------------------------------------------------

  /**
   * Backward-compatible single-deck mount (delegates to dual-deck bus on Deck A).
   */
  public connectMusicChain(
    ctx: AudioContext,
    source: MediaElementAudioSourceNode
  ): AnalyserNode {
    return this.connectDualMusicChain(ctx, source, null);
  }

  /**
   * Wire the complete Dual-Deck Web Audio DSP Graph:
   * sourceA -> deckGainA ─┐
   *                       ├─> mixBus -> transitionGain -> externalDuckGain
   * sourceB -> deckGainB ─┘
   *   -> 10x BiquadFilterNode EQ
   *   -> Mid/Side Stereo Widener -> Headphone Crossfeed -> Procedural ConvolverNode Reverb
   *   -> Slow RMS/LUFS Loudness Gain -> Perceptual Master Volume -> Independent Sleep Master Gain
   *   -> Safety DynamicsCompressor Limiter -> 256-Bin AnalyserNode -> Destination
   */
  public connectDualMusicChain(
    ctx: AudioContext,
    sourceA: MediaElementAudioSourceNode,
    sourceB: MediaElementAudioSourceNode | null
  ): AnalyserNode {
    const deckGainA = ctx.createGain();
    const deckGainB = ctx.createGain();
    deckGainA.gain.value = 1;
    deckGainB.gain.value = 0;

    const mixBus = ctx.createGain();
    mixBus.gain.value = 1;

    sourceA.connect(deckGainA);
    deckGainA.connect(mixBus);
    if (sourceB) {
      sourceB.connect(deckGainB);
      deckGainB.connect(mixBus);
    }

    const transitionGain = ctx.createGain();
    transitionGain.gain.value = 1;

    const externalDuckGain = ctx.createGain();
    externalDuckGain.gain.value = this.externalDuckFactor;

    const configuredHeadroom = computeEqPreampHeadroom(
      EQ_FREQUENCIES,
      this.eqGains,
      this.eqEnabled,
      ctx.sampleRate
    );
    this.eqPreampDb = configuredHeadroom.preampDb;
    const eqPreampGain = ctx.createGain();
    eqPreampGain.gain.value = this.masterBypassed
      ? 1
      : configuredHeadroom.preampLinear;

    mixBus.connect(transitionGain);
    transitionGain.connect(externalDuckGain);
    externalDuckGain.connect(eqPreampGain);

    const effectiveEqOn = this.eqEnabled && !this.masterBypassed;
    // 10-Band Biquad Graphic EQ
    const filters: BiquadFilterNode[] = EQ_FREQUENCIES.map((freq, idx) => {
      const filter = ctx.createBiquadFilter();
      if (idx === 0) {
        filter.type = 'lowshelf';
      } else if (idx === EQ_FREQUENCIES.length - 1) {
        filter.type = 'highshelf';
      } else {
        filter.type = 'peaking';
        filter.Q.value = 1.414;
      }
      filter.frequency.value = freq;
      filter.gain.value = effectiveEqOn ? this.eqGains[idx] : 0;
      return filter;
    });
    this.lastAppliedEqGains = effectiveEqOn
      ? [...this.eqGains]
      : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

    let cursor: AudioNode = eqPreampGain;
    for (const filter of filters) {
      cursor.connect(filter);
      cursor = filter;
    }

    // Spatial Stage 1: Bass-Anchored Mid/Side + Psychoacoustic Decorrelated Air Widener
    // Mid  = 0.5*L + 0.5*R  -> msMidGain -> +L, +R
    // Side = 0.5*L - 0.5*R  -> 145Hz LowShelf (anchors <145Hz kick/bass at center) -> msSideGain -> +L, -R
    // Air (active strictly when width > 1.0):
    //   R -> 280Hz HPF -> 7200Hz LPF -> 7.2ms  Delay -> +airGain -> +L
    //   L -> 280Hz HPF -> 7200Hz LPF -> 11.8ms Delay -> -airGain -> +R
    const msSplitter = ctx.createChannelSplitter(2);
    const msMerger = ctx.createChannelMerger(2);

    const msMidInL = ctx.createGain();
    const msMidInR = ctx.createGain();
    msMidInL.gain.value = 0.5;
    msMidInR.gain.value = 0.5;
    const msMidGain = ctx.createGain();
    msMidGain.gain.value = 1;

    const msSideInL = ctx.createGain();
    const msSideInR = ctx.createGain();
    msSideInL.gain.value = 0.5;
    msSideInR.gain.value = -0.5;
    const msSideBassAnchor = ctx.createBiquadFilter();
    msSideBassAnchor.type = 'lowshelf';
    msSideBassAnchor.frequency.value = 145;
    msSideBassAnchor.gain.value = 0;
    const msSideGain = ctx.createGain();
    msSideGain.gain.value = 1;
    const msSideToL = ctx.createGain();
    const msSideToR = ctx.createGain();
    msSideToL.gain.value = 1;
    msSideToR.gain.value = -1;

    const airHpL = ctx.createBiquadFilter();
    airHpL.type = 'highpass';
    airHpL.frequency.value = 280;
    airHpL.Q.value = 0.707;
    const airLpL = ctx.createBiquadFilter();
    airLpL.type = 'lowpass';
    airLpL.frequency.value = 7200;
    airLpL.Q.value = 0.707;
    const airDelayL = ctx.createDelay(0.05);
    airDelayL.delayTime.value = 0.0072;
    const msAirGainL = ctx.createGain();
    msAirGainL.gain.value = 0;

    const airHpR = ctx.createBiquadFilter();
    airHpR.type = 'highpass';
    airHpR.frequency.value = 280;
    airHpR.Q.value = 0.707;
    const airLpR = ctx.createBiquadFilter();
    airLpR.type = 'lowpass';
    airLpR.frequency.value = 7200;
    airLpR.Q.value = 0.707;
    const airDelayR = ctx.createDelay(0.05);
    airDelayR.delayTime.value = 0.0118;
    const msAirGainR = ctx.createGain();
    msAirGainR.gain.value = 0;

    cursor.connect(msSplitter);
    // Mid encode -> decode
    msSplitter.connect(msMidInL, 0);
    msSplitter.connect(msMidInR, 1);
    msMidInL.connect(msMidGain);
    msMidInR.connect(msMidGain);
    msMidGain.connect(msMerger, 0, 0);
    msMidGain.connect(msMerger, 0, 1);

    // Side encode -> 145Hz bass anchor -> decode
    msSplitter.connect(msSideInL, 0);
    msSplitter.connect(msSideInR, 1);
    msSideInL.connect(msSideBassAnchor);
    msSideInR.connect(msSideBassAnchor);
    msSideBassAnchor.connect(msSideGain);
    msSideGain.connect(msSideToL);
    msSideGain.connect(msSideToR);
    msSideToL.connect(msMerger, 0, 0);
    msSideToR.connect(msMerger, 0, 1);

    // Psychoacoustic decorrelated micro-delay cross-air branches
    msSplitter.connect(airHpL, 1);
    airHpL.connect(airLpL);
    airLpL.connect(airDelayL);
    airDelayL.connect(msAirGainL);
    msAirGainL.connect(msMerger, 0, 0);

    msSplitter.connect(airHpR, 0);
    airHpR.connect(airLpR);
    airLpR.connect(airDelayR);
    airDelayR.connect(msAirGainR);
    msAirGainR.connect(msMerger, 0, 1);

    // Spatial Stage 2: Bauer/Meier Headphone Natural Crossfeed (950Hz Q=0.68 LP + 0.34ms ITD)
    const cfSplitter = ctx.createChannelSplitter(2);
    const cfMerger = ctx.createChannelMerger(2);
    const cfDirectGainL = ctx.createGain();
    const cfDirectGainR = ctx.createGain();
    cfDirectGainL.gain.value = 1;
    cfDirectGainR.gain.value = 1;

    const cfDelayLtoR = ctx.createDelay(0.01);
    const cfDelayRtoL = ctx.createDelay(0.01);
    cfDelayLtoR.delayTime.value = 0.00034;
    cfDelayRtoL.delayTime.value = 0.00034;

    const cfLpLtoR = ctx.createBiquadFilter();
    cfLpLtoR.type = 'lowpass';
    cfLpLtoR.frequency.value = 950;
    cfLpLtoR.Q.value = 0.68;
    const cfLpRtoL = ctx.createBiquadFilter();
    cfLpRtoL.type = 'lowpass';
    cfLpRtoL.frequency.value = 950;
    cfLpRtoL.Q.value = 0.68;

    const crossfeedGainL = ctx.createGain();
    const crossfeedGainR = ctx.createGain();
    crossfeedGainL.gain.value = 0;
    crossfeedGainR.gain.value = 0;

    msMerger.connect(cfSplitter);
    // Compensated direct L & R paths (1.0 when off, 0.86 when active)
    cfSplitter.connect(cfDirectGainL, 0);
    cfDirectGainL.connect(cfMerger, 0, 0);
    cfSplitter.connect(cfDirectGainR, 1);
    cfDirectGainR.connect(cfMerger, 0, 1);
    // Delayed warm head-shadow crossfeed paths (L->R and R->L)
    cfSplitter.connect(cfLpLtoR, 0);
    cfLpLtoR.connect(cfDelayLtoR);
    cfDelayLtoR.connect(crossfeedGainR);
    crossfeedGainR.connect(cfMerger, 0, 1);

    cfSplitter.connect(cfLpRtoL, 1);
    cfLpRtoL.connect(cfDelayRtoL);
    cfDelayRtoL.connect(crossfeedGainL);
    crossfeedGainL.connect(cfMerger, 0, 0);

    // Spatial Stage 3: RMS-Calibrated ConvolverNode Room Reverb (normalize = false + 135Hz HPF)
    const reverbDryGain = ctx.createGain();
    const reverbWetGain = ctx.createGain();
    const reverbConvolver = ctx.createConvolver();
    reverbConvolver.normalize = false;
    const reverbHighpass = ctx.createBiquadFilter();
    reverbHighpass.type = 'highpass';
    reverbHighpass.frequency.value = 135;
    reverbHighpass.Q.value = 0.707;
    const reverbSum = ctx.createGain();
    reverbDryGain.gain.value = 1;
    reverbWetGain.gain.value = 0;
    reverbSum.gain.value = 1;

    cfMerger.connect(reverbDryGain);
    reverbDryGain.connect(reverbSum);

    cfMerger.connect(reverbConvolver);
    reverbConvolver.connect(reverbHighpass);
    reverbHighpass.connect(reverbWetGain);
    reverbWetGain.connect(reverbSum);

    // Loudness Normalization Gain
    const loudnessGainNode = ctx.createGain();
    loudnessGainNode.gain.value = 1;

    // Master Volume (Perceptual Logarithmic Mapping)
    const musicMasterGain = ctx.createGain();
    musicMasterGain.gain.value = this.musicMuted
      ? 0
      : computePerceptualVolume(this.musicLinearVolume);

    // 7-Stage Deep Binaural Live Concert Physical Acoustics Subgraph
    // (true 100% zero-loss / zero-phase parallel bypass when off; crowd routed upstream of musicMasterGain)
    this.concertGraph?.dispose();
    const concertGraph = new ConcertWebAudioSubgraph(
      ctx,
      reverbSum,
      loudnessGainNode,
      musicMasterGain,
      (param, now, fallback) => this.anchorAudioParam(param, now, fallback)
    );

    // Independent Sleep Master Gain (15s exponential fade without mutating user volume)
    const musicSleepGain = ctx.createGain();
    musicSleepGain.gain.value = this.musicSleepFadeFactor;

    // Transparent Safety Soft-Limiter (and gentle night compression)
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 8;
    limiter.ratio.value = 10;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.78;

    loudnessGainNode.connect(musicMasterGain);
    musicMasterGain.connect(musicSleepGain);
    musicSleepGain.connect(limiter);
    limiter.connect(analyser);
    analyser.connect(ctx.destination);

    if (this.reverbSwapTimer !== null) {
      window.clearTimeout(this.reverbSwapTimer);
      this.reverbSwapTimer = null;
    }
    this.reverbSwapSeq += 1;

    this.musicCtx = ctx;
    this.deckGainA = deckGainA;
    this.deckGainB = deckGainB;
    this.transitionGain = transitionGain;
    this.externalDuckGain = externalDuckGain;
    this.eqPreampGain = eqPreampGain;
    this.musicFilters = filters;
    this.msMidGain = msMidGain;
    this.msSideGain = msSideGain;
    this.msSideBassAnchor = msSideBassAnchor;
    this.msAirGainL = msAirGainL;
    this.msAirGainR = msAirGainR;
    this.cfDirectGainL = cfDirectGainL;
    this.cfDirectGainR = cfDirectGainR;
    this.crossfeedGainL = crossfeedGainL;
    this.crossfeedGainR = crossfeedGainR;
    this.reverbConvolver = reverbConvolver;
    this.reverbDryGain = reverbDryGain;
    this.reverbWetGain = reverbWetGain;
    this.roomIrCache.clear();
    this.concertGraph = concertGraph;
    this.loudnessGainNode = loudnessGainNode;
    this.musicMasterGain = musicMasterGain;
    this.musicSleepGain = musicSleepGain;
    this.musicLimiter = limiter;
    this.musicAnalyser = analyser;
    this.timeDomainBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

    this.applySpatialParamsSmoothly(true);
    this.applyConcertParamsSmoothly(true);
    this.applyLimiterProfile();
    this.emit();

    return analyser;
  }

  public isMusicGraphConnected(): boolean {
    return Boolean(this.musicCtx && this.musicAnalyser && this.musicMasterGain);
  }

  public detachMusicChain(): void {
    if (this.reverbSwapTimer !== null) {
      window.clearTimeout(this.reverbSwapTimer);
      this.reverbSwapTimer = null;
    }
    this.reverbSwapSeq += 1;
    this.concertGraph?.dispose();
    this.concertGraph = null;
    this.musicCtx = null;
    this.deckGainA = null;
    this.deckGainB = null;
    this.transitionGain = null;
    this.externalDuckGain = null;
    this.eqPreampGain = null;
    this.musicFilters = [];
    this.msMidGain = null;
    this.msSideGain = null;
    this.msSideBassAnchor = null;
    this.msAirGainL = null;
    this.msAirGainR = null;
    this.cfDirectGainL = null;
    this.cfDirectGainR = null;
    this.crossfeedGainL = null;
    this.crossfeedGainR = null;
    this.reverbConvolver = null;
    this.reverbDryGain = null;
    this.reverbWetGain = null;
    this.roomIrCache.clear();
    this.loudnessGainNode = null;
    this.musicMasterGain = null;
    this.musicSleepGain = null;
    this.musicLimiter = null;
    this.musicAnalyser = null;
    this.timeDomainBuffer = null;
    this.emit();
  }

  // -------------------------------------------------------------------------
  // 2. Dual-Deck Crossfade, Anti-Pop Micro-Fade, Volume & Sleep Gains
  // -------------------------------------------------------------------------

  public setActiveDeck(deck: DeckId, rampSec = 0.02): void {
    if (!this.musicCtx || !this.deckGainA || !this.deckGainB) return;
    const now = this.musicCtx.currentTime;
    const targetA = deck === 'A' ? 1 : 0;
    const targetB = deck === 'B' ? 1 : 0;

    try {
      this.anchorAudioParam(this.deckGainA.gain, now, targetA);
      this.anchorAudioParam(this.deckGainB.gain, now, targetB);
      if (rampSec <= 0.001) {
        this.deckGainA.gain.setValueAtTime(targetA, now);
        this.deckGainB.gain.setValueAtTime(targetB, now);
      } else {
        this.deckGainA.gain.linearRampToValueAtTime(targetA, now + rampSec);
        this.deckGainB.gain.linearRampToValueAtTime(targetB, now + rampSec);
      }
    } catch {
      this.deckGainA.gain.value = targetA;
      this.deckGainB.gain.value = targetB;
    }
  }

  /**
   * Schedule an exact equal-power cosine/sine crossfade directly on the Web Audio
   * audio thread via `setValueCurveAtTime` so UI frame drops never cause clicks or dips.
   */
  public scheduleCrossfade(
    fromDeck: DeckId,
    toDeck: DeckId,
    durationSec: number
  ): void {
    if (!this.musicCtx || !this.deckGainA || !this.deckGainB) return;
    const dur = Math.max(0.015, Math.min(12.5, durationSec));
    const fromGain = fromDeck === 'A' ? this.deckGainA.gain : this.deckGainB.gain;
    const toGain = toDeck === 'A' ? this.deckGainA.gain : this.deckGainB.gain;
    const now = this.musicCtx.currentTime;
    const { fadeOutCurve, fadeInCurve } = buildEqualPowerFadeCurves(128);

    try {
      this.anchorAudioParam(fromGain, now, 1);
      this.anchorAudioParam(toGain, now, 0);
      const tStart = now + 0.001;
      fromGain.setValueCurveAtTime(fadeOutCurve, tStart, dur);
      toGain.setValueCurveAtTime(fadeInCurve, tStart, dur);
      this.activeCurveMeta.set(fromGain, {
        startTime: tStart,
        duration: dur,
        curve: fadeOutCurve,
      });
      this.activeCurveMeta.set(toGain, {
        startTime: tStart,
        duration: dur,
        curve: fadeInCurve,
      });
    } catch {
      try {
        fromGain.linearRampToValueAtTime(0, now + dur);
        toGain.linearRampToValueAtTime(1, now + dur);
      } catch {
        fromGain.value = 0;
        toGain.value = 1;
      }
    }
  }

  public cancelCrossfade(activeDeck: DeckId, rampSec = 0.03): void {
    this.setActiveDeck(activeDeck, rampSec);
  }

  /**
   * 30ms clickless anti-pop transition micro-fade for play/pause, manual skip, and seek.
   */
  public rampTransitionGate(targetGain: number, durationSec = 0.03): void {
    if (!this.musicCtx || !this.transitionGain) return;
    const clamped = Math.max(0, Math.min(1, targetGain));
    const now = this.musicCtx.currentTime;
    const param = this.transitionGain.gain;
    try {
      this.anchorAudioParam(param, now, 1);
      if (durationSec <= 0.001) {
        param.setValueAtTime(clamped, now);
      } else {
        param.linearRampToValueAtTime(clamped, now + durationSec);
      }
    } catch {
      param.value = clamped;
    }
  }

  /**
   * Apply user's linear volume [0..1] through perceptual logarithmic loudness taper.
   */
  public setMusicVolume(linearVolume: number, muted: boolean): void {
    this.musicLinearVolume = clampUnit(linearVolume, 0.78);
    this.musicMuted = Boolean(muted);
    if (!this.musicCtx || !this.musicMasterGain) return;
    const target = this.musicMuted
      ? 0
      : computePerceptualVolume(this.musicLinearVolume);
    const now = this.musicCtx.currentTime;
    try {
      this.anchorAudioParam(this.musicMasterGain.gain, now, target);
      this.musicMasterGain.gain.setTargetAtTime(target, now, 0.016);
    } catch {
      this.musicMasterGain.gain.value = target;
    }
  }

  /**
   * Smoothly duck main music volume when an external transient preview plays (e.g. 15s search preview).
   */
  public setExternalDuck(active: boolean, duckLevel = 0.22): void {
    this.externalDuckFactor = active ? Math.max(0.05, Math.min(0.85, duckLevel)) : 1;
    if (!this.musicCtx || !this.externalDuckGain) return;
    const now = this.musicCtx.currentTime;
    try {
      this.anchorAudioParam(this.externalDuckGain.gain, now, 1);
      this.externalDuckGain.gain.setTargetAtTime(
        this.externalDuckFactor,
        now,
        active ? 0.05 : 0.14
      );
    } catch {
      this.externalDuckGain.gain.value = this.externalDuckFactor;
    }
  }

  /**
   * Independent music sleep master gain (does NOT touch user's volume slider).
   */
  public setMusicSleepFadeFactor(factor: number): void {
    const clamped = clampUnit(factor, 1);
    this.musicSleepFadeFactor = clamped;
    if (this.musicCtx && this.musicSleepGain) {
      const now = this.musicCtx.currentTime;
      try {
        this.anchorAudioParam(this.musicSleepGain.gain, now, 1);
        this.musicSleepGain.gain.setTargetAtTime(clamped, now, 0.08);
      } catch {
        this.musicSleepGain.gain.value = clamped;
      }
    }
  }

  /**
   * Independent ambient white-noise sleep master gain.
   */
  public setAmbientSleepFadeFactor(factor: number): void {
    const clamped = clampUnit(factor, 1);
    this.ambientSleepFadeFactor = clamped;
    if (this.ambientCtx && this.ambientSleepGain) {
      const now = this.ambientCtx.currentTime;
      const safeTarget = Math.max(0.0001, clamped);
      try {
        this.anchorAudioParam(this.ambientSleepGain.gain, now, 1);
        this.ambientSleepGain.gain.setTargetAtTime(safeTarget, now, 0.08);
      } catch {
        this.ambientSleepGain.gain.value = safeTarget;
      }
    }
  }

  /**
   * Backward-compatible combined sleep fade factor setter.
   */
  public setSleepFadeFactor(factor: number): void {
    this.setMusicSleepFadeFactor(factor);
    this.setAmbientSleepFadeFactor(factor);
  }

  /**
   * Sync whether main music is actively playing (drives ambient auto-ducking & concert crowd fade).
   */
  public setMusicPlayingState(playing: boolean): void {
    const next = Boolean(playing);
    if (this.musicPlayingState === next) return;
    this.musicPlayingState = next;
    this.applyAmbientDuckSmoothly();
    this.syncConcertCrowdPlayback();
    this.emit();
  }

  // -------------------------------------------------------------------------
  // 3. EQ, Custom Named Presets, Real Frequency Response & Limiter Readout
  // -------------------------------------------------------------------------

  private applyEqGainsSmoothly(overrideTau?: number): void {
    const sr = this.musicCtx?.sampleRate ?? 48000;
    const configuredHeadroom = computeEqPreampHeadroom(
      EQ_FREQUENCIES,
      this.eqGains,
      this.eqEnabled,
      sr
    );
    this.eqPreampDb = configuredHeadroom.preampDb;

    const effectiveEqOn = this.eqEnabled && !this.masterBypassed;
    const targetGains = effectiveEqOn
      ? this.eqGains
      : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const tau =
      overrideTau ??
      computeAdaptiveEqSmoothTau(this.lastAppliedEqGains, targetGains);
    this.lastAppliedEqGains = [...targetGains];

    if (!this.musicCtx || this.musicFilters.length !== 10) return;
    const now = this.musicCtx.currentTime;

    if (this.eqPreampGain) {
      const targetPreampLinear = this.masterBypassed
        ? 1
        : configuredHeadroom.preampLinear;
      try {
        this.anchorAudioParam(this.eqPreampGain.gain, now, 1);
        this.eqPreampGain.gain.setTargetAtTime(targetPreampLinear, now, tau);
      } catch {
        this.eqPreampGain.gain.value = targetPreampLinear;
      }
    }

    for (let i = 0; i < 10; i++) {
      const target = targetGains[i];
      const param = this.musicFilters[i].gain;
      try {
        this.anchorAudioParam(param, now, 0);
        param.setTargetAtTime(target, now, tau);
      } catch {
        param.value = target;
      }
    }
  }

  public setEqEnabled(enabled: boolean): void {
    if (this.eqEnabled === enabled) return;
    this.eqEnabled = enabled;
    this.applyEqGainsSmoothly();
    this.persistEq();
    this.emit();
  }

  public setEqBandGain(index: number, db: number): void {
    if (index < 0 || index >= 10) return;
    const clamped = clampGain(db);
    if (this.eqGains[index] === clamped && this.eqEnabled) return;
    this.eqGains[index] = clamped;
    if (!this.eqEnabled) {
      this.eqEnabled = true;
    }
    this.eqPresetId = this.detectMatchingPreset(this.eqGains);
    this.applyEqGainsSmoothly();
    this.persistEq();
    this.emit();
  }

  public applyEqPreset(presetId: BuiltinEqPresetId): void {
    const preset = EQ_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.eqGains = [...preset.gains];
    this.eqPresetId = preset.id;
    if (preset.id !== 'flat' && !this.eqEnabled) {
      this.eqEnabled = true;
    }
    this.applyEqGainsSmoothly();
    this.persistEq();
    this.emit();
  }

  public saveCustomEqPreset(rawName: string): CustomEqPreset | null {
    const name = rawName.trim().slice(0, 24);
    if (!name) return null;

    const existing = this.customEqPresets.find(
      (p) => p.name.toLowerCase() === name.toLowerCase()
    );
    const gains = this.eqGains.map((g) => clampGain(g));

    let saved: CustomEqPreset;
    if (existing) {
      saved = { ...existing, name, gains, createdAt: Date.now() };
      this.customEqPresets = this.customEqPresets.map((p) =>
        p.id === existing.id ? saved : p
      );
    } else {
      const id = `eq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      saved = { id, name, gains, createdAt: Date.now() };
      this.customEqPresets = [saved, ...this.customEqPresets].slice(
        0,
        MAX_CUSTOM_EQ_PRESETS
      );
    }

    this.eqPresetId = `custom:${saved.id}`;
    if (!this.eqEnabled) {
      this.eqEnabled = true;
    }
    this.applyEqGainsSmoothly();
    this.persistCustomEqPresets();
    this.persistEq();
    this.emit();
    return saved;
  }

  public applyCustomEqPreset(id: string): void {
    const preset = this.customEqPresets.find((p) => p.id === id);
    if (!preset) return;
    this.eqGains = preset.gains.map((g) => clampGain(g));
    this.eqPresetId = `custom:${preset.id}`;
    if (!this.eqEnabled) {
      this.eqEnabled = true;
    }
    this.applyEqGainsSmoothly();
    this.persistEq();
    this.emit();
  }

  public deleteCustomEqPreset(id: string): void {
    const next = this.customEqPresets.filter((p) => p.id !== id);
    if (next.length === this.customEqPresets.length) return;
    this.customEqPresets = next;
    if (this.eqPresetId === `custom:${id}`) {
      this.eqPresetId = this.detectMatchingPreset(this.eqGains);
      this.persistEq();
    }
    this.persistCustomEqPresets();
    this.emit();
  }

  public importEqPresets(
    items: ReadonlyArray<{ name: string; gains: readonly number[] }>,
    options: { applyFirst?: boolean } = {}
  ): {
    importedCount: number;
    updatedCount: number;
    appliedPreset: CustomEqPreset | null;
    presets: CustomEqPreset[];
  } {
    if (!Array.isArray(items) || items.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        appliedPreset: null,
        presets: [],
      };
    }

    const baseNow = Date.now();
    let nextList = [...this.customEqPresets];
    const savedOrder: CustomEqPreset[] = [];
    let importedCount = 0;
    let updatedCount = 0;

    items.forEach((rawItem, idx) => {
      const name = sanitizeEqPresetName(rawItem.name, `导入调音 ${idx + 1}`);
      const gains = [...normalizeEqGains10(rawItem.gains)];
      const existingIdx = nextList.findIndex(
        (p) => p.name.toLowerCase() === name.toLowerCase()
      );
      if (existingIdx >= 0) {
        const updated: CustomEqPreset = {
          ...nextList[existingIdx],
          name,
          gains,
          createdAt: baseNow + idx,
        };
        nextList.splice(existingIdx, 1);
        nextList.unshift(updated);
        savedOrder.push(updated);
        updatedCount += 1;
      } else {
        const created: CustomEqPreset = {
          id: `eq-${baseNow.toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          name,
          gains,
          createdAt: baseNow + idx,
        };
        nextList.unshift(created);
        savedOrder.push(created);
        importedCount += 1;
      }
    });

    // Keep the first imported item at the very top of the rail for instant visibility
    if (savedOrder.length > 0) {
      const firstId = savedOrder[0].id;
      const firstPos = nextList.findIndex((p) => p.id === firstId);
      if (firstPos > 0) {
        const [first] = nextList.splice(firstPos, 1);
        nextList.unshift(first);
      }
    }

    this.customEqPresets = nextList.slice(0, MAX_CUSTOM_EQ_PRESETS);

    const appliedPreset =
      options.applyFirst === false
        ? null
        : (this.customEqPresets.find((p) => p.id === savedOrder[0]?.id) ??
          null);

    if (appliedPreset) {
      this.eqGains = appliedPreset.gains.map((g) => clampGain(g));
      this.eqPresetId = `custom:${appliedPreset.id}`;
      if (!this.eqEnabled) {
        this.eqEnabled = true;
      }
      this.applyEqGainsSmoothly();
      this.persistEq();
    }

    this.persistCustomEqPresets();
    this.emit();

    return {
      importedCount,
      updatedCount,
      appliedPreset,
      presets: savedOrder,
    };
  }

  public importEqPresetsFromText(
    rawText: string,
    options: {
      defaultName?: string;
      filename?: string;
      applyFirst?: boolean;
    } = {}
  ): EqPresetImportResult {
    const parsed = parseEqPresetsFromText(rawText, {
      defaultName: options.defaultName,
      filename: options.filename,
      sampleRate: this.musicCtx?.sampleRate ?? 48000,
    });
    if (!parsed.ok || parsed.presets.length === 0) {
      return {
        ok: false,
        format: parsed.format,
        importedCount: 0,
        updatedCount: 0,
        appliedPreset: null,
        warnings: parsed.warnings,
        error: parsed.error ?? '未能解析到有效的 EQ 预设',
      };
    }

    const batch = this.importEqPresets(parsed.presets, {
      applyFirst: options.applyFirst,
    });

    return {
      ok: true,
      format: parsed.format,
      importedCount: batch.importedCount,
      updatedCount: batch.updatedCount,
      appliedPreset: batch.appliedPreset,
      warnings: parsed.warnings,
      meta: parsed.presets[0]?.meta,
    };
  }

  public exportEqPresets(
    scope: 'current' | 'custom' = 'current',
    format: 'json' | 'apo' = 'json'
  ): EqPresetExportPayload {
    const resolveActiveName = (): string => {
      if (this.eqPresetId === 'custom') return '当前自定义调音';
      if (this.eqPresetId.startsWith('custom:')) {
        const id = this.eqPresetId.slice('custom:'.length);
        return (
          this.customEqPresets.find((p) => p.id === id)?.name ?? '自定义预设'
        );
      }
      return (
        EQ_PRESETS.find((p) => p.id === this.eqPresetId)?.name ?? '原声直出'
      );
    };

    if (
      scope === 'custom' &&
      format === 'json' &&
      this.customEqPresets.length > 0
    ) {
      const content = serializeEqPresetsToJson(
        this.customEqPresets.map((p) => ({ name: p.name, gains: p.gains }))
      );
      return {
        content,
        filename: buildEqExportFilename('CustomPresets', 'json'),
        mimeType: 'application/json;charset=utf-8',
        presetCount: this.customEqPresets.length,
        label: `全部 ${this.customEqPresets.length} 组自定义预设`,
        format: 'json',
      };
    }

    const activeName = resolveActiveName();
    if (format === 'apo') {
      return {
        content: serializeEqPresetToApoText(activeName, this.eqGains),
        filename: buildEqExportFilename(activeName, 'apo'),
        mimeType: 'text/plain;charset=utf-8',
        presetCount: 1,
        label: activeName,
        format: 'apo',
      };
    }

    return {
      content: serializeEqPresetsToJson([
        { name: activeName, gains: this.eqGains },
      ]),
      filename: buildEqExportFilename(activeName, 'json'),
      mimeType: 'application/json;charset=utf-8',
      presetCount: 1,
      label: activeName,
      format: 'json',
    };
  }

  public resetEq(): void {
    this.eqGains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    this.eqPresetId = 'flat';
    this.applyEqGainsSmoothly();
    this.persistEq();
    this.emit();
  }

  private detectMatchingPreset(gains: number[]): EqPresetId {
    for (const preset of EQ_PRESETS) {
      let match = true;
      for (let i = 0; i < 10; i++) {
        if (Math.abs(preset.gains[i] - gains[i]) > 0.05) {
          match = false;
          break;
        }
      }
      if (match) return preset.id;
    }
    for (const custom of this.customEqPresets) {
      let match = true;
      for (let i = 0; i < 10; i++) {
        if (Math.abs((custom.gains[i] ?? 0) - gains[i]) > 0.05) {
          match = false;
          break;
        }
      }
      if (match) return `custom:${custom.id}`;
    }
    return 'custom';
  }

  /**
   * Compute true stacked frequency response (in dB) using real Web Audio
   * `BiquadFilterNode.getFrequencyResponse()` when graph is active, with exact
   * Audio EQ Cookbook fallback before AudioContext unlock.
   */
  public getEqFrequencyResponse(
    frequencies: Float32Array<ArrayBuffer>
  ): Float32Array {
    const len = frequencies.length;
    if (!this.eqEnabled || len === 0) {
      return new Float32Array(len);
    }

    // When master A/B bypass is active, live BiquadFilterNode gains sit at 0dB;
    // return exact analytic response of configured eqGains so UI renders the dashed memory contour.
    if (!this.masterBypassed && this.musicFilters.length === 10) {
      try {
        const totalMag = new Float32Array(len);
        totalMag.fill(1);
        const mag = new Float32Array(new ArrayBuffer(len * 4));
        const phase = new Float32Array(new ArrayBuffer(len * 4));

        for (let i = 0; i < 10; i++) {
          this.musicFilters[i].getFrequencyResponse(frequencies, mag, phase);
          for (let j = 0; j < len; j++) {
            totalMag[j] *= mag[j];
          }
        }

        const outDb = new Float32Array(len);
        for (let j = 0; j < len; j++) {
          const m = Math.max(1e-5, totalMag[j]);
          outDb[j] = 20 * Math.log10(m);
        }
        return outDb;
      } catch {
        // Fallback to analytic formula below
      }
    }

    return computeStackedEqResponseDb(
      EQ_FREQUENCIES,
      this.eqGains,
      frequencies,
      this.eqEnabled,
      this.musicCtx?.sampleRate ?? 48000
    );
  }

  /**
   * Real-time DynamicsCompressorNode gain reduction in dB (<= 0, e.g. -2.4 dB).
   */
  public getLimiterReductionDb(): number {
    if (!this.musicLimiter) return 0;
    const red = this.musicLimiter.reduction;
    return Number.isFinite(red) ? Math.min(0, red) : 0;
  }

  // -------------------------------------------------------------------------
  // 4. Spatial DSP, Master A/B Bypass & Slow RMS/LUFS Loudness Normalization
  // -------------------------------------------------------------------------

  private applySpatialParamsSmoothly(
    immediate = false,
    overrideTau?: number
  ): void {
    if (!this.musicCtx) return;
    const ctx = this.musicCtx;
    const now = ctx.currentTime;
    const tau = overrideTau ?? 0.025;

    const setSmoothParam = (
      param: AudioParam | null | undefined,
      value: number,
      fallback = 0
    ) => {
      if (!param) return;
      try {
        this.anchorAudioParam(param, now, fallback);
        if (immediate) {
          param.setValueAtTime(value, now);
        } else {
          param.setTargetAtTime(value, now, tau);
        }
      } catch {
        param.value = value;
      }
    };

    const setSmooth = (node: GainNode | null, value: number, fallback = 0) => {
      setSmoothParam(node?.gain, value, fallback);
    };

    // When Live Concert Mode is active, it takes over room convolution & stage width to prevent double-reverb mud
    const concertTakesOverSpatial =
      this.concertSettings.enabled && !this.masterBypassed;

    // Spatial Stage 1: Bass-Anchored Mid/Side + Psychoacoustic Air Widener
    const widthParams = computeSpatialWidthParams(
      this.stereoWidth,
      this.masterBypassed || concertTakesOverSpatial
    );
    setSmooth(this.msMidGain, widthParams.midGain, 1);
    setSmooth(this.msSideGain, widthParams.sideGain, 1);
    setSmoothParam(
      this.msSideBassAnchor?.gain,
      widthParams.sideBassShelfDb,
      0
    );
    setSmooth(this.msAirGainL, widthParams.airGainL, 0);
    setSmooth(this.msAirGainR, widthParams.airGainR, 0);

    // Spatial Stage 2: Bauer/Meier Headphone Natural Crossfeed
    const cfParams = computeCrossfeedGains(
      this.crossfeedEnabled,
      this.masterBypassed
    );
    setSmooth(this.cfDirectGainL, cfParams.directGain, 1);
    setSmooth(this.cfDirectGainR, cfParams.directGain, 1);
    setSmooth(this.crossfeedGainL, cfParams.crossGain, 0);
    setSmooth(this.crossfeedGainR, cfParams.crossGain, 0);

    // Spatial Stage 3: RMS-Calibrated ConvolverNode Room Reverb with clickless 18ms -> swap -> 28ms transition
    if (this.reverbConvolver && this.reverbDryGain && this.reverbWetGain) {
      const effectiveRoom: SpatialRoomPreset =
        this.masterBypassed || concertTakesOverSpatial
          ? 'off'
          : this.spatialRoom;

      if (effectiveRoom === 'off') {
        if (this.reverbSwapTimer !== null) {
          window.clearTimeout(this.reverbSwapTimer);
          this.reverbSwapTimer = null;
        }
        this.reverbSwapSeq += 1;
        setSmooth(this.reverbDryGain, 1, 1);
        setSmooth(this.reverbWetGain, 0, 0);
      } else {
        let ir = this.roomIrCache.get(effectiveRoom);
        if (!ir) {
          ir = createProceduralRoomImpulseBuffer(ctx, effectiveRoom);
          this.roomIrCache.set(effectiveRoom, ir);
        }
        const { wetGain: wet, dryGain: dry } = computeSpatialReverbMix(
          this.spatialWet,
          effectiveRoom,
          this.masterBypassed
        );
        const currentWet = this.reverbWetGain.gain.value;
        const needsRoomSwap = this.reverbConvolver.buffer !== ir;

        if (
          needsRoomSwap &&
          !immediate &&
          this.reverbConvolver.buffer !== null &&
          currentWet > 0.01
        ) {
          // Audible room-to-room swap: 18ms wet micro-fade out -> swap convolver buffer -> 28ms gentle fade in
          if (this.reverbSwapTimer !== null) {
            window.clearTimeout(this.reverbSwapTimer);
            this.reverbSwapTimer = null;
          }
          const seq = ++this.reverbSwapSeq;
          setSmooth(this.reverbDryGain, dry, 1);
          try {
            this.anchorAudioParam(this.reverbWetGain.gain, now, currentWet);
            this.reverbWetGain.gain.linearRampToValueAtTime(0, now + 0.018);
          } catch {
            this.reverbWetGain.gain.value = 0;
          }

          this.reverbSwapTimer = window.setTimeout(() => {
            this.reverbSwapTimer = null;
            if (seq !== this.reverbSwapSeq) return;
            if (
              !this.musicCtx ||
              this.musicCtx !== ctx ||
              !this.reverbConvolver ||
              !this.reverbWetGain ||
              !this.reverbDryGain
            ) {
              return;
            }
            const latestRoom: SpatialRoomPreset =
              this.masterBypassed || this.concertSettings.enabled
                ? 'off'
                : this.spatialRoom;
            if (latestRoom === 'off') return;
            let latestIr = this.roomIrCache.get(latestRoom);
            if (!latestIr) {
              latestIr = createProceduralRoomImpulseBuffer(ctx, latestRoom);
              this.roomIrCache.set(latestRoom, latestIr);
            }
            try {
              this.reverbConvolver.normalize = false;
              this.reverbConvolver.buffer = latestIr;
            } catch {
              // ignore
            }
            const tNow = ctx.currentTime;
            const { wetGain: liveWet, dryGain: liveDry } =
              computeSpatialReverbMix(
                this.spatialWet,
                latestRoom,
                this.masterBypassed
              );
            try {
              this.anchorAudioParam(this.reverbWetGain.gain, tNow, 0);
              this.reverbWetGain.gain.linearRampToValueAtTime(
                liveWet,
                tNow + 0.028
              );
              this.anchorAudioParam(this.reverbDryGain.gain, tNow, liveDry);
              this.reverbDryGain.gain.setTargetAtTime(liveDry, tNow, 0.02);
            } catch {
              this.reverbWetGain.gain.value = liveWet;
              this.reverbDryGain.gain.value = liveDry;
            }
          }, 20);
        } else {
          if (this.reverbSwapTimer !== null) {
            window.clearTimeout(this.reverbSwapTimer);
            this.reverbSwapTimer = null;
          }
          this.reverbSwapSeq += 1;
          if (needsRoomSwap) {
            try {
              this.reverbConvolver.normalize = false;
              this.reverbConvolver.buffer = ir;
            } catch {
              // ignore
            }
          }
          setSmooth(this.reverbDryGain, dry, 1);
          setSmooth(this.reverbWetGain, wet, 0);
        }
      }
    }
  }

  private applyLimiterProfile(tau = 0.04): void {
    if (!this.musicCtx || !this.musicLimiter) return;
    const now = this.musicCtx.currentTime;
    const bypassed = this.masterBypassed;
    const isNight = !bypassed && this.loudnessMode === 'night';
    const targetThreshold = bypassed ? -0.3 : isNight ? -9.5 : -1.5;
    const targetKnee = bypassed ? 3 : isNight ? 16 : 8;
    const targetRatio = bypassed ? 4 : isNight ? 4.8 : 10;
    const targetRelease = bypassed ? 0.12 : isNight ? 0.22 : 0.14;
    try {
      this.anchorAudioParam(this.musicLimiter.threshold, now, -1.5);
      this.anchorAudioParam(this.musicLimiter.knee, now, 8);
      this.anchorAudioParam(this.musicLimiter.ratio, now, 10);
      this.anchorAudioParam(this.musicLimiter.release, now, 0.14);
      this.musicLimiter.threshold.setTargetAtTime(targetThreshold, now, tau);
      this.musicLimiter.knee.setTargetAtTime(targetKnee, now, tau);
      this.musicLimiter.ratio.setTargetAtTime(targetRatio, now, tau);
      this.musicLimiter.release.setTargetAtTime(targetRelease, now, tau);
    } catch {
      // ignore
    }
  }

  /**
   * Non-destructive session-level Master DSP A/B Bypass (`tau = 0.028s`).
   * Clicklessly switches eqPreampGain, 10-band EQ, Mid/Side width, Crossfeed,
   * Convolver Reverb, Loudness normalizer, and Limiter to 100% flat original audio
   * without mutating any persisted user parameters.
   */
  public setMasterBypassed(bypassed: boolean): void {
    const next = Boolean(bypassed);
    if (this.masterBypassed === next) return;
    this.masterBypassed = next;
    const bypassTau = 0.028;

    this.applyEqGainsSmoothly(bypassTau);
    this.applySpatialParamsSmoothly(false, bypassTau);
    this.applyConcertParamsSmoothly(false, bypassTau);
    this.applyLimiterProfile(bypassTau);

    if (this.musicCtx && this.loudnessGainNode) {
      const now = this.musicCtx.currentTime;
      const targetLoudness = next
        ? { gainLinear: 1, gainDb: 0 }
        : computeLoudnessTargetGain(this.smoothedLufsDb, this.loudnessMode);
      this.currentLoudnessGainDb = targetLoudness.gainDb;
      try {
        this.anchorAudioParam(this.loudnessGainNode.gain, now, 1);
        this.loudnessGainNode.gain.setTargetAtTime(
          targetLoudness.gainLinear,
          now,
          bypassTau
        );
      } catch {
        this.loudnessGainNode.gain.value = targetLoudness.gainLinear;
      }
    } else if (next) {
      this.currentLoudnessGainDb = 0;
    }

    this.emit();
  }

  public toggleMasterBypass(): void {
    this.setMasterBypassed(!this.masterBypassed);
  }

  public setLoudnessMode(mode: LoudnessMode): void {
    if (this.loudnessMode === mode) return;
    this.loudnessMode = mode;
    this.applyLimiterProfile();
    if (
      (mode === 'off' || this.masterBypassed) &&
      this.musicCtx &&
      this.loudnessGainNode
    ) {
      this.currentLoudnessGainDb = 0;
      const now = this.musicCtx.currentTime;
      try {
        this.anchorAudioParam(this.loudnessGainNode.gain, now, 1);
        this.loudnessGainNode.gain.setTargetAtTime(1, now, 0.08);
      } catch {
        this.loudnessGainNode.gain.value = 1;
      }
    }
    this.persistDsp();
    this.emit();
  }

  public setSpatialRoom(room: SpatialRoomPreset): void {
    if (this.spatialRoom === room) return;
    this.spatialRoom = room;
    if (room !== 'off' && this.spatialWet <= 0.01) {
      this.spatialWet = SPATIAL_WET_DEFAULT;
    }
    this.applySpatialParamsSmoothly();
    this.persistDsp();
    this.emit();
  }

  public setSpatialWet(wet: number): void {
    const clamped = clampSpatialWet(wet);
    if (this.spatialWet === clamped) return;
    this.spatialWet = clamped;
    this.applySpatialParamsSmoothly();
    this.persistDsp();
    this.emit();
  }

  public setStereoWidth(width: number): void {
    const clamped = clampStereoWidth(width);
    if (this.stereoWidth === clamped) return;
    this.stereoWidth = clamped;
    this.applySpatialParamsSmoothly();
    this.persistDsp();
    this.emit();
  }

  public setCrossfeedEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.crossfeedEnabled === next) return;
    this.crossfeedEnabled = next;
    this.applySpatialParamsSmoothly();
    this.persistDsp();
    this.emit();
  }

  // -------------------------------------------------------------------------
  // 4.5 Live Concert Mode (5-Stage EFX Arena / Resonance / Dragonfly Acoustics)
  // -------------------------------------------------------------------------

  private resolveNormalizedConcertSettings(
    partial?: Partial<ConcertModeSettings> | null
  ): ConcertModeSettings {
    const base = normalizeConcertSettings(partial);
    const profile: ConcertAcousticProfile = isConcertAcousticProfile(
      partial?.profile
    )
      ? partial.profile
      : isConcertAcousticProfile(base.profile)
        ? base.profile
        : CONCERT_MODE_DEFAULTS.profile ?? 'classic';
    const hasExplicitCoord =
      typeof base.seatX === 'number' &&
      Number.isFinite(base.seatX) &&
      typeof base.seatY === 'number' &&
      Number.isFinite(base.seatY);
    const telemetry = resolveConcertSeatTelemetry(
      base.venue,
      hasExplicitCoord ? { seatX: base.seatX, seatY: base.seatY } : null,
      hasExplicitCoord ? undefined : base.seatDistance
    );
    return {
      ...base,
      profile,
      seatX: telemetry.seatX,
      seatY: telemetry.seatY,
      seatDistance: clampConcertUnit(telemetry.seatDistance, base.seatDistance),
    };
  }

  private getCurrentConcertSeatTelemetry(): ConcertSeatTelemetry {
    const hasExplicitCoord =
      typeof this.concertSettings.seatX === 'number' &&
      Number.isFinite(this.concertSettings.seatX) &&
      typeof this.concertSettings.seatY === 'number' &&
      Number.isFinite(this.concertSettings.seatY);
    return resolveConcertSeatTelemetry(
      this.concertSettings.venue,
      hasExplicitCoord
        ? {
            seatX: this.concertSettings.seatX,
            seatY: this.concertSettings.seatY,
          }
        : null,
      this.concertSettings.seatDistance
    );
  }

  /**
   * Project a radial `seatDistance` slider drag along the listener's current angular bearing
   * inside the active venue (so dragging distance while seated in SoFi East/North stands slides
   * smoothly along that sector rather than snapping back to center).
   */
  private projectSeatCoordForDistance(
    venue: ConcertVenueId,
    targetDistance: number
  ): ConcertSeatCoord {
    const fallback = seatCoordFromLegacyDistance(venue, targetDistance);
    const curX = this.concertSettings.seatX;
    const curY = this.concertSettings.seatY;
    if (
      typeof curX !== 'number' ||
      !Number.isFinite(curX) ||
      typeof curY !== 'number' ||
      !Number.isFinite(curY)
    ) {
      return fallback;
    }

    if (venue === 'stadium') {
      const len = Math.hypot(curX, curY);
      if (len < 0.05) return fallback;
      const ux = curX / len;
      const uy = curY / len;
      const rMax = 1 / Math.hypot(ux / 0.96, uy / 0.86);
      let lo = 0.155;
      let hi = Math.max(lo + 0.01, rMax);
      let bestCoord = clampSeatToVenue(venue, {
        seatX: ux * ((lo + hi) * 0.5),
        seatY: uy * ((lo + hi) * 0.5),
      });
      let bestErr = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) * 0.5;
        const cand = clampSeatToVenue(venue, {
          seatX: ux * mid,
          seatY: uy * mid,
        });
        const dist = resolveConcertSeatTelemetry(venue, cand).seatDistance;
        const err = Math.abs(dist - targetDistance);
        if (err < bestErr) {
          bestErr = err;
          bestCoord = cand;
        }
        if (dist < targetDistance) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return bestErr <= 0.06 ? bestCoord : fallback;
    }

    // For end-stage venues (livehouse / arena), preserve lateral bearing while tracking target distance
    const stageOriginY = venue === 'livehouse' ? -0.82 : -0.74;
    const vx = curX;
    const vy = Math.max(0.08, curY - stageOriginY);
    const vLen = Math.hypot(vx, vy);
    if (vLen < 0.05 || Math.abs(vx) < 0.04) {
      return fallback;
    }
    const ux = vx / vLen;
    const uy = vy / vLen;
    let lo = 0.22;
    let hi = 2.05;
    let bestCoord = fallback;
    let bestErr = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      const cand = clampSeatToVenue(venue, {
        seatX: ux * mid,
        seatY: stageOriginY + uy * mid,
      });
      const dist = resolveConcertSeatTelemetry(venue, cand).seatDistance;
      const err = Math.abs(dist - targetDistance);
      if (err < bestErr) {
        bestErr = err;
        bestCoord = cand;
      }
      if (dist < targetDistance) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return bestErr <= 0.06 ? bestCoord : fallback;
  }

  private applyConcertParamsSmoothly(
    immediate = false,
    overrideTau?: number
  ): void {
    if (!this.concertGraph) return;
    this.concertGraph.applySettings(
      this.concertSettings,
      this.masterBypassed,
      this.musicPlayingState,
      immediate,
      overrideTau,
      this.getCurrentConcertSeatTelemetry()
    );
  }

  private syncConcertCrowdPlayback(immediate = false): void {
    if (!this.concertGraph) return;
    this.concertGraph.updateCrowdPlayback(
      this.concertSettings,
      this.masterBypassed,
      this.musicPlayingState,
      immediate,
      this.getCurrentConcertSeatTelemetry()
    );
  }

  private updateConcertCrowdReactiveEnvelope(): void {
    if (!this.concertGraph) return;
    this.concertGraph.updateCrowdReactiveEnvelope(
      this.concertSettings,
      this.masterBypassed,
      this.musicPlayingState,
      this.getCurrentConcertSeatTelemetry()
    );
  }

  public setConcertModeEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.concertSettings.enabled === next) return;
    if (next) {
      const preferredVenue: ConcertVenueId = this.concertVenuePickedInSession
        ? this.concertSettings.venue
        : 'stadium';
      const preferredProfile: ConcertAcousticProfile =
        this.concertProfilePickedInSession
          ? (this.concertSettings.profile ?? 'classic')
          : 'classic';
      const venueSwitched = preferredVenue !== this.concertSettings.venue;
      if (venueSwitched) {
        const defaultSeat = getDefaultSeatForVenue(preferredVenue);
        const telemetry = resolveConcertSeatTelemetry(preferredVenue, defaultSeat);
        this.concertSettings = {
          ...this.concertSettings,
          enabled: true,
          venue: preferredVenue,
          profile: preferredProfile,
          seatX: telemetry.seatX,
          seatY: telemetry.seatY,
          seatDistance: clampConcertUnit(
            telemetry.seatDistance,
            CONCERT_MODE_DEFAULTS.seatDistance
          ),
        };
      } else {
        this.concertSettings = {
          ...this.concertSettings,
          enabled: true,
          venue: preferredVenue,
          profile: preferredProfile,
        };
      }
    } else {
      this.concertSettings = { ...this.concertSettings, enabled: false };
    }
    this.applySpatialParamsSmoothly();
    this.applyConcertParamsSmoothly();
    this.persistConcert();
    this.emit();
  }

  public setConcertVenue(venue: ConcertVenueId, autoEnable = true): void {
    if (!isConcertVenueId(venue)) return;
    this.concertVenuePickedInSession = true;
    const nextEnabled = autoEnable ? true : this.concertSettings.enabled;
    const venueChanged = this.concertSettings.venue !== venue;
    if (!venueChanged && this.concertSettings.enabled === nextEnabled) {
      return;
    }

    if (venueChanged) {
      const defaultSeat = getDefaultSeatForVenue(venue);
      const telemetry = resolveConcertSeatTelemetry(venue, defaultSeat);
      this.concertSettings = {
        ...this.concertSettings,
        venue,
        enabled: nextEnabled,
        seatX: telemetry.seatX,
        seatY: telemetry.seatY,
        seatDistance: clampConcertUnit(
          telemetry.seatDistance,
          CONCERT_MODE_DEFAULTS.seatDistance
        ),
      };
    } else {
      this.concertSettings = {
        ...this.concertSettings,
        enabled: nextEnabled,
      };
    }

    this.applySpatialParamsSmoothly();
    this.applyConcertParamsSmoothly();
    this.persistConcert();
    this.emit();
  }

  public setConcertProfile(
    profile: ConcertAcousticProfile,
    autoEnable = true
  ): void {
    if (!isConcertAcousticProfile(profile)) return;
    this.concertProfilePickedInSession = true;
    const currentProfile: ConcertAcousticProfile = isConcertAcousticProfile(
      this.concertSettings.profile
    )
      ? this.concertSettings.profile
      : CONCERT_MODE_DEFAULTS.profile ?? 'classic';
    const nextEnabled = autoEnable ? true : this.concertSettings.enabled;
    const enabledChanged = this.concertSettings.enabled !== nextEnabled;
    const profileChanged = currentProfile !== profile;
    if (!profileChanged && !enabledChanged) {
      return;
    }

    this.concertSettings = {
      ...this.concertSettings,
      enabled: nextEnabled,
      profile,
    };

    if (enabledChanged) {
      this.applySpatialParamsSmoothly();
    }
    this.applyConcertParamsSmoothly(false);
    this.persistConcert();
    this.emit();
  }

  public setConcertPresence(presence: number): void {
    const clamped = clampConcertUnit(presence, CONCERT_MODE_DEFAULTS.presence);
    if (this.concertSettings.presence === clamped) return;
    this.concertSettings = { ...this.concertSettings, presence: clamped };
    this.applyConcertParamsSmoothly();
    this.persistConcert();
    this.emit();
  }

  public setConcertBassPunch(bassPunch: number): void {
    const clamped = clampConcertUnit(
      bassPunch,
      CONCERT_MODE_DEFAULTS.bassPunch
    );
    if (this.concertSettings.bassPunch === clamped) return;
    this.concertSettings = { ...this.concertSettings, bassPunch: clamped };
    this.applyConcertParamsSmoothly();
    this.persistConcert();
    this.emit();
  }

  public setConcertSeatPosition(
    seatX: number,
    seatY: number,
    autoEnable = false
  ): void {
    const telemetry = resolveConcertSeatTelemetry(this.concertSettings.venue, {
      seatX,
      seatY,
    });
    const nextDistance = clampConcertUnit(
      telemetry.seatDistance,
      this.concertSettings.seatDistance
    );
    const nextEnabled = autoEnable ? true : this.concertSettings.enabled;
    const enabledChanged = nextEnabled !== this.concertSettings.enabled;
    if (
      !enabledChanged &&
      this.concertSettings.seatX === telemetry.seatX &&
      this.concertSettings.seatY === telemetry.seatY &&
      this.concertSettings.seatDistance === nextDistance
    ) {
      return;
    }

    this.concertSettings = {
      ...this.concertSettings,
      enabled: nextEnabled,
      seatX: telemetry.seatX,
      seatY: telemetry.seatY,
      seatDistance: nextDistance,
    };
    if (enabledChanged) {
      this.applySpatialParamsSmoothly();
    }
    this.applyConcertParamsSmoothly();
    this.persistConcert();
    this.emit();
  }

  public resetConcertSeatPosition(): void {
    const defaultSeat = getDefaultSeatForVenue(this.concertSettings.venue);
    this.setConcertSeatPosition(defaultSeat.seatX, defaultSeat.seatY, false);
  }

  public setConcertSeatDistance(seatDistance: number): void {
    const clamped = clampConcertUnit(
      seatDistance,
      CONCERT_MODE_DEFAULTS.seatDistance
    );
    const projected = this.projectSeatCoordForDistance(
      this.concertSettings.venue,
      clamped
    );
    const telemetry = resolveConcertSeatTelemetry(
      this.concertSettings.venue,
      projected
    );
    if (
      this.concertSettings.seatDistance === clamped &&
      this.concertSettings.seatX === telemetry.seatX &&
      this.concertSettings.seatY === telemetry.seatY
    ) {
      return;
    }
    this.concertSettings = {
      ...this.concertSettings,
      seatDistance: clamped,
      seatX: telemetry.seatX,
      seatY: telemetry.seatY,
    };
    this.applyConcertParamsSmoothly();
    this.persistConcert();
    this.emit();
  }

  public setConcertCrowdLevel(crowdLevel: number): void {
    const clamped = clampConcertUnit(
      crowdLevel,
      CONCERT_MODE_DEFAULTS.crowdLevel
    );
    if (this.concertSettings.crowdLevel === clamped) return;
    this.concertSettings = { ...this.concertSettings, crowdLevel: clamped };
    this.applyConcertParamsSmoothly();
    this.persistConcert();
    this.emit();
  }

  public resetConcertSettings(): void {
    const defaultSeat = getDefaultSeatForVenue(CONCERT_MODE_DEFAULTS.venue);
    this.concertSettings = this.resolveNormalizedConcertSettings({
      ...CONCERT_MODE_DEFAULTS,
      enabled: this.concertSettings.enabled,
      profile: CONCERT_MODE_DEFAULTS.profile ?? 'classic',
      seatX: defaultSeat.seatX,
      seatY: defaultSeat.seatY,
    });
    this.applySpatialParamsSmoothly();
    this.applyConcertParamsSmoothly(false);
    this.persistConcert();
    this.emit();
  }

  /**
   * Slow-tracking RMS/LUFS probe invoked ~8Hz by AudioEngine while playing.
   * Also drives Stage-5 music-reactive stadium crowd energy breathing.
   */
  public updateLoudnessMeter(): void {
    this.updateConcertCrowdReactiveEnvelope();

    if (!this.musicAnalyser || !this.timeDomainBuffer || !this.musicCtx) return;
    this.musicAnalyser.getFloatTimeDomainData(this.timeDomainBuffer);

    let sumSq = 0;
    const len = this.timeDomainBuffer.length;
    for (let i = 0; i < len; i++) {
      const s = this.timeDomainBuffer[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, len));
    if (rms < 0.0025) return; // Ignore silence / fades so loudness never pumps noise floor

    const instantDbfs = 20 * Math.log10(rms);
    // Slow integration (~2s smoothing)
    this.smoothedLufsDb = this.smoothedLufsDb * 0.9 + instantDbfs * 0.1;

    if (!this.loudnessGainNode) return;
    if (this.masterBypassed) {
      this.currentLoudnessGainDb = 0;
      return;
    }
    const { gainLinear, gainDb } = computeLoudnessTargetGain(
      this.smoothedLufsDb,
      this.loudnessMode
    );
    this.currentLoudnessGainDb = gainDb;

    const now = this.musicCtx.currentTime;
    try {
      this.anchorAudioParam(this.loudnessGainNode.gain, now, 1);
      this.loudnessGainNode.gain.setTargetAtTime(gainLinear, now, 0.45);
    } catch {
      this.loudnessGainNode.gain.value = gainLinear;
    }
  }

  public getLoudnessReadout(): { lufsDb: number; gainDb: number } {
    return {
      lufsDb: Math.round(this.smoothedLufsDb * 10) / 10,
      gainDb: Math.round(this.currentLoudnessGainDb * 10) / 10,
    };
  }

  public readSpectrum(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.musicAnalyser) return false;
    this.musicAnalyser.getByteFrequencyData(target);
    return true;
  }

  public getFrequencyBinCount(): number {
    return this.musicAnalyser ? this.musicAnalyser.frequencyBinCount : 256;
  }

  // -------------------------------------------------------------------------
  // 5. Pure Procedural Web Audio 4-Track Ambient Soundscape Synthesizer
  // -------------------------------------------------------------------------

  private recordAmbientImpulse(id: AmbientTrackId, strength: number): void {
    const nowMs =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.ambientPulseState[id] = {
      intensity: Math.max(0.15, Math.min(1, strength)),
      atMs: nowMs,
    };
  }

  /**
   * Read real-time phase & transient impulse telemetry for each ambient soundscape track
   * to drive authentic audio-reactive micro-animations in AudioStudioModal.
   */
  public getAmbientTelemetry(): Record<AmbientTrackId, AmbientTelemetryEntry> {
    const nowMs =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsedSec = (nowMs - this.ambientOceanOriginMs) * 0.001;
    const duckMult =
      this.ambientAutoDuck && this.musicPlayingState ? 0.42 : 1;

    const readTrack = (
      id: AmbientTrackId,
      decayMs: number,
      phaseFreqHz: number
    ): AmbientTelemetryEntry => {
      const st = this.ambientTracks[id];
      const audible = st.enabled && !this.ambientMuted;
      const level = audible
        ? clampUnit(st.volume * this.ambientMasterVolume * duckMult)
        : 0;
      const impulse = this.ambientPulseState[id];
      const dt = Math.max(0, nowMs - impulse.atMs);
      const pulse =
        audible && dt < decayMs * 3
          ? impulse.intensity * Math.exp(-dt / decayMs)
          : 0;
      const phase = (elapsedSec * phaseFreqHz * Math.PI * 2) % (Math.PI * 2);
      return { level, pulse, phase };
    };

    return {
      rain: readTrack('rain', 260, 0.85),
      ocean: readTrack('ocean', 400, 0.12),
      fireplace: readTrack('fireplace', 210, 0.34),
      vinyl: readTrack('vinyl', 180, 0.555),
    };
  }

  private ensureAmbientContext(): AudioContext | null {
    if (this.ambientCtx && this.ambientCtx.state !== 'closed') {
      if (this.suspendTimer !== null) {
        window.clearTimeout(this.suspendTimer);
        this.suspendTimer = null;
      }
      if (this.ambientCtx.state === 'suspended') {
        void this.ambientCtx.resume().catch(() => {});
      }
      return this.ambientCtx;
    }

    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;

    try {
      const ctx = new Ctor();
      const masterGain = ctx.createGain();
      const duckGain = ctx.createGain();
      const sleepGain = ctx.createGain();

      masterGain.gain.value = this.ambientMuted
        ? 0.0001
        : Math.max(0.0001, computePerceptualVolume(this.ambientMasterVolume));
      duckGain.gain.value =
        this.ambientAutoDuck && this.musicPlayingState ? 0.38 : 1;
      sleepGain.gain.value = this.ambientSleepFadeFactor;

      masterGain.connect(duckGain);
      duckGain.connect(sleepGain);
      sleepGain.connect(ctx.destination);

      this.ambientCtx = ctx;
      this.ambientMasterGain = masterGain;
      this.ambientDuckGain = duckGain;
      this.ambientSleepGain = sleepGain;

      // Reset buffer cache on fresh AudioContext; heavy multi-second pink/brown buffers
      // are synthesized lazily in non-blocking ~1.6ms slices so preset clicks respond in 0ms.
      this.pinkBuffer = null;
      this.brownBuffer = null;
      this.pinkBufferPromise = null;
      this.brownBufferPromise = null;
      this.trackPendingInit.clear();
      this.impulseBuffer = createImpulseNoiseBuffer(ctx, 0.055);
      this.ambientOceanOriginMs =
        typeof performance !== 'undefined' ? performance.now() : Date.now();

      return ctx;
    } catch {
      return null;
    }
  }

  private areTrackBuffersReady(id: AmbientTrackId): boolean {
    switch (id) {
      case 'rain':
      case 'vinyl':
        return this.pinkBuffer !== null;
      case 'fireplace':
        return this.brownBuffer !== null;
      case 'ocean':
        return this.brownBuffer !== null && this.pinkBuffer !== null;
    }
  }

  private ensurePinkBufferAsync(ctx: AudioContext): Promise<AudioBuffer> {
    if (this.pinkBuffer && this.ambientCtx === ctx) {
      return Promise.resolve(this.pinkBuffer);
    }
    if (this.pinkBufferPromise && this.ambientCtx === ctx) {
      return this.pinkBufferPromise;
    }
    const promise = synthesizePinkNoiseBufferAsync(ctx, 3.4)
      .then((buf) => {
        if (this.ambientCtx === ctx) {
          this.pinkBuffer = buf;
        }
        return buf;
      })
      .catch((err) => {
        if (this.pinkBufferPromise === promise) {
          this.pinkBufferPromise = null;
        }
        throw err;
      });
    this.pinkBufferPromise = promise;
    return promise;
  }

  private ensureBrownBufferAsync(ctx: AudioContext): Promise<AudioBuffer> {
    if (this.brownBuffer && this.ambientCtx === ctx) {
      return Promise.resolve(this.brownBuffer);
    }
    if (this.brownBufferPromise && this.ambientCtx === ctx) {
      return this.brownBufferPromise;
    }
    const promise = synthesizeBrownNoiseBufferAsync(ctx, 4.0)
      .then((buf) => {
        if (this.ambientCtx === ctx) {
          this.brownBuffer = buf;
        }
        return buf;
      })
      .catch((err) => {
        if (this.brownBufferPromise === promise) {
          this.brownBufferPromise = null;
        }
        throw err;
      });
    this.brownBufferPromise = promise;
    return promise;
  }

  private async prepareAndMountAmbientTrack(
    id: AmbientTrackId,
    ctx: AudioContext
  ): Promise<void> {
    try {
      if (id === 'rain' || id === 'vinyl') {
        await this.ensurePinkBufferAsync(ctx);
      } else if (id === 'fireplace') {
        await this.ensureBrownBufferAsync(ctx);
      } else {
        await Promise.all([
          this.ensureBrownBufferAsync(ctx),
          this.ensurePinkBufferAsync(ctx),
        ]);
      }
    } catch {
      this.trackPendingInit.delete(id);
      return;
    }

    if (!this.trackPendingInit.has(id)) return;
    this.trackPendingInit.delete(id);

    if (
      this.ambientCtx !== ctx ||
      ctx.state === 'closed' ||
      !this.ambientMasterGain ||
      !this.ambientTracks[id].enabled ||
      this.trackNodes[id]
    ) {
      return;
    }

    const group = this.createAmbientTrackGraph(
      id,
      ctx,
      this.ambientMasterGain
    );
    this.trackNodes[id] = group;

    const now = ctx.currentTime;
    const latestVol = this.ambientTracks[id].volume;
    const targetVol = Math.max(0.0001, Math.pow(latestVol, 1.35));
    try {
      group.gain.gain.cancelScheduledValues(now);
      group.gain.gain.setTargetAtTime(targetVol, now, 0.06);
    } catch {
      group.gain.gain.value = targetVol;
    }
  }

  private applyAmbientDuckSmoothly(): void {
    if (!this.ambientCtx || !this.ambientDuckGain) return;
    const target = this.ambientAutoDuck && this.musicPlayingState ? 0.38 : 1.0;
    const now = this.ambientCtx.currentTime;
    try {
      this.ambientDuckGain.gain.cancelScheduledValues(now);
      this.ambientDuckGain.gain.setTargetAtTime(
        target,
        now,
        target < 1 ? 0.18 : 0.42
      );
    } catch {
      this.ambientDuckGain.gain.value = target;
    }
  }

  private createAmbientTrackGraph(
    id: AmbientTrackId,
    ctx: AudioContext,
    dest: AudioNode
  ): AmbientTrackNodeGroup {
    return mountAmbientSoundscapeTrack(id, ctx, dest, {
      isAudible: () =>
        this.ambientTracks[id].enabled &&
        !this.ambientMuted &&
        ctx.state === 'running',
      onImpulse: (strength: number) => this.recordAmbientImpulse(id, strength),
    });
  }

  private async prepareAndMountPhysicalAmbientTrack(
    id: AmbientTrackId,
    ctx: AudioContext
  ): Promise<void> {
    try {
      await prepareAmbientSoundscapeTrackAsync(ctx, id);
    } catch {
      this.trackPendingInit.delete(id);
      return;
    }

    if (!this.trackPendingInit.has(id)) return;
    this.trackPendingInit.delete(id);

    if (
      this.ambientCtx !== ctx ||
      ctx.state === 'closed' ||
      !this.ambientMasterGain ||
      !this.ambientTracks[id].enabled ||
      this.trackNodes[id]
    ) {
      return;
    }

    const group = this.createAmbientTrackGraph(
      id,
      ctx,
      this.ambientMasterGain
    );
    this.trackNodes[id] = group;

    const now = ctx.currentTime;
    const latestVol = this.ambientTracks[id].volume;
    const targetVol = Math.max(0.0001, Math.pow(latestVol, 1.35));
    try {
      group.gain.gain.cancelScheduledValues(now);
      group.gain.gain.setTargetAtTime(targetVol, now, 0.06);
    } catch {
      group.gain.gain.value = targetVol;
    }
  }

  private scheduleTrackCleanup(id: AmbientTrackId, delayMs = 260): void {
    const existingTimer = this.trackCleanupTimers[id];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    this.trackCleanupTimers[id] = window.setTimeout(() => {
      delete this.trackCleanupTimers[id];
      if (!this.ambientTracks[id].enabled) {
        const group = this.trackNodes[id];
        if (group) {
          group.cleanup();
          delete this.trackNodes[id];
        }
      }
    }, delayMs);
  }

  private cancelTrackCleanup(id: AmbientTrackId): void {
    const existingTimer = this.trackCleanupTimers[id];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      delete this.trackCleanupTimers[id];
    }
  }

  private syncAmbientAudioNodes(): void {
    const anyEnabled = (
      ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]
    ).some((id) => this.ambientTracks[id].enabled);

    if (!anyEnabled) {
      this.trackPendingInit.clear();
      if (this.ambientCtx && this.ambientMasterGain) {
        const now = this.ambientCtx.currentTime;
        for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]) {
          const group = this.trackNodes[id];
          if (group) {
            group.gain.gain.cancelScheduledValues(now);
            group.gain.gain.setTargetAtTime(0.0001, now, 0.045);
            this.scheduleTrackCleanup(id, 240);
          }
        }
        if (this.suspendTimer !== null) window.clearTimeout(this.suspendTimer);
        this.suspendTimer = window.setTimeout(() => {
          this.suspendTimer = null;
          const stillNone = !(
            ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]
          ).some((id) => this.ambientTracks[id].enabled);
          if (stillNone && this.ambientCtx && this.ambientCtx.state === 'running') {
            void this.ambientCtx.suspend().catch(() => {});
          }
        }, 280);
      }
      return;
    }

    const ctx = this.ensureAmbientContext();
    if (!ctx || !this.ambientMasterGain) return;

    const now = ctx.currentTime;

    const targetMaster = this.ambientMuted
      ? 0.0001
      : Math.max(0.0001, computePerceptualVolume(this.ambientMasterVolume));
    this.ambientMasterGain.gain.cancelScheduledValues(now);
    this.ambientMasterGain.gain.setTargetAtTime(targetMaster, now, 0.03);
    this.applyAmbientDuckSmoothly();

    for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]) {
      const state = this.ambientTracks[id];
      if (state.enabled) {
        this.cancelTrackCleanup(id);
        if (!this.trackNodes[id]) {
          if (isAmbientSoundscapeReady(ctx, id)) {
            this.trackPendingInit.delete(id);
            this.trackNodes[id] = this.createAmbientTrackGraph(
              id,
              ctx,
              this.ambientMasterGain
            );
          } else if (!this.trackPendingInit.has(id)) {
            this.trackPendingInit.add(id);
            void this.prepareAndMountPhysicalAmbientTrack(id, ctx);
          }
        }
      } else {
        this.trackPendingInit.delete(id);
      }
      const group = this.trackNodes[id];
      if (group) {
        const targetVol = state.enabled
          ? Math.max(0.0001, Math.pow(state.volume, 1.35))
          : 0.0001;
        group.gain.gain.cancelScheduledValues(now);
        group.gain.gain.setTargetAtTime(targetVol, now, 0.06);
        if (!state.enabled) {
          this.scheduleTrackCleanup(id, 260);
        }
      }
    }
  }

  public toggleAmbientTrack(id: AmbientTrackId, forceState?: boolean): void {
    const next =
      typeof forceState === 'boolean'
        ? forceState
        : !this.ambientTracks[id].enabled;
    if (this.ambientTracks[id].enabled === next) return;
    this.ambientTracks[id].enabled = next;
    if (next && this.ambientMuted) {
      this.ambientMuted = false;
    }
    this.syncAmbientAudioNodes();
    this.emit();
  }

  public setAmbientTrackVolume(id: AmbientTrackId, volume: number): void {
    const clamped = clampUnit(volume, DEFAULT_AMBIENT_VOLUMES[id]);
    this.ambientTracks[id].volume = clamped;
    if (clamped > 0 && !this.ambientTracks[id].enabled) {
      this.ambientTracks[id].enabled = true;
      if (this.ambientMuted) this.ambientMuted = false;
    }
    this.syncAmbientAudioNodes();
    this.persistAmbient();
    this.emit();
  }

  public setAmbientMasterVolume(volume: number): void {
    const clamped = clampUnit(volume, 0.72);
    this.ambientMasterVolume = clamped;
    if (clamped > 0 && this.ambientMuted) {
      this.ambientMuted = false;
    }
    this.syncAmbientAudioNodes();
    this.persistAmbient();
    this.emit();
  }

  public setAmbientMuted(muted: boolean): void {
    if (this.ambientMuted === muted) return;
    this.ambientMuted = muted;
    this.syncAmbientAudioNodes();
    this.emit();
  }

  public toggleAmbientMuted(): void {
    this.setAmbientMuted(!this.ambientMuted);
  }

  public setAmbientAutoDuck(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.ambientAutoDuck === next) return;
    this.ambientAutoDuck = next;
    this.applyAmbientDuckSmoothly();
    this.persistAmbient();
    this.emit();
  }

  public stopAllAmbient(immediate = false): void {
    let changed = false;
    for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]) {
      if (this.ambientTracks[id].enabled) {
        this.ambientTracks[id].enabled = false;
        changed = true;
      }
    }
    if (immediate && this.ambientCtx) {
      const now = this.ambientCtx.currentTime;
      for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]) {
        const group = this.trackNodes[id];
        if (group) {
          group.gain.gain.cancelScheduledValues(now);
          group.gain.gain.setValueAtTime(0.0001, now);
        }
      }
    }
    if (!changed && !this.ambientMuted) return;
    this.ambientMuted = false;
    this.syncAmbientAudioNodes();
    this.emit();
  }

  public applyAmbientScene(scene: AmbientScenePreset): void {
    let stateChanged = this.ambientMuted;
    let volumesChanged = false;
    this.ambientMuted = false;

    for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]) {
      const vol = scene.tracks[id];
      const cur = this.ambientTracks[id];
      if (typeof vol === 'number' && vol > 0) {
        const nextVol = clampUnit(vol);
        if (!cur.enabled) {
          cur.enabled = true;
          stateChanged = true;
        }
        if (Math.abs(cur.volume - nextVol) > 1e-4) {
          cur.volume = nextVol;
          stateChanged = true;
          volumesChanged = true;
        }
      } else if (cur.enabled) {
        cur.enabled = false;
        stateChanged = true;
      }
    }

    this.syncAmbientAudioNodes();
    if (!stateChanged) return;
    if (volumesChanged) {
      this.persistAmbient();
    }
    this.emit();
  }
}

export const audioStudio = new AudioStudioController();
