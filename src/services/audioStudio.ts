/**
 * Scaiom Studio Audio Engine Service
 * - Real 10-band Web Audio API BiquadFilterNode Graphic EQ (31Hz ~ 16kHz, -12dB ~ +12dB)
 *   with smooth de-zippered ramping, safety soft-limiter, and real-time AnalyserNode readout.
 * - 100% Procedural Local Web Audio 4-Track Ambient White Noise Synthesizer (ZERO external URLs):
 *   1) rain      - Pink noise + dual bandpass filters + randomized delicate raindrop impulses
 *   2) ocean     - Low-passed brown noise + 0.12Hz slow tidal LFO swell & filter modulation
 *   3) fireplace - Warm low-frequency hearth rumble + randomized high-frequency wood crackles
 *   4) vinyl     - Fine stylus groove hiss + 33.3 RPM texture + subtle vinyl micro-pops
 */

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

export type EqPresetId =
  | 'flat'
  | 'live'
  | 'night-bass'
  | 'clear-vocal'
  | 'airy-space'
  | 'custom';

export interface EqPreset {
  id: Exclude<EqPresetId, 'custom'>;
  name: string;
  desc: string;
  gains: readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
}

export const EQ_PRESETS: readonly EqPreset[] = [
  {
    id: 'flat',
    name: '原声直出',
    desc: '还原母带原始频响，零染色直出',
    gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'live',
    name: '现场 Live',
    desc: '增强舞台空间感与乐器分离度',
    gains: [3.5, 2.5, 1.0, -1.5, -1.0, 1.5, 3.0, 4.0, 3.5, 2.5],
  },
  {
    id: 'night-bass',
    name: '深夜暖低音',
    desc: '醇厚低频包裹并柔化高频，久听不累',
    gains: [5.5, 4.5, 3.0, 1.5, -0.5, -1.0, -1.5, -2.0, -1.5, -1.0],
  },
  {
    id: 'clear-vocal',
    name: '清澈人声',
    desc: '突出中频人声结像与唇齿质感',
    gains: [-2.0, -1.5, -0.5, 1.5, 3.5, 4.5, 3.5, 1.5, 0.5, 0.0],
  },
  {
    id: 'airy-space',
    name: '空间通透',
    desc: '轻盈空气感与细腻高频延展',
    gains: [1.5, 0.5, -1.0, -1.5, 0.0, 1.5, 3.0, 4.5, 5.5, 4.5],
  },
];

export type AmbientTrackId = 'rain' | 'ocean' | 'fireplace' | 'vinyl';

export interface AmbientTrackMeta {
  id: AmbientTrackId;
  name: string;
  subtitle: string;
  accentHex: string;
}

export const AMBIENT_TRACKS: readonly AmbientTrackMeta[] = [
  {
    id: 'rain',
    name: '细雨落窗',
    subtitle: '粉红噪声 · 双带通滤波 · 轻柔雨滴脉冲',
    accentHex: '#60a5fa',
  },
  {
    id: 'ocean',
    name: '深夜海浪',
    subtitle: '低通棕色噪声 · 0.12Hz 潮汐缓波 LFO',
    accentHex: '#2dd4bf',
  },
  {
    id: 'fireplace',
    name: '暖炉噼啪',
    subtitle: '温暖低频底噪 · 随机木柴爆裂脉冲',
    accentHex: '#fb923c',
  },
  {
    id: 'vinyl',
    name: '黑胶底噪',
    subtitle: '细腻唱针微嘶 · 33⅓ RPM 微爆点',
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

export interface AudioStudioSnapshot {
  eqEnabled: boolean;
  eqPresetId: EqPresetId;
  eqGains: number[]; // length 10, -12..+12
  musicGraphConnected: boolean;
  ambientMasterVolume: number; // 0..1
  ambientMuted: boolean;
  ambientTracks: Record<AmbientTrackId, AmbientTrackState>;
  activeAmbientCount: number;
}

const EQ_STORAGE_KEY = 'scaiom:audio-studio-eq-v1';
const AMBIENT_STORAGE_KEY = 'scaiom:audio-studio-ambient-v1';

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
    // Blend tail smoothly into head samples
    data[endIdx] = data[endIdx] * (1 - t) + data[i] * t;
  }
}

