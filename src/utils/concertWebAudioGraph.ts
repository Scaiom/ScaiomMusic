/**
 * ConcertWebAudioSubgraph — Modular 7-Stage Authentic BRIR & All-Pass Diffused Concert Web Audio Controller
 *
 * Encapsulates the complete real-time Web Audio node graph for Live Concert Mode so `audioStudio.ts`
 * can mount, smoothly modulate during live 2D seat dragging, switch venues clicklessly, and dispose
 * cleanly with minimal host-service boilerplate.
 *
 * Note on W3C Web Audio BiquadFilterNode Q units:
 *   All `lowpass` and `highpass` filters strictly use `Q.value = 0` (0 dB = maximally flat Butterworth,
 *   zero unwanted resonance bump), whereas `peaking` and `allpass` filters use dimensionless linear Q.
 *
 * Signal topology:
 *   inputNode ──┬──► bypassGain (1 when off / bypassed) ──────────────────────────────────────────────► sumNode
 *               └──► activeInGain ──► [Stage 1: FOH PA EQ (Anti-Boxiness 310..335Hz + Restrained Chest +
 *                                               10.5kHz Air Sheen + Oculus Delay-Ring + Open LP + Warmth)]
 *                                      ├──► [Stage 2: Pure Full-Band Phase-Coherent M/S Direct Stage
 *                                      │     (ZERO 85Hz LR2 split, ZERO 3ms floorBounce, ZERO crossPa comb,
 *                                      │      ZERO stageMatrix mono fold, ZERO hollow pinna EQ!)
 *                                      │     - Mid direct + Reconnected 13.50ms/13.82ms Front-Stage Early Arrival
 *                                      │       Air Cluster (1.6k..4.6kHz, comb-free out-of-head vocal projection)
 *                                      │     - Side -> 145Hz Low-Shelf Bass Anchor -> Spacious Width (>=1.30)
 *                                      │     - Natural Lateral 3D Steering: 0..1.45ms Haas Lead -> 2400Hz Gentle
 *                                      │       Head-Shadow (max -3.2dB) -> Open Skull LP (>=16.2kHz) ->
 *                                      │       Equal-Power Broadband ILD (3.2..4.2dB)] ───────────────► activeBus
 *                                      └──► [Dragonfly Vocal-Preserving M/S Venue Send Matrix]
 *                                            ├──► [Stage 3: Restrained 2D Ray-Traced ER ->
 *                                            │              3-Stage Coprime All-Pass Diffuser] ───────► activeBus
 *                                            ├──► [Stage 4A: All-Pass Diffused Slapback +
 *                                            │               All-Pass Diffused SoFi 3-Tier Wave Echo] ► activeBus
 *                                            └──► [Stage 4B: Venue IR Convolver + Open-Bowl Parallax] ► activeBus
 *                                     activeBus ──► wetOutGain ──► sumNode ──► energyAnalyser ──► outputNode
 *
 *   [Stage 5: Per-Venue 14s Crowd Buffer] ──► HP/LP ──► 2D Elevation M/S Width & Pan ──► crowdGain ──► crowdDestination
 */

import {
  computeConcertCrowdReactiveGain,
  computeConcertDspParams,
  computeConcertMusicEnergyNorm,
  stepConcertCrowdDynamicState,
  stepConcertReverbDucker,
  synthesizeConcertCrowdSamplesAsync,
  synthesizeConcertVenueImpulseAsync,
  type ConcertAcousticProfile,
  type ConcertCrowdDynamicState,
  type ConcertDspParams,
  type ConcertModeSettings,
  type ConcertReverbDuckerState,
  type ConcertSeatTelemetry,
  type ConcertVenueId,
} from './concertModeEngine.ts';

export type ConcertAudioParamAnchorFn = (
  param: AudioParam,
  now: number,
  fallbackValue?: number
) => number;

function nowPerfMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Unity small-signal slope soft-saturation transfer curve: f(x) = tanh(k * x) / k.
 * Guarantees f(0) = 0, f'(0) = 1.0 (zero level jump), zero DC offset, and musical PA compression on peaks.
 */
function buildUnitySlopeSoftSaturationCurve(
  k = 1.35,
  samples = 1025
): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const mid = (samples - 1) * 0.5;
  for (let i = 0; i < samples; i++) {
    const x = (i - mid) / mid;
    curve[i] = Math.tanh(k * x) / k;
  }
  return curve;
}

/**
 * Create a 3-stage Schroeder/Moorer coprime-frequency all-pass diffuser cascade.
 * Magnitude response is strictly flat 0 dB across all frequencies (zero tonal coloration and
 * unconditional stability even inside feedback loops), while dispersing crisp digital delay
 * taps into lush, velvet-like architectural concrete/canopy reflection clusters.
 */
function createAllPassDiffuserChain(
  ctx: AudioContext,
  freqsHz: readonly [number, number, number],
  qValues: readonly [number, number, number]
): { input: BiquadFilterNode; output: BiquadFilterNode } {
  const ap1 = ctx.createBiquadFilter();
  ap1.type = 'allpass';
  ap1.frequency.value = freqsHz[0];
  ap1.Q.value = qValues[0];

  const ap2 = ctx.createBiquadFilter();
  ap2.type = 'allpass';
  ap2.frequency.value = freqsHz[1];
  ap2.Q.value = qValues[1];

  const ap3 = ctx.createBiquadFilter();
  ap3.type = 'allpass';
  ap3.frequency.value = freqsHz[2];
  ap3.Q.value = qValues[2];

  ap1.connect(ap2);
  ap2.connect(ap3);
  return { input: ap1, output: ap3 };
}

function defaultAnchorParam(
  param: AudioParam,
  now: number,
  fallbackValue = 0
): number {
  const ext = param as AudioParam & {
    cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
  };
  if (typeof ext.cancelAndHoldAtTime === 'function') {
    try {
      ext.cancelAndHoldAtTime(now);
      return Number.isFinite(param.value) ? param.value : fallbackValue;
    } catch {
      // fall through
    }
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

export class ConcertWebAudioSubgraph {
  private readonly ctx: AudioContext;
  private readonly anchorParam: ConcertAudioParamAnchorFn;
  private disposed = false;

  // Stage 0: True parallel zero-phase bypass
  private readonly bypassGain: GainNode;
  private readonly activeInGain: GainNode;
  private readonly wetOutGain: GainNode;

  // Stage 1: Line-Array PA Transfer Function + Oculus Delay-Ring + Off-Axis LPF + Soft Saturation
  private readonly headroomGain: GainNode;
  private readonly subsonicHp: BiquadFilterNode;
  private readonly subWallFilter: BiquadFilterNode;
  private readonly chestBodyFilter: BiquadFilterNode;
  private readonly mudCutFilter: BiquadFilterNode;
  private readonly hornPresenceFilter: BiquadFilterNode;
  private readonly delayRingFilter: BiquadFilterNode;
  private readonly airAbsorptionFilter: BiquadFilterNode;
  private readonly paOffAxisLp: BiquadFilterNode;
  private readonly paSatDryGain: GainNode;
  private readonly paSatWetGain: GainNode;

  // Stage 2: Pure Full-Band Phase-Coherent M/S Direct Stage + Front-Stage Dual-Wavefront Air + Natural Haas 3D Steering
  private readonly midDirectGain: GainNode;
  private readonly sideBassAnchorFilter: BiquadFilterNode;
  private readonly sideGain: GainNode;
  private readonly frontPinnaHp: BiquadFilterNode;
  private readonly frontPinnaLp: BiquadFilterNode;
  private readonly frontArrivalGain: GainNode;
  private readonly frontDelayL: DelayNode;
  private readonly frontDelayR: DelayNode;
  private readonly directDelayL: DelayNode;
  private readonly directDelayR: DelayNode;
  private readonly headShadowL: BiquadFilterNode;
  private readonly headShadowR: BiquadFilterNode;
  private readonly headShadowLpL: BiquadFilterNode;
  private readonly headShadowLpR: BiquadFilterNode;
  private readonly directIldGainL: GainNode;
  private readonly directIldGainR: GainNode;

  // Dragonfly M/S Venue Send Matrix
  private readonly venueSendMidGain: GainNode;
  private readonly venueSendSideGain: GainNode;
  private readonly venueSendHp: BiquadFilterNode;
  private readonly venueSendLp: BiquadFilterNode;

  // Stage 3: Real-Time 2D Ray-Traced Binaural Early Reflections (4 Boundaries)
  private readonly erWallLp: BiquadFilterNode;
  private readonly erLeftDelay: DelayNode;
  private readonly erLeftGainL: GainNode;
  private readonly erLeftGainR: GainNode;
  private readonly erRightDelay: DelayNode;
  private readonly erRightGainL: GainNode;
  private readonly erRightGainR: GainNode;
  private readonly erRearDelayL: DelayNode;
  private readonly erRearDelayR: DelayNode;
  private readonly erRearGainL: GainNode;
  private readonly erRearGainR: GainNode;
  private readonly erCanopyDelayL: DelayNode;
  private readonly erCanopyDelayR: DelayNode;
  private readonly erCanopyGainL: GainNode;
  private readonly erCanopyGainR: GainNode;

  // Stage 4A: Primary Slapback + Multi-Tap SoFi Delay-Tower & Opposite-Bowl Echo Cluster
  private readonly slapDelayL: DelayNode;
  private readonly slapDelayR: DelayNode;
  private readonly slapHpL: BiquadFilterNode;
  private readonly slapLpL: BiquadFilterNode;
  private readonly slapHpR: BiquadFilterNode;
  private readonly slapLpR: BiquadFilterNode;
  private readonly slapFbLtoR: GainNode;
  private readonly slapFbRtoL: GainNode;
  private readonly slapbackMixGainL: GainNode;
  private readonly slapbackMixGainR: GainNode;

  private readonly stEchoHp: BiquadFilterNode;
  private readonly stEchoLp: BiquadFilterNode;
  private readonly stTap1DelayL: DelayNode;
  private readonly stTap1DelayR: DelayNode;
  private readonly stTap2DelayL: DelayNode;
  private readonly stTap2DelayR: DelayNode;
  private readonly stTap3DelayL: DelayNode;
  private readonly stTap3DelayR: DelayNode;
  private readonly stFbLtoR: GainNode;
  private readonly stFbRtoL: GainNode;
  private readonly stFbLpL: BiquadFilterNode;
  private readonly stFbLpR: BiquadFilterNode;
  private readonly stEchoMixGainL: GainNode;
  private readonly stEchoMixGainR: GainNode;

  // Stage 4B: Venue Convolver Reverb + Pre-Delay + Post Warmth + Dynamic Ducker + Open-Bowl Parallax
  private readonly reverbPreDelay: DelayNode;
  private readonly convolver: ConvolverNode;
  private readonly reverbPostWarmth: BiquadFilterNode;
  private readonly reverbWetGain: GainNode;
  private readonly reverbDuckGain: GainNode;
  private readonly echoDuckGainL: GainNode;
  private readonly echoDuckGainR: GainNode;
  private readonly reverbPanGainL: GainNode;
  private readonly reverbPanGainR: GainNode;
  private readonly irCache = new Map<string, AudioBuffer>();
  private readonly irPending = new Map<string, Promise<AudioBuffer>>();
  private irSwapTimer: ReturnType<typeof setTimeout> | null = null;
  private irSwapSeq = 0;

  // Pre-reverb dry sidechain analyser (zero reverb feedback!) + post-sum fallback analyser
  private readonly dryEnergyAnalyser: AnalyserNode;
  private readonly dryEnergyBuffer: Float32Array<ArrayBuffer>;
  private readonly energyAnalyser: AnalyserNode;
  private readonly energyBuffer: Float32Array<ArrayBuffer>;

  // Stage 5: Venue-Specific Crowd Buffers + 2D Elevation & Surround Spatializer
  private readonly crowdInputBus: GainNode;
  private readonly crowdHp: BiquadFilterNode;
  private readonly crowdLp: BiquadFilterNode;
  private readonly crowdSideGain: GainNode;
  private readonly crowdPanGainL: GainNode;
  private readonly crowdPanGainR: GainNode;
  private readonly crowdGain: GainNode;
  private readonly crowdBufferCache = new Map<ConcertVenueId, AudioBuffer>();
  private readonly crowdBufferPending = new Map<
    ConcertVenueId,
    Promise<AudioBuffer>
  >();
  private crowdSource: AudioBufferSourceNode | null = null;
  private crowdSourceVenue: ConcertVenueId | null = null;
  private crowdStopTimer: ReturnType<typeof setTimeout> | null = null;
  private crowdSwapTimer: ReturnType<typeof setTimeout> | null = null;
  private crowdSwapSeq = 0;
  private crowdDynamicState: ConcertCrowdDynamicState = {
    smoothedEnergy: 0.14,
    baselineEnergy: 0.16,
    onsetBoost: 0,
  };
  private reverbDuckerState: ConcertReverbDuckerState = {
    fastEnergy: 0,
    phraseEnergy: 0,
    reverbGainMult: 1,
    echoGainMult: 1,
  };
  private lastCrowdLpScale = 0.55;
  private dynamicTimer: ReturnType<typeof setInterval> | null = null;
  private lastDynamicTickMs = 0;

  // Latest state snapshot for async callbacks (IR / crowd swap)
  private lastSettings: ConcertModeSettings | null = null;
  private lastMasterBypassed = false;
  private lastMusicPlaying = false;
  private lastTelemetry: ConcertSeatTelemetry | null = null;

  constructor(
    ctx: AudioContext,
    inputNode: AudioNode,
    outputNode: AudioNode,
    crowdDestination: AudioNode,
    anchorParam: ConcertAudioParamAnchorFn = defaultAnchorParam
  ) {
    this.ctx = ctx;
    this.anchorParam = anchorParam;

    // -----------------------------------------------------------------------
    // Stage 0: True Parallel Zero-Phase Bypass Router
    // -----------------------------------------------------------------------
    this.bypassGain = ctx.createGain();
    this.bypassGain.gain.value = 1;
    this.activeInGain = ctx.createGain();
    this.activeInGain.gain.value = 0;
    this.wetOutGain = ctx.createGain();
    this.wetOutGain.gain.value = 0;

    const sumNode = ctx.createGain();
    sumNode.gain.value = 1;
    const activeBus = ctx.createGain();
    activeBus.gain.value = 1;
    const activeBusMerger = ctx.createChannelMerger(2);
    activeBusMerger.connect(activeBus);

    inputNode.connect(this.bypassGain);
    this.bypassGain.connect(sumNode);

    // -----------------------------------------------------------------------
    // Stage 1: Line-Array PA Transfer Function + Chest Body + Off-Axis LPF + Warmth
    // -----------------------------------------------------------------------
    this.headroomGain = ctx.createGain();
    this.headroomGain.gain.value = 1;

    this.subsonicHp = ctx.createBiquadFilter();
    this.subsonicHp.type = 'highpass';
    this.subsonicHp.frequency.value = 36;
    this.subsonicHp.Q.value = 0; // W3C Web Audio highpass Q is in dB: 0 dB = maximally flat Butterworth

    this.subWallFilter = ctx.createBiquadFilter();
    this.subWallFilter.type = 'peaking';
    this.subWallFilter.frequency.value = 56;
    this.subWallFilter.Q.value = 0.9;
    this.subWallFilter.gain.value = 0;

    this.chestBodyFilter = ctx.createBiquadFilter();
    this.chestBodyFilter.type = 'peaking';
    this.chestBodyFilter.frequency.value = 120;
    this.chestBodyFilter.Q.value = 1.1;
    this.chestBodyFilter.gain.value = 0;

    this.mudCutFilter = ctx.createBiquadFilter();
    this.mudCutFilter.type = 'peaking';
    this.mudCutFilter.frequency.value = 320;
    this.mudCutFilter.Q.value = 1.05;
    this.mudCutFilter.gain.value = 0;

    this.hornPresenceFilter = ctx.createBiquadFilter();
    this.hornPresenceFilter.type = 'peaking';
    this.hornPresenceFilter.frequency.value = 3150;
    this.hornPresenceFilter.Q.value = 0.92;
    this.hornPresenceFilter.gain.value = 0;

    this.delayRingFilter = ctx.createBiquadFilter();
    this.delayRingFilter.type = 'peaking';
    this.delayRingFilter.frequency.value = 4600;
    this.delayRingFilter.Q.value = 0.9;
    this.delayRingFilter.gain.value = 0;

    this.airAbsorptionFilter = ctx.createBiquadFilter();
    this.airAbsorptionFilter.type = 'highshelf';
    this.airAbsorptionFilter.frequency.value = 10500;
    this.airAbsorptionFilter.gain.value = 0;

    this.paOffAxisLp = ctx.createBiquadFilter();
    this.paOffAxisLp.type = 'lowpass';
    this.paOffAxisLp.frequency.value = 19400;
    this.paOffAxisLp.Q.value = 0; // 0 dB flat Butterworth rolloff

    const paWarmthShaper = ctx.createWaveShaper();
    paWarmthShaper.curve = buildUnitySlopeSoftSaturationCurve(1.35);
    paWarmthShaper.oversample = '2x';
    this.paSatDryGain = ctx.createGain();
    this.paSatDryGain.gain.value = 1;
    this.paSatWetGain = ctx.createGain();
    this.paSatWetGain.gain.value = 0;
    const paOut = ctx.createGain();
    paOut.gain.value = 1;

    // Pre-reverb dry sidechain analyser inline on active path (0 extra nodes on bypass path!)
    this.dryEnergyAnalyser = ctx.createAnalyser();
    this.dryEnergyAnalyser.fftSize = 256;
    this.dryEnergyAnalyser.smoothingTimeConstant = 0.45;
    this.dryEnergyBuffer = new Float32Array(
      new ArrayBuffer(this.dryEnergyAnalyser.fftSize * 4)
    );

    inputNode.connect(this.activeInGain);
    this.activeInGain.connect(this.dryEnergyAnalyser);
    this.dryEnergyAnalyser.connect(this.headroomGain);
    this.headroomGain.connect(this.subsonicHp);
    this.subsonicHp.connect(this.subWallFilter);
    this.subWallFilter.connect(this.chestBodyFilter);
    this.chestBodyFilter.connect(this.mudCutFilter);
    this.mudCutFilter.connect(this.hornPresenceFilter);
    this.hornPresenceFilter.connect(this.delayRingFilter);
    this.delayRingFilter.connect(this.airAbsorptionFilter);
    this.airAbsorptionFilter.connect(this.paOffAxisLp);

    this.paOffAxisLp.connect(this.paSatDryGain);
    this.paSatDryGain.connect(paOut);
    this.paOffAxisLp.connect(paWarmthShaper);
    paWarmthShaper.connect(this.paSatWetGain);
    this.paSatWetGain.connect(paOut);

    // -----------------------------------------------------------------------
    // Stage 2: Pure Full-Band Phase-Coherent Direct Path (Zero 85Hz LR2 Split,
    //          Zero 3ms floorBounce, Zero crossPa comb, Zero 0ms stageMatrix fold,
    //          Zero hollow pinna EQ!)
    //          - Full-band Mid direct + Reconnected db9b695 Front-Stage Early Arrival
    //            Air Cluster (13.50ms L / 13.82ms R, 1.6k..4.6kHz bandpass)
    //          - Smooth 145Hz M/S Side Low-Shelf bass anchor + Spacious >=1.30 Width
    //          - Natural Lateral 3D Steering: Full-Band Haas Lead (0..1.45ms) ->
    //            Gentle Head-Shadow Shelf (2400Hz, max -3.2dB) -> Open Skull LP
    //            (>=16.2kHz, Q=0 dB) -> Equal-Power Broadband ILD (3.2..4.2dB)
    // -----------------------------------------------------------------------
    const msSplitter = ctx.createChannelSplitter(2);
    const midInL = ctx.createGain();
    const midInR = ctx.createGain();
    midInL.gain.value = 0.5;
    midInR.gain.value = 0.5;
    const midBus = ctx.createGain();
    midBus.gain.value = 1;

    const sideInL = ctx.createGain();
    const sideInR = ctx.createGain();
    sideInL.gain.value = 0.5;
    sideInR.gain.value = -0.5;
    const sideBus = ctx.createGain();
    sideBus.gain.value = 1;

    paOut.connect(msSplitter);
    msSplitter.connect(midInL, 0);
    msSplitter.connect(midInR, 1);
    midInL.connect(midBus);
    midInR.connect(midBus);
    msSplitter.connect(sideInL, 0);
    msSplitter.connect(sideInR, 1);
    sideInL.connect(sideBus);
    sideInR.connect(sideBus);

    this.midDirectGain = ctx.createGain();
    this.midDirectGain.gain.value = 1;
    // Smooth 145Hz low-shelf on Side channel only: anchors sub-bass cleanly with zero crossover phase tear!
    this.sideBassAnchorFilter = ctx.createBiquadFilter();
    this.sideBassAnchorFilter.type = 'lowshelf';
    this.sideBassAnchorFilter.frequency.value = 145;
    this.sideBassAnchorFilter.gain.value = 0;

    this.sideGain = ctx.createGain();
    this.sideGain.gain.value = 1;
    const sideToL = ctx.createGain();
    const sideToR = ctx.createGain();
    sideToL.gain.value = 1;
    sideToR.gain.value = -1;

    // Front-Stage Out-of-Head Early Arrival / Far-Field Dual-Wavefront Air Cluster
    // Near/mid (d<=0.55): 13.50ms L / 13.82ms R, 1.6k..4.6kHz; Far (d>0.55): dynamically widens & delays for dual-array wavefront coupling
    this.frontPinnaHp = ctx.createBiquadFilter();
    this.frontPinnaHp.type = 'highpass';
    this.frontPinnaHp.frequency.value = 1600;
    this.frontPinnaHp.Q.value = 0; // 0 dB flat Butterworth
    this.frontPinnaLp = ctx.createBiquadFilter();
    this.frontPinnaLp.type = 'lowpass';
    this.frontPinnaLp.frequency.value = 4600;
    this.frontPinnaLp.Q.value = 0; // 0 dB flat Butterworth
    this.frontArrivalGain = ctx.createGain();
    this.frontArrivalGain.gain.value = 0;
    this.frontDelayL = ctx.createDelay(0.05);
    this.frontDelayR = ctx.createDelay(0.05);
    this.frontDelayL.delayTime.value = 0.0135;
    this.frontDelayR.delayTime.value = 0.01382;

    const directStageMerger = ctx.createChannelMerger(2);
    midBus.connect(this.midDirectGain);
    this.midDirectGain.connect(directStageMerger, 0, 0);
    this.midDirectGain.connect(directStageMerger, 0, 1);

    midBus.connect(this.frontPinnaHp);
    this.frontPinnaHp.connect(this.frontPinnaLp);
    this.frontPinnaLp.connect(this.frontArrivalGain);
    this.frontArrivalGain.connect(this.frontDelayL);
    this.frontArrivalGain.connect(this.frontDelayR);
    this.frontDelayL.connect(directStageMerger, 0, 0);
    this.frontDelayR.connect(directStageMerger, 0, 1);

    sideBus.connect(this.sideBassAnchorFilter);
    this.sideBassAnchorFilter.connect(this.sideGain);
    this.sideGain.connect(sideToL);
    this.sideGain.connect(sideToR);
    sideToL.connect(directStageMerger, 0, 0);
    sideToR.connect(directStageMerger, 0, 1);

    // Pure Full-Band Lateral 3D Steering (completely transparent 0dB / 0ms delta at center 0°!)
    const directEarSplitter = ctx.createChannelSplitter(2);
    directStageMerger.connect(directEarSplitter);

    this.directDelayL = ctx.createDelay(0.02);
    this.directDelayR = ctx.createDelay(0.02);
    this.directDelayL.delayTime.value = 0.0005;
    this.directDelayR.delayTime.value = 0.0005;

    this.headShadowL = ctx.createBiquadFilter();
    this.headShadowL.type = 'highshelf';
    this.headShadowL.frequency.value = 2400;
    this.headShadowL.gain.value = 0;

    this.headShadowR = ctx.createBiquadFilter();
    this.headShadowR.type = 'highshelf';
    this.headShadowR.frequency.value = 2400;
    this.headShadowR.gain.value = 0;

    this.headShadowLpL = ctx.createBiquadFilter();
    this.headShadowLpL.type = 'lowpass';
    this.headShadowLpL.frequency.value = 20000;
    this.headShadowLpL.Q.value = 0; // 0 dB flat Butterworth

    this.headShadowLpR = ctx.createBiquadFilter();
    this.headShadowLpR.type = 'lowpass';
    this.headShadowLpR.frequency.value = 20000;
    this.headShadowLpR.Q.value = 0; // 0 dB flat Butterworth

    this.directIldGainL = ctx.createGain();
    this.directIldGainR = ctx.createGain();
    this.directIldGainL.gain.value = 1;
    this.directIldGainR.gain.value = 1;

    directEarSplitter.connect(this.directDelayL, 0);
    this.directDelayL.connect(this.headShadowL);
    this.headShadowL.connect(this.headShadowLpL);
    this.headShadowLpL.connect(this.directIldGainL);
    this.directIldGainL.connect(activeBusMerger, 0, 0);

    directEarSplitter.connect(this.directDelayR, 1);
    this.directDelayR.connect(this.headShadowR);
    this.headShadowR.connect(this.headShadowLpR);
    this.headShadowLpR.connect(this.directIldGainR);
    this.directIldGainR.connect(activeBusMerger, 0, 1);

    // -----------------------------------------------------------------------
    // Dragonfly Vocal-Preserving M/S Venue Send Matrix
    // -----------------------------------------------------------------------
    this.venueSendMidGain = ctx.createGain();
    this.venueSendMidGain.gain.value = 0;
    this.venueSendSideGain = ctx.createGain();
    this.venueSendSideGain.gain.value = 0;
    const venueSideToL = ctx.createGain();
    const venueSideToR = ctx.createGain();
    venueSideToL.gain.value = 1;
    venueSideToR.gain.value = -1;
    const venueSendMerger = ctx.createChannelMerger(2);

    this.venueSendHp = ctx.createBiquadFilter();
    this.venueSendHp.type = 'highpass';
    this.venueSendHp.frequency.value = 300;
    this.venueSendHp.Q.value = 0; // 0 dB flat Butterworth
    this.venueSendLp = ctx.createBiquadFilter();
    this.venueSendLp.type = 'lowpass';
    this.venueSendLp.frequency.value = 4700;
    this.venueSendLp.Q.value = 0; // 0 dB flat Butterworth

    midBus.connect(this.venueSendMidGain);
    this.venueSendMidGain.connect(venueSendMerger, 0, 0);
    this.venueSendMidGain.connect(venueSendMerger, 0, 1);
    sideBus.connect(this.venueSendSideGain);
    this.venueSendSideGain.connect(venueSideToL);
    this.venueSendSideGain.connect(venueSideToR);
    venueSideToL.connect(venueSendMerger, 0, 0);
    venueSideToR.connect(venueSendMerger, 0, 1);
    venueSendMerger.connect(this.venueSendHp);
    this.venueSendHp.connect(this.venueSendLp);

    // -----------------------------------------------------------------------
    // Stage 3: Restrained Real-Time 2D Ray-Traced Binaural Early Reflections
    //          routed through 3-Stage Coprime All-Pass Diffuser (L: 347/941/2381Hz,
    //          R: 389/1063/2617Hz) -> lush architectural concrete/brick dispersion!
    // -----------------------------------------------------------------------
    this.erWallLp = ctx.createBiquadFilter();
    this.erWallLp.type = 'lowpass';
    this.erWallLp.frequency.value = 3900;
    this.erWallLp.Q.value = 0; // 0 dB flat Butterworth
    const erSplitter = ctx.createChannelSplitter(2);
    this.venueSendLp.connect(this.erWallLp);
    this.erWallLp.connect(erSplitter);

    const erBusL = ctx.createGain();
    const erBusR = ctx.createGain();
    erBusL.gain.value = 1;
    erBusR.gain.value = 1;
    const erDiffuserL = createAllPassDiffuserChain(ctx, [347, 941, 2381], [0.78, 0.92, 1.06]);
    const erDiffuserR = createAllPassDiffuserChain(ctx, [389, 1063, 2617], [0.8, 0.95, 1.08]);
    erBusL.connect(erDiffuserL.input);
    erDiffuserL.output.connect(activeBusMerger, 0, 0);
    erBusR.connect(erDiffuserR.input);
    erDiffuserR.output.connect(activeBusMerger, 0, 1);

    // Left Wing Wall/Bowl Tap (binaural: strong L + 0.42ms ITD cross to R)
    const erLeftMixL = ctx.createGain();
    const erLeftMixR = ctx.createGain();
    erLeftMixL.gain.value = 0.78;
    erLeftMixR.gain.value = 0.22;
    this.erLeftDelay = ctx.createDelay(0.25);
    this.erLeftDelay.delayTime.value = 0.024;
    const erLeftContraItd = ctx.createDelay(0.01);
    erLeftContraItd.delayTime.value = 0.00042;
    this.erLeftGainL = ctx.createGain();
    this.erLeftGainR = ctx.createGain();
    this.erLeftGainL.gain.value = 0;
    this.erLeftGainR.gain.value = 0;

    erSplitter.connect(erLeftMixL, 0);
    erSplitter.connect(erLeftMixR, 1);
    erLeftMixL.connect(this.erLeftDelay);
    erLeftMixR.connect(this.erLeftDelay);
    this.erLeftDelay.connect(this.erLeftGainL);
    this.erLeftGainL.connect(erBusL);
    this.erLeftDelay.connect(erLeftContraItd);
    erLeftContraItd.connect(this.erLeftGainR);
    this.erLeftGainR.connect(erBusR);

    // Right Wing Wall/Bowl Tap (binaural: strong R + 0.42ms ITD cross to L)
    const erRightMixR = ctx.createGain();
    const erRightMixL = ctx.createGain();
    erRightMixR.gain.value = 0.78;
    erRightMixL.gain.value = 0.22;
    this.erRightDelay = ctx.createDelay(0.25);
    this.erRightDelay.delayTime.value = 0.026;
    const erRightContraItd = ctx.createDelay(0.01);
    erRightContraItd.delayTime.value = 0.00042;
    this.erRightGainL = ctx.createGain();
    this.erRightGainR = ctx.createGain();
    this.erRightGainL.gain.value = 0;
    this.erRightGainR.gain.value = 0;

    erSplitter.connect(erRightMixR, 1);
    erSplitter.connect(erRightMixL, 0);
    erRightMixR.connect(this.erRightDelay);
    erRightMixL.connect(this.erRightDelay);
    this.erRightDelay.connect(this.erRightGainR);
    this.erRightGainR.connect(erBusR);
    this.erRightDelay.connect(erRightContraItd);
    erRightContraItd.connect(this.erRightGainL);
    this.erRightGainL.connect(erBusL);

    // Rear / Opposite Stand Tap
    this.erRearDelayL = ctx.createDelay(0.25);
    this.erRearDelayR = ctx.createDelay(0.25);
    this.erRearDelayL.delayTime.value = 0.042;
    this.erRearDelayR.delayTime.value = 0.045;
    this.erRearGainL = ctx.createGain();
    this.erRearGainR = ctx.createGain();
    this.erRearGainL.gain.value = 0;
    this.erRearGainR.gain.value = 0;
    erSplitter.connect(this.erRearDelayL, 0);
    this.erRearDelayL.connect(this.erRearGainL);
    this.erRearGainL.connect(erBusL);
    erSplitter.connect(this.erRearDelayR, 1);
    this.erRearDelayR.connect(this.erRearGainR);
    this.erRearGainR.connect(erBusR);

    // Overhead Truss / Dome / ETFE Canopy Tap
    this.erCanopyDelayL = ctx.createDelay(0.25);
    this.erCanopyDelayR = ctx.createDelay(0.25);
    this.erCanopyDelayL.delayTime.value = 0.036;
    this.erCanopyDelayR.delayTime.value = 0.0377;
    this.erCanopyGainL = ctx.createGain();
    this.erCanopyGainR = ctx.createGain();
    this.erCanopyGainL.gain.value = 0;
    this.erCanopyGainR.gain.value = 0;
    erSplitter.connect(this.erCanopyDelayL, 0);
    this.erCanopyDelayL.connect(this.erCanopyGainL);
    this.erCanopyGainL.connect(erBusL);
    erSplitter.connect(this.erCanopyDelayR, 1);
    this.erCanopyDelayR.connect(this.erCanopyGainR);
    this.erCanopyGainR.connect(erBusR);

    // -----------------------------------------------------------------------
    // Stage 4A: All-Pass Diffused Slapback + All-Pass Diffused SoFi 3-Tier Bowl Wave Echo
    //           (3-stage coprime all-pass cascades turn sterile digital taps into smooth,
    //            velvet stadium stand wave-echoes — zero KTV ping-pong!)
    // -----------------------------------------------------------------------
    const slapSplitter = ctx.createChannelSplitter(2);
    this.slapDelayL = ctx.createDelay(0.35);
    this.slapDelayR = ctx.createDelay(0.35);
    this.slapDelayL.delayTime.value = 0.082;
    this.slapDelayR.delayTime.value = 0.098;

    this.slapHpL = ctx.createBiquadFilter();
    this.slapHpL.type = 'highpass';
    this.slapHpL.frequency.value = 360;
    this.slapHpL.Q.value = 0; // 0 dB flat Butterworth
    this.slapLpL = ctx.createBiquadFilter();
    this.slapLpL.type = 'lowpass';
    this.slapLpL.frequency.value = 2600;
    this.slapLpL.Q.value = 0; // 0 dB flat Butterworth

    this.slapHpR = ctx.createBiquadFilter();
    this.slapHpR.type = 'highpass';
    this.slapHpR.frequency.value = 360;
    this.slapHpR.Q.value = 0; // 0 dB flat Butterworth
    this.slapLpR = ctx.createBiquadFilter();
    this.slapLpR.type = 'lowpass';
    this.slapLpR.frequency.value = 2600;
    this.slapLpR.Q.value = 0; // 0 dB flat Butterworth

    const slapDiffuserL = createAllPassDiffuserChain(ctx, [311, 887, 2243], [0.82, 0.96, 1.1]);
    const slapDiffuserR = createAllPassDiffuserChain(ctx, [353, 997, 2477], [0.84, 0.98, 1.12]);

    this.slapFbLtoR = ctx.createGain();
    this.slapFbRtoL = ctx.createGain();
    this.slapFbLtoR.gain.value = 0;
    this.slapFbRtoL.gain.value = 0;
    this.slapbackMixGainL = ctx.createGain();
    this.slapbackMixGainR = ctx.createGain();
    this.slapbackMixGainL.gain.value = 0;
    this.slapbackMixGainR.gain.value = 0;

    // Shared real-time sidechain ducking bus for slapback & stadium echoes (unity 1.0 when ducking is off)
    this.echoDuckGainL = ctx.createGain();
    this.echoDuckGainR = ctx.createGain();
    this.echoDuckGainL.gain.value = 1;
    this.echoDuckGainR.gain.value = 1;
    this.echoDuckGainL.connect(activeBusMerger, 0, 0);
    this.echoDuckGainR.connect(activeBusMerger, 0, 1);

    this.venueSendLp.connect(slapSplitter);
    slapSplitter.connect(this.slapDelayL, 0);
    this.slapDelayL.connect(this.slapHpL);
    this.slapHpL.connect(this.slapLpL);
    this.slapLpL.connect(slapDiffuserL.input);
    slapDiffuserL.output.connect(this.slapbackMixGainR);
    this.slapbackMixGainR.connect(this.echoDuckGainR);
    slapDiffuserL.output.connect(this.slapFbLtoR);
    this.slapFbLtoR.connect(this.slapDelayR);

    slapSplitter.connect(this.slapDelayR, 1);
    this.slapDelayR.connect(this.slapHpR);
    this.slapHpR.connect(this.slapLpR);
    this.slapLpR.connect(slapDiffuserR.input);
    slapDiffuserR.output.connect(this.slapbackMixGainL);
    this.slapbackMixGainL.connect(this.echoDuckGainL);
    slapDiffuserR.output.connect(this.slapFbRtoL);
    this.slapFbRtoL.connect(this.slapDelayL);

    // 3-Tier SoFi Stadium All-Pass Diffused Wavefront Echo Network (115..255ms, 360Hz..2750Hz silky vocal-air bandpass)
    this.stEchoHp = ctx.createBiquadFilter();
    this.stEchoHp.type = 'highpass';
    this.stEchoHp.frequency.value = 360;
    this.stEchoHp.Q.value = 0; // 0 dB flat Butterworth
    this.stEchoLp = ctx.createBiquadFilter();
    this.stEchoLp.type = 'lowpass';
    this.stEchoLp.frequency.value = 2450;
    this.stEchoLp.Q.value = 0; // 0 dB flat Butterworth
    const stEchoSplitter = ctx.createChannelSplitter(2);
    const stEchoSumL = ctx.createGain();
    const stEchoSumR = ctx.createGain();
    stEchoSumL.gain.value = 1;
    stEchoSumR.gain.value = 1;

    this.stTap1DelayL = ctx.createDelay(0.35);
    this.stTap1DelayR = ctx.createDelay(0.35);
    this.stTap2DelayL = ctx.createDelay(0.35);
    this.stTap2DelayR = ctx.createDelay(0.35);
    this.stTap3DelayL = ctx.createDelay(0.35);
    this.stTap3DelayR = ctx.createDelay(0.35);
    this.stTap1DelayL.delayTime.value = 0.122;
    this.stTap1DelayR.delayTime.value = 0.134;
    this.stTap2DelayL.delayTime.value = 0.172;
    this.stTap2DelayR.delayTime.value = 0.186;
    this.stTap3DelayL.delayTime.value = 0.218;
    this.stTap3DelayR.delayTime.value = 0.232;

    const stTap1GainL = ctx.createGain();
    const stTap1GainR = ctx.createGain();
    stTap1GainL.gain.value = 0.48;
    stTap1GainR.gain.value = 0.48;
    const stTap2GainL = ctx.createGain();
    const stTap2GainR = ctx.createGain();
    stTap2GainL.gain.value = 0.34;
    stTap2GainR.gain.value = 0.34;
    const stTap3GainL = ctx.createGain();
    const stTap3GainR = ctx.createGain();
    stTap3GainL.gain.value = 0.22;
    stTap3GainR.gain.value = 0.22;

    this.stFbLtoR = ctx.createGain();
    this.stFbRtoL = ctx.createGain();
    this.stFbLtoR.gain.value = 0;
    this.stFbRtoL.gain.value = 0;
    this.stFbLpL = ctx.createBiquadFilter();
    this.stFbLpR = ctx.createBiquadFilter();
    this.stFbLpL.type = 'lowpass';
    this.stFbLpR.type = 'lowpass';
    this.stFbLpL.frequency.value = 1850;
    this.stFbLpR.frequency.value = 1850;
    this.stFbLpL.Q.value = 0; // 0 dB flat Butterworth
    this.stFbLpR.Q.value = 0; // 0 dB flat Butterworth
    const stFbApL = ctx.createBiquadFilter();
    const stFbApR = ctx.createBiquadFilter();
    stFbApL.type = 'allpass';
    stFbApR.type = 'allpass';
    stFbApL.frequency.value = 613;
    stFbApR.frequency.value = 709;
    stFbApL.Q.value = 0.92;
    stFbApR.Q.value = 0.92;

    const stEchoDiffuserL = createAllPassDiffuserChain(ctx, [347, 941, 2381], [0.85, 1.0, 1.15]);
    const stEchoDiffuserR = createAllPassDiffuserChain(ctx, [389, 1063, 2617], [0.88, 1.04, 1.15]);

    this.stEchoMixGainL = ctx.createGain();
    this.stEchoMixGainR = ctx.createGain();
    this.stEchoMixGainL.gain.value = 0;
    this.stEchoMixGainR.gain.value = 0;

    this.venueSendLp.connect(this.stEchoHp);
    this.stEchoHp.connect(this.stEchoLp);
    this.stEchoLp.connect(stEchoSplitter);

    // Tier 1: Oculus / Delay-Tower Bounce (direct L/R)
    stEchoSplitter.connect(this.stTap1DelayL, 0);
    this.stTap1DelayL.connect(stTap1GainL);
    stTap1GainL.connect(stEchoSumL);
    stEchoSplitter.connect(this.stTap1DelayR, 1);
    this.stTap1DelayR.connect(stTap1GainR);
    stTap1GainR.connect(stEchoSumR);

    // Tier 2: Opposite Bowl Concrete Riser (all-pass dispersed cross-coupled regeneration)
    stEchoSplitter.connect(this.stTap2DelayL, 0);
    this.stTap2DelayL.connect(stTap2GainL);
    stTap2GainL.connect(stEchoSumR);
    this.stTap2DelayL.connect(this.stFbLpL);
    this.stFbLpL.connect(stFbApL);
    stFbApL.connect(this.stFbLtoR);
    this.stFbLtoR.connect(this.stTap2DelayR);

    stEchoSplitter.connect(this.stTap2DelayR, 1);
    this.stTap2DelayR.connect(stTap2GainR);
    stTap2GainR.connect(stEchoSumL);
    this.stTap2DelayR.connect(this.stFbLpR);
    this.stFbLpR.connect(stFbApR);
    stFbApR.connect(this.stFbRtoL);
    this.stFbRtoL.connect(this.stTap2DelayL);

    // Tier 3: Far SoFi Endzone / 58m Canopy Return
    stEchoSplitter.connect(this.stTap3DelayL, 0);
    this.stTap3DelayL.connect(stTap3GainL);
    stTap3GainL.connect(stEchoSumL);
    stEchoSplitter.connect(this.stTap3DelayR, 1);
    this.stTap3DelayR.connect(stTap3GainR);
    stTap3GainR.connect(stEchoSumR);

    stEchoSumL.connect(stEchoDiffuserL.input);
    stEchoDiffuserL.output.connect(this.stEchoMixGainL);
    this.stEchoMixGainL.connect(this.echoDuckGainL);
    stEchoSumR.connect(stEchoDiffuserR.input);
    stEchoDiffuserR.output.connect(this.stEchoMixGainR);
    this.stEchoMixGainR.connect(this.echoDuckGainR);

    // -----------------------------------------------------------------------
    // Stage 4B: Venue Stereo Convolver Reverb (normalize = false) + Pre-Delay + Dynamic Ducker + Open-Bowl Parallax
    // -----------------------------------------------------------------------
    this.reverbPreDelay = ctx.createDelay(0.12);
    this.reverbPreDelay.delayTime.value = 0;
    this.convolver = ctx.createConvolver();
    this.convolver.normalize = false;
    this.reverbPostWarmth = ctx.createBiquadFilter();
    this.reverbPostWarmth.type = 'highshelf';
    this.reverbPostWarmth.frequency.value = 3800;
    this.reverbPostWarmth.gain.value = 0;
    this.reverbWetGain = ctx.createGain();
    this.reverbWetGain.gain.value = 0;
    this.reverbDuckGain = ctx.createGain();
    this.reverbDuckGain.gain.value = 1;
    const reverbOutSplitter = ctx.createChannelSplitter(2);
    this.reverbPanGainL = ctx.createGain();
    this.reverbPanGainR = ctx.createGain();
    this.reverbPanGainL.gain.value = 1;
    this.reverbPanGainR.gain.value = 1;

    this.venueSendLp.connect(this.reverbPreDelay);
    this.reverbPreDelay.connect(this.convolver);
    this.convolver.connect(this.reverbPostWarmth);
    this.reverbPostWarmth.connect(this.reverbWetGain);
    this.reverbWetGain.connect(this.reverbDuckGain);
    this.reverbDuckGain.connect(reverbOutSplitter);
    reverbOutSplitter.connect(this.reverbPanGainL, 0);
    this.reverbPanGainL.connect(activeBusMerger, 0, 0);
    reverbOutSplitter.connect(this.reverbPanGainR, 1);
    this.reverbPanGainR.connect(activeBusMerger, 0, 1);

    activeBus.connect(this.wetOutGain);
    this.wetOutGain.connect(sumNode);

    // Pre-volume bit-transparent energy analyser -> outputNode
    this.energyAnalyser = ctx.createAnalyser();
    this.energyAnalyser.fftSize = 256;
    this.energyAnalyser.smoothingTimeConstant = 0.65;
    this.energyBuffer = new Float32Array(
      new ArrayBuffer(this.energyAnalyser.fftSize * 4)
    );
    sumNode.connect(this.energyAnalyser);
    this.energyAnalyser.connect(outputNode);

    // -----------------------------------------------------------------------
    // Stage 5: Venue-Specific Crowd Chain + 2D Elevation & Surround Spatializer
    // -----------------------------------------------------------------------
    this.crowdInputBus = ctx.createGain();
    this.crowdInputBus.gain.value = 1;

    this.crowdHp = ctx.createBiquadFilter();
    this.crowdHp.type = 'highpass';
    this.crowdHp.frequency.value = 150;
    this.crowdHp.Q.value = 0; // 0 dB flat Butterworth

    this.crowdLp = ctx.createBiquadFilter();
    this.crowdLp.type = 'lowpass';
    this.crowdLp.frequency.value = 4900;
    this.crowdLp.Q.value = 0; // 0 dB flat Butterworth

    const crowdSplitter = ctx.createChannelSplitter(2);
    const crowdMidL = ctx.createGain();
    const crowdMidR = ctx.createGain();
    crowdMidL.gain.value = 0.5;
    crowdMidR.gain.value = 0.5;
    const crowdMidBus = ctx.createGain();
    crowdMidBus.gain.value = 1;

    const crowdSideL = ctx.createGain();
    const crowdSideR = ctx.createGain();
    crowdSideL.gain.value = 0.5;
    crowdSideR.gain.value = -0.5;
    this.crowdSideGain = ctx.createGain();
    this.crowdSideGain.gain.value = 1;
    const crowdSideToL = ctx.createGain();
    const crowdSideToR = ctx.createGain();
    crowdSideToL.gain.value = 1;
    crowdSideToR.gain.value = -1;

    const crowdOutL = ctx.createGain();
    const crowdOutR = ctx.createGain();
    this.crowdPanGainL = ctx.createGain();
    this.crowdPanGainR = ctx.createGain();
    this.crowdPanGainL.gain.value = 1;
    this.crowdPanGainR.gain.value = 1;
    const crowdMerger = ctx.createChannelMerger(2);

    this.crowdGain = ctx.createGain();
    this.crowdGain.gain.value = 0;

    this.crowdInputBus.connect(this.crowdHp);
    this.crowdHp.connect(this.crowdLp);
    this.crowdLp.connect(crowdSplitter);
    crowdSplitter.connect(crowdMidL, 0);
    crowdSplitter.connect(crowdMidR, 1);
    crowdMidL.connect(crowdMidBus);
    crowdMidR.connect(crowdMidBus);
    crowdSplitter.connect(crowdSideL, 0);
    crowdSplitter.connect(crowdSideR, 1);
    crowdSideL.connect(this.crowdSideGain);
    crowdSideR.connect(this.crowdSideGain);

    crowdMidBus.connect(crowdOutL);
    crowdMidBus.connect(crowdOutR);
    this.crowdSideGain.connect(crowdSideToL);
    this.crowdSideGain.connect(crowdSideToR);
    crowdSideToL.connect(crowdOutL);
    crowdSideToR.connect(crowdOutR);

    crowdOutL.connect(this.crowdPanGainL);
    crowdOutR.connect(this.crowdPanGainR);
    this.crowdPanGainL.connect(crowdMerger, 0, 0);
    this.crowdPanGainR.connect(crowdMerger, 0, 1);
    crowdMerger.connect(this.crowdGain);
    this.crowdGain.connect(crowdDestination);
  }

  private setSmooth(
    param: AudioParam,
    value: number,
    now: number,
    tau: number,
    immediate: boolean,
    fallback = 0
  ): void {
    const safeVal = Number.isFinite(value) ? value : fallback;
    try {
      this.anchorParam(param, now, fallback);
      if (immediate) {
        param.setValueAtTime(safeVal, now);
      } else {
        param.setTargetAtTime(safeVal, now, tau);
      }
    } catch {
      param.value = safeVal;
    }
  }

  private getIrCacheKey(
    venue: ConcertVenueId,
    profile: ConcertAcousticProfile
  ): string {
    return `${venue}:${profile}`;
  }

  private ensureVenueIrAsync(
    venue: ConcertVenueId,
    profile: ConcertAcousticProfile
  ): Promise<AudioBuffer> {
    const key = this.getIrCacheKey(venue, profile);
    const cached = this.irCache.get(key);
    if (cached) return Promise.resolve(cached);
    const existing = this.irPending.get(key);
    if (existing) return existing;

    const promise = synthesizeConcertVenueImpulseAsync(venue, this.ctx.sampleRate, {
      profile,
      sliceBudgetMs: 1.5,
      allowYield: true,
    })
      .then((ir) => {
        const buffer = this.ctx.createBuffer(2, ir.left.length, ir.sampleRate);
        buffer.getChannelData(0).set(ir.left);
        buffer.getChannelData(1).set(ir.right);
        if (!this.disposed) {
          this.irCache.set(key, buffer);
        }
        return buffer;
      })
      .finally(() => {
        if (this.irPending.get(key) === promise) {
          this.irPending.delete(key);
        }
      });
    this.irPending.set(key, promise);
    return promise;
  }

  private ensureVenueCrowdBufferAsync(venue: ConcertVenueId): Promise<AudioBuffer> {
    const cached = this.crowdBufferCache.get(venue);
    if (cached) return Promise.resolve(cached);
    const existing = this.crowdBufferPending.get(venue);
    if (existing) return existing;

    const promise = synthesizeConcertCrowdSamplesAsync(this.ctx.sampleRate, {
      venue,
      sliceBudgetMs: 1.5,
      allowYield: true,
    })
      .then((crowd) => {
        let buffer: AudioBuffer;
        try {
          buffer = this.ctx.createBuffer(2, crowd.left.length, crowd.sampleRate);
          buffer.getChannelData(0).set(crowd.left);
          buffer.getChannelData(1).set(crowd.right);
        } catch {
          buffer = this.ctx.createBuffer(2, crowd.left.length, this.ctx.sampleRate);
          buffer.getChannelData(0).set(crowd.left);
          buffer.getChannelData(1).set(crowd.right);
        }
        if (!this.disposed) {
          this.crowdBufferCache.set(venue, buffer);
        }
        return buffer;
      })
      .finally(() => {
        if (this.crowdBufferPending.get(venue) === promise) {
          this.crowdBufferPending.delete(venue);
        }
      });
    this.crowdBufferPending.set(venue, promise);
    return promise;
  }

  private swapConvolverBufferSmoothly(
    ir: AudioBuffer,
    targetWetGain: number,
    immediate: boolean
  ): void {
    if (this.disposed) return;
    if (this.irSwapTimer !== null) {
      globalThis.clearTimeout(this.irSwapTimer);
      this.irSwapTimer = null;
    }

    const now = this.ctx.currentTime;
    const currentWet = this.reverbWetGain.gain.value;
    const needsSwap = this.convolver.buffer !== ir;

    if (
      needsSwap &&
      !immediate &&
      this.convolver.buffer !== null &&
      currentWet > 0.01
    ) {
      const seq = ++this.irSwapSeq;
      try {
        this.anchorParam(this.reverbWetGain.gain, now, currentWet);
        this.reverbWetGain.gain.linearRampToValueAtTime(0, now + 0.018);
      } catch {
        this.reverbWetGain.gain.value = 0;
      }
      this.irSwapTimer = globalThis.setTimeout(() => {
        this.irSwapTimer = null;
        if (this.disposed || seq !== this.irSwapSeq || !this.lastSettings) return;
        const liveDsp = computeConcertDspParams(
          this.lastSettings,
          this.lastMasterBypassed,
          this.lastTelemetry
        );
        if (!liveDsp.active) return;
        try {
          this.convolver.normalize = false;
          this.convolver.buffer = ir;
        } catch {
          // ignore
        }
        const tNow = this.ctx.currentTime;
        try {
          this.anchorParam(this.reverbWetGain.gain, tNow, 0);
          this.reverbWetGain.gain.linearRampToValueAtTime(
            liveDsp.reverb.wetGain,
            tNow + 0.032
          );
        } catch {
          this.reverbWetGain.gain.value = liveDsp.reverb.wetGain;
        }
      }, 20);
      return;
    }

    if (needsSwap) {
      try {
        this.convolver.normalize = false;
        this.convolver.buffer = ir;
      } catch {
        // ignore
      }
    }
    this.setSmooth(this.reverbWetGain.gain, targetWetGain, now, 0.032, immediate, currentWet);
  }

  /**
   * Apply all 7-stage acoustic DSP parameters smoothly with clickless AudioParam anchoring.
   * Delay times use a gentler 45..55ms smoothing constant so live 2D seat-map dragging is 100% pop-free.
   */
  public applySettings(
    settings: ConcertModeSettings,
    masterBypassed: boolean,
    musicPlaying: boolean,
    immediate = false,
    overrideTau?: number,
    explicitTelemetry?: ConcertSeatTelemetry | null
  ): ConcertDspParams {
    this.lastSettings = settings;
    this.lastMasterBypassed = masterBypassed;
    this.lastMusicPlaying = musicPlaying;
    this.lastTelemetry = explicitTelemetry ?? null;

    const dsp = computeConcertDspParams(
      settings,
      masterBypassed,
      explicitTelemetry
    );
    if (this.disposed) return dsp;

    const now = this.ctx.currentTime;
    const tau = overrideTau ?? 0.032;
    const delayTau = overrideTau ? Math.max(overrideTau, 0.038) : 0.048;

    // Stage 0: True zero-phase parallel bypass
    this.setSmooth(this.bypassGain.gain, dsp.bypassGain, now, tau, immediate, 1);
    this.setSmooth(this.activeInGain.gain, dsp.activeGain, now, tau, immediate, 0);
    this.setSmooth(this.wetOutGain.gain, dsp.activeGain, now, tau, immediate, 0);

    // Stage 1: Venue-specific Line-Array PA EQ + Oculus Delay-Ring + Off-Axis LPF + Soft Saturation
    this.setSmooth(this.headroomGain.gain, dsp.pa.headroomLinear, now, tau, immediate, 1);
    this.setSmooth(this.subsonicHp.frequency, dsp.pa.subsonicHpfHz, now, tau, immediate, 36);
    this.setSmooth(this.subWallFilter.frequency, dsp.pa.subWallHz, now, tau, immediate, 54);
    this.setSmooth(this.subWallFilter.Q, dsp.pa.subWallQ, now, tau, immediate, 0.92);
    this.setSmooth(this.subWallFilter.gain, dsp.pa.subWallDb, now, tau, immediate, 0);
    this.setSmooth(this.chestBodyFilter.frequency, dsp.pa.chestBodyHz, now, tau, immediate, 125);
    this.setSmooth(this.chestBodyFilter.Q, dsp.pa.chestBodyQ, now, tau, immediate, 1.15);
    this.setSmooth(this.chestBodyFilter.gain, dsp.pa.chestBodyDb, now, tau, immediate, 0);
    this.setSmooth(this.mudCutFilter.frequency, dsp.pa.mudCutHz, now, tau, immediate, 245);
    this.setSmooth(this.mudCutFilter.Q, dsp.pa.mudCutQ, now, tau, immediate, 1.2);
    this.setSmooth(this.mudCutFilter.gain, dsp.pa.mudCutDb, now, tau, immediate, 0);
    this.setSmooth(this.hornPresenceFilter.frequency, dsp.pa.hornPresenceHz, now, tau, immediate, 3150);
    this.setSmooth(this.hornPresenceFilter.Q, dsp.pa.hornPresenceQ, now, tau, immediate, 0.9);
    this.setSmooth(this.hornPresenceFilter.gain, dsp.pa.hornPresenceDb, now, tau, immediate, 0);
    this.setSmooth(this.delayRingFilter.frequency, dsp.pa.delayRingPresenceHz, now, tau, immediate, 4300);
    this.setSmooth(this.delayRingFilter.Q, dsp.pa.delayRingPresenceQ, now, tau, immediate, 0.82);
    this.setSmooth(this.delayRingFilter.gain, dsp.pa.delayRingPresenceDb, now, tau, immediate, 0);
    this.setSmooth(this.airAbsorptionFilter.frequency, dsp.pa.airAbsorptionHz, now, tau, immediate, 9500);
    this.setSmooth(this.airAbsorptionFilter.gain, dsp.pa.airAbsorptionDb, now, tau, immediate, 0);
    this.setSmooth(this.paOffAxisLp.frequency, dsp.pa.offAxisLpHz, now, tau, immediate, 18000);
    this.setSmooth(this.paSatDryGain.gain, 1 - dsp.pa.warmthDrive, now, tau, immediate, 1);
    this.setSmooth(this.paSatWetGain.gain, dsp.pa.warmthDrive, now, tau, immediate, 0);

    // Stage 2: Pure Full-Band Phase-Coherent M/S Direct Stage + 13.5ms/13.82ms Front-Stage Air + Natural Haas 3D Steering
    this.setSmooth(this.midDirectGain.gain, dsp.stage.midDirectGain, now, tau, immediate, 1);
    this.setSmooth(this.sideBassAnchorFilter.frequency, dsp.stage.sideBassAnchorHz, now, tau, immediate, 145);
    this.setSmooth(this.sideBassAnchorFilter.gain, dsp.stage.sideBassAnchorDb, now, tau, immediate, 0);
    this.setSmooth(this.sideGain.gain, dsp.stage.sideWidth, now, tau, immediate, 1);

    this.setSmooth(this.frontPinnaHp.frequency, dsp.stage.frontPinnaHpHz, now, tau, immediate, 1600);
    this.setSmooth(this.frontPinnaLp.frequency, dsp.stage.frontPinnaLpHz, now, tau, immediate, 4600);
    this.setSmooth(this.frontArrivalGain.gain, dsp.stage.frontArrivalGain, now, tau, immediate, 0);
    this.setSmooth(this.frontDelayL.delayTime, dsp.stage.frontArrivalLeftSec, now, 0.036, immediate, 0.0135);
    this.setSmooth(this.frontDelayR.delayTime, dsp.stage.frontArrivalRightSec, now, 0.036, immediate, 0.01382);

    this.setSmooth(this.directDelayL.delayTime, dsp.binaural.directDelayLeftSec, now, 0.036, immediate, 0.0005);
    this.setSmooth(this.directDelayR.delayTime, dsp.binaural.directDelayRightSec, now, 0.036, immediate, 0.0005);
    this.setSmooth(this.headShadowL.frequency, dsp.binaural.headShadowFreqHz, now, tau, immediate, 2400);
    this.setSmooth(this.headShadowR.frequency, dsp.binaural.headShadowFreqHz, now, tau, immediate, 2400);
    this.setSmooth(this.headShadowL.gain, dsp.binaural.headShadowLeftDb, now, tau, immediate, 0);
    this.setSmooth(this.headShadowR.gain, dsp.binaural.headShadowRightDb, now, tau, immediate, 0);
    this.setSmooth(this.headShadowLpL.frequency, dsp.binaural.headShadowLpLeftHz, now, tau, immediate, 20000);
    this.setSmooth(this.headShadowLpR.frequency, dsp.binaural.headShadowLpRightHz, now, tau, immediate, 20000);
    this.setSmooth(this.directIldGainL.gain, dsp.binaural.directIldGainLeft, now, tau, immediate, 1);
    this.setSmooth(this.directIldGainR.gain, dsp.binaural.directIldGainRight, now, tau, immediate, 1);

    // Dragonfly M/S Venue Send Matrix
    this.setSmooth(this.venueSendMidGain.gain, dsp.stage.venueSendMidGain, now, tau, immediate, 0);
    this.setSmooth(this.venueSendSideGain.gain, dsp.stage.venueSendSideGain, now, tau, immediate, 0);
    this.setSmooth(this.venueSendHp.frequency, dsp.stage.venueSendHpHz, now, tau, immediate, 195);
    this.setSmooth(this.venueSendLp.frequency, dsp.stage.venueSendLpHz, now, tau, immediate, 4500);

    // Stage 3: Real-Time 2D Ray-Traced Binaural Early Reflections + Opposite-Bowl Parallax
    const er = dsp.earlyReflections;
    this.setSmooth(this.erWallLp.frequency, er.wallAbsorptionLpHz, now, tau, immediate, 3600);
    this.setSmooth(this.erLeftDelay.delayTime, er.leftWallDelaySec, now, delayTau, immediate, 0.024);
    this.setSmooth(this.erRightDelay.delayTime, er.rightWallDelaySec, now, delayTau, immediate, 0.026);
    this.setSmooth(this.erRearDelayL.delayTime, er.rearWallDelayLeftSec, now, delayTau, immediate, 0.042);
    this.setSmooth(this.erRearDelayR.delayTime, er.rearWallDelayRightSec, now, delayTau, immediate, 0.045);
    this.setSmooth(this.erCanopyDelayL.delayTime, er.canopyDelaySec, now, delayTau, immediate, 0.036);
    this.setSmooth(this.erCanopyDelayR.delayTime, er.canopyDelaySec + 0.0017, now, delayTau, immediate, 0.0377);
    this.setSmooth(this.erLeftGainL.gain, er.leftWallGainL, now, tau, immediate, 0);
    this.setSmooth(this.erLeftGainR.gain, er.leftWallGainR, now, tau, immediate, 0);
    this.setSmooth(this.erRightGainL.gain, er.rightWallGainL, now, tau, immediate, 0);
    this.setSmooth(this.erRightGainR.gain, er.rightWallGainR, now, tau, immediate, 0);
    this.setSmooth(this.erRearGainL.gain, er.rearWallGainL, now, tau, immediate, 0);
    this.setSmooth(this.erRearGainR.gain, er.rearWallGainR, now, tau, immediate, 0);
    this.setSmooth(this.erCanopyGainL.gain, er.canopyGainL, now, tau, immediate, 0);
    this.setSmooth(this.erCanopyGainR.gain, er.canopyGainR, now, tau, immediate, 0);

    // Stage 4A: Contralateral Slapback + Multi-Tap SoFi Delay-Tower & Opposite-Bowl Echo Cluster
    this.setSmooth(this.slapDelayL.delayTime, dsp.slapback.delayLeftSec, now, delayTau, immediate, 0.092);
    this.setSmooth(this.slapDelayR.delayTime, dsp.slapback.delayRightSec, now, delayTau, immediate, 0.112);
    this.setSmooth(this.slapHpL.frequency, dsp.slapback.hpfHz, now, tau, immediate, 220);
    this.setSmooth(this.slapHpR.frequency, dsp.slapback.hpfHz, now, tau, immediate, 220);
    this.setSmooth(this.slapLpL.frequency, dsp.slapback.lpfHz, now, tau, immediate, 2900);
    this.setSmooth(this.slapLpR.frequency, dsp.slapback.lpfHz, now, tau, immediate, 2900);
    this.setSmooth(this.slapFbLtoR.gain, dsp.slapback.feedback, now, tau, immediate, 0);
    this.setSmooth(this.slapFbRtoL.gain, dsp.slapback.feedback, now, tau, immediate, 0);
    this.setSmooth(this.slapbackMixGainL.gain, dsp.slapback.mixGainLeft, now, tau, immediate, 0);
    this.setSmooth(this.slapbackMixGainR.gain, dsp.slapback.mixGainRight, now, tau, immediate, 0);

    const se = dsp.stadiumEcho;
    this.setSmooth(this.stEchoHp.frequency, se.hpfHz, now, tau, immediate, 240);
    this.setSmooth(this.stEchoLp.frequency, se.lpfHz, now, tau, immediate, 2300);
    // Keep 'classic' feedback damping strictly 1850Hz; velvety vocal-air damping (<=2450Hz, zero snare double-hit) for 'imax-film' & 'fancam-live'
    const stFbLpHz =
      dsp.profile === 'classic'
        ? 1850
        : Math.round(Math.max(1850, Math.min(2450, se.lpfHz * 0.88)));
    this.setSmooth(this.stFbLpL.frequency, stFbLpHz, now, tau, immediate, 1850);
    this.setSmooth(this.stFbLpR.frequency, stFbLpHz, now, tau, immediate, 1850);
    this.setSmooth(this.stTap1DelayL.delayTime, se.tap1LeftSec, now, delayTau, immediate, 0.125);
    this.setSmooth(this.stTap1DelayR.delayTime, se.tap1RightSec, now, delayTau, immediate, 0.142);
    this.setSmooth(this.stTap2DelayL.delayTime, se.tap2LeftSec, now, delayTau, immediate, 0.178);
    this.setSmooth(this.stTap2DelayR.delayTime, se.tap2RightSec, now, delayTau, immediate, 0.198);
    this.setSmooth(this.stTap3DelayL.delayTime, se.tap3LeftSec, now, delayTau, immediate, 0.228);
    this.setSmooth(this.stTap3DelayR.delayTime, se.tap3RightSec, now, delayTau, immediate, 0.248);
    this.setSmooth(this.stFbLtoR.gain, se.feedback, now, tau, immediate, 0);
    this.setSmooth(this.stFbRtoL.gain, se.feedback, now, tau, immediate, 0);
    this.setSmooth(this.stEchoMixGainL.gain, se.mixGainLeft, now, tau, immediate, 0);
    this.setSmooth(this.stEchoMixGainR.gain, se.mixGainRight, now, tau, immediate, 0);

    // Stage 4B: Venue Convolver Reverb + Seat Propagation Pre-Delay + Open-Bowl Parallax
    this.setSmooth(this.reverbPreDelay.delayTime, dsp.reverb.extraPreDelaySec, now, delayTau, immediate, 0);
    this.setSmooth(this.reverbPostWarmth.frequency, dsp.reverb.postWarmthHz, now, tau, immediate, 3800);
    this.setSmooth(this.reverbPostWarmth.gain, dsp.reverb.postWarmthDb, now, tau, immediate, 0);
    this.setSmooth(this.reverbPanGainL.gain, dsp.reverb.wetPanGainLeft, now, tau, immediate, 1);
    this.setSmooth(this.reverbPanGainR.gain, dsp.reverb.wetPanGainRight, now, tau, immediate, 1);

    if (!dsp.active) {
      if (this.irSwapTimer !== null) {
        globalThis.clearTimeout(this.irSwapTimer);
        this.irSwapTimer = null;
      }
      this.irSwapSeq += 1;
      this.setSmooth(this.reverbWetGain.gain, 0, now, tau, immediate, 0);
    } else {
      const targetVenue = dsp.venue;
      const targetProfile = dsp.profile;
      const irKey = this.getIrCacheKey(targetVenue, targetProfile);
      const cachedIr = this.irCache.get(irKey);
      if (cachedIr) {
        this.swapConvolverBufferSmoothly(cachedIr, dsp.reverb.wetGain, immediate);
      } else {
        const seq = ++this.irSwapSeq;
        void this.ensureVenueIrAsync(targetVenue, targetProfile)
          .then((ir) => {
            if (this.disposed || seq !== this.irSwapSeq || !this.lastSettings) return;
            const liveDsp = computeConcertDspParams(
              this.lastSettings,
              this.lastMasterBypassed,
              this.lastTelemetry
            );
            if (
              !liveDsp.active ||
              liveDsp.venue !== targetVenue ||
              liveDsp.profile !== targetProfile
            ) {
              return;
            }
            this.swapConvolverBufferSmoothly(ir, liveDsp.reverb.wetGain, false);
          })
          .catch(() => {});
      }
    }

    // Reset real-time reverb/echo ducker cleanly to unity whenever ducking is disabled or bypassed
    if (!dsp.active || !dsp.reverbDucker.enabled || !musicPlaying) {
      this.reverbDuckerState = {
        fastEnergy: 0,
        phraseEnergy: 0,
        reverbGainMult: 1,
        echoGainMult: 1,
      };
      this.setSmooth(this.reverbDuckGain.gain, 1, now, tau, immediate, 1);
      this.setSmooth(this.echoDuckGainL.gain, 1, now, tau, immediate, 1);
      this.setSmooth(this.echoDuckGainR.gain, 1, now, tau, immediate, 1);
    }

    // Stage 5: Venue-Specific Crowd Spectral/Surround Spatializer + Playback Sync
    this.setSmooth(this.crowdHp.frequency, dsp.crowd.hpHz, now, tau, immediate, 150);
    const effectiveCrowdLpHz =
      dsp.active && musicPlaying && dsp.crowd.enabled
        ? Math.round(Math.max(850, Math.min(7800, dsp.crowd.lpHz * this.lastCrowdLpScale)))
        : dsp.crowd.lpHz;
    this.setSmooth(this.crowdLp.frequency, effectiveCrowdLpHz, now, tau, immediate, 4900);
    this.setSmooth(this.crowdSideGain.gain, dsp.crowd.stereoWidth, now, tau, immediate, 1);
    this.setSmooth(this.crowdPanGainL.gain, 1 - dsp.crowd.panBias, now, tau, immediate, 1);
    this.setSmooth(this.crowdPanGainR.gain, 1 + dsp.crowd.panBias, now, tau, immediate, 1);

    this.syncCrowdPlaybackInternal(dsp, musicPlaying, immediate);
    this.syncDynamicTimer(dsp, musicPlaying);
    return dsp;
  }

  public updateCrowdPlayback(
    settings: ConcertModeSettings,
    masterBypassed: boolean,
    musicPlaying: boolean,
    immediate = false,
    explicitTelemetry?: ConcertSeatTelemetry | null
  ): void {
    this.lastSettings = settings;
    this.lastMasterBypassed = masterBypassed;
    this.lastMusicPlaying = musicPlaying;
    this.lastTelemetry = explicitTelemetry ?? null;
    if (this.disposed) return;

    const dsp = computeConcertDspParams(
      settings,
      masterBypassed,
      explicitTelemetry
    );
    if (!dsp.active || !musicPlaying || !dsp.reverbDucker.enabled) {
      this.reverbDuckerState = {
        fastEnergy: 0,
        phraseEnergy: 0,
        reverbGainMult: 1,
        echoGainMult: 1,
      };
      const now = this.ctx.currentTime;
      this.setSmooth(this.reverbDuckGain.gain, 1, now, 0.04, immediate, 1);
      this.setSmooth(this.echoDuckGainL.gain, 1, now, 0.04, immediate, 1);
      this.setSmooth(this.echoDuckGainR.gain, 1, now, 0.04, immediate, 1);
    }
    this.syncCrowdPlaybackInternal(dsp, musicPlaying, immediate);
    this.syncDynamicTimer(dsp, musicPlaying);
  }

  private stopDynamicTimer(): void {
    if (this.dynamicTimer !== null) {
      globalThis.clearInterval(this.dynamicTimer);
      this.dynamicTimer = null;
    }
  }

  private syncDynamicTimer(dsp: ConcertDspParams, musicPlaying: boolean): void {
    const needsRealtimeDriver =
      !this.disposed &&
      dsp.active &&
      musicPlaying &&
      (dsp.reverbDucker.enabled || dsp.crowd.enabled);
    if (!needsRealtimeDriver) {
      this.stopDynamicTimer();
      return;
    }
    if (this.dynamicTimer !== null) return;
    const timer = globalThis.setInterval(() => {
      this.stepDynamicRealtimeFrame(false);
    }, 25);
    // Prevent lightweight real-time timer from pinning headless Node test processes
    (timer as unknown as { unref?: () => void })?.unref?.();
    this.dynamicTimer = timer;
  }

  private stopCrowdSourceImmediate(): void {
    if (this.crowdSource) {
      try {
        this.crowdSource.stop();
        this.crowdSource.disconnect();
      } catch {
        // ignore
      }
      this.crowdSource = null;
      this.crowdSourceVenue = null;
    }
  }

  private syncCrowdPlaybackInternal(
    dsp: ConcertDspParams,
    musicPlaying: boolean,
    immediate: boolean
  ): void {
    const now = this.ctx.currentTime;
    const audible = dsp.active && musicPlaying && dsp.crowd.enabled;

    if (!audible) {
      if (this.crowdSwapTimer !== null) {
        globalThis.clearTimeout(this.crowdSwapTimer);
        this.crowdSwapTimer = null;
      }
      this.crowdSwapSeq += 1;
      try {
        const cur = this.crowdGain.gain.value;
        this.anchorParam(this.crowdGain.gain, now, cur);
        if (immediate) {
          this.crowdGain.gain.setValueAtTime(0, now);
        } else {
          this.crowdGain.gain.linearRampToValueAtTime(0, now + 0.12);
        }
      } catch {
        this.crowdGain.gain.value = 0;
      }

      if (this.crowdSource && this.crowdStopTimer === null) {
        this.crowdStopTimer = globalThis.setTimeout(() => {
          this.crowdStopTimer = null;
          if (this.disposed) return;
          const stillAudible = Boolean(
            this.lastSettings?.enabled &&
              !this.lastMasterBypassed &&
              this.lastMusicPlaying &&
              (this.lastSettings?.crowdLevel ?? 0) > 0.001
          );
          if (!stillAudible) {
            this.stopCrowdSourceImmediate();
          }
        }, 180);
      }
      return;
    }

    if (this.crowdStopTimer !== null) {
      globalThis.clearTimeout(this.crowdStopTimer);
      this.crowdStopTimer = null;
    }

    const targetVenue = dsp.venue;
    const reactive = computeConcertCrowdReactiveGain({
      crowdLevel: dsp.crowd.level,
      venue: targetVenue,
      musicRms: 0,
      active: true,
      smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
      elevationGainScale: dsp.crowd.elevationGainScale,
      onsetBoost: this.crowdDynamicState.onsetBoost,
      profile: dsp.profile,
    });
    this.lastCrowdLpScale = reactive.lpCutoffScale;

    const mountOrSwapCrowd = (buffer: AudioBuffer) => {
      if (this.disposed || !this.lastSettings) return;
      const liveDsp = computeConcertDspParams(
        this.lastSettings,
        this.lastMasterBypassed,
        this.lastTelemetry
      );
      if (
        !liveDsp.active ||
        !this.lastMusicPlaying ||
        !liveDsp.crowd.enabled ||
        liveDsp.venue !== targetVenue
      ) {
        return;
      }

      const startSourceAndFadeIn = () => {
        if (this.disposed || !this.lastSettings) return;
        const freshDsp = computeConcertDspParams(
          this.lastSettings,
          this.lastMasterBypassed,
          this.lastTelemetry
        );
        if (
          !freshDsp.active ||
          !this.lastMusicPlaying ||
          !freshDsp.crowd.enabled ||
          freshDsp.venue !== targetVenue
        ) {
          return;
        }
        this.stopCrowdSourceImmediate();
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.connect(this.crowdInputBus);
        try {
          src.start(0);
          this.crowdSource = src;
          this.crowdSourceVenue = targetVenue;
        } catch {
          try {
            src.disconnect();
          } catch {
            // ignore
          }
          return;
        }
        const liveReactive = computeConcertCrowdReactiveGain({
          crowdLevel: freshDsp.crowd.level,
          venue: targetVenue,
          musicRms: 0,
          active: true,
          smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
          elevationGainScale: freshDsp.crowd.elevationGainScale,
          onsetBoost: this.crowdDynamicState.onsetBoost,
          profile: freshDsp.profile,
        });
        this.lastCrowdLpScale = liveReactive.lpCutoffScale;
        const tNow = this.ctx.currentTime;
        this.setSmooth(
          this.crowdGain.gain,
          liveReactive.gain,
          tNow,
          immediate ? 0.025 : 0.11,
          immediate,
          this.crowdGain.gain.value
        );
        this.setSmooth(
          this.crowdLp.frequency,
          Math.round(Math.max(850, Math.min(7800, freshDsp.crowd.lpHz * liveReactive.lpCutoffScale))),
          tNow,
          immediate ? 0.025 : 0.095,
          immediate,
          this.crowdLp.frequency.value
        );
      };

      // Venue switch while crowd is already playing -> clickless 95ms fade-out then swap & fade-in
      if (this.crowdSource && this.crowdSourceVenue !== targetVenue) {
        if (this.crowdSwapTimer !== null) {
          globalThis.clearTimeout(this.crowdSwapTimer);
          this.crowdSwapTimer = null;
        }
        const seq = ++this.crowdSwapSeq;
        const tNow = this.ctx.currentTime;
        try {
          this.anchorParam(this.crowdGain.gain, tNow, this.crowdGain.gain.value);
          this.crowdGain.gain.linearRampToValueAtTime(0, tNow + 0.095);
        } catch {
          this.crowdGain.gain.value = 0;
        }
        this.crowdSwapTimer = globalThis.setTimeout(() => {
          this.crowdSwapTimer = null;
          if (seq !== this.crowdSwapSeq) return;
          startSourceAndFadeIn();
        }, 105);
        return;
      }

      if (!this.crowdSource) {
        startSourceAndFadeIn();
        return;
      }

      // Already playing the matching venue buffer -> smooth gain refresh
      const liveReactive = computeConcertCrowdReactiveGain({
        crowdLevel: liveDsp.crowd.level,
        venue: targetVenue,
        musicRms: 0,
        active: true,
        smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
        elevationGainScale: liveDsp.crowd.elevationGainScale,
        onsetBoost: this.crowdDynamicState.onsetBoost,
        profile: liveDsp.profile,
      });
      this.lastCrowdLpScale = liveReactive.lpCutoffScale;
      const tNow = this.ctx.currentTime;
      this.setSmooth(
        this.crowdGain.gain,
        liveReactive.gain,
        tNow,
        immediate ? 0.02 : 0.075,
        immediate,
        this.crowdGain.gain.value
      );
      this.setSmooth(
        this.crowdLp.frequency,
        Math.round(Math.max(850, Math.min(7800, liveDsp.crowd.lpHz * liveReactive.lpCutoffScale))),
        tNow,
        immediate ? 0.02 : 0.095,
        immediate,
        this.crowdLp.frequency.value
      );
    };

    const cached = this.crowdBufferCache.get(targetVenue);
    if (cached) {
      mountOrSwapCrowd(cached);
    } else {
      const seq = ++this.crowdSwapSeq;
      void this.ensureVenueCrowdBufferAsync(targetVenue)
        .then((buf) => {
          if (seq !== this.crowdSwapSeq) return;
          mountOrSwapCrowd(buf);
        })
        .catch(() => {});
    }

    // Immediate gain tracking when already running on matching venue
    if (this.crowdSource && this.crowdSourceVenue === targetVenue) {
      this.setSmooth(
        this.crowdGain.gain,
        reactive.gain,
        now,
        immediate ? 0.02 : 0.075,
        immediate,
        this.crowdGain.gain.value
      );
      this.setSmooth(
        this.crowdLp.frequency,
        Math.round(Math.max(850, Math.min(7800, dsp.crowd.lpHz * reactive.lpCutoffScale))),
        now,
        immediate ? 0.02 : 0.095,
        immediate,
        this.crowdLp.frequency.value
      );
    }
  }

  /**
   * Read real-time pre-reverb dry musical energy and drive both:
   * 1) Stage 4B/4A Vocal-Clearing Sidechain Reverb/Echo Ducker (`imax-film` profile)
   * 2) Stage 5 Hushed-Intro <-> Chorus-Eruption Human Crowd Dynamic Engine (gain + dynamic LP)
   */
  private stepDynamicRealtimeFrame(forceStep: boolean): void {
    if (this.disposed || !this.lastSettings) return;
    const settings = this.lastSettings;
    if (!settings.enabled || this.lastMasterBypassed || !this.lastMusicPlaying) {
      return;
    }

    const nowMs = nowPerfMs();
    let dtSec = 0.025;
    if (this.lastDynamicTickMs > 0) {
      const elapsedSec = (nowMs - this.lastDynamicTickMs) / 1000;
      if (!forceStep && elapsedSec < 0.012) {
        return;
      }
      dtSec =
        forceStep && elapsedSec < 0.012
          ? 0.04
          : Math.max(0.012, Math.min(0.45, elapsedSec));
    } else {
      dtSec = forceStep ? 0.04 : 0.025;
    }
    this.lastDynamicTickMs = nowMs;

    // Sample pure dry music BEFORE Stage 4 reverb so 4.55s stadium tails never self-hold the ducker!
    this.dryEnergyAnalyser.getFloatTimeDomainData(this.dryEnergyBuffer);
    let sumSq = 0;
    const len = this.dryEnergyBuffer.length;
    for (let i = 0; i < len; i++) {
      const s = this.dryEnergyBuffer[i];
      sumSq += s * s;
    }
    let dryRms = Math.sqrt(sumSq / Math.max(1, len));
    if (!Number.isFinite(dryRms) || dryRms <= 1e-6) {
      // Fallback for legacy mocks that only drive the post-sum analyser
      this.energyAnalyser.getFloatTimeDomainData(this.energyBuffer);
      let postSq = 0;
      for (let i = 0; i < this.energyBuffer.length; i++) {
        const s = this.energyBuffer[i];
        postSq += s * s;
      }
      dryRms = Math.sqrt(postSq / Math.max(1, this.energyBuffer.length));
    }

    const targetEnergy = computeConcertMusicEnergyNorm(dryRms);
    const dsp = computeConcertDspParams(
      settings,
      this.lastMasterBypassed,
      this.lastTelemetry
    );
    const now = this.ctx.currentTime;

    // A. Real-Time Transient-Differential Vocal-Clearing + Chorus Swell + Phrase-Tail Reverb Ducker ('imax-film')
    if (dsp.reverbDucker.enabled) {
      const prevMult = this.reverbDuckerState.reverbGainMult;
      this.reverbDuckerState = stepConcertReverbDucker(
        this.reverbDuckerState,
        targetEnergy,
        dsp.reverbDucker,
        dtSec
      );
      const duckTau =
        this.reverbDuckerState.reverbGainMult < prevMult ? 0.018 : 0.042;
      this.setSmooth(
        this.reverbDuckGain.gain,
        this.reverbDuckerState.reverbGainMult,
        now,
        duckTau,
        false,
        this.reverbDuckGain.gain.value
      );
      this.setSmooth(
        this.echoDuckGainL.gain,
        this.reverbDuckerState.echoGainMult,
        now,
        duckTau,
        false,
        this.echoDuckGainL.gain.value
      );
      this.setSmooth(
        this.echoDuckGainR.gain,
        this.reverbDuckerState.echoGainMult,
        now,
        duckTau,
        false,
        this.echoDuckGainR.gain.value
      );
    }

    // B. Hushed-Intro <-> Chorus-Eruption Crowd Dynamic Engine
    if (!dsp.crowd.enabled) {
      return;
    }

    this.crowdDynamicState = stepConcertCrowdDynamicState(
      this.crowdDynamicState,
      targetEnergy,
      dtSec
    );

    if (!this.crowdSource || this.crowdSourceVenue !== dsp.venue) {
      this.syncCrowdPlaybackInternal(dsp, this.lastMusicPlaying, false);
      return;
    }

    const reactive = computeConcertCrowdReactiveGain({
      crowdLevel: dsp.crowd.level,
      venue: dsp.venue,
      musicRms: dryRms,
      active: true,
      smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
      elevationGainScale: dsp.crowd.elevationGainScale,
      onsetBoost: this.crowdDynamicState.onsetBoost,
      profile: dsp.profile,
    });
    this.lastCrowdLpScale = reactive.lpCutoffScale;

    this.setSmooth(
      this.crowdGain.gain,
      reactive.gain,
      now,
      0.075,
      false,
      this.crowdGain.gain.value
    );
    this.setSmooth(
      this.crowdLp.frequency,
      Math.round(Math.max(850, Math.min(7800, dsp.crowd.lpHz * reactive.lpCutoffScale))),
      now,
      0.095,
      false,
      this.crowdLp.frequency.value
    );
  }

  /**
   * ~8Hz music-reactive envelope tracker invoked by AudioStudioController.updateLoudnessMeter
   * (cooperates with the internal 25Hz timer to drive both dynamic reverb ducking and crowd eruptions).
   */
  public updateCrowdReactiveEnvelope(
    settings: ConcertModeSettings,
    masterBypassed: boolean,
    musicPlaying: boolean,
    explicitTelemetry?: ConcertSeatTelemetry | null
  ): void {
    if (this.disposed) return;
    this.lastSettings = settings;
    this.lastMasterBypassed = masterBypassed;
    this.lastMusicPlaying = musicPlaying;
    this.lastTelemetry = explicitTelemetry ?? null;

    if (!settings.enabled || masterBypassed || !musicPlaying) {
      this.stopDynamicTimer();
      return;
    }

    this.stepDynamicRealtimeFrame(true);
  }

  public dispose(): void {
    this.disposed = true;
    this.stopDynamicTimer();
    if (this.irSwapTimer !== null) {
      globalThis.clearTimeout(this.irSwapTimer);
      this.irSwapTimer = null;
    }
    this.irSwapSeq += 1;
    this.irCache.clear();
    this.irPending.clear();

    if (this.crowdStopTimer !== null) {
      globalThis.clearTimeout(this.crowdStopTimer);
      this.crowdStopTimer = null;
    }
    if (this.crowdSwapTimer !== null) {
      globalThis.clearTimeout(this.crowdSwapTimer);
      this.crowdSwapTimer = null;
    }
    this.crowdSwapSeq += 1;
    this.stopCrowdSourceImmediate();
    this.crowdBufferCache.clear();
    this.crowdBufferPending.clear();
    this.lastDynamicTickMs = 0;
  }
}