/**
 * Generate stereo Pink Noise AudioBuffer (Paul Kellet 7-pole algorithm).
 */
function createPinkNoiseBuffer(ctx: AudioContext, seconds = 4): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;
      data[i] = Math.max(-1, Math.min(1, pink * 0.11));
    }
    crossfadeLoopTail(data, Math.floor(ctx.sampleRate * 0.08));
  }
  return buffer;
}

/**
 * Generate stereo Brown (Red) Noise AudioBuffer via leaky integrator + gentle DC blocker.
 */
function createBrownNoiseBuffer(ctx: AudioContext, seconds = 5): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lastOut = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.024 * white) / 1.024;
      data[i] = Math.max(-1, Math.min(1, lastOut * 3.1));
    }
    // Remove residual DC offset
    let mean = 0;
    for (let i = 0; i < length; i++) mean += data[i];
    mean /= length;
    for (let i = 0; i < length; i++) {
      data[i] = Math.max(-1, Math.min(1, data[i] - mean));
    }
    crossfadeLoopTail(data, Math.floor(ctx.sampleRate * 0.12));
  }
  return buffer;
}

/**
 * Generate short mono transient burst buffer used for organic raindrops, fire crackles, and vinyl dust pops.
 */
function createImpulseNoiseBuffer(ctx: AudioContext, durationSec = 0.06): AudioBuffer {
  const length = Math.max(32, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const env = Math.exp((-6.5 * i) / length);
    data[i] = (Math.random() * 2 - 1) * env;
  }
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

  private ambientMasterVolume = 0.72;
  private ambientMuted = false;
  private sleepFadeFactor = 1;
  private ambientTracks: Record<AmbientTrackId, AmbientTrackState> = {
    rain: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.rain },
    ocean: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.ocean },
    fireplace: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.fireplace },
    vinyl: { enabled: false, volume: DEFAULT_AMBIENT_VOLUMES.vinyl },
  };

  // Music EQ graph refs (attached to AudioEngine's AudioContext)
  private musicCtx: AudioContext | null = null;
  private musicFilters: BiquadFilterNode[] = [];
  private musicLimiter: DynamicsCompressorNode | null = null;
  private musicAnalyser: AnalyserNode | null = null;

  // Dedicated procedural ambient synthesizer AudioContext (100% local, zero external URLs)
  private ambientCtx: AudioContext | null = null;
  private ambientMasterGain: GainNode | null = null;
  private ambientSleepGain: GainNode | null = null;
  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;
  private impulseBuffer: AudioBuffer | null = null;
  private trackNodes: Partial<Record<AmbientTrackId, AmbientTrackNodeGroup>> = {};
  private trackCleanupTimers: Partial<Record<AmbientTrackId, number>> = {};
  private suspendTimer: number | null = null;

  // Listeners & memoized snapshot for React useSyncExternalStore / subscriptions
  private listeners = new Set<StudioListener>();
  private snapshot: AudioStudioSnapshot;

  constructor() {
    this.hydrateFromStorage();
    this.snapshot = this.buildSnapshot();
  }

  private hydrateFromStorage(): void {
    if (typeof window === 'undefined') return;

    try {
      const rawEq = window.localStorage.getItem(EQ_STORAGE_KEY);
      if (rawEq) {
        const parsed = JSON.parse(rawEq) as {
          eqEnabled?: boolean;
          eqPresetId?: EqPresetId;
          eqGains?: number[];
        };
        if (typeof parsed.eqEnabled === 'boolean') {
          this.eqEnabled = parsed.eqEnabled;
        }
        if (Array.isArray(parsed.eqGains) && parsed.eqGains.length === 10) {
          this.eqGains = parsed.eqGains.map((g) => clampGain(g));
        }
        const validPresetIds = new Set<EqPresetId>([
          'flat',
          'live',
          'night-bass',
          'clear-vocal',
          'airy-space',
          'custom',
        ]);
        if (parsed.eqPresetId && validPresetIds.has(parsed.eqPresetId)) {
          this.eqPresetId = parsed.eqPresetId;
        }
      }
    } catch {
      // Ignore malformed storage
    }

    try {
      const rawAmb = window.localStorage.getItem(AMBIENT_STORAGE_KEY);
      if (rawAmb) {
        const parsed = JSON.parse(rawAmb) as {
          masterVolume?: number;
          volumes?: Partial<Record<AmbientTrackId, number>>;
        };
        if (typeof parsed.masterVolume === 'number') {
          this.ambientMasterVolume = clampUnit(parsed.masterVolume, 0.72);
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
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        EQ_STORAGE_KEY,
        JSON.stringify({
          eqEnabled: this.eqEnabled,
          eqPresetId: this.eqPresetId,
          eqGains: this.eqGains,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  private persistAmbient(): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        AMBIENT_STORAGE_KEY,
        JSON.stringify({
          masterVolume: this.ambientMasterVolume,
          volumes: {
            rain: this.ambientTracks.rain.volume,
            ocean: this.ambientTracks.ocean.volume,
            fireplace: this.ambientTracks.fireplace.volume,
            vinyl: this.ambientTracks.vinyl.volume,
          },
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  private buildSnapshot(): AudioStudioSnapshot {
    const activeAmbientCount = (
      ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]
    ).filter((id) => this.ambientTracks[id].enabled).length;

    return {
      eqEnabled: this.eqEnabled,
      eqPresetId: this.eqPresetId,
      eqGains: [...this.eqGains],
      musicGraphConnected: Boolean(this.musicAnalyser && this.musicFilters.length === 10),
      ambientMasterVolume: this.ambientMasterVolume,
      ambientMuted: this.ambientMuted,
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
  // 1. Music 10-Band EQ Chain + Real-Time AnalyserNode
  // -------------------------------------------------------------------------

  /**
   * Wire the 10-band BiquadFilterNode chain + safety soft limiter + AnalyserNode
   * inside AudioEngine's Web Audio graph.
   * Signal chain: source -> 10x BiquadFilter -> DynamicsCompressor -> AnalyserNode -> destination
   */
  public connectMusicChain(
    ctx: AudioContext,
    source: MediaElementAudioSourceNode
  ): AnalyserNode {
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
      filter.gain.value = this.eqEnabled ? this.eqGains[idx] : 0;
      return filter;
    });

    // Transparent soft safety limiter so boosting multiple EQ bands never clips harshly
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 8;
    limiter.ratio.value = 10;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.8;

    let cursor: AudioNode = source;
    for (const filter of filters) {
      cursor.connect(filter);
      cursor = filter;
    }
    cursor.connect(limiter);
    limiter.connect(analyser);
    analyser.connect(ctx.destination);

    this.musicCtx = ctx;
    this.musicFilters = filters;
    this.musicLimiter = limiter;
    this.musicAnalyser = analyser;
    this.emit();

    return analyser;
  }

  public detachMusicChain(): void {
    this.musicCtx = null;
    this.musicFilters = [];
    this.musicLimiter = null;
    this.musicAnalyser = null;
    this.emit();
  }

  private applyEqGainsSmoothly(): void {
    if (!this.musicCtx || this.musicFilters.length !== 10) return;
    const now = this.musicCtx.currentTime;
    const tau = 0.018; // 18ms exponential glide -> zero clicks/pops
    for (let i = 0; i < 10; i++) {
      const target = this.eqEnabled ? this.eqGains[i] : 0;
      const param = this.musicFilters[i].gain;
      try {
        param.cancelScheduledValues(now);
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

  public applyEqPreset(presetId: Exclude<EqPresetId, 'custom'>): void {
    const preset = EQ_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.eqGains = [...preset.gains];
    this.eqPresetId = preset.id;
    // Automatically enable EQ when user picks a tuned preset so change is audible immediately
    if (preset.id !== 'flat' && !this.eqEnabled) {
      this.eqEnabled = true;
    }
    this.applyEqGainsSmoothly();
    this.persistEq();
    this.emit();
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
    return 'custom';
  }

  /**
   * Read real-time frequency spectrum bins (0..255) from the connected music AnalyserNode.
   * Returns true if real FFT data was populated.
   */
  public readSpectrum(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.musicAnalyser) return false;
    this.musicAnalyser.getByteFrequencyData(target);
    return true;
  }

  public getFrequencyBinCount(): number {
    return this.musicAnalyser ? this.musicAnalyser.frequencyBinCount : 256;
  }

  // -------------------------------------------------------------------------
  // 2. Pure Procedural Web Audio 4-Track Ambient Soundscape Synthesizer
  // -------------------------------------------------------------------------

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
      const sleepGain = ctx.createGain();

      masterGain.gain.value = this.ambientMuted ? 0 : this.ambientMasterVolume;
      sleepGain.gain.value = this.sleepFadeFactor;

      masterGain.connect(sleepGain);
      sleepGain.connect(ctx.destination);

      this.ambientCtx = ctx;
      this.ambientMasterGain = masterGain;
      this.ambientSleepGain = sleepGain;

      // Pre-synthesize seamless procedural noise buffers once
      this.pinkBuffer = createPinkNoiseBuffer(ctx, 4.0);
      this.brownBuffer = createBrownNoiseBuffer(ctx, 5.0);
      this.impulseBuffer = createImpulseNoiseBuffer(ctx, 0.055);

      return ctx;
    } catch {
      return null;
    }
  }

  private createAmbientTrackGraph(
    id: AmbientTrackId,
    ctx: AudioContext,
    dest: AudioNode
  ): AmbientTrackNodeGroup {
    switch (id) {
      case 'rain':
        return this.buildRainTrack(ctx, dest);
      case 'ocean':
        return this.buildOceanTrack(ctx, dest);
      case 'fireplace':
        return this.buildFireplaceTrack(ctx, dest);
      case 'vinyl':
        return this.buildVinylTrack(ctx, dest);
    }
  }

  /**
   * Rain on Window:
   * Pink noise -> Dual Bandpass filters (750Hz body + 2400Hz misty shimmer) + soft lowpass ceiling
   * + randomized stereo raindrop impulses.
   */
  private buildRainTrack(ctx: AudioContext, dest: AudioNode): AmbientTrackNodeGroup {
    const outGain = ctx.createGain();
    outGain.gain.value = 0.0001;
    outGain.connect(dest);

    const src = ctx.createBufferSource();
    src.buffer = this.pinkBuffer;
    src.loop = true;

    const bpBody = ctx.createBiquadFilter();
    bpBody.type = 'bandpass';
    bpBody.frequency.value = 780;
    bpBody.Q.value = 0.72;

    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.52;

    const bpMist = ctx.createBiquadFilter();
    bpMist.type = 'bandpass';
    bpMist.frequency.value = 2450;
    bpMist.Q.value = 1.15;

    const mistGain = ctx.createGain();
    mistGain.gain.value = 0.34;

    const ceiling = ctx.createBiquadFilter();
    ceiling.type = 'lowpass';
    ceiling.frequency.value = 5400;

    src.connect(bpBody);
    bpBody.connect(bodyGain);
    bodyGain.connect(ceiling);

    src.connect(bpMist);
    bpMist.connect(mistGain);
    mistGain.connect(ceiling);

    ceiling.connect(outGain);
    src.start();

    const timers = new Set<number>();
    let alive = true;

    const scheduleDrop = () => {
      if (!alive) return;
      const delay = 130 + Math.random() * 340;
      const timerId = window.setTimeout(() => {
        timers.delete(timerId);
        if (!alive) return;
        if (
          this.ambientTracks.rain.enabled &&
          !this.ambientMuted &&
          ctx.state === 'running'
        ) {
          this.spawnRaindrop(ctx, outGain);
          // Occasional soft secondary droplet
          if (Math.random() < 0.32) {
            const subTimer = window.setTimeout(() => {
              timers.delete(subTimer);
              if (alive && this.ambientTracks.rain.enabled && ctx.state === 'running') {
                this.spawnRaindrop(ctx, outGain);
              }
            }, 35 + Math.random() * 75);
            timers.add(subTimer);
          }
        }
        scheduleDrop();
      }, delay);
      timers.add(timerId);
    };
    scheduleDrop();

    return {
      gain: outGain,
      timers,
      cleanup: () => {
        alive = false;
        for (const t of timers) window.clearTimeout(t);
        timers.clear();
        try {
          src.stop();
          src.disconnect();
          outGain.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  private spawnRaindrop(ctx: AudioContext, target: AudioNode): void {
    if (!this.impulseBuffer) return;
    try {
      const now = ctx.currentTime;
      const burst = ctx.createBufferSource();
      burst.buffer = this.impulseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1100 + Math.random() * 2600, now);
      bp.Q.value = 6 + Math.random() * 8;

      const env = ctx.createGain();
      const peak = 0.025 + Math.random() * 0.065;
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peak, now + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.032 + Math.random() * 0.022);

      const panner = ctx.createStereoPanner();
      panner.pan.value = (Math.random() * 2 - 1) * 0.72;

      burst.connect(bp);
      bp.connect(env);
      env.connect(panner);
      panner.connect(target);

      burst.start(now);
      burst.stop(now + 0.06);
      burst.onended = () => {
        burst.disconnect();
        bp.disconnect();
        env.disconnect();
        panner.disconnect();
      };
    } catch {
      // ignore transient audio errors
    }
  }

  /**
   * Midnight Ocean Waves:
   * Low-passed Brown noise + 0.12Hz slow tidal LFO modulating both cutoff frequency & swell gain
   * + subtle stereo shoreline drift.
   */
  private buildOceanTrack(ctx: AudioContext, dest: AudioNode): AmbientTrackNodeGroup {
    const outGain = ctx.createGain();
    outGain.gain.value = 0.0001;
    outGain.connect(dest);

    const src = ctx.createBufferSource();
    src.buffer = this.brownBuffer;
    src.loop = true;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 340;
    lp.Q.value = 0.85;

    // Gentle surf foam layer using pink noise lightly blended during wave crests
    const foamSrc = ctx.createBufferSource();
    foamSrc.buffer = this.pinkBuffer;
    foamSrc.loop = true;

    const foamBp = ctx.createBiquadFilter();
    foamBp.type = 'bandpass';
    foamBp.frequency.value = 980;
    foamBp.Q.value = 0.9;

    const foamGain = ctx.createGain();
    foamGain.gain.value = 0.09;

    const swellGain = ctx.createGain();
    swellGain.gain.value = 0.56;

    const panner = ctx.createStereoPanner();
    panner.pan.value = 0;

    // 0.12Hz tidal wave LFO (~8.33s full swell cycle)
    const tidalLfo = ctx.createOscillator();
    tidalLfo.type = 'sine';
    tidalLfo.frequency.value = 0.12;

    const cutoffDepth = ctx.createGain();
    cutoffDepth.gain.value = 185;
    tidalLfo.connect(cutoffDepth);
    cutoffDepth.connect(lp.frequency);

    const gainDepth = ctx.createGain();
    gainDepth.gain.value = 0.34;
    tidalLfo.connect(gainDepth);
    gainDepth.connect(swellGain.gain);

    const foamDepth = ctx.createGain();
    foamDepth.gain.value = 0.075;
    tidalLfo.connect(foamDepth);
    foamDepth.connect(foamGain.gain);

    // Subtle secondary stereo sway
    const panLfo = ctx.createOscillator();
    panLfo.type = 'sine';
    panLfo.frequency.value = 0.043;
    const panDepth = ctx.createGain();
    panDepth.gain.value = 0.24;
    panLfo.connect(panDepth);
    panDepth.connect(panner.pan);

    src.connect(lp);
    lp.connect(swellGain);

    foamSrc.connect(foamBp);
    foamBp.connect(foamGain);
    foamGain.connect(swellGain);

    swellGain.connect(panner);
    panner.connect(outGain);

    src.start();
    foamSrc.start();
    tidalLfo.start();
    panLfo.start();

    return {
      gain: outGain,
      timers: new Set<number>(),
      cleanup: () => {
        try {
          src.stop();
          foamSrc.stop();
          tidalLfo.stop();
          panLfo.stop();
          src.disconnect();
          foamSrc.disconnect();
          tidalLfo.disconnect();
          panLfo.disconnect();
          outGain.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  /**
   * Warm Fireplace:
   * Warm low-frequency rumble (lowpassed brown noise with slow flame flicker)
   * + randomized crisp high-frequency wood crackle impulses.
   */
  private buildFireplaceTrack(
    ctx: AudioContext,
    dest: AudioNode
  ): AmbientTrackNodeGroup {
    const outGain = ctx.createGain();
    outGain.gain.value = 0.0001;
    outGain.connect(dest);

    const src = ctx.createBufferSource();
    src.buffer = this.brownBuffer;
    src.loop = true;

    const warmLp = ctx.createBiquadFilter();
    warmLp.type = 'lowpass';
    warmLp.frequency.value = 205;
    warmLp.Q.value = 0.75;

    const baseGain = ctx.createGain();
    baseGain.gain.value = 0.58;

    // Gentle hearth breath LFO
    const flameLfo = ctx.createOscillator();
    flameLfo.type = 'sine';
    flameLfo.frequency.value = 0.34;
    const flameDepth = ctx.createGain();
    flameDepth.gain.value = 34;
    flameLfo.connect(flameDepth);
    flameDepth.connect(warmLp.frequency);

    src.connect(warmLp);
    warmLp.connect(baseGain);
    baseGain.connect(outGain);

    src.start();
    flameLfo.start();

    const timers = new Set<number>();
    let alive = true;

    const scheduleCrackle = () => {
      if (!alive) return;
      const delay = 85 + Math.random() * 340;
      const timerId = window.setTimeout(() => {
        timers.delete(timerId);
        if (!alive) return;
        if (
          this.ambientTracks.fireplace.enabled &&
          !this.ambientMuted &&
          ctx.state === 'running'
        ) {
          this.spawnWoodCrackle(ctx, outGain);
          // Occasional double snap
          if (Math.random() < 0.28) {
            const snapTimer = window.setTimeout(() => {
              timers.delete(snapTimer);
              if (
                alive &&
                this.ambientTracks.fireplace.enabled &&
                ctx.state === 'running'
              ) {
                this.spawnWoodCrackle(ctx, outGain);
              }
            }, 22 + Math.random() * 55);
            timers.add(snapTimer);
          }
        }
        scheduleCrackle();
      }, delay);
      timers.add(timerId);
    };
    scheduleCrackle();

    return {
      gain: outGain,
      timers,
      cleanup: () => {
        alive = false;
        for (const t of timers) window.clearTimeout(t);
        timers.clear();
        try {
          src.stop();
          flameLfo.stop();
          src.disconnect();
          flameLfo.disconnect();
          outGain.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  private spawnWoodCrackle(ctx: AudioContext, target: AudioNode): void {
    if (!this.impulseBuffer) return;
    try {
      const now = ctx.currentTime;
      const burst = ctx.createBufferSource();
      burst.buffer = this.impulseBuffer;

      const isDeepPop = Math.random() < 0.22;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(
        isDeepPop
          ? 700 + Math.random() * 650
          : 2400 + Math.random() * 4200,
        now
      );
      filter.Q.value = isDeepPop ? 2.2 : 1.6 + Math.random() * 2.8;

      const env = ctx.createGain();
      const peak = isDeepPop
        ? 0.08 + Math.random() * 0.12
        : 0.06 + Math.random() * 0.2;
      const dur = isDeepPop ? 0.022 : 0.008 + Math.random() * 0.012;
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peak, now + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      const panner = ctx.createStereoPanner();
      panner.pan.value = (Math.random() * 2 - 1) * 0.56;

      burst.connect(filter);
      filter.connect(env);
      env.connect(panner);
      panner.connect(target);

      burst.start(now);
      burst.stop(now + dur + 0.01);
      burst.onended = () => {
        burst.disconnect();
        filter.disconnect();
        env.disconnect();
        panner.disconnect();
      };
    } catch {
      // ignore
    }
  }

  /**
   * Vinyl Record Noise:
   * Delicate stylus groove hiss + 33.3 RPM (0.555Hz) gentle cyclic texture
   * + occasional micro dust crackle pops.
   */
  private buildVinylTrack(ctx: AudioContext, dest: AudioNode): AmbientTrackNodeGroup {
    const outGain = ctx.createGain();
    outGain.gain.value = 0.0001;
    outGain.connect(dest);

    const src = ctx.createBufferSource();
    src.buffer = this.pinkBuffer;
    src.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 520;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3400;
    bp.Q.value = 0.78;

    const hs = ctx.createBiquadFilter();
    hs.type = 'highshelf';
    hs.frequency.value = 6800;
    hs.gain.value = -5;

    const hissGain = ctx.createGain();
    hissGain.gain.value = 0.16;

    // 33.3 RPM platter micro-modulation (0.555 Hz)
    const rpmLfo = ctx.createOscillator();
    rpmLfo.type = 'sine';
    rpmLfo.frequency.value = 0.555;
    const rpmDepth = ctx.createGain();
    rpmDepth.gain.value = 0.028;
    rpmLfo.connect(rpmDepth);
    rpmDepth.connect(hissGain.gain);

    src.connect(hp);
    hp.connect(bp);
    bp.connect(hs);
    hs.connect(hissGain);
    hissGain.connect(outGain);

    src.start();
    rpmLfo.start();

    const timers = new Set<number>();
    let alive = true;

    const schedulePop = () => {
      if (!alive) return;
      const delay = 260 + Math.random() * 1150;
      const timerId = window.setTimeout(() => {
        timers.delete(timerId);
        if (!alive) return;
        if (
          this.ambientTracks.vinyl.enabled &&
          !this.ambientMuted &&
          ctx.state === 'running'
        ) {
          this.spawnVinylPop(ctx, outGain);
        }
        schedulePop();
      }, delay);
      timers.add(timerId);
    };
    schedulePop();

    return {
      gain: outGain,
      timers,
      cleanup: () => {
        alive = false;
        for (const t of timers) window.clearTimeout(t);
        timers.clear();
        try {
          src.stop();
          rpmLfo.stop();
          src.disconnect();
          rpmLfo.disconnect();
          outGain.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  private spawnVinylPop(ctx: AudioContext, target: AudioNode): void {
    if (!this.impulseBuffer) return;
    try {
      const now = ctx.currentTime;
      const burst = ctx.createBufferSource();
      burst.buffer = this.impulseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2800 + Math.random() * 4800, now);
      bp.Q.value = 2.4;

      const env = ctx.createGain();
      const peak = 0.045 + Math.random() * 0.11;
      const dur = 0.0035 + Math.random() * 0.0045;
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peak, now + 0.0008);
      env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      const panner = ctx.createStereoPanner();
      panner.pan.value = (Math.random() * 2 - 1) * 0.35;

      burst.connect(bp);
      bp.connect(env);
      env.connect(panner);
      panner.connect(target);

      burst.start(now);
      burst.stop(now + dur + 0.006);
      burst.onended = () => {
        burst.disconnect();
        bp.disconnect();
        env.disconnect();
        panner.disconnect();
      };
    } catch {
      // ignore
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

    // Master gain
    const targetMaster = this.ambientMuted ? 0.0001 : Math.max(0.0001, this.ambientMasterVolume);
    this.ambientMasterGain.gain.cancelScheduledValues(now);
    this.ambientMasterGain.gain.setTargetAtTime(targetMaster, now, 0.03);

    // Individual tracks
    for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]) {
      const state = this.ambientTracks[id];
      if (state.enabled) {
        this.cancelTrackCleanup(id);
        if (!this.trackNodes[id]) {
          this.trackNodes[id] = this.createAmbientTrackGraph(
            id,
            ctx,
            this.ambientMasterGain
          );
        }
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
    // Unmute automatically if user explicitly enables a track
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
    this.ambientMuted = false;
    for (const id of ['rain', 'ocean', 'fireplace', 'vinyl'] as AmbientTrackId[]) {
      const vol = scene.tracks[id];
      if (typeof vol === 'number' && vol > 0) {
        this.ambientTracks[id].enabled = true;
        this.ambientTracks[id].volume = clampUnit(vol);
      } else {
        this.ambientTracks[id].enabled = false;
      }
    }
    this.syncAmbientAudioNodes();
    this.persistAmbient();
    this.emit();
  }

  /**
   * Called by AudioEngine sleep timer during the final 5-second fade window
   * so ambient white noise gently fades alongside music.
   */
  public setSleepFadeFactor(factor: number): void {
    const clamped = clampUnit(factor, 1);
    this.sleepFadeFactor = clamped;
    if (this.ambientCtx && this.ambientSleepGain) {
      const now = this.ambientCtx.currentTime;
      this.ambientSleepGain.gain.cancelScheduledValues(now);
      this.ambientSleepGain.gain.setTargetAtTime(Math.max(0.0001, clamped), now, 0.06);
    }
  }
}

export const audioStudio = new AudioStudioController();
