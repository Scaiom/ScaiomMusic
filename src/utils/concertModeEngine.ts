/**
 * Live Concert 7-Stage Authentic BRIR & Psychoacoustic Realism Engine
 *
 * Combines the ultra-clean, phase-coherent, comb-free direct vocal integrity of the original
 * concert architecture with huge 3-venue physical differentiation, all-pass diffused reflection
 * clusters, Oculus delay-ring 500-level vocal clarity, and natural 2D seat-map 3D localization:
 *
 *   Stage 1 · Authentic FOH Line-Array PA Transfer Function, Anti-Boxiness Scoop, Live Condenser
 *             Air Sheen & Oculus Delay-Ring Vocal Clarity:
 *             - Clean dual-18" sub wall (58Hz Livehouse / 56->52Hz Arena / 48->43Hz SoFi ground-wave)
 *             - Restrained 0..+0.8dB chest snap (zero muddy boom) + surgical 310..335Hz anti-boxiness scoop
 *             - Venue horn presence + upper-tier Oculus/Canopy Delay-Ring 2..6kHz vocal clarity
 *             - 10.5kHz live condenser air sheen (+1.2..+2.1dB near/mid -> silky -1.2dB at 500 canopy)
 *             - Open >=15.2kHz off-axis HF headroom (Q = 0 dB Butterworth) + unity-slope analog warmth
 *   Stage 2 · Pure Full-Band Phase-Coherent Direct Path (ZERO 85Hz LR2 split, ZERO 3ms floorBounce,
 *             ZERO crossPa comb, ZERO 0ms stageMatrix collapse, ZERO hollow pinna EQ!)
 *             + Reconnected Soulful 13.50ms L / 13.82ms R Front-Stage Early Arrival Air Cluster (1.6k..4.6kHz)
 *             + Full-band M/S width always spacious (>=1.30; 1.68..1.85 VIP -> 1.34..1.46 upper) with
 *               smooth 145Hz Side Low-Shelf bass anchor
 *             + Natural 3D Lateral Seat Steering (0..1.45ms Haas Precedence Lead + 3.2..4.2dB Equal-Power
 *               Broadband ILD + gentle 2400Hz Head-Shadow Shelf max -3.2dB + >=16.2kHz open skull LPF)
 *   Stage 3 · Subtle Real-Time 2D Ray-Traced Binaural Early Reflections through 3-Stage Coprime All-Pass
 *             Diffuser (velvet boundary cues without cluttering the clean direct sound)
 *   Stage 4 · Pure, High-Density Venue IR Convolver + All-Pass Diffused Architectural Reflections:
 *             - Livehouse (0.92s fiery tight brick/steel club, 10..16ms Haas-fused pre-delay, crisp direct punch)
 *             - Arena     (2.90s silky warm enclosed dome, 20..30ms Haas-fused pre-delay, lush ring bloom)
 *             - SoFi      (4.55s epic ETFE canopy mega-bowl, 26..42ms Haas-fused pre-delay + velvet all-pass
 *                          diffused 115..255ms 3-tier bowl air ripples, 1.8..2.8dB natural parallax)
 *   Stage 5 · Three Bespoke Venue Crowd Synthesizers + 2D Seat Elevation & Surround Spatializer
 *             + Music-Reactive Asymmetric Chorus Surge Envelope
 *
 * Strict 100% zero-loss, zero-phase true bypass when disabled or masterBypassed.
 * Sample-rate invariant Parseval L2 calibration across 44.1k / 48k / 96k / 192k (normalize = false).
 */

import {
  resolveConcertSeatTelemetry,
  type ConcertElevationTier,
  type ConcertSeatCoord,
  type ConcertSeatTelemetry,
} from './concertSeatGeometry.ts';

export type ConcertVenueId = 'livehouse' | 'arena' | 'stadium';

export type ConcertAcousticProfile = 'classic' | 'imax-film' | 'fancam-live';

export interface ConcertAcousticProfileMeta {
  id: ConcertAcousticProfile;
  name: string;
  shortName: string;
  badge: string;
  desc: string;
}

export const CONCERT_ACOUSTIC_PROFILES: readonly ConcertAcousticProfileMeta[] = [
  {
    id: 'classic',
    name: '经典原版',
    shortName: '经典原版',
    badge: '原版保留',
    desc: '完整保留现有均衡双耳物理声场，温润自然耐听',
  },
  {
    id: 'imax-film',
    name: 'IMAX 大电影',
    shortName: 'IMAX 电影',
    badge: '清透闪避尾音',
    desc: '官方演唱会大电影/Live专辑质感：人声伴奏清澈透亮，句尾高空混响绽放回荡',
  },
  {
    id: 'fancam-live',
    name: '观众席直拍',
    shortName: '看台直拍',
    badge: '真实远场回音',
    desc: 'B站/抖音神级现场直拍感：脱去贴耳近讲感，真实看台空气距离与通透大场馆回音',
  },
];

export function isConcertAcousticProfile(v: unknown): v is ConcertAcousticProfile {
  return v === 'classic' || v === 'imax-film' || v === 'fancam-live';
}

export type { ConcertElevationTier, ConcertSeatCoord, ConcertSeatTelemetry };

export interface ConcertVenueMeta {
  id: ConcertVenueId;
  name: string;
  shortName: string;
  subtitle: string;
  capacityLabel: string;
  durationSec: number;
  preDelayMs: number;
}

export interface ConcertModeSettings {
  enabled: boolean;
  venue: ConcertVenueId;
  /** 现场听感风格：'classic' 经典原版 | 'imax-film' IMAX 大电影 | 'fancam-live' 观众席直拍 */
  profile?: ConcertAcousticProfile;
  /** 场馆临场感：空间混响、早反射与看台回声总强度 (0..1) */
  presence: number;
  /** 低音音墙：双 18 寸超低音阵列胸腔冲击 (0..1) */
  bassPunch: number;
  /** 听众席位距离：0 前排 VIP <-> 0.5 内场中央 <-> 1.0 山顶看台 */
  seatDistance: number;
  /** 万人现场声浪底色 (0..1, 0 = 彻底关闭观众声浪) */
  crowdLevel: number;
  /** 2D 选座横坐标 [-1..1]（西/左 <-> 东/右） */
  seatX?: number;
  /** 2D 选座纵坐标 [-1..1]（北/上 <-> 南/下） */
  seatY?: number;
}

export const CONCERT_SPEED_OF_SOUND_MPS = 343;
export const CONCERT_CROWD_DURATION_SEC = 14.0;
export const CONCERT_CROWD_MAX_SAMPLE_RATE = 32000;
export const CONCERT_CROWD_FORMANT_HZ = [440, 980, 1850, 2900] as const;

export const CONCERT_MODE_DEFAULTS: Readonly<ConcertModeSettings> = {
  enabled: false,
  venue: 'stadium',
  profile: 'classic',
  presence: 0.62,
  bassPunch: 0.58,
  seatDistance: 0.38,
  crowdLevel: 0.2,
};

export const CONCERT_VENUES: readonly ConcertVenueMeta[] = [
  {
    id: 'livehouse',
    name: 'Livehouse 近场',
    shortName: 'Livehouse',
    subtitle: '燥热贴脸 · 砖墙强冲击',
    capacityLabel: '650人近场',
    durationSec: 0.92,
    preDelayMs: 10,
  },
  {
    id: 'arena',
    name: '万人室内体育馆',
    shortName: '体育馆',
    subtitle: '封闭穹顶 · 内场黄金位',
    capacityLabel: '1.8万人穹顶',
    durationSec: 2.9,
    preDelayMs: 14,
  },
  {
    id: 'stadium',
    name: 'SoFi 万人体育场',
    shortName: 'SoFi 体育场',
    subtitle: '钻石长T台 · Oculus 补声环',
    capacityLabel: '7万人巨碗',
    durationSec: 4.55,
    preDelayMs: 18,
  },
];

interface ConcertVenueInternalSpec {
  id: ConcertVenueId;
  durationSec: number;
  preDelaySec: number;
  extraPreDelayMaxMs: number;
  tailOnsetSec: number;
  decay: number;
  startLpHz: number;
  endLpHz: number;
  erFilterHz: number;
  warmBodyRatio: number;
  domeBloomGain: number;
  erRatio: number;
  tailRatio: number;
  targetL2At48k: number;
  /** Physical path lengths (meters, c = 343 m/s) for venue-specific early cluster */
  earlyReflections: ReadonlyArray<{ pathMeters: number; gL: number; gR: number }>;
  /** Optional embedded stadium canopy/bowl secondary reflection bursts inside IR */
  embeddedEchoBursts: ReadonlyArray<{
    timeSec: number;
    gainL: number;
    gainR: number;
    spreadMs: number;
  }>;
  /** Stage 1 PA voicing & Oculus/Canopy Delay-Ring vocal clarity compensation */
  subsonicHpfHz: number;
  subWallHz: number;
  subWallFarHz: number;
  subWallQ: number;
  subWallFarQ: number;
  subWallBaseDb: number;
  subWallPunchSpanDb: number;
  subWallFarBaseDb: number;
  subWallFarPunchSpanDb: number;
  subWallDistDrop: number;
  chestBodyHz: number;
  chestBodyQ: number;
  chestBodyBaseDb: number;
  chestBodySpanDb: number;
  mudCutHz: number;
  mudCutQ: number;
  mudCutMinDb: number;
  mudCutMaxDb: number;
  hornPresenceHz: number;
  hornPresenceQ: number;
  hornBaseDb: number;
  hornDistDropDb: number;
  hornOffAxisDropDb: number;
  hornMinDb: number;
  hornMaxDb: number;
  delayRingEnabled: boolean;
  delayRingPresenceHz: number;
  delayRingPresenceQ: number;
  delayRingMaxBoostDb: number;
  airAbsorptionHz: number;
  /** Near/mid-field live condenser microphone air sheen (+1.2..+2.2 dB @ 10.5kHz) */
  airNearBoostDb: number;
  /** Far upper-stand air sheen / gentle absorption (+0.5 dB club .. -1.2 dB SoFi 500 canopy) */
  airFarDb: number;
  offAxisLpMaxHz: number;
  offAxisLpMinHz: number;
  warmthDriveBase: number;
  warmthDriveSpan: number;
  /** Stage 2 Full-Band Spacious Binaural PA & Diffused Cross-PA Air */
  vipSideWidth: number;
  farSideWidth: number;
  paSpreadBaseMs: number;
  paSpreadSpanMs: number;
  paCrossGainBase: number;
  floorBounceMinMs: number;
  floorBounceMaxMs: number;
  floorBounceGainBase: number;
  pinnaNotchBaseDb: number;
  /** Stage 3 Real-Time 2D Ray-Traced ER calibration */
  erWingScale: number;
  erWingMinSec: number;
  erWingMaxSec: number;
  erWingRefMeters: number;
  erRearScale: number;
  erRearMinSec: number;
  erRearMaxSec: number;
  erRearRefMeters: number;
  erCanopyScale: number;
  erCanopyMinSec: number;
  erCanopyMaxSec: number;
  erCanopyRefMeters: number;
  erMasterScale: number;
  erRealtimeLpHz: number;
  /** Stage 4A Slapback & Stadium Delay-Tower Cluster */
  slapbackBaseLeftMs: number;
  slapbackBaseRightMs: number;
  slapbackSpanMs: number;
  slapbackHpfHz: number;
  slapbackLpfHz: number;
  slapbackFeedback: number;
  slapbackScale: number;
  stadiumEchoEnabled: boolean;
  stadiumEchoScale: number;
  stadiumEchoHpfHz: number;
  stadiumEchoLpfHz: number;
  stadiumEchoFeedback: number;
  /** Stage 4B Reverb & Perspective */
  stageDistanceRangeMeters: readonly [number, number];
  reverbScale: number;
  venueSendMidGain: number;
  venueSendSideGain: number;
  venueSendHpHz: number;
  venueSendLpHz: number;
  /** Stage 5 Crowd */
  crowdScale: number;
  crowdMaxSurge: number;
  crowdFormantsHz: readonly [number, number, number, number];
  crowdBodyHz: number;
  crowdBodyGain: number;
  crowdChoirShimmer: number;
  crowdHpHz: number;
  crowdLpHz: number;
  crowdGrainCount: number;
  crowdGrainMinMs: number;
  crowdGrainMaxMs: number;
  crowdGrainAmpMin: number;
  crowdGrainAmpMax: number;
  crowdGrainHzMin: number;
  crowdGrainHzMax: number;
  crowdSeedSalt: number;
  seedSalt: number;
}

const CONCERT_VENUE_SPECS: Record<ConcertVenueId, ConcertVenueInternalSpec> = {
  // 1. Livehouse (650-cap brick & steel-truss club, 18m x 26m x 7.5m):
  //    Tight 0.92s fiery decay, 64% ER dominance, Haas-fused 10..16ms pre-delay, velvet 30..38ms brick slap,
  //    clean 58Hz dual-18" ground sub + restrained 0.25..0.80dB chest snap + 310Hz anti-boxiness scoop +
  //    2.6kHz horn bite + crisp +2.0dB live condenser air sheen.
  livehouse: {
    id: 'livehouse',
    durationSec: 0.92,
    preDelaySec: 0.01,
    extraPreDelayMaxMs: 6,
    tailOnsetSec: 0.014,
    decay: 6.95,
    startLpHz: 6500,
    endLpHz: 2400,
    erFilterHz: 6800,
    warmBodyRatio: 0.14,
    domeBloomGain: 0.0,
    erRatio: 0.64,
    tailRatio: 0.36,
    targetL2At48k: 0.48,
    earlyReflections: [
      { pathMeters: 3.68, gL: 0.94, gR: -0.19 }, // 10.7ms close left brick wall
      { pathMeters: 4.25, gL: -0.22, gR: 0.91 }, // 12.4ms close right brick wall
      { pathMeters: 5.05, gL: 0.82, gR: 0.28 }, // 14.7ms low steel lighting truss
      { pathMeters: 5.95, gL: -0.3, gR: -0.78 }, // 17.3ms side PA deck reflection
      { pathMeters: 6.9, gL: -0.71, gR: 0.29 }, // 20.1ms diagonal front-left brick
      { pathMeters: 7.9, gL: 0.26, gR: 0.67 }, // 23.0ms diagonal front-right steel
      { pathMeters: 8.95, gL: 0.6, gR: -0.31 }, // 26.1ms ceiling girder
      { pathMeters: 10.05, gL: -0.28, gR: -0.56 }, // 29.3ms balcony underside
      { pathMeters: 11.2, gL: -0.5, gR: 0.25 }, // 32.7ms FOH booth glass
      { pathMeters: 12.4, gL: 0.23, gR: 0.46 }, // 36.2ms rear-left bar corner
      { pathMeters: 13.65, gL: 0.41, gR: -0.22 }, // 39.8ms rear-right bar corner
      { pathMeters: 14.95, gL: -0.19, gR: -0.36 }, // 43.6ms rear brick wall L
      { pathMeters: 16.25, gL: -0.32, gR: 0.17 }, // 47.4ms rear brick wall R
      { pathMeters: 17.4, gL: 0.16, gR: 0.28 }, // 50.7ms second-order side-rear
    ],
    embeddedEchoBursts: [],
    subsonicHpfHz: 38,
    subWallHz: 58,
    subWallFarHz: 55,
    subWallQ: 0.96,
    subWallFarQ: 0.86,
    subWallBaseDb: 4.35,
    subWallPunchSpanDb: 5.0,
    subWallFarBaseDb: 1.25,
    subWallFarPunchSpanDb: 3.0,
    subWallDistDrop: 0.58,
    chestBodyHz: 115,
    chestBodyQ: 1.1,
    chestBodyBaseDb: 0.0,
    chestBodySpanDb: 1.45,
    mudCutHz: 310,
    mudCutQ: 1.05,
    mudCutMinDb: -2.5,
    mudCutMaxDb: -3.4,
    hornPresenceHz: 2600,
    hornPresenceQ: 0.88,
    hornBaseDb: 3.65,
    hornDistDropDb: 1.75,
    hornOffAxisDropDb: 0.22,
    hornMinDb: 1.35,
    hornMaxDb: 3.9,
    delayRingEnabled: false,
    delayRingPresenceHz: 4300,
    delayRingPresenceQ: 0.85,
    delayRingMaxBoostDb: 0,
    airAbsorptionHz: 10500,
    airNearBoostDb: 3.85,
    airFarDb: -2.9,
    offAxisLpMaxHz: 19600,
    offAxisLpMinHz: 14100,
    warmthDriveBase: 0.18,
    warmthDriveSpan: 0.05,
    vipSideWidth: 1.85,
    farSideWidth: 1.22,
    paSpreadBaseMs: 14.0,
    paSpreadSpanMs: 3.0,
    paCrossGainBase: 0,
    floorBounceMinMs: 15.0,
    floorBounceMaxMs: 19.0,
    floorBounceGainBase: 0,
    pinnaNotchBaseDb: 0,
    erWingScale: 0.85,
    erWingMinSec: 0.013,
    erWingMaxSec: 0.044,
    erWingRefMeters: 8.5,
    erRearScale: 0.88,
    erRearMinSec: 0.019,
    erRearMaxSec: 0.054,
    erRearRefMeters: 12.0,
    erCanopyScale: 1.08,
    erCanopyMinSec: 0.015,
    erCanopyMaxSec: 0.028,
    erCanopyRefMeters: 7.0,
    erMasterScale: 0.075,
    erRealtimeLpHz: 5200,
    slapbackBaseLeftMs: 30,
    slapbackBaseRightMs: 37,
    slapbackSpanMs: 8,
    slapbackHpfHz: 360,
    slapbackLpfHz: 2750,
    slapbackFeedback: 0.08,
    slapbackScale: 0.118,
    stadiumEchoEnabled: false,
    stadiumEchoScale: 0,
    stadiumEchoHpfHz: 360,
    stadiumEchoLpfHz: 2450,
    stadiumEchoFeedback: 0,
    stageDistanceRangeMeters: [3.5, 19],
    reverbScale: 0.635,
    venueSendMidGain: 0.48,
    venueSendSideGain: 1.24,
    venueSendHpHz: 285,
    venueSendLpHz: 6500,
    crowdScale: 0.24,
    crowdMaxSurge: 1.92,
    crowdFormantsHz: [510, 1160, 2240, 3550],
    crowdBodyHz: 340,
    crowdBodyGain: 0.24,
    crowdChoirShimmer: 0.0,
    crowdHpHz: 205,
    crowdLpHz: 6800,
    crowdGrainCount: 680,
    crowdGrainMinMs: 5,
    crowdGrainMaxMs: 14,
    crowdGrainAmpMin: 0.85,
    crowdGrainAmpMax: 2.15,
    crowdGrainHzMin: 1350,
    crowdGrainHzMax: 4600,
    crowdSeedSalt: 0x31a49c01,
    seedSalt: 0x3b71c2a9,
  },

  // 2. Arena (18,000-seat Enclosed Circular Dome, 110m x 145m x 34m):
  //    Grand silky 2.90s enclosed dome wrap (beloved db9b695 warmth evolved), 34% ER / 66% resonant dome tail,
  //    Haas-fused 20..30ms pre-delay, smooth velvet all-pass diffused 86..104ms ring bloom,
  //    clean 56Hz flown sub + restrained 0.10..0.65dB chest + 320Hz anti-boxiness scoop + 3150Hz throw + +2.0dB air sheen.
  arena: {
    id: 'arena',
    durationSec: 2.9,
    preDelaySec: 0.014,
    extraPreDelayMaxMs: 14,
    tailOnsetSec: 0.044,
    decay: 6.6,
    startLpHz: 3750,
    endLpHz: 1200,
    erFilterHz: 3550,
    warmBodyRatio: 0.1,
    domeBloomGain: 0.24,
    erRatio: 0.34,
    tailRatio: 0.66,
    targetL2At48k: 0.66,
    earlyReflections: [
      { pathMeters: 7.65, gL: 0.72, gR: -0.16 }, // 22.3ms lower bowl left wing
      { pathMeters: 8.95, gL: -0.18, gR: 0.7 }, // 26.1ms lower bowl right wing
      { pathMeters: 10.85, gL: 0.74, gR: 0.24 }, // 31.6ms central scoreboard catwalk
      { pathMeters: 12.85, gL: -0.26, gR: -0.7 }, // 37.5ms suite fascia right
      { pathMeters: 15.1, gL: -0.64, gR: 0.26 }, // 44.0ms suite fascia left
      { pathMeters: 17.45, gL: 0.24, gR: 0.6 }, // 50.9ms mid-bowl lateral right
      { pathMeters: 19.65, gL: 0.56, gR: -0.29 }, // 57.3ms dome truss arch left
      { pathMeters: 21.85, gL: -0.26, gR: -0.52 }, // 63.7ms dome truss arch right
      { pathMeters: 24.0, gL: -0.47, gR: 0.23 }, // 70.0ms upper stand curve L
      { pathMeters: 26.1, gL: 0.22, gR: 0.44 }, // 76.1ms upper stand curve R
      { pathMeters: 28.2, gL: 0.4, gR: -0.24 }, // 82.2ms rear-left concourse
      { pathMeters: 30.3, gL: -0.21, gR: -0.37 }, // 88.3ms rear-right concourse
      { pathMeters: 32.4, gL: -0.33, gR: 0.19 }, // 94.5ms opposite concrete riser L
      { pathMeters: 34.5, gL: 0.18, gR: 0.31 }, // 100.6ms opposite concrete riser R
      { pathMeters: 36.6, gL: 0.27, gR: -0.17 }, // 106.7ms apex enclosed dome return
      { pathMeters: 38.8, gL: -0.16, gR: 0.24 }, // 113.1ms opposite upper suite
    ],
    embeddedEchoBursts: [],
    subsonicHpfHz: 36,
    subWallHz: 56,
    subWallFarHz: 52,
    subWallQ: 0.9,
    subWallFarQ: 0.78,
    subWallBaseDb: 4.25,
    subWallPunchSpanDb: 4.9,
    subWallFarBaseDb: 1.15,
    subWallFarPunchSpanDb: 2.9,
    subWallDistDrop: 0.58,
    chestBodyHz: 115,
    chestBodyQ: 1.08,
    chestBodyBaseDb: 0.0,
    chestBodySpanDb: 1.35,
    mudCutHz: 320,
    mudCutQ: 1.05,
    mudCutMinDb: -2.8,
    mudCutMaxDb: -3.9,
    hornPresenceHz: 3150,
    hornPresenceQ: 0.9,
    hornBaseDb: 3.18,
    hornDistDropDb: 1.88,
    hornOffAxisDropDb: 0.2,
    hornMinDb: 0.95,
    hornMaxDb: 3.4,
    delayRingEnabled: true,
    delayRingPresenceHz: 4600,
    delayRingPresenceQ: 0.92,
    delayRingMaxBoostDb: 0.48,
    airAbsorptionHz: 10500,
    airNearBoostDb: 3.85,
    airFarDb: -2.95,
    offAxisLpMaxHz: 19400,
    offAxisLpMinHz: 13900,
    warmthDriveBase: 0.12,
    warmthDriveSpan: 0.04,
    vipSideWidth: 1.88,
    farSideWidth: 1.2,
    paSpreadBaseMs: 16.5,
    paSpreadSpanMs: 4.5,
    paCrossGainBase: 0,
    floorBounceMinMs: 17.0,
    floorBounceMaxMs: 22.0,
    floorBounceGainBase: 0,
    pinnaNotchBaseDb: 0,
    erWingScale: 0.44,
    erWingMinSec: 0.022,
    erWingMaxSec: 0.094,
    erWingRefMeters: 42.0,
    erRearScale: 0.54,
    erRearMinSec: 0.036,
    erRearMaxSec: 0.116,
    erRearRefMeters: 52.0,
    erCanopyScale: 0.78,
    erCanopyMinSec: 0.032,
    erCanopyMaxSec: 0.084,
    erCanopyRefMeters: 28.0,
    erMasterScale: 0.055,
    erRealtimeLpHz: 3500,
    slapbackBaseLeftMs: 86,
    slapbackBaseRightMs: 104,
    slapbackSpanMs: 18,
    slapbackHpfHz: 360,
    slapbackLpfHz: 2650,
    slapbackFeedback: 0.08,
    slapbackScale: 0.12,
    stadiumEchoEnabled: false,
    stadiumEchoScale: 0,
    stadiumEchoHpfHz: 360,
    stadiumEchoLpfHz: 2450,
    stadiumEchoFeedback: 0,
    stageDistanceRangeMeters: [9, 66],
    reverbScale: 0.88,
    venueSendMidGain: 0.48,
    venueSendSideGain: 1.28,
    venueSendHpHz: 300,
    venueSendLpHz: 4700,
    crowdScale: 0.29,
    crowdMaxSurge: 2.05,
    crowdFormantsHz: [430, 960, 1820, 2820],
    crowdBodyHz: 330,
    crowdBodyGain: 0.58,
    crowdChoirShimmer: 0.12,
    crowdHpHz: 150,
    crowdLpHz: 4900,
    crowdGrainCount: 1650,
    crowdGrainMinMs: 16,
    crowdGrainMaxMs: 38,
    crowdGrainAmpMin: 0.055,
    crowdGrainAmpMax: 0.145,
    crowdGrainHzMin: 900,
    crowdGrainHzMax: 3050,
    crowdSeedSalt: 0x51a7d103,
    seedSalt: 0x7f4a7c15,
  },

  // 3. SoFi Stadium (70,000-seat Eras Tour Diamond Runway & ETFE Canopy Mega-Bowl, 265m x 210m x 58m):
  //    Epic 4.55s vast open-sky / giant-canopy reverberation, 18% ER / 82% vast late field,
  //    Haas-fused 26..42ms laser-aligned Oculus pre-delay + velvet 3-stage all-pass diffused 115..255ms night-sky ripples,
  //    deep 48->43Hz stadium ground-wave + restrained 0..0.65dB chest + 335Hz anti-boxiness scoop +
  //    Oculus 2..6kHz vocal clarity + +1.9dB near/mid air sheen -> gentle -1.2dB 500 canopy velvet.
  stadium: {
    id: 'stadium',
    durationSec: 4.55,
    preDelaySec: 0.018,
    extraPreDelayMaxMs: 20,
    tailOnsetSec: 0.068,
    decay: 6.45,
    startLpHz: 2100,
    endLpHz: 620,
    erFilterHz: 2100,
    warmBodyRatio: 0.04,
    domeBloomGain: 0.08,
    erRatio: 0.18,
    tailRatio: 0.82,
    targetL2At48k: 0.8,
    earlyReflections: [
      { pathMeters: 9.8, gL: 0.48, gR: -0.11 }, // 28.6ms gentle Oculus canopy air tie-in L
      { pathMeters: 12.1, gL: -0.13, gR: 0.48 }, // 35.3ms gentle Oculus canopy air tie-in R
      { pathMeters: 16.5, gL: 0.62, gR: 0.2 }, // 48.1ms lower 360° bowl terrace L
      { pathMeters: 20.6, gL: -0.22, gR: -0.6 }, // 60.1ms lower 360° bowl terrace R
      { pathMeters: 25.4, gL: -0.6, gR: 0.24 }, // 74.1ms Oculus infinity-screen fascia L
      { pathMeters: 30.2, gL: 0.23, gR: 0.58 }, // 88.0ms C100 concrete ring R
      { pathMeters: 35.2, gL: 0.54, gR: -0.25 }, // 102.6ms 200/300 club deck L
      { pathMeters: 40.0, gL: -0.24, gR: -0.5 }, // 116.6ms 200/300 club deck R
      { pathMeters: 44.8, gL: -0.45, gR: 0.21 }, // 130.6ms 58m ETFE canopy rim L
      { pathMeters: 49.6, gL: 0.2, gR: 0.42 }, // 144.6ms 58m ETFE canopy rim R
      { pathMeters: 54.6, gL: 0.37, gR: -0.21 }, // 159.2ms opposite C100 stand L
      { pathMeters: 59.8, gL: -0.19, gR: -0.35 }, // 174.3ms opposite C100 stand R
      { pathMeters: 65.0, gL: -0.31, gR: 0.18 }, // 189.5ms opposite 400/500 deck L
      { pathMeters: 70.4, gL: 0.16, gR: 0.28 }, // 205.2ms opposite 400/500 deck R
      { pathMeters: 75.8, gL: 0.24, gR: -0.15 }, // 221.0ms far SoFi north/south endzone L
      { pathMeters: 81.4, gL: -0.15, gR: 0.22 }, // 237.3ms far SoFi north/south endzone R
    ],
    // Subtle velvety SoFi Stadium canopy/opposite-bowl air swells inside IR (zero hard drum slap)
    embeddedEchoBursts: [
      { timeSec: 0.128, gainL: 0.17, gainR: -0.09, spreadMs: 34 },
      { timeSec: 0.176, gainL: -0.09, gainR: 0.16, spreadMs: 38 },
      { timeSec: 0.224, gainL: 0.14, gainR: 0.11, spreadMs: 42 },
      { timeSec: 0.264, gainL: -0.1, gainR: 0.12, spreadMs: 46 },
    ],
    subsonicHpfHz: 32,
    subWallHz: 48,
    subWallFarHz: 43,
    subWallQ: 0.86,
    subWallFarQ: 0.68,
    subWallBaseDb: 4.35,
    subWallPunchSpanDb: 5.0,
    subWallFarBaseDb: 1.2,
    subWallFarPunchSpanDb: 2.95,
    subWallDistDrop: 0.58,
    chestBodyHz: 115,
    chestBodyQ: 1.08,
    chestBodyBaseDb: 0.0,
    chestBodySpanDb: 1.3,
    mudCutHz: 335,
    mudCutQ: 1.05,
    mudCutMinDb: -2.6,
    mudCutMaxDb: -3.8,
    hornPresenceHz: 2950,
    hornPresenceQ: 0.9,
    hornBaseDb: 3.3,
    hornDistDropDb: 1.98,
    hornOffAxisDropDb: 0.22,
    hornMinDb: 0.95,
    hornMaxDb: 3.55,
    delayRingEnabled: true,
    delayRingPresenceHz: 4600,
    delayRingPresenceQ: 0.92,
    delayRingMaxBoostDb: 0.52,
    airAbsorptionHz: 10500,
    airNearBoostDb: 3.9,
    airFarDb: -2.95,
    offAxisLpMaxHz: 19200,
    offAxisLpMinHz: 13800,
    warmthDriveBase: 0.09,
    warmthDriveSpan: 0.03,
    vipSideWidth: 1.9,
    farSideWidth: 1.19,
    paSpreadBaseMs: 18.5,
    paSpreadSpanMs: 5.0,
    paCrossGainBase: 0,
    floorBounceMinMs: 19.0,
    floorBounceMaxMs: 24.0,
    floorBounceGainBase: 0,
    pinnaNotchBaseDb: 0,
    erWingScale: 0.34,
    erWingMinSec: 0.034,
    erWingMaxSec: 0.142,
    erWingRefMeters: 85.0,
    erRearScale: 0.5,
    erRearMinSec: 0.052,
    erRearMaxSec: 0.175,
    erRearRefMeters: 95.0,
    erCanopyScale: 0.68,
    erCanopyMinSec: 0.044,
    erCanopyMaxSec: 0.122,
    erCanopyRefMeters: 48.0,
    erMasterScale: 0.048,
    erRealtimeLpHz: 2450,
    slapbackBaseLeftMs: 92,
    slapbackBaseRightMs: 110,
    slapbackSpanMs: 18,
    slapbackHpfHz: 360,
    slapbackLpfHz: 2550,
    slapbackFeedback: 0.08,
    slapbackScale: 0.12,
    stadiumEchoEnabled: true,
    stadiumEchoScale: 0.132,
    stadiumEchoHpfHz: 360,
    stadiumEchoLpfHz: 2450,
    stadiumEchoFeedback: 0.09,
    stageDistanceRangeMeters: [14, 122],
    reverbScale: 1.025,
    venueSendMidGain: 0.48,
    venueSendSideGain: 1.32,
    venueSendHpHz: 320,
    venueSendLpHz: 3600,
    crowdScale: 0.33,
    crowdMaxSurge: 2.15,
    crowdFormantsHz: [310, 740, 1480, 2320],
    crowdBodyHz: 235,
    crowdBodyGain: 0.92,
    crowdChoirShimmer: 0.34,
    crowdHpHz: 115,
    crowdLpHz: 3450,
    crowdGrainCount: 1250,
    crowdGrainMinMs: 36,
    crowdGrainMaxMs: 78,
    crowdGrainAmpMin: 0.045,
    crowdGrainAmpMax: 0.115,
    crowdGrainHzMin: 680,
    crowdGrainHzMax: 2250,
    crowdSeedSalt: 0x79e2b411,
    seedSalt: 0x9e3779b9,
  },
};

export interface ConcertPaParams {
  subsonicHpfHz: number;
  subsonicHpfQ: number;
  subWallHz: number;
  subWallQ: number;
  subWallDb: number;
  /** Live PA cabinet lower-mid chest coupling (118..130Hz) */
  chestBodyHz: number;
  chestBodyQ: number;
  chestBodyDb: number;
  mudCutHz: number;
  mudCutQ: number;
  mudCutDb: number;
  hornPresenceHz: number;
  hornPresenceQ: number;
  hornPresenceDb: number;
  /** Overhead Oculus / Canopy Delay-Ring vocal clarity reinforcement (4.2..4.3kHz upper-tier fill) */
  delayRingActive: boolean;
  delayRingEngagement: number;
  delayRingPresenceHz: number;
  delayRingPresenceQ: number;
  delayRingPresenceDb: number;
  airAbsorptionHz: number;
  airAbsorptionDb: number;
  /** Dynamic PA line-array horn off-axis HF rolloff lowpass cutoff (Hz, >= 12800Hz with delay rings) */
  offAxisLpHz: number;
  /** Subtle analog PA power-amp / air saturation blend (0..0.30, unity small-signal slope) */
  warmthDrive: number;
  headroomDb: number;
  headroomLinear: number;
}

export interface ConcertBinauralParams {
  /** Smooth M/S Side bass anchor shelf frequency (135Hz, zero LR2 dual-delay phase tear) */
  subAnchorCrossoverHz: number;
  subCoreDirectGain: number;
  /** Retained for telemetry compatibility (1.0 on full-band phase-coherent direct core) */
  subCoreIldGainLeft: number;
  subCoreIldGainRight: number;
  /** Binaural azimuth angle (-65..+65 deg, negative = stage on left / left ear closer & earlier) */
  azimuthDeg: number;
  /** Woodworth spherical-head ITD magnitude (0..0.00072 s) */
  woodworthItdSec: number;
  /** Total natural Haas Precedence delay lead (Woodworth ITD + PA line-array wavefront offset, 0..0.00165 s) */
  haasLeadSec: number;
  /** Direct ear arrival delays (s) including 0.50ms baseline + Haas Precedence Lead on far ear */
  directDelayLeftSec: number;
  directDelayRightSec: number;
  /** Natural Contralateral Head-Shadow High-Shelf (2300Hz, -2.8..-4.2dB contra / +1.0..+1.5dB ipsi) */
  headShadowFreqHz: number;
  headShadowLeftDb: number;
  headShadowRightDb: number;
  /** Gentle contralateral skull diffraction lowpass cutoff (Hz, always >=15500Hz — never muffled!) */
  headShadowLpLeftHz: number;
  headShadowLpRightHz: number;
  /** Broadband equal-power ILD ear gain balance (golden 3.2..4.5dB at ±50..60°, L^2+R^2=2.0) */
  directIldGainLeft: number;
  directIldGainRight: number;
  /** Gentle micro-delayed acoustic stage crossfeed (<=0.15, 0.55..0.95ms delay — never 0ms mono collapse!) */
  stageMatrixLtoL: number;
  stageMatrixRtoL: number;
  stageMatrixRtoR: number;
  stageMatrixLtoR: number;
  stageCrossDelayLtoRSec: number;
  stageCrossDelayRtoLSec: number;
  stageCrossLpHz: number;
  /** Diffused Dual Line-Array PA cross-air cluster (13..24 ms + all-pass, zero <12ms comb) */
  crossPaDelayLtoRSec: number;
  crossPaDelayRtoLSec: number;
  crossPaLpHz: number;
  crossPaGainLtoR: number;
  crossPaGainRtoL: number;
  /** Subtle frontal pinna externalization contour (natural out-of-head cue without hollow ringing) */
  pinnaConchaHz: number;
  pinnaConchaQ: number;
  pinnaConchaDb: number;
  pinnaNotchHz: number;
  pinnaNotchQ: number;
  pinnaNotchDb: number;
  /** Deprecated <12ms dry floor bounce (strictly 0 gain to eliminate 3ms plastic-tube comb filtering!) */
  floorBounceDelayLeftSec: number;
  floorBounceDelayRightSec: number;
  floorBounceHpHz: number;
  floorBounceLpHz: number;
  floorBounceGain: number;
}

export interface ConcertStageParams {
  midDirectGain: number;
  sideWidth: number;
  sideBassAnchorHz: number;
  sideBassAnchorDb: number;
  frontArrivalLeftSec: number;
  frontArrivalRightSec: number;
  frontPinnaHpHz: number;
  frontPinnaLpHz: number;
  frontArrivalGain: number;
  venueSendMidGain: number;
  venueSendSideGain: number;
  venueSendHpHz: number;
  venueSendLpHz: number;
}

export interface ConcertEarlyReflectionsParams {
  /** Real-time 2D ray-traced boundary delays (s, c = 343 m/s) */
  leftWallDelaySec: number;
  rightWallDelaySec: number;
  rearWallDelayLeftSec: number;
  rearWallDelayRightSec: number;
  canopyDelaySec: number;
  /** Binaural ear weights driven by inverse boundary distance & opposite-bowl parallax */
  leftWallGainL: number;
  leftWallGainR: number;
  rightWallGainL: number;
  rightWallGainR: number;
  rearWallGain: number;
  rearWallGainL: number;
  rearWallGainR: number;
  canopyGain: number;
  canopyGainL: number;
  canopyGainR: number;
  /** Wall absorption low-pass cutoff (Hz) */
  wallAbsorptionLpHz: number;
}

export interface ConcertSlapbackParams {
  delayLeftSec: number;
  delayRightSec: number;
  hpfHz: number;
  lpfHz: number;
  feedback: number;
  mixGain: number;
  /** Contralateral opposite-wall slapback stereo return gains (equal-power) */
  mixGainLeft: number;
  mixGainRight: number;
}

export interface ConcertStadiumEchoParams {
  enabled: boolean;
  /** Tier 1: Oculus / Delay-Tower bounce (~110..158ms) */
  tap1LeftSec: number;
  tap1RightSec: number;
  /** Tier 2: Opposite concrete bowl echo (~162..218ms) */
  tap2LeftSec: number;
  tap2RightSec: number;
  /** Tier 3: Far endzone / 58m canopy grand return (~210..265ms) */
  tap3LeftSec: number;
  tap3RightSec: number;
  hpfHz: number;
  lpfHz: number;
  feedback: number;
  mixGain: number;
  /** Contralateral opposite-bowl multi-tap echo stereo return gains (equal-power) */
  mixGainLeft: number;
  mixGainRight: number;
}

export interface ConcertReverbParams {
  venue: ConcertVenueId;
  durationSec: number;
  basePreDelaySec: number;
  extraPreDelaySec: number;
  totalPreDelaySec: number;
  wetGain: number;
  /** Contralateral open-bowl reverb stereo return tilt (equal-power L^2+R^2=2) */
  wetPanGainLeft: number;
  wetPanGainRight: number;
  wetGainLeft: number;
  wetGainRight: number;
  /** Distance-adaptive post-reverb HF warmth shelf */
  postWarmthHz: number;
  postWarmthDb: number;
}

export interface ConcertPerspectiveParams {
  seatDistance: number;
  stageDistanceMeters: number;
  seatLabel: string;
  seatX: number;
  seatY: number;
  sectionId: string;
  sectionName: string;
  compassAngleDeg: number;
  compassLabel: string;
  binauralAzimuthDeg: number;
  paOffAxisNorm: number;
  elevationNorm: number;
  wallAsymmetry: number;
  tier: ConcertElevationTier;
}

export interface ConcertCrowdParams {
  enabled: boolean;
  venue: ConcertVenueId;
  level: number;
  maxSurgeMultiplier: number;
  /** Seat-elevation responsive crowd spectral & surround spatializer */
  hpHz: number;
  lpHz: number;
  stereoWidth: number;
  panBias: number;
  elevationGainScale: number;
}

export interface ConcertReverbDuckerParams {
  /** Real-time transient-differential vocal-clearing reverb ducker (active for 'imax-film') */
  enabled: boolean;
  /** Minimum wet gain multiplier during transient syllable/drum attacks (~0.70..0.79, -2.0..-3.2 dB) */
  duckFloorGain: number;
  /** Sustained high-energy chorus majestic IMAX swell multiplier (~1.02..1.09) */
  chorusSwellGain: number;
  /** Controlled phrase-tail bloom multiplier during breaths/pauses (~1.14..1.22) */
  bloomPeakGain: number;
  /** Fast transient ducking attack time constant (seconds, ~0.025s) */
  attackSec: number;
  /** Silky phrase-tail bloom release time constant (seconds, ~0.18s) */
  releaseSec: number;
  /** Echo/slapback ducking share [0..1] */
  echoDuckDepth: number;
}

export interface ConcertReverbDuckerState {
  fastEnergy: number;
  phraseEnergy: number;
  reverbGainMult: number;
  echoGainMult: number;
}

export interface ConcertCrowdDynamicState {
  smoothedEnergy: number;
  baselineEnergy: number;
  onsetBoost: number;
}

export interface ConcertDspParams {
  active: boolean;
  bypassGain: number;
  activeGain: number;
  venue: ConcertVenueId;
  profile: ConcertAcousticProfile;
  pa: ConcertPaParams;
  binaural: ConcertBinauralParams;
  stage: ConcertStageParams;
  earlyReflections: ConcertEarlyReflectionsParams;
  slapback: ConcertSlapbackParams;
  stadiumEcho: ConcertStadiumEchoParams;
  reverb: ConcertReverbParams;
  reverbDucker: ConcertReverbDuckerParams;
  perspective: ConcertPerspectiveParams;
  crowd: ConcertCrowdParams;
}

export interface ConcertVenueImpulseResult {
  venue: ConcertVenueId;
  profile?: ConcertAcousticProfile;
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  sampleRate: number;
  durationSec: number;
  preDelaySec: number;
  targetL2: number;
  measuredL2: number;
  peak: number;
}

export interface ConcertCrowdBufferResult {
  venue: ConcertVenueId;
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  sampleRate: number;
  durationSec: number;
  peak: number;
  rms: number;
  loopSeamDelta: number;
  stereoCorrelation: number;
}

export interface ConcertSynthesisOptions {
  /** Venue identity for crowd synthesis (defaults to 'arena' for legacy callers) */
  venue?: ConcertVenueId;
  /** Acoustic profile for venue IR synthesis (defaults to 'classic' for 100% backward compatibility) */
  profile?: ConcertAcousticProfile;
  /** Override deterministic PRNG seed for tests */
  seed?: number;
  /** Time-slice budget in ms when synthesizing asynchronously (default 1.5ms) */
  sliceBudgetMs?: number;
  /** Whether to yield between slices (default true in async methods) */
  allowYield?: boolean;
}

export interface ConcertCrowdReactiveResult {
  /** Target linear gain for the stereo crowd loop node */
  gain: number;
  /** Dynamic surge multiplier (0.16..0.24 hushed intro -> 1.85..2.35 chorus climax & drop eruption) */
  surgeMultiplier: number;
  /** Normalized musical energy [0..1] derived from short-term RMS */
  energyNorm: number;
  /** Dynamic crowd low-pass cutoff multiplier [0.42..1.18] (hushed warm breath -> bright blooming cheers) */
  lpCutoffScale: number;
}

export interface ConcertImpulseAcousticMetrics {
  /** ISO 3382 Schroeder-integrated T30-extrapolated reverberation time (seconds) */
  rt60Sec: number;
  /** Clarity index C50 (dB): ratio of 0..50ms energy (after pre-delay) to >50ms late tail */
  c50Db: number;
  /** Fraction of total energy arriving within first 50ms after pre-delay */
  early50EnergyRatio: number;
  /** Spectral brightness ratio (4.5..6.0 kHz vs 0.8..1.2 kHz) */
  hfBrightnessRatio: number;
  /** Early Interaural Cross-Correlation magnitude (0 = completely decorrelated, 1 = mono) */
  earlyIacc: number;
}

// ---------------------------------------------------------------------------
// 1. Validation, Normalization & Fallback 2D Seat Geometry Compatibility Shim
// ---------------------------------------------------------------------------

function clampRange(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function clampSignedCoord(v: number | undefined): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(clampRange(v, -1, 1) * 10000) / 10000;
}

export function isConcertVenueId(v: unknown): v is ConcertVenueId {
  return v === 'livehouse' || v === 'arena' || v === 'stadium';
}

export function clampConcertUnit(v: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  const clamped = Math.max(0, Math.min(1, v));
  return Math.round(clamped * 1000) / 1000;
}

export function normalizeConcertSettings(
  partial?: Partial<ConcertModeSettings> | null
): ConcertModeSettings {
  const normalized: ConcertModeSettings = {
    enabled:
      typeof partial?.enabled === 'boolean'
        ? partial.enabled
        : CONCERT_MODE_DEFAULTS.enabled,
    venue: isConcertVenueId(partial?.venue)
      ? partial.venue
      : CONCERT_MODE_DEFAULTS.venue,
    profile: isConcertAcousticProfile(partial?.profile)
      ? partial.profile
      : 'classic',
    presence: clampConcertUnit(
      partial?.presence ?? CONCERT_MODE_DEFAULTS.presence,
      CONCERT_MODE_DEFAULTS.presence
    ),
    bassPunch: clampConcertUnit(
      partial?.bassPunch ?? CONCERT_MODE_DEFAULTS.bassPunch,
      CONCERT_MODE_DEFAULTS.bassPunch
    ),
    seatDistance: clampConcertUnit(
      partial?.seatDistance ?? CONCERT_MODE_DEFAULTS.seatDistance,
      CONCERT_MODE_DEFAULTS.seatDistance
    ),
    crowdLevel: clampConcertUnit(
      partial?.crowdLevel ?? CONCERT_MODE_DEFAULTS.crowdLevel,
      CONCERT_MODE_DEFAULTS.crowdLevel
    ),
  };
  const sx = clampSignedCoord(partial?.seatX);
  const sy = clampSignedCoord(partial?.seatY);
  if (sx !== undefined) normalized.seatX = sx;
  if (sy !== undefined) normalized.seatY = sy;
  return normalized;
}

export function formatConcertSeatLabel(seatDistance: number): string {
  const d = clampConcertUnit(seatDistance, CONCERT_MODE_DEFAULTS.seatDistance);
  if (d <= 0.14) return '前排 VIP';
  if (d <= 0.32) return '内场前区';
  if (d <= 0.52) return '内场黄金位';
  if (d <= 0.76) return '看台前排';
  return '山顶看台';
}

export function estimateConcertStageDistanceMeters(
  venue: ConcertVenueId,
  seatDistance: number
): number {
  const spec = CONCERT_VENUE_SPECS[venue];
  const d = clampConcertUnit(seatDistance, CONCERT_MODE_DEFAULTS.seatDistance);
  const [minM, maxM] = spec.stageDistanceRangeMeters;
  return Math.round(minM + (maxM - minM) * d);
}

// ---------------------------------------------------------------------------
// 2. Woodworth Spherical-Head ITD & 7-Stage Physical Acoustics Parameter Solver
// ---------------------------------------------------------------------------

/**
 * Equal-power stereo balance helper: guarantees left^2 + right^2 === 2.0 (constant perceived
 * binaural loudness while shifting acoustic focus by exact `spanDb` between channels).
 */
function computeEqualPowerStereoBias(
  spanDb: number,
  favorRight: boolean
): { left: number; right: number } {
  const absDb = Math.abs(Number.isFinite(spanDb) ? spanDb : 0);
  if (absDb < 1e-4) {
    return { left: 1, right: 1 };
  }
  const ratio = Math.pow(10, absDb / 20);
  const lo = Math.sqrt(2 / (1 + ratio * ratio));
  const hi = ratio * lo;
  return favorRight ? { left: lo, right: hi } : { left: hi, right: lo };
}

/**
 * Woodworth spherical-head Interaural Time Difference (seconds):
 *   ITD(theta) = (a_eff / c) * (|theta| + sin|theta|)
 * Calibrated to KEMAR diffraction measurements across [-65°, +65°] (0..0.72 ms).
 */
export function computeWoodworthItdSec(
  azimuthDeg: number,
  seatDistance = 0.38
): number {
  const clampedDeg = clampRange(Number.isFinite(azimuthDeg) ? azimuthDeg : 0, -65, 65);
  const absRad = (Math.abs(clampedDeg) * Math.PI) / 180;
  const dist = clampConcertUnit(seatDistance, 0.38);
  // KEMAR diffraction-effective spherical-head radius + near-field parallax extension
  const effectiveHeadRadiusMeters = 0.098 * (1 + 0.22 * (1 - dist));
  const raw =
    (effectiveHeadRadiusMeters / CONCERT_SPEED_OF_SOUND_MPS) *
    (absRad + Math.sin(absRad));
  return clampRange(raw, 0, 0.00072);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function geoLerp(a: number, b: number, t: number): number {
  if (a <= 0 || b <= 0) return lerp(a, b, t);
  return a * Math.pow(b / a, t);
}

interface FarFieldAcousticTargets {
  sideWidth: number;
  venueSendSideGain: number;
  venueSendMidGain: number;
  subWallHz: number;
  subWallDbBoost: number;
  chestBodyHz: number;
  chestBodyQ: number;
  chestBodyDb: number;
  mudCutDb: number;
  hornPresenceQ: number;
  hornPresenceDbBoost: number;
  delayRingPresenceHz: number;
  delayRingPresenceDb: number;
  airAbsorptionHz: number;
  airAbsorptionDb: number;
  offAxisLpHz: number;
  frontArrivalLeftSec: number;
  frontArrivalRightSec: number;
  frontPinnaHpHz: number;
  frontPinnaLpHz: number;
  frontArrivalGain: number;
  erBoost: number;
  slapDelayLeftSec: number;
  slapDelayRightSec: number;
  slapHpfHz: number;
  slapLpfHz: number;
  slapMixBoost: number;
  slapFeedback: number;
  stEchoHpfHz: number;
  stEchoLpfHz: number;
  stEchoMixBoost: number;
  stEchoFeedback: number;
  reverbWetScale: number;
  crowdElevationGainScale: number;
  crowdLpHz: number;
}

const FAR_FIELD_TARGETS: Record<
  ConcertVenueId,
  Record<ConcertAcousticProfile, FarFieldAcousticTargets>
> = {
  stadium: {
    classic: {
      sideWidth: 0.63,
      venueSendSideGain: 1.6,
      venueSendMidGain: 0.92,
      subWallHz: 44.0,
      subWallDbBoost: 1.05,
      chestBodyHz: 185,
      chestBodyQ: 0.95,
      chestBodyDb: -2.85,
      mudCutDb: -3.55,
      hornPresenceQ: 0.78,
      hornPresenceDbBoost: 0.16,
      delayRingPresenceHz: 4250,
      delayRingPresenceDb: 0.66,
      airAbsorptionHz: 10500,
      airAbsorptionDb: -5.5,
      offAxisLpHz: 9100,
      frontArrivalLeftSec: 0.0218,
      frontArrivalRightSec: 0.0254,
      frontPinnaHpHz: 580,
      frontPinnaLpHz: 3200,
      frontArrivalGain: 0.27,
      erBoost: 1.55,
      slapDelayLeftSec: 0.104,
      slapDelayRightSec: 0.123,
      slapHpfHz: 405,
      slapLpfHz: 2020,
      slapMixBoost: 2.25,
      slapFeedback: 0.13,
      stEchoHpfHz: 405,
      stEchoLpfHz: 2020,
      stEchoMixBoost: 4.9,
      stEchoFeedback: 0.145,
      reverbWetScale: 0.54,
      crowdElevationGainScale: 1.22,
      crowdLpHz: 2180,
    },
    'imax-film': {
      sideWidth: 0.68,
      venueSendSideGain: 1.64,
      venueSendMidGain: 0.88,
      subWallHz: 48.0,
      subWallDbBoost: 1.05,
      chestBodyHz: 185,
      chestBodyQ: 0.96,
      chestBodyDb: -2.25,
      mudCutDb: -3.75,
      hornPresenceQ: 0.74,
      hornPresenceDbBoost: 0.12,
      delayRingPresenceHz: 4350,
      delayRingPresenceDb: 0.56,
      airAbsorptionHz: 10500,
      airAbsorptionDb: -4.3,
      offAxisLpHz: 10600,
      frontArrivalLeftSec: 0.0212,
      frontArrivalRightSec: 0.0246,
      frontPinnaHpHz: 600,
      frontPinnaLpHz: 3300,
      frontArrivalGain: 0.25,
      erBoost: 1.45,
      slapDelayLeftSec: 0.104,
      slapDelayRightSec: 0.122,
      slapHpfHz: 400,
      slapLpfHz: 2140,
      slapMixBoost: 2.25,
      slapFeedback: 0.12,
      stEchoHpfHz: 400,
      stEchoLpfHz: 2140,
      stEchoMixBoost: 5.15,
      stEchoFeedback: 0.135,
      reverbWetScale: 0.75,
      crowdElevationGainScale: 1.16,
      crowdLpHz: 2280,
    },
    'fancam-live': {
      sideWidth: 0.58,
      venueSendSideGain: 1.62,
      venueSendMidGain: 1.02,
      subWallHz: 46.0,
      subWallDbBoost: 1.15,
      chestBodyHz: 185,
      chestBodyQ: 0.94,
      chestBodyDb: -3.35,
      mudCutDb: -3.2,
      hornPresenceQ: 0.76,
      hornPresenceDbBoost: 0.22,
      delayRingPresenceHz: 4200,
      delayRingPresenceDb: 0.74,
      airAbsorptionHz: 10500,
      airAbsorptionDb: -6.2,
      offAxisLpHz: 8600,
      frontArrivalLeftSec: 0.0224,
      frontArrivalRightSec: 0.0262,
      frontPinnaHpHz: 580,
      frontPinnaLpHz: 3150,
      frontArrivalGain: 0.3,
      erBoost: 1.68,
      slapDelayLeftSec: 0.108,
      slapDelayRightSec: 0.129,
      slapHpfHz: 405,
      slapLpfHz: 1960,
      slapMixBoost: 2.15,
      slapFeedback: 0.135,
      stEchoHpfHz: 405,
      stEchoLpfHz: 1960,
      stEchoMixBoost: 4.15,
      stEchoFeedback: 0.15,
      reverbWetScale: 0.52,
      crowdElevationGainScale: 1.28,
      crowdLpHz: 2400,
    },
  },
  arena: {
    classic: {
      sideWidth: 0.73,
      venueSendSideGain: 1.54,
      venueSendMidGain: 0.9,
      subWallHz: 50.0,
      subWallDbBoost: 0.85,
      chestBodyHz: 190,
      chestBodyQ: 0.96,
      chestBodyDb: -2.45,
      mudCutDb: -3.5,
      hornPresenceQ: 0.8,
      hornPresenceDbBoost: 0.12,
      delayRingPresenceHz: 4350,
      delayRingPresenceDb: 0.58,
      airAbsorptionHz: 10500,
      airAbsorptionDb: -4.8,
      offAxisLpHz: 10600,
      frontArrivalLeftSec: 0.0184,
      frontArrivalRightSec: 0.0212,
      frontPinnaHpHz: 640,
      frontPinnaLpHz: 3450,
      frontArrivalGain: 0.25,
      erBoost: 1.45,
      slapDelayLeftSec: 0.096,
      slapDelayRightSec: 0.115,
      slapHpfHz: 405,
      slapLpfHz: 2080,
      slapMixBoost: 3.15,
      slapFeedback: 0.14,
      stEchoHpfHz: 405,
      stEchoLpfHz: 2080,
      stEchoMixBoost: 1.0,
      stEchoFeedback: 0,
      reverbWetScale: 0.64,
      crowdElevationGainScale: 1.16,
      crowdLpHz: 2420,
    },
    'imax-film': {
      sideWidth: 0.77,
      venueSendSideGain: 1.58,
      venueSendMidGain: 0.86,
      subWallHz: 50.0,
      subWallDbBoost: 0.82,
      chestBodyHz: 190,
      chestBodyQ: 0.98,
      chestBodyDb: -1.95,
      mudCutDb: -3.7,
      hornPresenceQ: 0.75,
      hornPresenceDbBoost: 0.1,
      delayRingPresenceHz: 4450,
      delayRingPresenceDb: 0.48,
      airAbsorptionHz: 10500,
      airAbsorptionDb: -4.2,
      offAxisLpHz: 11500,
      frontArrivalLeftSec: 0.018,
      frontArrivalRightSec: 0.0206,
      frontPinnaHpHz: 660,
      frontPinnaLpHz: 3550,
      frontArrivalGain: 0.23,
      erBoost: 1.38,
      slapDelayLeftSec: 0.095,
      slapDelayRightSec: 0.114,
      slapHpfHz: 400,
      slapLpfHz: 2160,
      slapMixBoost: 3.0,
      slapFeedback: 0.13,
      stEchoHpfHz: 400,
      stEchoLpfHz: 2160,
      stEchoMixBoost: 1.0,
      stEchoFeedback: 0,
      reverbWetScale: 0.82,
      crowdElevationGainScale: 1.12,
      crowdLpHz: 2520,
    },
    'fancam-live': {
      sideWidth: 0.69,
      venueSendSideGain: 1.56,
      venueSendMidGain: 0.96,
      subWallHz: 50.0,
      subWallDbBoost: 0.95,
      chestBodyHz: 185,
      chestBodyQ: 0.95,
      chestBodyDb: -3.0,
      mudCutDb: -3.15,
      hornPresenceQ: 0.78,
      hornPresenceDbBoost: 0.16,
      delayRingPresenceHz: 4300,
      delayRingPresenceDb: 0.64,
      airAbsorptionHz: 9800,
      airAbsorptionDb: -5.4,
      offAxisLpHz: 9800,
      frontArrivalLeftSec: 0.0188,
      frontArrivalRightSec: 0.0218,
      frontPinnaHpHz: 620,
      frontPinnaLpHz: 3350,
      frontArrivalGain: 0.28,
      erBoost: 1.58,
      slapDelayLeftSec: 0.098,
      slapDelayRightSec: 0.117,
      slapHpfHz: 405,
      slapLpfHz: 2020,
      slapMixBoost: 3.25,
      slapFeedback: 0.145,
      stEchoHpfHz: 405,
      stEchoLpfHz: 2020,
      stEchoMixBoost: 1.0,
      stEchoFeedback: 0,
      reverbWetScale: 0.65,
      crowdElevationGainScale: 1.22,
      crowdLpHz: 2620,
    },
  },
  livehouse: {
    classic: {
      sideWidth: 0.86,
      venueSendSideGain: 1.49,
      venueSendMidGain: 0.88,
      subWallHz: 54.0,
      subWallDbBoost: 0.65,
      chestBodyHz: 195,
      chestBodyQ: 0.98,
      chestBodyDb: -2.0,
      mudCutDb: -3.2,
      hornPresenceQ: 0.82,
      hornPresenceDbBoost: 0.08,
      delayRingPresenceHz: 4300,
      delayRingPresenceDb: 0,
      airAbsorptionHz: 10500,
      airAbsorptionDb: -3.6,
      offAxisLpHz: 12500,
      frontArrivalLeftSec: 0.0148,
      frontArrivalRightSec: 0.0164,
      frontPinnaHpHz: 740,
      frontPinnaLpHz: 3800,
      frontArrivalGain: 0.225,
      erBoost: 1.32,
      slapDelayLeftSec: 0.036,
      slapDelayRightSec: 0.045,
      slapHpfHz: 400,
      slapLpfHz: 2140,
      slapMixBoost: 2.4,
      slapFeedback: 0.125,
      stEchoHpfHz: 400,
      stEchoLpfHz: 2140,
      stEchoMixBoost: 1.0,
      stEchoFeedback: 0,
      reverbWetScale: 0.82,
      crowdElevationGainScale: 1.12,
      crowdLpHz: 2580,
    },
    'imax-film': {
      sideWidth: 0.89,
      venueSendSideGain: 1.52,
      venueSendMidGain: 0.86,
      subWallHz: 51.0,
      subWallDbBoost: 0.65,
      chestBodyHz: 195,
      chestBodyQ: 1.0,
      chestBodyDb: -1.6,
      mudCutDb: -3.65,
      hornPresenceQ: 0.77,
      hornPresenceDbBoost: 0.06,
      delayRingPresenceHz: 4800,
      delayRingPresenceDb: 0,
      airAbsorptionHz: 10500,
      airAbsorptionDb: -3.2,
      offAxisLpHz: 13100,
      frontArrivalLeftSec: 0.0146,
      frontArrivalRightSec: 0.0161,
      frontPinnaHpHz: 760,
      frontPinnaLpHz: 3900,
      frontArrivalGain: 0.22,
      erBoost: 1.26,
      slapDelayLeftSec: 0.035,
      slapDelayRightSec: 0.044,
      slapHpfHz: 400,
      slapLpfHz: 2200,
      slapMixBoost: 2.25,
      slapFeedback: 0.115,
      stEchoHpfHz: 400,
      stEchoLpfHz: 2200,
      stEchoMixBoost: 1.0,
      stEchoFeedback: 0,
      reverbWetScale: 0.9,
      crowdElevationGainScale: 1.1,
      crowdLpHz: 2660,
    },
    'fancam-live': {
      sideWidth: 0.83,
      venueSendSideGain: 1.51,
      venueSendMidGain: 0.92,
      subWallHz: 54.5,
      subWallDbBoost: 0.75,
      chestBodyHz: 185,
      chestBodyQ: 0.96,
      chestBodyDb: -2.6,
      mudCutDb: -2.95,
      hornPresenceQ: 0.79,
      hornPresenceDbBoost: 0.12,
      delayRingPresenceHz: 4300,
      delayRingPresenceDb: 0,
      airAbsorptionHz: 9600,
      airAbsorptionDb: -4.0,
      offAxisLpHz: 11900,
      frontArrivalLeftSec: 0.0152,
      frontArrivalRightSec: 0.017,
      frontPinnaHpHz: 700,
      frontPinnaLpHz: 3650,
      frontArrivalGain: 0.25,
      erBoost: 1.42,
      slapDelayLeftSec: 0.038,
      slapDelayRightSec: 0.047,
      slapHpfHz: 405,
      slapLpfHz: 2080,
      slapMixBoost: 2.55,
      slapFeedback: 0.13,
      stEchoHpfHz: 405,
      stEchoLpfHz: 2080,
      stEchoMixBoost: 1.0,
      stEchoFeedback: 0,
      reverbWetScale: 0.82,
      crowdElevationGainScale: 1.16,
      crowdLpHz: 2740,
    },
  },
};

/**
 * Far-field (seatDistance > 0.55) authentic live-concert acoustics envelope.
 * Strictly gated by `farZone = smoothstep(0.55, 1.0, seatDistance)` so that ALL seats with
 * `seatDistance <= 0.55` remain 100% bit-for-bit untouched while far upper-stand seats
 * transform from close-mic MP3 stereo into genuine distant-stage + 360° mega-bowl acoustics:
 *   1. Distant stage angular convergence (sideWidth) vs wide 360° venue surround send
 *   2. Open-air de-proximity (165..310Hz) + deep stadium sub ground-wave + PA horn throw + ISO 9613-1 HF air absorption
 *   3. Dual-array wavefront coupling (delay-ring + main PA 14.8..26.2ms asymmetric 580..3200Hz cluster)
 *   4. Audible Mid-vocal stand/bowl wave-echo (-13.5..-17.5dB) with anti-mud bandpass (400..2200Hz) & restrained convolver
 *   5. Elevated 360° rising-crowd blanket beneath upper tiers
 */
function applyFarFieldConcertAcoustics(
  base: ConcertDspParams,
  spec: ConcertVenueInternalSpec,
  settings: ConcertModeSettings,
  farZone: number,
  frontAzMicroSec: number,
  stageToRight: boolean,
  stageToLeft: boolean,
  wallAsym: number,
  slapContraBias: { left: number; right: number },
  stEchoContraBias: { left: number; right: number },
  revContraBias: { left: number; right: number }
): ConcertDspParams {
  const t = FAR_FIELD_TARGETS[base.venue][base.profile];
  const { presence, bassPunch } = settings;

  // Pillar 1: Distant stage convergence vs 360° mega-bowl surround wrap
  const sideWidth = round3(
    clampRange(geoLerp(base.stage.sideWidth, t.sideWidth, farZone), 0.54, 1.92)
  );
  const sideBassAnchorDb = round3(
    clampRange(
      lerp(base.stage.sideBassAnchorDb, -4.5, farZone),
      -9.5,
      -4.5
    )
  );
  const venueSendSideGain = round3(
    clampRange(
      lerp(base.stage.venueSendSideGain, t.venueSendSideGain, farZone),
      1.24,
      1.66
    )
  );
  const venueSendMidGain = round3(
    clampRange(
      lerp(base.stage.venueSendMidGain, t.venueSendMidGain, farZone),
      0.42,
      1.05
    )
  );

  // Pillar 2: Open-air de-proximity, deep ground-wave sub, PA horn throw & ISO 9613-1 HF absorption
  const subWallHz = round3(geoLerp(base.pa.subWallHz, t.subWallHz, farZone));
  const subBoostScaled = t.subWallDbBoost * (0.55 + 0.45 * bassPunch);
  const subWallDb = round3(
    clampRange(base.pa.subWallDb + subBoostScaled * farZone, 1.0, 9.2)
  );
  const chestBodyHz = Math.round(geoLerp(base.pa.chestBodyHz, t.chestBodyHz, farZone));
  const chestBodyQ = round3(lerp(base.pa.chestBodyQ, t.chestBodyQ, farZone));
  const chestBodyDb = round3(lerp(base.pa.chestBodyDb, t.chestBodyDb, farZone));
  const mudCutDb = round3(lerp(base.pa.mudCutDb, t.mudCutDb, farZone));
  const hornPresenceQ = round3(lerp(base.pa.hornPresenceQ, t.hornPresenceQ, farZone));
  const hornPresenceDb = round3(
    clampRange(base.pa.hornPresenceDb + t.hornPresenceDbBoost * farZone, 0.9, 4.2)
  );
  const delayRingPresenceHz = spec.delayRingEnabled
    ? Math.round(geoLerp(base.pa.delayRingPresenceHz, t.delayRingPresenceHz, farZone))
    : base.pa.delayRingPresenceHz;
  const delayRingPresenceDb = spec.delayRingEnabled
    ? round3(lerp(base.pa.delayRingPresenceDb, t.delayRingPresenceDb, farZone))
    : base.pa.delayRingPresenceDb;
  const airAbsorptionHz = Math.round(
    geoLerp(base.pa.airAbsorptionHz, t.airAbsorptionHz, farZone)
  );
  const airAbsorptionDb = round3(lerp(base.pa.airAbsorptionDb, t.airAbsorptionDb, farZone));
  const offAxisLpHz = Math.round(
    clampRange(geoLerp(base.pa.offAxisLpHz, t.offAxisLpHz, farZone), 7800, 19800)
  );

  // Pillar 3: Far-field dual-array wavefront coupling (delay-ring + distant FOH main PA)
  const targetFrontL = t.frontArrivalLeftSec + (stageToRight ? frontAzMicroSec : 0);
  const targetFrontR = t.frontArrivalRightSec + (stageToLeft ? frontAzMicroSec : 0);
  const frontArrivalLeftSec = Number(
    lerp(base.stage.frontArrivalLeftSec, targetFrontL, farZone).toFixed(6)
  );
  const frontArrivalRightSec = Number(
    lerp(base.stage.frontArrivalRightSec, targetFrontR, farZone).toFixed(6)
  );
  const frontPinnaHpHz = Math.round(
    geoLerp(base.stage.frontPinnaHpHz, t.frontPinnaHpHz, farZone)
  );
  const frontPinnaLpHz = Math.round(
    geoLerp(base.stage.frontPinnaLpHz, t.frontPinnaLpHz, farZone)
  );
  const presenceFrontFactor = 0.78 + 0.35 * presence;
  const targetFrontGain = clampRange(t.frontArrivalGain * presenceFrontFactor, 0.18, 0.31);
  const frontArrivalGain = round3(
    lerp(base.stage.frontArrivalGain, targetFrontGain, farZone)
  );

  // Pillar 4: Audible Mid-vocal bowl/stand echoes (400..2200Hz anti-mud bandpass) + restrained convolver
  const erMult = lerp(1, t.erBoost, farZone);
  const earlyReflections: ConcertEarlyReflectionsParams = {
    ...base.earlyReflections,
    leftWallGainL: round4(clampRange(base.earlyReflections.leftWallGainL * erMult, 0, 0.5)),
    leftWallGainR: round4(clampRange(base.earlyReflections.leftWallGainR * erMult, 0, 0.25)),
    rightWallGainL: round4(clampRange(base.earlyReflections.rightWallGainL * erMult, 0, 0.25)),
    rightWallGainR: round4(clampRange(base.earlyReflections.rightWallGainR * erMult, 0, 0.5)),
    rearWallGain: round4(clampRange(base.earlyReflections.rearWallGain * erMult, 0, 0.42)),
    rearWallGainL: round4(clampRange(base.earlyReflections.rearWallGainL * erMult, 0, 0.5)),
    rearWallGainR: round4(clampRange(base.earlyReflections.rearWallGainR * erMult, 0, 0.5)),
    canopyGain: round4(clampRange(base.earlyReflections.canopyGain * erMult, 0, 0.38)),
    canopyGainL: round4(clampRange(base.earlyReflections.canopyGainL * erMult, 0, 0.48)),
    canopyGainR: round4(clampRange(base.earlyReflections.canopyGainR * erMult, 0, 0.48)),
  };

  const asymSlapSec = (wallAsym * (spec.slapbackSpanMs * 0.25)) / 1000;
  const slapDelayLeftSec = round3(
    clampRange(
      lerp(base.slapback.delayLeftSec, t.slapDelayLeftSec - asymSlapSec, farZone),
      0.024,
      0.19
    )
  );
  const slapDelayRightSec = round3(
    clampRange(
      lerp(base.slapback.delayRightSec, t.slapDelayRightSec + asymSlapSec, farZone),
      0.028,
      0.215
    )
  );
  const slapHpfHz = Math.round(lerp(base.slapback.hpfHz, t.slapHpfHz, farZone));
  const slapLpfHz = Math.round(geoLerp(base.slapback.lpfHz, t.slapLpfHz, farZone));
  const slapFeedback = round3(
    clampRange(lerp(base.slapback.feedback, t.slapFeedback, farZone), 0.08, 0.145)
  );
  // Smooth C1 far-field echo envelope: g(f) = f*(2-f) preserves g(0)=0, g'(0)=0 while giving
  // real farthest map tiers (SoFi 528 d=0.895, Arena 306 d=0.872) full audible stand echoes
  const farEchoEnv = farZone * (2 - farZone);

  const slapMixRaw =
    presence <= 0.001
      ? 0
      : clampRange(
          base.slapback.mixGain * lerp(1, t.slapMixBoost, farEchoEnv),
          0,
          0.34
        );
  const slapMixGain = round4(slapMixRaw);

  const stEchoHpfHz = Math.round(lerp(base.stadiumEcho.hpfHz, t.stEchoHpfHz, farZone));
  const stEchoLpfHz = Math.round(geoLerp(base.stadiumEcho.lpfHz, t.stEchoLpfHz, farZone));
  const stEchoMixRaw =
    !base.stadiumEcho.enabled || presence <= 0.001
      ? 0
      : clampRange(
          base.stadiumEcho.mixGain * lerp(1, t.stEchoMixBoost, farEchoEnv),
          0,
          0.52
        );
  const stEchoMixGain = round4(stEchoMixRaw);
  const stEchoFeedback = base.stadiumEcho.enabled
    ? round3(clampRange(lerp(base.stadiumEcho.feedback, t.stEchoFeedback, farZone), 0.09, 0.155))
    : 0;

  // Restrained convolver wet gain balances the 2x venueSendMidGain boost so 4.55s tails never blur lyrics
  // Geometric interpolation guarantees strictly monotonic effective Mid reverb energy (venueSendMidGain * wetGain)
  const farReverbWet =
    presence <= 0.001
      ? 0
      : round3(
          clampRange(
            base.reverb.wetGain * geoLerp(1, t.reverbWetScale, farZone),
            0,
            0.88
          )
        );

  // Pillar 5: Upper-stand 360° rising crowd wash beneath the listener
  const crowdElevationGainScale = round3(
    clampRange(
      lerp(base.crowd.elevationGainScale, t.crowdElevationGainScale, farZone),
      0.85,
      1.28
    )
  );
  const crowdLpHz = Math.round(
    clampRange(geoLerp(base.crowd.lpHz, t.crowdLpHz, farZone), 2100, 7400)
  );

  return {
    ...base,
    pa: {
      ...base.pa,
      subWallHz,
      subWallDb,
      chestBodyHz,
      chestBodyQ,
      chestBodyDb,
      mudCutDb,
      hornPresenceQ,
      hornPresenceDb,
      delayRingPresenceHz,
      delayRingPresenceDb,
      airAbsorptionHz,
      airAbsorptionDb,
      offAxisLpHz,
    },
    stage: {
      ...base.stage,
      sideWidth,
      sideBassAnchorDb,
      frontArrivalLeftSec,
      frontArrivalRightSec,
      frontPinnaHpHz,
      frontPinnaLpHz,
      frontArrivalGain,
      venueSendMidGain,
      venueSendSideGain,
    },
    earlyReflections,
    slapback: {
      ...base.slapback,
      delayLeftSec: slapDelayLeftSec,
      delayRightSec: slapDelayRightSec,
      hpfHz: slapHpfHz,
      lpfHz: slapLpfHz,
      feedback: slapFeedback,
      mixGain: slapMixGain,
      mixGainLeft: round4(slapMixRaw * slapContraBias.left),
      mixGainRight: round4(slapMixRaw * slapContraBias.right),
    },
    stadiumEcho: {
      ...base.stadiumEcho,
      hpfHz: stEchoHpfHz,
      lpfHz: stEchoLpfHz,
      feedback: stEchoFeedback,
      mixGain: stEchoMixGain,
      mixGainLeft: round4(stEchoMixRaw * stEchoContraBias.left),
      mixGainRight: round4(stEchoMixRaw * stEchoContraBias.right),
    },
    reverb: {
      ...base.reverb,
      wetGain: farReverbWet,
      wetGainLeft: round3(farReverbWet * revContraBias.left),
      wetGainRight: round3(farReverbWet * revContraBias.right),
    },
    crowd: {
      ...base.crowd,
      lpHz: crowdLpHz,
      elevationGainScale: crowdElevationGainScale,
    },
  };
}

/**
 * Solve all 7 stages of Live Concert Deep Binaural Physical Acoustics DSP parameters.
 * - Accepts optional pre-resolved `ConcertSeatTelemetry` (from `concertSeatGeometry.ts`),
 *   or automatically derives 2D telemetry from `{ seatX, seatY, seatDistance }`.
 * - Guarantees strict 100% zero-loss, zero-phase-coloration true bypass (`bypassGain = 1`,
 *   `activeGain = 0`, all filters flat 0dB, all wet/echo/crowd sends 0) when disabled or bypassed.
 */
export function computeConcertDspParams(
  rawSettings: Partial<ConcertModeSettings>,
  masterBypassed = false,
  explicitTelemetry?: ConcertSeatTelemetry | null
): ConcertDspParams {
  const settings = normalizeConcertSettings(rawSettings);
  const profile: ConcertAcousticProfile = settings.profile ?? 'classic';
  const spec = CONCERT_VENUE_SPECS[settings.venue];
  const hasExplicitCoord =
    typeof settings.seatX === 'number' && typeof settings.seatY === 'number';
  const telemetry: ConcertSeatTelemetry =
    explicitTelemetry && explicitTelemetry.venue === settings.venue
      ? explicitTelemetry
      : resolveConcertSeatTelemetry(
          settings.venue,
          hasExplicitCoord
            ? { seatX: settings.seatX, seatY: settings.seatY }
            : null,
          settings.seatDistance
        );

  const seatDistance = clampConcertUnit(telemetry.seatDistance, settings.seatDistance);
  const stageDistanceMeters = Math.round(telemetry.stageDistanceMeters);
  const seatLabel = telemetry.sectionName || formatConcertSeatLabel(seatDistance);
  const active = settings.enabled && !masterBypassed;
  const inactiveReverbDucker: ConcertReverbDuckerParams = {
    enabled: false,
    duckFloorGain: 1,
    chorusSwellGain: 1,
    bloomPeakGain: 1,
    attackSec: 0.025,
    releaseSec: 0.18,
    echoDuckDepth: 0,
  };

  const perspective: ConcertPerspectiveParams = {
    seatDistance,
    stageDistanceMeters,
    seatLabel,
    seatX: telemetry.seatX,
    seatY: telemetry.seatY,
    sectionId: telemetry.sectionId,
    sectionName: telemetry.sectionName,
    compassAngleDeg: telemetry.compassAngleDeg,
    compassLabel: telemetry.compassLabel,
    binauralAzimuthDeg: telemetry.binauralAzimuthDeg,
    paOffAxisNorm: telemetry.paOffAxisNorm,
    elevationNorm: telemetry.elevationNorm,
    wallAsymmetry: telemetry.wallAsymmetry,
    tier: telemetry.tier,
  };

  if (!active) {
    return {
      active: false,
      bypassGain: 1,
      activeGain: 0,
      venue: settings.venue,
      profile,
      pa: {
        subsonicHpfHz: spec.subsonicHpfHz,
        subsonicHpfQ: 0.707,
        subWallHz: spec.subWallHz,
        subWallQ: spec.subWallQ,
        subWallDb: 0,
        chestBodyHz: spec.chestBodyHz,
        chestBodyQ: spec.chestBodyQ,
        chestBodyDb: 0,
        mudCutHz: spec.mudCutHz,
        mudCutQ: spec.mudCutQ,
        mudCutDb: 0,
        hornPresenceHz: spec.hornPresenceHz,
        hornPresenceQ: spec.hornPresenceQ,
        hornPresenceDb: 0,
        delayRingActive: false,
        delayRingEngagement: 0,
        delayRingPresenceHz: spec.delayRingPresenceHz,
        delayRingPresenceQ: spec.delayRingPresenceQ,
        delayRingPresenceDb: 0,
        airAbsorptionHz: spec.airAbsorptionHz,
        airAbsorptionDb: 0,
        offAxisLpHz: 20000,
        warmthDrive: 0,
        headroomDb: 0,
        headroomLinear: 1,
      },
      binaural: {
        subAnchorCrossoverHz: 145,
        subCoreDirectGain: 1,
        subCoreIldGainLeft: 1,
        subCoreIldGainRight: 1,
        azimuthDeg: 0,
        woodworthItdSec: 0,
        haasLeadSec: 0,
        directDelayLeftSec: 0,
        directDelayRightSec: 0,
        headShadowFreqHz: 2400,
        headShadowLeftDb: 0,
        headShadowRightDb: 0,
        headShadowLpLeftHz: 20000,
        headShadowLpRightHz: 20000,
        directIldGainLeft: 1,
        directIldGainRight: 1,
        stageMatrixLtoL: 1,
        stageMatrixRtoL: 0,
        stageMatrixRtoR: 1,
        stageMatrixLtoR: 0,
        stageCrossDelayLtoRSec: 0.00072,
        stageCrossDelayRtoLSec: 0.00072,
        stageCrossLpHz: 3200,
        crossPaDelayLtoRSec: 0.016,
        crossPaDelayRtoLSec: 0.016,
        crossPaLpHz: 3600,
        crossPaGainLtoR: 0,
        crossPaGainRtoL: 0,
        pinnaConchaHz: 3400,
        pinnaConchaQ: 1.2,
        pinnaConchaDb: 0,
        pinnaNotchHz: 8400,
        pinnaNotchQ: 2.2,
        pinnaNotchDb: 0,
        floorBounceDelayLeftSec: 0.018,
        floorBounceDelayRightSec: 0.019,
        floorBounceHpHz: 220,
        floorBounceLpHz: 2900,
        floorBounceGain: 0,
      },
      stage: {
        midDirectGain: 1,
        sideWidth: 1,
        sideBassAnchorHz: 145,
        sideBassAnchorDb: 0,
        frontArrivalLeftSec: 0.0135,
        frontArrivalRightSec: 0.01382,
        frontPinnaHpHz: 1600,
        frontPinnaLpHz: 4600,
        frontArrivalGain: 0,
        venueSendMidGain: 0,
        venueSendSideGain: 0,
        venueSendHpHz: spec.venueSendHpHz,
        venueSendLpHz: spec.venueSendLpHz,
      },
      earlyReflections: {
        leftWallDelaySec: spec.erWingMinSec,
        rightWallDelaySec: spec.erWingMinSec,
        rearWallDelayLeftSec: spec.erRearMinSec,
        rearWallDelayRightSec: spec.erRearMinSec + 0.002,
        canopyDelaySec: spec.erCanopyMinSec,
        leftWallGainL: 0,
        leftWallGainR: 0,
        rightWallGainL: 0,
        rightWallGainR: 0,
        rearWallGain: 0,
        rearWallGainL: 0,
        rearWallGainR: 0,
        canopyGain: 0,
        canopyGainL: 0,
        canopyGainR: 0,
        wallAbsorptionLpHz: spec.erRealtimeLpHz,
      },
      slapback: {
        delayLeftSec: spec.slapbackBaseLeftMs / 1000,
        delayRightSec: spec.slapbackBaseRightMs / 1000,
        hpfHz: spec.slapbackHpfHz,
        lpfHz: spec.slapbackLpfHz,
        feedback: 0,
        mixGain: 0,
        mixGainLeft: 0,
        mixGainRight: 0,
      },
      stadiumEcho: {
        enabled: false,
        tap1LeftSec: 0.125,
        tap1RightSec: 0.142,
        tap2LeftSec: 0.178,
        tap2RightSec: 0.198,
        tap3LeftSec: 0.228,
        tap3RightSec: 0.248,
        hpfHz: spec.stadiumEchoHpfHz,
        lpfHz: spec.stadiumEchoLpfHz,
        feedback: 0,
        mixGain: 0,
        mixGainLeft: 0,
        mixGainRight: 0,
      },
      reverb: {
        venue: settings.venue,
        durationSec: spec.durationSec,
        basePreDelaySec: spec.preDelaySec,
        extraPreDelaySec: 0,
        totalPreDelaySec: spec.preDelaySec,
        wetGain: 0,
        wetPanGainLeft: 1,
        wetPanGainRight: 1,
        wetGainLeft: 0,
        wetGainRight: 0,
        postWarmthHz: 4200,
        postWarmthDb: 0,
      },
      reverbDucker: inactiveReverbDucker,
      perspective,
      crowd: {
        enabled: false,
        venue: settings.venue,
        level: 0,
        maxSurgeMultiplier: spec.crowdMaxSurge,
        hpHz: spec.crowdHpHz,
        lpHz: spec.crowdLpHz,
        stereoWidth: 1,
        panBias: 0,
        elevationGainScale: 1,
      },
    };
  }

  const { presence, bassPunch, crowdLevel } = settings;
  const azDeg = clampRange(telemetry.binauralAzimuthDeg, -65, 65);
  const paOffAxis = clampConcertUnit(telemetry.paOffAxisNorm, 0);
  const elevation = clampConcertUnit(telemetry.elevationNorm, 0);
  const wallAsym = clampRange(telemetry.wallAsymmetry, -1, 1);

  // Unified inverse-square psychoacoustic depth progression:
  // Front (d=0) -> Mid (d≈0.30..0.38) delivers ~45% of total perceptual depth;
  // Mid -> Back (d=1.0) delivers the remaining ~55%, strictly monotonic across all 6 dimensions.
  const u = Math.pow(seatDistance, 0.68);

  // -------------------------------------------------------------------------
  // Stage 1: Venue-Specific Line-Array PA Transfer Function, Oculus/Canopy
  //          Delay-Ring Vocal Clarity Compensation & Chest-to-Ground-Wave Sub
  // -------------------------------------------------------------------------
  // Sub-bass smoothly morphs from tight chest-slamming front stack to deep broad stadium ground wave
  const subWallHz = round3(
    spec.subWallHz + (spec.subWallFarHz - spec.subWallHz) * u
  );
  const subWallQ = round3(
    spec.subWallQ + (spec.subWallFarQ - spec.subWallQ) * u
  );
  const subFrontDb = spec.subWallBaseDb + bassPunch * spec.subWallPunchSpanDb;
  const subFarDb =
    spec.subWallFarBaseDb + bassPunch * spec.subWallFarPunchSpanDb;
  const subWallDb = round3(
    clampRange(
      subFrontDb + (subFarDb - subFrontDb) * u,
      spec.subWallFarBaseDb,
      spec.subWallBaseDb + spec.subWallPunchSpanDb
    )
  );
  // Direct near-field 115Hz chest-punch (+1.0..+1.5dB at VIP front) smoothly fades out beyond d > 0.35
  const chestNearDecay = Math.pow(1 - seatDistance, 2.2);
  const chestDistanceFactor = chestNearDecay * (0.68 + 0.32 * bassPunch);
  const chestBodyDb = round3(
    clampRange(
      spec.chestBodyBaseDb + spec.chestBodySpanDb * chestDistanceFactor,
      spec.chestBodyBaseDb,
      spec.chestBodyBaseDb + spec.chestBodySpanDb
    )
  );
  const mudCutDb = round3(
    clampRange(
      spec.mudCutMinDb +
        (spec.mudCutMaxDb - spec.mudCutMinDb) *
          (0.55 * presence + 0.45 * bassPunch),
      spec.mudCutMaxDb,
      spec.mudCutMinDb
    )
  );

  // Modern Tour Oculus / Canopy Delay-Ring Vocal Clarity Reinforcement (Arena & SoFi Stadium):
  // Prevents upper-tier 500-level lyrics from dropping negative/muffled while strictly preserving
  // monotonic Front > Mid > Back >= +1.1dB horn-distance perspective (NEVER brighter at Back!).
  const delayRingEngagement = spec.delayRingEnabled
    ? round3(
        clampRange(
          (seatDistance * 0.65 + elevation * 0.5 - 0.18) / 0.82,
          0,
          1
        )
      )
    : 0;
  const delayRingActive = spec.delayRingEnabled && delayRingEngagement > 0.05;
  const delayRingPresenceDb = round3(
    spec.delayRingMaxBoostDb * delayRingEngagement
  );

  const hornPresenceDb = round3(
    clampRange(
      spec.hornBaseDb -
        u * spec.hornDistDropDb -
        paOffAxis * spec.hornOffAxisDropDb +
        (presence - 0.62) * 0.15,
      spec.hornMinDb,
      spec.hornMaxDb
    )
  );

  // 10.5kHz Live Condenser Air Sheen -> Silky Far-Field Air Velvet:
  // Smooth monotonic progression across Front (+2.2dB eff) -> Mid (+0.5dB) -> Back (-1.8..-2.2dB).
  const airCurve = clampRange(u, 0, 1);
  const airMinDb = Math.min(spec.airNearBoostDb, spec.airFarDb);
  const airMaxDb = Math.max(spec.airNearBoostDb, spec.airFarDb);
  const airAbsorptionDb = round3(
    clampRange(
      spec.airNearBoostDb + (spec.airFarDb - spec.airNearBoostDb) * airCurve,
      airMinDb,
      airMaxDb
    )
  );

  // PA horn air-distance & off-axis HF rolloff LPF: opens ~19.4kHz near stage -> smoothly settles
  // to 13.5..14.8kHz at 100m upper canopy (silky distance air without ever dulling vocal clarity).
  const lpFactor = clampRange(u * 0.85 + paOffAxis * 0.15, 0, 1);
  const offAxisLpHz = Math.round(
    clampRange(
      spec.offAxisLpMaxHz *
        Math.pow(spec.offAxisLpMinHz / spec.offAxisLpMaxHz, lpFactor),
      spec.offAxisLpMinHz,
      spec.offAxisLpMaxHz
    )
  );

  // Gentle unity-slope tanh PA warmth drive (strongest in fiery Livehouse stacks)
  const warmthDrive = round3(
    clampRange(
      spec.warmthDriveBase +
        spec.warmthDriveSpan * (0.55 * bassPunch + 0.45 * (1 - seatDistance)),
      0.08,
      0.3
    )
  );

  // Distance-invariant calibrated headroom: prevents peak clipping at VIP Front without
  // artificially lifting gain at Back and canceling natural inverse-square direct-level pullback!
  const headroomDb = round3(
    clampRange(
      -(
        1.55 +
        Math.max(0, subFrontDb - 3.5) * 0.18 +
        presence * 0.42
      ),
      -4.2,
      -1.35
    )
  );
  const headroomLinear = Math.pow(10, headroomDb / 20);

  // -------------------------------------------------------------------------
  // Stage 2: Pure Full-Band Phase-Coherent Direct Path + Soulful 13.50ms/13.82ms
  //          Front-Stage Air Cluster + Natural 3D Lateral Seat Steering:
  //          - ZERO 85Hz LR2 split, ZERO 3ms floorBounce, ZERO crossPa comb,
  //            ZERO 0ms stageMatrix collapse, ZERO hollow pinna peaking/notch EQ!
  //          - Smooth 145Hz M/S Side Low-Shelf anchors sub-bass center cleanly
  //          - Natural Haas Precedence Lead (0..1.45ms = Woodworth ITD + PA wavefront offset)
  //          - Comfortable Equal-Power Broadband ILD (3.2..4.2dB at side stands, L²+R²=2.0)
  //          - Gentle Natural Head-Shadow Shelf @ 2400Hz (max -3.2dB contra / +0.95dB ipsi)
  //          - Open Skull LPF (>=16200Hz) — zero deaf-ear sensation!
  // -------------------------------------------------------------------------
  const azNorm = Math.min(1, Math.abs(azDeg) / 65);
  const stageToRight = azDeg > 0.25;
  const stageToLeft = azDeg < -0.25;
  const hasLateralAz = stageToRight || stageToLeft;

  const woodworthItdSec = computeWoodworthItdSec(azDeg, seatDistance);
  const paWavefrontOffsetSec = hasLateralAz
    ? 0.00076 * Math.pow(azNorm, 0.9) * (0.88 + 0.12 * (1 - seatDistance))
    : 0;
  const haasLeadSec = hasLateralAz
    ? clampRange(woodworthItdSec + paWavefrontOffsetSec, 0, 0.00145)
    : 0;

  const directBaseDelaySec = 0.0005; // 0.50ms baseline avoids Web Audio 0-delay interpolation edge
  const directDelayLeftSec =
    stageToRight ? directBaseDelaySec + haasLeadSec : directBaseDelaySec;
  const directDelayRightSec =
    stageToLeft ? directBaseDelaySec + haasLeadSec : directBaseDelaySec;

  // Gentle Natural Head-Shadow High-Shelf @ 2400Hz (max -3.2dB contra / +0.95dB ipsi)
  const shadowCutDb = hasLateralAz
    ? round3(-(3.2 * Math.pow(azNorm, 0.88)))
    : 0;
  const ipsiLiftDb = hasLateralAz
    ? round3(0.95 * Math.pow(azNorm, 0.88))
    : 0;
  const headShadowLeftDb = stageToRight
    ? shadowCutDb
    : stageToLeft
      ? ipsiLiftDb
      : 0;
  const headShadowRightDb = stageToLeft
    ? shadowCutDb
    : stageToRight
      ? ipsiLiftDb
      : 0;

  // Open Contralateral Skull Diffraction Lowpass (>= 16200Hz even at extreme ±65°, never muffled!)
  const contraHeadLpHz = hasLateralAz
    ? Math.round(20000 * Math.pow(16200 / 20000, Math.pow(azNorm, 0.95)))
    : 20000;
  const headShadowLpLeftHz = stageToRight ? contraHeadLpHz : 20000;
  const headShadowLpRightHz = stageToLeft ? contraHeadLpHz : 20000;

  // Comfortable Golden-Zone Equal-Power Broadband ILD (3.2..4.2dB at side stands, L² + R² === 2.0)
  const ildSpanDb = hasLateralAz ? 4.2 * Math.pow(azNorm, 0.85) : 0;
  const directIldBias = computeEqualPowerStereoBias(ildSpanDb, stageToRight);
  const directIldGainLeft = round3(directIldBias.left);
  const directIldGainRight = round3(directIldBias.right);

  // Full-band phase-coherent direct core: ZERO stageMatrix cross-collapse, ZERO crossPa comb,
  // ZERO pinna hollow EQ, ZERO <12ms floorBounce comb!
  const subCoreIldGainLeft = 1;
  const subCoreIldGainRight = 1;
  const stageMatrixLtoL = 1;
  const stageMatrixRtoL = 0;
  const stageMatrixRtoR = 1;
  const stageMatrixLtoR = 0;
  const stageCrossDelayRtoLSec = 0.00072;
  const stageCrossDelayLtoRSec = 0.00072;
  const stageCrossLpHz = 3200;
  const crossPaDelayLtoRSec = 0.016;
  const crossPaDelayRtoLSec = 0.016;
  const crossPaGainLtoR = 0;
  const crossPaGainRtoL = 0;
  const crossPaLpHz = 3600;
  const pinnaConchaDb = 0;
  const pinnaNotchDb = 0;
  const floorBounceDelayLeftSec = Number(
    clampRange(spec.floorBounceMinMs / 1000, 0.015, 0.024).toFixed(5)
  );
  const floorBounceDelayRightSec = Number(
    clampRange(spec.floorBounceMaxMs / 1000, 0.015, 0.024).toFixed(5)
  );
  const floorBounceGain = 0;

  // Direct Stage Perspective Width: wide front-row widescreen (1.85..1.92) ->
  // balanced golden stand (1.52..1.60) -> naturally focused far stage (1.16..1.24),
  // while surrounding venue reverb send stays wide (1.24..1.48) for breathtaking spatial depth!
  const distCompressedWidth =
    spec.vipSideWidth + (spec.farSideWidth - spec.vipSideWidth) * u;
  const sideWidth = round3(
    clampRange(
      distCompressedWidth + (presence - 0.62) * 0.05 - paOffAxis * 0.02,
      1.14,
      1.92
    )
  );
  const sideBoostDb = 20 * Math.log10(Math.max(0.5, sideWidth));
  const sideBassAnchorDb = round3(clampRange(-(sideBoostDb + 2.8), -9.5, -4.5));
  // Geometric (constant-dB-per-u) direct vocal level pullback:
  // Classic: 1.10 (Front) -> ~0.90 (Mid) -> 0.68 (Back), net ~4.18 dB distance attenuation.
  const classicDirectBase = 1.1 * Math.pow(0.68 / 1.1, u);
  const midDirectGain = round3(
    clampRange(classicDirectBase - (presence - 0.62) * 0.02, 0.66, 1.12)
  );
  const subCoreDirectGain = midDirectGain;

  // Soulful db9b695 Front-Stage Out-of-Head Early Arrival Air Cluster (13.50ms L / 13.82ms R, 1.6k..4.6kHz)
  // Gently shifts micro-offset with 2D seat azimuth while preserving >13ms comb-free forward vocal air!
  const frontAzMicroSec = hasLateralAz ? 0.00028 * azNorm : 0;
  const frontArrivalLeftSec = Number(
    (0.0135 + (stageToRight ? frontAzMicroSec : 0)).toFixed(6)
  );
  const frontArrivalRightSec = Number(
    (0.01382 + (stageToLeft ? frontAzMicroSec : 0)).toFixed(6)
  );
  const frontArrivalGain = round3(
    clampRange((0.12 + presence * 0.14) * (1 - seatDistance * 0.28), 0.08, 0.24)
  );
  // Wide surrounding venue reverb send (1.24 -> 1.46) envelops both ears as direct stage narrows with distance
  const venueSendSideGain = round3(
    clampRange(spec.venueSendSideGain + u * 0.14, 1.24, 1.46)
  );

  // -------------------------------------------------------------------------
  // Stage 3: Real-Time 2D Ray-Traced Binaural Early Reflections +
  //          3D Opposite-Bowl Spatial Echo Parallax (Contralateral Return Bias)
  // -------------------------------------------------------------------------
  const erScale =
    presence <= 0.001
      ? 0
      : Math.pow(presence, 0.85) *
        spec.erMasterScale *
        (0.95 - seatDistance * 0.25);

  const leftWallDelaySec = round3(
    clampRange(
      (telemetry.leftBoundaryMeters * spec.erWingScale) /
        CONCERT_SPEED_OF_SOUND_MPS,
      spec.erWingMinSec,
      spec.erWingMaxSec
    )
  );
  const rightWallDelaySec = round3(
    clampRange(
      (telemetry.rightBoundaryMeters * spec.erWingScale) /
        CONCERT_SPEED_OF_SOUND_MPS,
      spec.erWingMinSec,
      spec.erWingMaxSec
    )
  );
  const rearBaseSec = clampRange(
    (telemetry.rearBoundaryMeters * spec.erRearScale) /
      CONCERT_SPEED_OF_SOUND_MPS,
    spec.erRearMinSec,
    spec.erRearMaxSec
  );
  const rearWallDelayLeftSec = round3(
    clampRange(rearBaseSec * (1 - wallAsym * 0.045), spec.erRearMinSec, spec.erRearMaxSec)
  );
  const rearWallDelayRightSec = round3(
    clampRange(
      rearBaseSec * (1 + wallAsym * 0.045) + 0.0024,
      spec.erRearMinSec + 0.002,
      spec.erRearMaxSec + 0.004
    )
  );
  const canopyDelaySec = round3(
    clampRange(
      (telemetry.canopyHeightMeters * spec.erCanopyScale) /
        CONCERT_SPEED_OF_SOUND_MPS,
      spec.erCanopyMinSec,
      spec.erCanopyMaxSec
    )
  );

  // Inverse-distance boundary reflection loudness + contralateral opposite-bowl spatial return
  const leftProximity =
    1 / (0.65 + telemetry.leftBoundaryMeters / spec.erWingRefMeters);
  const rightProximity =
    1 / (0.65 + telemetry.rightBoundaryMeters / spec.erWingRefMeters);
  const rearProximity =
    1 / (0.75 + telemetry.rearBoundaryMeters / spec.erRearRefMeters);
  const canopyProximity =
    1 / (0.75 + telemetry.canopyHeightMeters / spec.erCanopyRefMeters);

  // When stage is on LEFT (az < 0), opposite East bowl/rear/canopy return gently blooms from RIGHT ear!
  // Kept in natural 1.5..2.8dB stereo parallax window so both ears remain lushly enveloped (zero KTV ping-pong!).
  const contraReturnFavorsRight = stageToLeft;
  const erRearContraBias = computeEqualPowerStereoBias(
    hasLateralAz ? 2.4 * azNorm : 0,
    contraReturnFavorsRight
  );
  const erCanopyContraBias = computeEqualPowerStereoBias(
    hasLateralAz ? 1.8 * azNorm : 0,
    contraReturnFavorsRight
  );

  const leftWallGainL = round4(clampRange(erScale * leftProximity * 0.72, 0, 0.42));
  const leftWallGainR = round4(clampRange(erScale * leftProximity * 0.24, 0, 0.15));
  const rightWallGainR = round4(clampRange(erScale * rightProximity * 0.72, 0, 0.42));
  const rightWallGainL = round4(clampRange(erScale * rightProximity * 0.24, 0, 0.15));
  const rawRearWallGain = clampRange(erScale * rearProximity * 0.48, 0, 0.3);
  const rearWallGain = round4(rawRearWallGain);
  const rearWallGainL = round4(clampRange(rawRearWallGain * erRearContraBias.left, 0, 0.42));
  const rearWallGainR = round4(clampRange(rawRearWallGain * erRearContraBias.right, 0, 0.42));
  const rawCanopyGain = clampRange(erScale * canopyProximity * 0.38, 0, 0.26);
  const canopyGain = round4(rawCanopyGain);
  const canopyGainL = round4(clampRange(rawCanopyGain * erCanopyContraBias.left, 0, 0.36));
  const canopyGainR = round4(clampRange(rawCanopyGain * erCanopyContraBias.right, 0, 0.36));
  const wallAbsorptionLpHz = Math.round(
    clampRange(spec.erRealtimeLpHz * (1 - seatDistance * 0.2), 1800, 6200)
  );

  // -------------------------------------------------------------------------
  // Stage 4A: All-Pass Diffused Slapback + Multi-Tap SoFi Bowl Wave-Echo Cluster
  //           with Natural 1.8..3.0dB Opposite-Bowl Spatial Parallax (Zero Ping-Pong!)
  // -------------------------------------------------------------------------
  const asymSlapMs = wallAsym * (spec.slapbackSpanMs * 0.25);
  const delayLeftMs = clampRange(
    spec.slapbackBaseLeftMs +
      (seatDistance - 0.38) * spec.slapbackSpanMs -
      asymSlapMs,
    24,
    185
  );
  const delayRightMs = clampRange(
    spec.slapbackBaseRightMs +
      (seatDistance - 0.38) * (spec.slapbackSpanMs * 1.12) +
      asymSlapMs,
    28,
    205
  );
  const slapbackFeedback = round3(
    clampRange(spec.slapbackFeedback + u * 0.03, 0.08, 0.12)
  );
  const slapbackLpfHz = Math.round(
    clampRange(spec.slapbackLpfHz - u * 350, 2200, 2800)
  );
  const echoDistCurve = 0.18 + 0.82 * u;
  const rawSlapbackMixGain =
    presence <= 0.001
      ? 0
      : clampRange(
          Math.pow(presence, 0.88) * spec.slapbackScale * echoDistCurve,
          0,
          0.105
        );
  const slapbackMixGain = round4(rawSlapbackMixGain);
  const slapContraBias = computeEqualPowerStereoBias(
    hasLateralAz ? 2.5 * azNorm : 0,
    contraReturnFavorsRight
  );
  const slapbackMixGainLeft = round4(rawSlapbackMixGain * slapContraBias.left);
  const slapbackMixGainRight = round4(rawSlapbackMixGain * slapContraBias.right);

  // Signature 3-tier SoFi Stadium All-Pass Diffused Wavefront Bowl Echo Network (115..255ms)
  const rearEchoFactor = clampRange(telemetry.rearBoundaryMeters / 120, 0.25, 1.35);
  const axisStretchMs =
    (Math.abs(telemetry.seatY) - Math.abs(telemetry.seatX)) * 12;
  const tap1LeftSec = round3(
    clampRange(
      (115 + seatDistance * 20 + axisStretchMs * 0.45 - wallAsym * 6) / 1000,
      0.112,
      0.148
    )
  );
  const tap1RightSec = round3(
    clampRange(
      (125 + seatDistance * 22 + axisStretchMs * 0.45 + wallAsym * 6) / 1000,
      0.12,
      0.158
    )
  );
  const tap2LeftSec = round3(
    clampRange(
      (160 + rearEchoFactor * 22 + axisStretchMs * 0.55 - wallAsym * 7) / 1000,
      0.156,
      0.202
    )
  );
  const tap2RightSec = round3(
    clampRange(
      (172 + rearEchoFactor * 24 + axisStretchMs * 0.55 + wallAsym * 7) / 1000,
      0.168,
      0.214
    )
  );
  const tap3LeftSec = round3(
    clampRange(
      (208 + (1 - seatDistance * 0.35) * 24 + rearEchoFactor * 12) / 1000,
      0.204,
      0.246
    )
  );
  const tap3RightSec = round3(
    clampRange(
      (220 + (1 - seatDistance * 0.35) * 25 + rearEchoFactor * 12) / 1000,
      0.214,
      0.256
    )
  );

  // Only SoFi Stadium engages the velvet 3-tier diffused bowl air-ripple; Arena stays pure dome IR + diffused slapback!
  // Smooth 5x+ Front (0.015) -> Mid (0.048) -> Back (0.088) gradient through silky 360..2450Hz vocal-air bandpass.
  const stadiumEchoLpfHz = Math.round(
    clampRange(spec.stadiumEchoLpfHz - u * 250, 2200, 2800)
  );
  const stadiumEchoFeedback = round3(
    clampRange(spec.stadiumEchoFeedback + u * 0.03, 0.09, 0.13)
  );
  const rawStadiumEchoMixGain =
    !spec.stadiumEchoEnabled || presence <= 0.001
      ? 0
      : clampRange(
          Math.pow(presence, 0.85) * spec.stadiumEchoScale * echoDistCurve,
          0,
          0.12
        );
  const stadiumEchoMixGain = round4(rawStadiumEchoMixGain);
  const stadiumEchoEnabled = stadiumEchoMixGain > 0.002;
  const stEchoContraBias = computeEqualPowerStereoBias(
    hasLateralAz ? 2.8 * azNorm : 0,
    contraReturnFavorsRight
  );
  const stadiumEchoMixGainLeft = round4(rawStadiumEchoMixGain * stEchoContraBias.left);
  const stadiumEchoMixGainRight = round4(rawStadiumEchoMixGain * stEchoContraBias.right);

  // -------------------------------------------------------------------------
  // Stage 4B: Venue Convolver Reverb, Haas-Fused Pre-Delay (<=40ms) & Open-Bowl Parallax
  // -------------------------------------------------------------------------
  const extraPreDelaySec = round3((u * spec.extraPreDelayMaxMs) / 1000);
  const totalPreDelaySec = round3(spec.preDelaySec + extraPreDelaySec);
  // Golden 3-tier reverb depth curve: Front 0.20x -> Mid ~0.55x (~2.8x Front) -> Back 1.00x (5.0x Front)
  const distReverbCurve = 0.2 + 0.8 * u;
  const reverbWetGain =
    presence <= 0.001
      ? 0
      : round3(
          clampRange(
            Math.pow(presence, 0.8) * spec.reverbScale * distReverbCurve,
            0,
            0.86
          )
        );
  const revContraBias = computeEqualPowerStereoBias(
    hasLateralAz ? 2.0 * azNorm : 0,
    contraReturnFavorsRight
  );
  const reverbWetPanGainLeft = round3(revContraBias.left);
  const reverbWetPanGainRight = round3(revContraBias.right);
  const reverbWetGainLeft = round3(reverbWetGain * revContraBias.left);
  const reverbWetGainRight = round3(reverbWetGain * revContraBias.right);

  const postWarmthHz = settings.venue === 'stadium' ? 3000 : settings.venue === 'arena' ? 3800 : 5200;
  const postWarmthDb = round3(
    settings.venue === 'stadium'
      ? -(0.8 + seatDistance * 1.7)
      : settings.venue === 'arena'
        ? -(0.35 + seatDistance * 1.2)
        : 0.4 - seatDistance * 0.5
  );

  // -------------------------------------------------------------------------
  // Stage 5: Venue-Specific Crowd + 2D Seat Elevation & Surround Spatializer
  // -------------------------------------------------------------------------
  // Pit / Floor: surrounded 360° by fans -> wider stereo & brighter close presence
  // Upper Stand / 500 Canopy: fans rise up from below -> air-warmed panoramic wash
  const crowdLpHz = Math.round(
    clampRange(
      spec.crowdLpHz * (1 - elevation * (settings.venue === 'stadium' ? 0.36 : 0.22)),
      2100,
      7200
    )
  );
  const crowdHpHz = Math.round(
    clampRange(spec.crowdHpHz * (1 - elevation * 0.12), 95, 240)
  );
  const crowdStereoWidth = round3(
    clampRange(
      (settings.venue === 'stadium' ? 1.38 : settings.venue === 'arena' ? 1.24 : 1.15) -
        elevation * 0.34,
      0.86,
      1.45
    )
  );
  const crowdPanBias = round3(clampRange(-wallAsym * 0.18, -0.22, 0.22));
  const elevationGainScale = round3(
    clampRange(
      settings.venue === 'stadium'
        ? 0.92 + 0.18 * (1 - Math.abs(elevation - 0.35))
        : 0.95 + 0.12 * (1 - elevation * 0.5),
      0.85,
      1.15
    )
  );

  const classicResult: ConcertDspParams = {
    active: true,
    bypassGain: 0,
    activeGain: 1,
    venue: settings.venue,
    profile: 'classic',
    pa: {
      subsonicHpfHz: spec.subsonicHpfHz,
      subsonicHpfQ: 0.707,
      subWallHz,
      subWallQ,
      subWallDb,
      chestBodyHz: spec.chestBodyHz,
      chestBodyQ: spec.chestBodyQ,
      chestBodyDb,
      mudCutHz: spec.mudCutHz,
      mudCutQ: spec.mudCutQ,
      mudCutDb,
      hornPresenceHz: spec.hornPresenceHz,
      hornPresenceQ: spec.hornPresenceQ,
      hornPresenceDb,
      delayRingActive,
      delayRingEngagement,
      delayRingPresenceHz: spec.delayRingPresenceHz,
      delayRingPresenceQ: spec.delayRingPresenceQ,
      delayRingPresenceDb,
      airAbsorptionHz: spec.airAbsorptionHz,
      airAbsorptionDb,
      offAxisLpHz,
      warmthDrive,
      headroomDb,
      headroomLinear,
    },
    binaural: {
      subAnchorCrossoverHz: 145,
      subCoreDirectGain,
      subCoreIldGainLeft,
      subCoreIldGainRight,
      azimuthDeg: azDeg,
      woodworthItdSec: Number(woodworthItdSec.toFixed(6)),
      haasLeadSec: Number(haasLeadSec.toFixed(6)),
      directDelayLeftSec: Number(directDelayLeftSec.toFixed(6)),
      directDelayRightSec: Number(directDelayRightSec.toFixed(6)),
      headShadowFreqHz: 2400,
      headShadowLeftDb,
      headShadowRightDb,
      headShadowLpLeftHz,
      headShadowLpRightHz,
      directIldGainLeft,
      directIldGainRight,
      stageMatrixLtoL,
      stageMatrixRtoL,
      stageMatrixRtoR,
      stageMatrixLtoR,
      stageCrossDelayLtoRSec,
      stageCrossDelayRtoLSec,
      stageCrossLpHz,
      crossPaDelayLtoRSec,
      crossPaDelayRtoLSec,
      crossPaLpHz,
      crossPaGainLtoR,
      crossPaGainRtoL,
      pinnaConchaHz: 3400,
      pinnaConchaQ: 1.2,
      pinnaConchaDb,
      pinnaNotchHz: 8400,
      pinnaNotchQ: 2.2,
      pinnaNotchDb,
      floorBounceDelayLeftSec,
      floorBounceDelayRightSec,
      floorBounceHpHz: 220,
      floorBounceLpHz: 2900,
      floorBounceGain,
    },
    stage: {
      midDirectGain,
      sideWidth,
      sideBassAnchorHz: 145,
      sideBassAnchorDb,
      frontArrivalLeftSec,
      frontArrivalRightSec,
      frontPinnaHpHz: 1600,
      frontPinnaLpHz: 4600,
      frontArrivalGain,
      venueSendMidGain: spec.venueSendMidGain,
      venueSendSideGain,
      venueSendHpHz: spec.venueSendHpHz,
      venueSendLpHz: spec.venueSendLpHz,
    },
    earlyReflections: {
      leftWallDelaySec,
      rightWallDelaySec,
      rearWallDelayLeftSec,
      rearWallDelayRightSec,
      canopyDelaySec,
      leftWallGainL,
      leftWallGainR,
      rightWallGainL,
      rightWallGainR,
      rearWallGain,
      rearWallGainL,
      rearWallGainR,
      canopyGain,
      canopyGainL,
      canopyGainR,
      wallAbsorptionLpHz,
    },
    slapback: {
      delayLeftSec: round3(delayLeftMs / 1000),
      delayRightSec: round3(delayRightMs / 1000),
      hpfHz: spec.slapbackHpfHz,
      lpfHz: slapbackLpfHz,
      feedback: slapbackFeedback,
      mixGain: slapbackMixGain,
      mixGainLeft: slapbackMixGainLeft,
      mixGainRight: slapbackMixGainRight,
    },
    stadiumEcho: {
      enabled: stadiumEchoEnabled,
      tap1LeftSec,
      tap1RightSec,
      tap2LeftSec,
      tap2RightSec,
      tap3LeftSec,
      tap3RightSec,
      hpfHz: spec.stadiumEchoHpfHz,
      lpfHz: stadiumEchoLpfHz,
      feedback: stadiumEchoEnabled ? stadiumEchoFeedback : 0,
      mixGain: stadiumEchoMixGain,
      mixGainLeft: stadiumEchoMixGainLeft,
      mixGainRight: stadiumEchoMixGainRight,
    },
    reverb: {
      venue: settings.venue,
      durationSec: spec.durationSec,
      basePreDelaySec: spec.preDelaySec,
      extraPreDelaySec,
      totalPreDelaySec,
      wetGain: reverbWetGain,
      wetPanGainLeft: reverbWetPanGainLeft,
      wetPanGainRight: reverbWetPanGainRight,
      wetGainLeft: reverbWetGainLeft,
      wetGainRight: reverbWetGainRight,
      postWarmthHz,
      postWarmthDb,
    },
    reverbDucker: inactiveReverbDucker,
    perspective,
    crowd: {
      enabled: crowdLevel > 0.001,
      venue: settings.venue,
      level: crowdLevel,
      maxSurgeMultiplier: spec.crowdMaxSurge,
      hpHz: crowdHpHz,
      lpHz: crowdLpHz,
      stereoWidth: crowdStereoWidth,
      panBias: crowdPanBias,
      elevationGainScale,
    },
  };

  // Smooth far-field acoustic activation envelope:
  // Strictly 0 (value & 1st derivative) for ALL seatDistance <= 0.55 -> 100% zero regression for front & mid seats!
  const farZoneT = clampRange((seatDistance - 0.55) / 0.45, 0, 1);
  const farZone = farZoneT * farZoneT * (3 - 2 * farZoneT);

  const finalizeFarField = (result: ConcertDspParams): ConcertDspParams =>
    farZone > 0
      ? applyFarFieldConcertAcoustics(
          result,
          spec,
          settings,
          farZone,
          frontAzMicroSec,
          stageToRight,
          stageToLeft,
          wallAsym,
          slapContraBias,
          stEchoContraBias,
          revContraBias
        )
      : result;

  // Profile 1: 'classic' — 100% bit-for-bit preservation for seatDistance <= 0.55, authentic far-field acoustics for > 0.55
  if (profile === 'classic') {
    return finalizeFarField(classicResult);
  }

  // Profile 2: 'imax-film' — Official IMAX Concert Film / Blu-ray Live Mastering:
  //   Calibrated 6-dimension monotonic depth gradient:
  //   - Direct vocal: 1.12 (Front) -> ~0.93 (Mid) -> 0.72 (Back) (~3.84dB clean pullback, zero headroom cancellation)
  //   - Sub wall: 52.5->50.5Hz Q=0.84 (+7.0dB Front -> +5.1dB Mid -> +2.8dB Back @ default bassPunch) + near 115Hz punch
  //   - Horn 3550Hz monotonic +3.1 -> +2.2 -> +1.3dB + 10.5kHz cinema air (+2.8 -> +1.3 -> -0.8dB)
  //   - Reverb: golden 3-tier wrap (+3% vs classic, Mid 0.42 / Side 1.26..1.48, >=360Hz HPF) + <=1.16x phrase bloom
  //   - Echoes: silky 360..2800Hz vocal-only 5x far-field wave gradient (zero snare double-hits)
  if (profile === 'imax-film') {
    const imaxSubHz = round3(
      settings.venue === 'livehouse'
        ? 53.5 - u * 2.0
        : settings.venue === 'arena'
          ? 52.5 - u * 1.5
          : 52.0 - u * 1.5
    );
    const imaxSubQ = 0.84;
    const imaxSubFrontDb = 4.0 + bassPunch * 5.2;
    const imaxSubFarDb = 1.1 + bassPunch * 2.9;
    const imaxSubDb = round3(
      clampRange(
        imaxSubFrontDb + (imaxSubFarDb - imaxSubFrontDb) * u,
        1.1,
        9.2
      )
    );
    const imaxChestDb = round3(
      clampRange(1.25 * chestNearDecay * (0.68 + 0.32 * bassPunch), 0, 1.35)
    );
    const imaxMudDb = round3(
      clampRange(
        -(3.6 + (0.55 * presence + 0.45 * bassPunch) * 0.9),
        -4.5,
        -3.6
      )
    );
    const imaxDelayRingDb = round3(clampRange(delayRingPresenceDb * 0.72, 0, 0.42));
    const imaxHornDb = round3(
      clampRange(
        3.25 -
          u * (spec.delayRingEnabled ? 1.94 : 1.72) -
          paOffAxis * 0.2 +
          (presence - 0.62) * 0.15,
        1.0,
        3.5
      )
    );
    // 10.5kHz cinema air: Front +2.8dB eff -> Mid +1.3dB -> Back -0.8dB (net ~3.6dB drop)
    const imaxAirNearDb = clampRange(4.68 + (presence - 0.62) * 0.35, 4.4, 5.0);
    const imaxAirFarDb = -1.35;
    const imaxAirDb = round3(
      clampRange(
        imaxAirNearDb + (imaxAirFarDb - imaxAirNearDb) * airCurve,
        imaxAirFarDb,
        imaxAirNearDb
      )
    );
    const imaxOffAxisLpHz = Math.round(
      clampRange(
        19800 * Math.pow(14300 / 19800, lpFactor),
        14300,
        19800
      )
    );
    const imaxWarmthDrive = round3(
      clampRange(0.04 + 0.04 * (1 - seatDistance), 0.04, 0.08)
    );
    // Distance-invariant headroom preserves exact ~3.84dB Front -> Back effective direct pullback
    const imaxHeadroomDb = round3(
      clampRange(
        -(
          1.65 +
          Math.max(0, imaxSubFrontDb - 3.6) * 0.18 +
          presence * 0.4
        ),
        -4.4,
        -1.45
      )
    );
    const imaxHeadroomLinear = Math.pow(10, imaxHeadroomDb / 20);

    const imaxDirectBase = 1.12 * Math.pow(0.72 / 1.12, u);
    const imaxMidDirectGain = round3(
      clampRange(imaxDirectBase - (presence - 0.62) * 0.02, 0.7, 1.14)
    );
    const imaxSideWidth = round3(clampRange(sideWidth + 0.02, 1.16, 1.92));
    const imaxFrontArrivalGain = round3(
      clampRange(frontArrivalGain * 1.08, 0.1, 0.26)
    );
    // Golden IMAX M/S separation: clear center vocal reverb tie-in (0.42) + wide 360° wings (1.26..1.48)
    const imaxVenueSendMid = 0.42;
    const imaxVenueSendSide = round3(
      clampRange(venueSendSideGain + 0.02, 1.26, 1.48)
    );
    const imaxVenueSendHpHz =
      settings.venue === 'livehouse' ? 375 : settings.venue === 'arena' ? 365 : 360;
    const imaxVenueSendLpHz =
      settings.venue === 'livehouse' ? 9200 : settings.venue === 'arena' ? 8800 : 8600;

    const imaxSlapMix = round4(clampRange(rawSlapbackMixGain * 0.94, 0, 0.1));
    const imaxSlapFb = round3(clampRange(0.08 + u * 0.025, 0.08, 0.11));
    const imaxStEchoMix = round4(clampRange(rawStadiumEchoMixGain * 0.94, 0, 0.112));
    const imaxStEchoFb = round3(clampRange(0.09 + u * 0.025, 0.09, 0.12));
    // Translucent cinema hall wrap (+3% over classic, SoFi Back ~0.72 @ default presence)
    const imaxReverbWet = round3(clampRange(reverbWetGain * 1.03, 0, 0.88));
    const imaxPostWarmthDb = round3(
      clampRange(2.4 - u * 0.58, 1.8, 2.4)
    );

    // Transient-Differential Vocal-Clearing (-2.0..-3.2 dB -> 0.70..0.79)
    // + Gentle Chorus Swell (1.02..1.07x) + Controlled 180ms Phrase-Tail Bloom strictly capped <= 1.16x!
    const duckFloorGain =
      settings.venue === 'stadium'
        ? round3(clampRange(0.75 - presence * 0.05, 0.7, 0.76))
        : settings.venue === 'arena'
          ? round3(clampRange(0.77 - presence * 0.05, 0.72, 0.78))
          : round3(clampRange(0.79 - presence * 0.04, 0.74, 0.79));
    const chorusSwellGain =
      settings.venue === 'stadium'
        ? round3(clampRange(1.03 + presence * 0.04, 1.02, 1.07))
        : settings.venue === 'arena'
          ? round3(clampRange(1.02 + presence * 0.04, 1.02, 1.06))
          : round3(clampRange(1.02 + presence * 0.03, 1.02, 1.05));
    const bloomPeakGain =
      settings.venue === 'stadium'
        ? round3(clampRange(1.12 + presence * 0.04, 1.12, 1.16))
        : settings.venue === 'arena'
          ? round3(clampRange(1.11 + presence * 0.04, 1.11, 1.15))
          : round3(clampRange(1.1 + presence * 0.04, 1.1, 1.14));

    return finalizeFarField({
      ...classicResult,
      profile: 'imax-film',
      pa: {
        ...classicResult.pa,
        subWallHz: imaxSubHz,
        subWallQ: imaxSubQ,
        subWallDb: imaxSubDb,
        chestBodyHz: 115,
        chestBodyQ: 1.08,
        chestBodyDb: imaxChestDb,
        mudCutHz: 310,
        mudCutQ: 1.05,
        mudCutDb: imaxMudDb,
        hornPresenceHz: 3550,
        hornPresenceQ: 0.78,
        hornPresenceDb: imaxHornDb,
        delayRingPresenceHz: 4800,
        delayRingPresenceDb: imaxDelayRingDb,
        airAbsorptionHz: 10500,
        airAbsorptionDb: imaxAirDb,
        offAxisLpHz: imaxOffAxisLpHz,
        warmthDrive: imaxWarmthDrive,
        headroomDb: imaxHeadroomDb,
        headroomLinear: imaxHeadroomLinear,
      },
      binaural: {
        ...classicResult.binaural,
        subCoreDirectGain: imaxMidDirectGain,
      },
      stage: {
        ...classicResult.stage,
        midDirectGain: imaxMidDirectGain,
        sideWidth: imaxSideWidth,
        frontArrivalGain: imaxFrontArrivalGain,
        venueSendMidGain: imaxVenueSendMid,
        venueSendSideGain: imaxVenueSendSide,
        venueSendHpHz: imaxVenueSendHpHz,
        venueSendLpHz: imaxVenueSendLpHz,
      },
      earlyReflections: {
        ...classicResult.earlyReflections,
        wallAbsorptionLpHz: Math.round(
          clampRange(7200 - seatDistance * 1400, 5600, 7600)
        ),
      },
      slapback: {
        ...classicResult.slapback,
        hpfHz: 360,
        lpfHz: Math.round(clampRange(2800 - u * 300, 2200, 2800)),
        feedback: imaxSlapFb,
        mixGain: imaxSlapMix,
        mixGainLeft: round4(imaxSlapMix * slapContraBias.left),
        mixGainRight: round4(imaxSlapMix * slapContraBias.right),
      },
      stadiumEcho: {
        ...classicResult.stadiumEcho,
        hpfHz: 360,
        lpfHz: Math.round(clampRange(2750 - u * 350, 2200, 2800)),
        feedback: stadiumEchoEnabled ? imaxStEchoFb : 0,
        mixGain: imaxStEchoMix,
        mixGainLeft: round4(imaxStEchoMix * stEchoContraBias.left),
        mixGainRight: round4(imaxStEchoMix * stEchoContraBias.right),
      },
      reverb: {
        ...classicResult.reverb,
        wetGain: imaxReverbWet,
        wetGainLeft: round3(imaxReverbWet * revContraBias.left),
        wetGainRight: round3(imaxReverbWet * revContraBias.right),
        postWarmthHz: 6200,
        postWarmthDb: imaxPostWarmthDb,
      },
      reverbDucker: {
        enabled: true,
        duckFloorGain,
        chorusSwellGain,
        bloomPeakGain,
        attackSec: 0.025,
        releaseSec: 0.18,
        echoDuckDepth: 0.72,
      },
    });
  }

  // Profile 3: 'fancam-live' — Authentic Audience-Stand Fancam Capture (Bilibili/Douyin God-Tier Live):
  //   Calibrated 6-dimension monotonic depth gradient:
  //   - Direct vocal: 1.04 (Front) -> ~0.83 (Mid) -> 0.63 (Back) (~4.35dB vivid stand pullback, stays >=0.62!)
  //   - Sub wall: +6.8dB Front -> +4.9dB Mid -> +2.6dB Back @ default bassPunch + warm 185Hz de-proximity trim
  //   - Horn 2950Hz monotonic +3.1 -> +2.1 -> +1.3dB + 9.2kHz night-sky air (+2.2 -> +0.5 -> -2.0dB @ 10.5kHz)
  //   - Haas-fused stand air pre-delay (+2ms over classic, strictly <= 40ms total at 121m 528 canopy!)
  //   - Silky mud-free (360..2780Hz) 5x stand wave-echoes + lush 0.56 Mid / 1.25..1.47 Side reverb wrap
  const fancamSubHz = round3(
    settings.venue === 'livehouse'
      ? 58 - u * 2
      : settings.venue === 'arena'
        ? 54 - u * 2
        : 50 - u * 4
  );
  const fancamSubFrontDb = 3.8 + bassPunch * 5.1;
  const fancamSubFarDb = 1.0 + bassPunch * 2.7;
  const fancamSubDb = round3(
    clampRange(
      fancamSubFrontDb + (fancamSubFarDb - fancamSubFrontDb) * u,
      1.0,
      8.9
    )
  );
  const fancamDeProximityDb = round3(
    clampRange(-(1.6 + u * 0.65 + (presence - 0.62) * 0.25), -2.5, -1.5)
  );
  const fancamMudDb = round3(
    clampRange(-(2.4 + presence * 0.6), -3.0, -2.4)
  );
  const fancamDelayRingDb = round3(clampRange(delayRingPresenceDb * 0.85, 0, 0.48));
  const fancamHornDb = round3(
    clampRange(
      3.45 -
        u * (spec.delayRingEnabled ? 2.08 : 1.82) -
        paOffAxis * 0.22 +
        (presence - 0.62) * 0.16,
      1.0,
      3.7
    )
  );
  // 9.2kHz air shelf drives exact +2.2dB (Front) -> +0.5dB (Mid) -> -2.0dB (Back) at 10.5kHz
  const fancamAirNearDb = 2.95;
  const fancamAirFarDb = -2.35;
  const fancamAirDb = round3(
    clampRange(
      fancamAirNearDb + (fancamAirFarDb - fancamAirNearDb) * airCurve,
      fancamAirFarDb,
      fancamAirNearDb
    )
  );
  const fancamOffAxisLpHz = Math.round(
    clampRange(
      19400 * Math.pow(13600 / 19400, lpFactor),
      13600,
      19400
    )
  );
  const fancamWarmthDrive = round3(
    clampRange(0.11 + 0.05 * (1 - seatDistance), 0.11, 0.17)
  );
  // Distance-invariant headroom preserves full ~4.35dB Front -> Back effective direct pullback
  const fancamHeadroomDb = round3(
    clampRange(
      -(
        1.45 +
        Math.max(0, fancamSubFrontDb - 3.2) * 0.16 +
        presence * 0.42
      ),
      -4.1,
      -1.3
    )
  );
  const fancamHeadroomLinear = Math.pow(10, fancamHeadroomDb / 20);

  // Vivid stand pullback: 1.04 (Front) -> ~0.83 (Mid) -> 0.63 (Back), strictly >= 0.62!
  const fancamDirectBase = 1.04 * Math.pow(0.63 / 1.04, u);
  const fancamMidDirectGain = round3(
    clampRange(fancamDirectBase - (presence - 0.62) * 0.015, 0.62, 1.06)
  );
  const fancamSideWidth = round3(clampRange(sideWidth - 0.02, 1.14, 1.9));
  // 40m stage-to-stand main line-array air wavefront (16.5ms L / 17.4ms R, gain 0.18..0.30)
  const fancamFrontArrivalLeftSec = Number(
    (0.0165 + (stageToRight ? frontAzMicroSec : 0)).toFixed(6)
  );
  const fancamFrontArrivalRightSec = Number(
    (0.0174 + (stageToLeft ? frontAzMicroSec : 0)).toFixed(6)
  );
  const fancamFrontArrivalGain = round3(
    clampRange((0.18 + presence * 0.14) * (1 - seatDistance * 0.18), 0.18, 0.3)
  );
  const fancamVenueSendMid = 0.56;
  const fancamVenueSendSide = round3(clampRange(venueSendSideGain + 0.01, 1.25, 1.47));
  const fancamVenueSendHpHz =
    settings.venue === 'livehouse' ? 365 : settings.venue === 'arena' ? 355 : 350;
  const fancamVenueSendLpHz =
    settings.venue === 'livehouse' ? 7600 : settings.venue === 'arena' ? 7000 : 6800;

  const fancamErBoost = 1.18;
  const fancamSlapDelayLeftSec = round3(clampRange(delayLeftMs / 1000 + 0.002, 0.026, 0.19));
  const fancamSlapDelayRightSec = round3(clampRange(delayRightMs / 1000 + 0.007, 0.032, 0.215));
  const fancamSlapMix = round4(clampRange(rawSlapbackMixGain * 1.08, 0, 0.115));
  const fancamSlapFb = round3(clampRange(0.09 + u * 0.03, 0.09, 0.12));
  const fancamStEchoMix = round4(clampRange(rawStadiumEchoMixGain * 1.08, 0, 0.125));
  const fancamStEchoFb = round3(clampRange(0.1 + u * 0.03, 0.1, 0.13));
  // Haas-fused stand air propagation pre-delay (+2ms over classic, strictly <= 18/30/40ms total!)
  const fancamAirPreDelayMs = 2.0;
  const fancamExtraCapMs =
    settings.venue === 'livehouse' ? 8.0 : settings.venue === 'arena' ? 16.0 : 22.0;
  const fancamExtraPreDelaySec = round3(
    clampRange(extraPreDelaySec + fancamAirPreDelayMs / 1000, 0, fancamExtraCapMs / 1000)
  );
  const fancamTotalPreDelaySec = round3(
    spec.preDelaySec + fancamExtraPreDelaySec
  );
  const fancamReverbWet = round3(clampRange(reverbWetGain * 1.07, 0, 0.9));
  const fancamPostWarmthDb = round3(
    clampRange(1.15 - u * 0.45, 0.65, 1.15)
  );

  // Audience-stand binaural recording perspective: neighboring fans surround both ears naturally
  const fancamCrowdElevScale = round3(
    clampRange(elevationGainScale * (1.08 + elevation * 0.06), 0.96, 1.26)
  );
  const fancamCrowdStereoWidth = round3(
    clampRange(crowdStereoWidth + 0.14 + elevation * 0.08, 1.05, 1.62)
  );
  const fancamCrowdLpHz = Math.round(clampRange(crowdLpHz * 1.08, 2400, 7400));
  const fancamCrowdHpHz = Math.round(clampRange(crowdHpHz + 12, 110, 260));

  return finalizeFarField({
    ...classicResult,
    profile: 'fancam-live',
    pa: {
      ...classicResult.pa,
      subWallHz: fancamSubHz,
      subWallQ: 0.9,
      subWallDb: fancamSubDb,
      chestBodyHz: 185,
      chestBodyQ: 1.05,
      chestBodyDb: fancamDeProximityDb,
      mudCutHz: 335,
      mudCutQ: 1.1,
      mudCutDb: fancamMudDb,
      hornPresenceHz: 2950,
      hornPresenceQ: 0.8,
      hornPresenceDb: fancamHornDb,
      delayRingPresenceDb: fancamDelayRingDb,
      airAbsorptionHz: 9200,
      airAbsorptionDb: fancamAirDb,
      offAxisLpHz: fancamOffAxisLpHz,
      warmthDrive: fancamWarmthDrive,
      headroomDb: fancamHeadroomDb,
      headroomLinear: fancamHeadroomLinear,
    },
    binaural: {
      ...classicResult.binaural,
      subCoreDirectGain: fancamMidDirectGain,
    },
    stage: {
      ...classicResult.stage,
      midDirectGain: fancamMidDirectGain,
      sideWidth: fancamSideWidth,
      frontArrivalLeftSec: fancamFrontArrivalLeftSec,
      frontArrivalRightSec: fancamFrontArrivalRightSec,
      frontArrivalGain: fancamFrontArrivalGain,
      venueSendMidGain: fancamVenueSendMid,
      venueSendSideGain: fancamVenueSendSide,
      venueSendHpHz: fancamVenueSendHpHz,
      venueSendLpHz: fancamVenueSendLpHz,
    },
    earlyReflections: {
      ...classicResult.earlyReflections,
      leftWallGainL: round4(clampRange(leftWallGainL * fancamErBoost, 0, 0.5)),
      leftWallGainR: round4(clampRange(leftWallGainR * fancamErBoost, 0, 0.22)),
      rightWallGainL: round4(clampRange(rightWallGainL * fancamErBoost, 0, 0.22)),
      rightWallGainR: round4(clampRange(rightWallGainR * fancamErBoost, 0, 0.5)),
      rearWallGain: round4(clampRange(rearWallGain * fancamErBoost, 0, 0.4)),
      rearWallGainL: round4(clampRange(rearWallGainL * fancamErBoost, 0, 0.5)),
      rearWallGainR: round4(clampRange(rearWallGainR * fancamErBoost, 0, 0.5)),
      canopyGain: round4(clampRange(canopyGain * fancamErBoost, 0, 0.36)),
      canopyGainL: round4(clampRange(canopyGainL * fancamErBoost, 0, 0.46)),
      canopyGainR: round4(clampRange(canopyGainR * fancamErBoost, 0, 0.46)),
      wallAbsorptionLpHz: Math.round(
        clampRange(5600 - seatDistance * 1200, 4200, 5800)
      ),
    },
    slapback: {
      ...classicResult.slapback,
      delayLeftSec: fancamSlapDelayLeftSec,
      delayRightSec: fancamSlapDelayRightSec,
      hpfHz: 360,
      lpfHz: Math.round(clampRange(2780 - u * 320, 2200, 2800)),
      feedback: fancamSlapFb,
      mixGain: fancamSlapMix,
      mixGainLeft: round4(fancamSlapMix * slapContraBias.left),
      mixGainRight: round4(fancamSlapMix * slapContraBias.right),
    },
    stadiumEcho: {
      ...classicResult.stadiumEcho,
      hpfHz: 360,
      lpfHz: Math.round(clampRange(2720 - u * 340, 2200, 2800)),
      feedback: stadiumEchoEnabled ? fancamStEchoFb : 0,
      mixGain: fancamStEchoMix,
      mixGainLeft: round4(fancamStEchoMix * stEchoContraBias.left),
      mixGainRight: round4(fancamStEchoMix * stEchoContraBias.right),
    },
    reverb: {
      ...classicResult.reverb,
      extraPreDelaySec: fancamExtraPreDelaySec,
      totalPreDelaySec: fancamTotalPreDelaySec,
      wetGain: fancamReverbWet,
      wetGainLeft: round3(fancamReverbWet * revContraBias.left),
      wetGainRight: round3(fancamReverbWet * revContraBias.right),
      postWarmthHz: 4500,
      postWarmthDb: fancamPostWarmthDb,
    },
    reverbDucker: inactiveReverbDucker,
    crowd: {
      ...classicResult.crowd,
      hpHz: fancamCrowdHpHz,
      lpHz: fancamCrowdLpHz,
      stereoWidth: fancamCrowdStereoWidth,
      elevationGainScale: fancamCrowdElevScale,
    },
  });
}

// ---------------------------------------------------------------------------
// 3. Analytic Biquad PA Curve Evaluation (for unit tests & telemetry)
// ---------------------------------------------------------------------------

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designBiquad(
  type: 'lowpass' | 'highpass' | 'bandpass' | 'peaking' | 'lowshelf' | 'highshelf',
  fc: number,
  sampleRate: number,
  q = 0.7071,
  gainDb = 0
): BiquadCoeffs {
  const safeFc = Math.max(16, Math.min(sampleRate * 0.45, fc));
  const safeQ = Math.max(0.2, Math.min(18, q));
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
    const shelfAlpha = sinW0 * 0.5 * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * shelfAlpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else {
    const A = Math.pow(10, gainDb / 40);
    const shelfAlpha = sinW0 * 0.5 * Math.SQRT2;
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

function evalBiquadMagDb(
  c: BiquadCoeffs,
  freqHz: number,
  sampleRate: number
): number {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const phi = Math.sin(w * 0.5);
  const phi2 = phi * phi;
  const bSum = c.b0 + c.b1 + c.b2;
  const num =
    bSum * bSum -
    4 * (c.b0 * c.b1 + 4 * c.b0 * c.b2 + c.b1 * c.b2) * phi2 +
    16 * c.b0 * c.b2 * phi2 * phi2;
  const aSum = 1 + c.a1 + c.a2;
  const den =
    aSum * aSum -
    4 * (c.a1 + 4 * c.a2 + c.a1 * c.a2) * phi2 +
    16 * c.a2 * phi2 * phi2;
  if (den <= 1e-12 || num <= 1e-12) return -120;
  return 10 * Math.log10(num / den);
}

/**
 * Evaluate exact stacked Stage-1 Line-Array PA EQ magnitude response (dB, excluding headroom offset)
 * including subsonic HPF, sub-wall, chest body, anti-mud notch, horn projection, ISO 9613-1 air
 * absorption shelf, and PA horn off-axis LPF. Strictly returns 0 dB when inactive.
 */
export function computeConcertPaResponseDb(
  dsp: ConcertDspParams,
  freqHz: number,
  sampleRate = 48000
): number {
  if (!dsp.active) return 0;
  const { pa } = dsp;
  const hpf = designBiquad(
    'highpass',
    pa.subsonicHpfHz,
    sampleRate,
    pa.subsonicHpfQ
  );
  const sub = designBiquad(
    'peaking',
    pa.subWallHz,
    sampleRate,
    pa.subWallQ,
    pa.subWallDb
  );
  const chest = designBiquad(
    'peaking',
    pa.chestBodyHz,
    sampleRate,
    pa.chestBodyQ,
    pa.chestBodyDb
  );
  const mud = designBiquad(
    'peaking',
    pa.mudCutHz,
    sampleRate,
    pa.mudCutQ,
    pa.mudCutDb
  );
  const horn = designBiquad(
    'peaking',
    pa.hornPresenceHz,
    sampleRate,
    pa.hornPresenceQ,
    pa.hornPresenceDb
  );
  const delayRing = designBiquad(
    'peaking',
    pa.delayRingPresenceHz,
    sampleRate,
    pa.delayRingPresenceQ,
    pa.delayRingPresenceDb
  );
  const air = designBiquad(
    'highshelf',
    pa.airAbsorptionHz,
    sampleRate,
    0.707,
    pa.airAbsorptionDb
  );
  // Matches W3C Web Audio lowpass/highpass Q = 0 dB (Butterworth linear Q = 1/sqrt(2))
  const offAxisLp = designBiquad(
    'lowpass',
    Math.min(pa.offAxisLpHz, sampleRate * 0.44),
    sampleRate,
    Math.SQRT1_2
  );
  return (
    evalBiquadMagDb(hpf, freqHz, sampleRate) +
    evalBiquadMagDb(sub, freqHz, sampleRate) +
    evalBiquadMagDb(chest, freqHz, sampleRate) +
    evalBiquadMagDb(mud, freqHz, sampleRate) +
    evalBiquadMagDb(horn, freqHz, sampleRate) +
    evalBiquadMagDb(delayRing, freqHz, sampleRate) +
    evalBiquadMagDb(air, freqHz, sampleRate) +
    evalBiquadMagDb(offAxisLp, freqHz, sampleRate)
  );
}

// ---------------------------------------------------------------------------
// 4. Deterministic PRNG, Biquad Processor & Time-Slicing Utilities
// ---------------------------------------------------------------------------

const DEFAULT_SLICE_BUDGET_MS = 1.5;
const SLICE_SAMPLE_STEP = 8192;

function nowPerfMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function yieldSlice(): Promise<void> {
  return new Promise((resolve) => {
    if (
      typeof window !== 'undefined' &&
      typeof window.setTimeout === 'function'
    ) {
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

  nextUnit(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x;
    return (x >>> 0) / 4294967296;
  }

  nextBipolar(): number {
    return this.nextUnit() * 2 - 1;
  }

  range(min: number, max: number): number {
    return min + this.nextUnit() * (max - min);
  }
}

class BiquadFilterState {
  private z1 = 0;
  private z2 = 0;
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(c: BiquadCoeffs) {
    this.b0 = c.b0;
    this.b1 = c.b1;
    this.b2 = c.b2;
    this.a1 = c.a1;
    this.a2 = c.a2;
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

class PinkNoiseFilter {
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
    return pink * 0.112;
  }
}

// ---------------------------------------------------------------------------
// 5. Venue-Differentiated Stereo Impulse Response Synthesizer (normalize = false)
// ---------------------------------------------------------------------------

interface VenueIrProfileSpec {
  startLpHz: number;
  endLpHz: number;
  erFilterHz: number;
  warmBodyRatio: number;
  domeBloomGain: number;
  domeBloomHzL: number;
  domeBloomHzR: number;
  useDualPoleErAir: boolean;
  useSinglePoleTailAir: boolean;
  irHpfHz: number;
  burstBpHz: number;
  burstAmpScale: number;
  seedXor: number;
}

function resolveVenueIrProfileSpec(
  venue: ConcertVenueId,
  spec: ConcertVenueInternalSpec,
  profile: ConcertAcousticProfile
): VenueIrProfileSpec {
  if (profile === 'classic') {
    return {
      startLpHz: spec.startLpHz,
      endLpHz: spec.endLpHz,
      erFilterHz: spec.erFilterHz,
      warmBodyRatio: spec.warmBodyRatio,
      domeBloomGain: spec.domeBloomGain,
      domeBloomHzL: 860,
      domeBloomHzR: 940,
      useDualPoleErAir: venue === 'stadium',
      useSinglePoleTailAir: false,
      irHpfHz: 0,
      burstBpHz: 1050,
      burstAmpScale: 0.3,
      seedXor: 0,
    };
  }
  if (profile === 'imax-film') {
    return {
      startLpHz: venue === 'livehouse' ? 11500 : venue === 'arena' ? 11000 : 10500,
      endLpHz: venue === 'livehouse' ? 4800 : venue === 'arena' ? 4200 : 3800,
      erFilterHz: venue === 'livehouse' ? 9800 : venue === 'arena' ? 9000 : 8400,
      warmBodyRatio: 0,
      domeBloomGain: venue === 'livehouse' ? 0 : venue === 'arena' ? 0.12 : 0.06,
      domeBloomHzL: 1620,
      domeBloomHzR: 1780,
      useDualPoleErAir: false,
      useSinglePoleTailAir: true,
      irHpfHz: venue === 'livehouse' ? 310 : 330,
      burstBpHz: 2150,
      burstAmpScale: 0.26,
      seedXor: 0x1a2b3c4d,
    };
  }
  // 'fancam-live': crisp open-air stand reflections & velvety stadium bowl air swells
  return {
    startLpHz: venue === 'livehouse' ? 8400 : venue === 'arena' ? 7300 : 6600,
    endLpHz: venue === 'livehouse' ? 3200 : venue === 'arena' ? 2500 : 2250,
    erFilterHz: venue === 'livehouse' ? 7800 : venue === 'arena' ? 6800 : 5900,
    warmBodyRatio: venue === 'livehouse' ? 0.04 : 0,
    domeBloomGain: venue === 'livehouse' ? 0 : venue === 'arena' ? 0.2 : 0.12,
    domeBloomHzL: 1220,
    domeBloomHzR: 1340,
    useDualPoleErAir: false,
    useSinglePoleTailAir: false,
    irHpfHz: venue === 'livehouse' ? 305 : venue === 'arena' ? 320 : 335,
    burstBpHz: 2050,
    burstAmpScale: 0.38,
    seedXor: 0x5e6f7a8b,
  };
}

/**
 * Time-sliced non-blocking stereo concert venue Impulse Response synthesizer.
 * Produces three unmistakably distinct physical venue signatures, further voiced by acoustic profile:
 * - `classic`:     100% preserved original venue IRs (brick club / warm dome / SoFi canopy)
 * - `imax-film`:   crystal-clear studio-mastered Live concert hall IRs (300..320Hz clean HPF + wide air)
 * - `fancam-live`: vivid open-air audience-stand reflection IRs with crisp bowl bounce
 *
 * Exact Parseval L2 energy calibration across 44.1k / 48k / 96k / 192k.
 */
export async function synthesizeConcertVenueImpulseAsync(
  venue: ConcertVenueId,
  sampleRate: number,
  options: ConcertSynthesisOptions = {}
): Promise<ConcertVenueImpulseResult> {
  const sr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const spec = CONCERT_VENUE_SPECS[venue];
  const profile: ConcertAcousticProfile = isConcertAcousticProfile(options.profile)
    ? options.profile
    : 'classic';
  const irProf = resolveVenueIrProfileSpec(venue, spec, profile);
  const allowYield = options.allowYield !== false;
  const sliceBudgetMs = Math.max(
    0.5,
    options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS
  );

  const totalSamples = Math.max(256, Math.floor(sr * spec.durationSec));
  const preDelaySamples = Math.min(
    totalSamples - 1,
    Math.max(0, Math.floor(sr * spec.preDelaySec))
  );
  const tailSpan = Math.max(1, totalSamples - preDelaySamples);
  const invTailSpan = 1 / tailSpan;
  const invOnsetSamples = 1 / Math.max(1, sr * spec.tailOnsetSec);
  const expStep = Math.exp(-spec.decay * invTailSpan);
  const erAlpha = Math.exp((-2 * Math.PI * irProf.erFilterHz) / sr);
  const erOneMinus = 1 - erAlpha;
  const bodyAlpha = Math.exp((-2 * Math.PI * 360) / sr);
  const bodyOneMinus = 1 - bodyAlpha;
  const targetL2 = spec.targetL2At48k * Math.sqrt(48000 / sr);

  const left = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const right = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const channels = [left, right];
  const baseSeed = (options.seed ?? spec.seedSalt) ^ irProf.seedXor;
  const channelSalts = [0x2f6e2b1d, 0x9e3779b9];

  let energyAccum = 0;
  let globalPeak = 0;
  let sliceStart = nowPerfMs();

  for (let ch = 0; ch < 2; ch++) {
    const erBuf = new Float32Array(totalSamples);
    const tailBuf = new Float32Array(totalSamples);

    // 1. Place c = 343 m/s geometric early reflection clusters with wall absorption LP
    for (const tap of spec.earlyReflections) {
      const arrivalSec = tap.pathMeters / CONCERT_SPEED_OF_SOUND_MPS;
      const idx = Math.floor(arrivalSec * sr);
      if (idx >= preDelaySamples && idx < totalSamples) {
        erBuf[idx] += ch === 0 ? tap.gL : tap.gR;
      }
    }

    let erLp = 0;
    let erLp2 = 0;
    let bodyLp = 0;
    let erEnergy = 0;
    const useDualPoleErAir = irProf.useDualPoleErAir;
    for (let offset = preDelaySamples; offset < totalSamples; offset += SLICE_SAMPLE_STEP) {
      const end = Math.min(totalSamples, offset + SLICE_SAMPLE_STEP);
      for (let i = offset; i < end; i++) {
        const rawTap = erBuf[i];
        erLp = erLp * erAlpha + rawTap * erOneMinus;
        erLp2 = erLp2 * erAlpha + erLp * erOneMinus;
        let shaped = useDualPoleErAir ? erLp2 : erLp;
        if (irProf.warmBodyRatio > 0) {
          bodyLp = bodyLp * bodyAlpha + shaped * bodyOneMinus;
          shaped = shaped + bodyLp * irProf.warmBodyRatio;
        }
        erBuf[i] = shaped;
        erEnergy += shaped * shaped;
      }
      if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
        await yieldSlice();
        sliceStart = nowPerfMs();
      }
    }

    // 2. Diffuse late tail with venue- and profile-specific spectral signature
    const rng = new XorShift32(
      (baseSeed ^ channelSalts[ch] ^ (ch * 0x7feb352d)) | 1
    );
    const domeBloom =
      irProf.domeBloomGain > 0
        ? new BiquadFilterState(
            designBiquad(
              'bandpass',
              ch === 0 ? irProf.domeBloomHzL : irProf.domeBloomHzR,
              sr,
              0.85
            )
          )
        : null;
    const stadiumBurstBp =
      spec.embeddedEchoBursts.length > 0
        ? new BiquadFilterState(
            designBiquad('bandpass', irProf.burstBpHz, sr, 0.72)
          )
        : null;

    let lp1 = 0;
    let lp2 = 0;
    let expDecay = 1;
    let tailEnergy = 0;
    const lpRatio = irProf.endLpHz / irProf.startLpHz;
    let lpAlpha = Math.exp((-2 * Math.PI * irProf.startLpHz) / sr);
    let lpOneMinus = 1 - lpAlpha;

    for (let offset = preDelaySamples; offset < totalSamples; offset += SLICE_SAMPLE_STEP) {
      const end = Math.min(totalSamples, offset + SLICE_SAMPLE_STEP);
      for (let i = offset; i < end; i++) {
        const rel = i - preDelaySamples;
        const t = rel * invTailSpan;
        if ((rel & 63) === 0) {
          const fc = irProf.startLpHz * Math.pow(lpRatio, t);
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

        const white = rng.nextBipolar();
        lp1 = lp1 * lpAlpha + white * lpOneMinus;
        lp2 = lp2 * lpAlpha + lp1 * lpOneMinus;
        let sample = (irProf.useSinglePoleTailAir ? lp1 : lp2) * env;
        if (domeBloom) {
          sample += domeBloom.process(lp1) * env * irProf.domeBloomGain;
        }
        tailBuf[i] = sample;
        tailEnergy += sample * sample;
      }
      if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
        await yieldSlice();
        sliceStart = nowPerfMs();
      }
    }

    // 2B. Embed signature diffused SoFi Stadium opposite-bowl & canopy wavefront clusters into late tail
    if (stadiumBurstBp && spec.embeddedEchoBursts.length > 0) {
      const burstRng = new XorShift32((baseSeed ^ 0x62f1a311 ^ (ch * 0x517cc1b7)) | 1);
      for (const burst of spec.embeddedEchoBursts) {
        const startIdx = Math.floor(burst.timeSec * sr);
        const burstLen = Math.max(32, Math.floor((burst.spreadMs / 1000) * sr));
        const amp = ch === 0 ? burst.gainL : burst.gainR;
        const attack = Math.max(8, Math.floor(burstLen * 0.25));
        for (let k = 0; k < burstLen; k++) {
          const idx = startIdx + k;
          if (idx < preDelaySamples || idx >= totalSamples) continue;
          const bEnv =
            k < attack
              ? k / attack
              : Math.exp(-3.2 * ((k - attack) / Math.max(1, burstLen - attack)));
          const added =
            stadiumBurstBp.process(burstRng.nextBipolar()) *
            bEnv *
            amp *
            irProf.burstAmpScale;
          const prev = tailBuf[idx];
          const next = prev + added;
          tailBuf[idx] = next;
          tailEnergy += next * next - prev * prev;
        }
      }
    }

    // 3. Combine ER & diffuse tail at venue energy split, optional crystal HPF, strip DC, enforce Parseval L2 & peak <= 0.85
    const erNorm = erEnergy > 1e-12 ? Math.sqrt(spec.erRatio / erEnergy) : 0;
    const tailNorm =
      tailEnergy > 1e-12 ? Math.sqrt(spec.tailRatio / tailEnergy) : 0;
    const out = channels[ch];
    const cleanHpf =
      irProf.irHpfHz > 0
        ? new BiquadFilterState(
            designBiquad('highpass', irProf.irHpfHz, sr, Math.SQRT1_2)
          )
        : null;

    let mean = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rawCombined = erBuf[i] * erNorm + tailBuf[i] * tailNorm;
      const v = cleanHpf ? cleanHpf.process(rawCombined) : rawCombined;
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
    venue,
    profile,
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

/**
 * Synchronous venue IR synthesizer for deterministic offline tests and instant pre-warming.
 */
export function synthesizeConcertVenueImpulseSamples(
  venue: ConcertVenueId,
  sampleRate: number,
  options: Omit<ConcertSynthesisOptions, 'allowYield'> = {}
): ConcertVenueImpulseResult {
  const sr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const spec = CONCERT_VENUE_SPECS[venue];
  const profile: ConcertAcousticProfile = isConcertAcousticProfile(options.profile)
    ? options.profile
    : 'classic';
  const irProf = resolveVenueIrProfileSpec(venue, spec, profile);
  const totalSamples = Math.max(256, Math.floor(sr * spec.durationSec));
  const preDelaySamples = Math.min(
    totalSamples - 1,
    Math.max(0, Math.floor(sr * spec.preDelaySec))
  );
  const tailSpan = Math.max(1, totalSamples - preDelaySamples);
  const invTailSpan = 1 / tailSpan;
  const invOnsetSamples = 1 / Math.max(1, sr * spec.tailOnsetSec);
  const expStep = Math.exp(-spec.decay * invTailSpan);
  const erAlpha = Math.exp((-2 * Math.PI * irProf.erFilterHz) / sr);
  const erOneMinus = 1 - erAlpha;
  const bodyAlpha = Math.exp((-2 * Math.PI * 360) / sr);
  const bodyOneMinus = 1 - bodyAlpha;
  const targetL2 = spec.targetL2At48k * Math.sqrt(48000 / sr);

  const left = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const right = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const channels = [left, right];
  const baseSeed = (options.seed ?? spec.seedSalt) ^ irProf.seedXor;
  const channelSalts = [0x2f6e2b1d, 0x9e3779b9];

  let energyAccum = 0;
  let globalPeak = 0;

  for (let ch = 0; ch < 2; ch++) {
    const erBuf = new Float32Array(totalSamples);
    const tailBuf = new Float32Array(totalSamples);

    for (const tap of spec.earlyReflections) {
      const arrivalSec = tap.pathMeters / CONCERT_SPEED_OF_SOUND_MPS;
      const idx = Math.floor(arrivalSec * sr);
      if (idx >= preDelaySamples && idx < totalSamples) {
        erBuf[idx] += ch === 0 ? tap.gL : tap.gR;
      }
    }

    let erLp = 0;
    let erLp2 = 0;
    let bodyLp = 0;
    let erEnergy = 0;
    const useDualPoleErAir = irProf.useDualPoleErAir;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rawTap = erBuf[i];
      erLp = erLp * erAlpha + rawTap * erOneMinus;
      erLp2 = erLp2 * erAlpha + erLp * erOneMinus;
      let shaped = useDualPoleErAir ? erLp2 : erLp;
      if (irProf.warmBodyRatio > 0) {
        bodyLp = bodyLp * bodyAlpha + shaped * bodyOneMinus;
        shaped = shaped + bodyLp * irProf.warmBodyRatio;
      }
      erBuf[i] = shaped;
      erEnergy += shaped * shaped;
    }

    const rng = new XorShift32(
      (baseSeed ^ channelSalts[ch] ^ (ch * 0x7feb352d)) | 1
    );
    const domeBloom =
      irProf.domeBloomGain > 0
        ? new BiquadFilterState(
            designBiquad(
              'bandpass',
              ch === 0 ? irProf.domeBloomHzL : irProf.domeBloomHzR,
              sr,
              0.85
            )
          )
        : null;
    const stadiumBurstBp =
      spec.embeddedEchoBursts.length > 0
        ? new BiquadFilterState(
            designBiquad('bandpass', irProf.burstBpHz, sr, 0.72)
          )
        : null;

    let lp1 = 0;
    let lp2 = 0;
    let expDecay = 1;
    let tailEnergy = 0;
    const lpRatio = irProf.endLpHz / irProf.startLpHz;
    let lpAlpha = Math.exp((-2 * Math.PI * irProf.startLpHz) / sr);
    let lpOneMinus = 1 - lpAlpha;

    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rel = i - preDelaySamples;
      const t = rel * invTailSpan;
      if ((rel & 63) === 0) {
        const fc = irProf.startLpHz * Math.pow(lpRatio, t);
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

      const white = rng.nextBipolar();
      lp1 = lp1 * lpAlpha + white * lpOneMinus;
      lp2 = lp2 * lpAlpha + lp1 * lpOneMinus;
      let sample = (irProf.useSinglePoleTailAir ? lp1 : lp2) * env;
      if (domeBloom) {
        sample += domeBloom.process(lp1) * env * irProf.domeBloomGain;
      }
      tailBuf[i] = sample;
      tailEnergy += sample * sample;
    }

    if (stadiumBurstBp && spec.embeddedEchoBursts.length > 0) {
      const burstRng = new XorShift32((baseSeed ^ 0x62f1a311 ^ (ch * 0x517cc1b7)) | 1);
      for (const burst of spec.embeddedEchoBursts) {
        const startIdx = Math.floor(burst.timeSec * sr);
        const burstLen = Math.max(32, Math.floor((burst.spreadMs / 1000) * sr));
        const amp = ch === 0 ? burst.gainL : burst.gainR;
        const attack = Math.max(8, Math.floor(burstLen * 0.25));
        for (let k = 0; k < burstLen; k++) {
          const idx = startIdx + k;
          if (idx < preDelaySamples || idx >= totalSamples) continue;
          const bEnv =
            k < attack
              ? k / attack
              : Math.exp(-3.2 * ((k - attack) / Math.max(1, burstLen - attack)));
          const added =
            stadiumBurstBp.process(burstRng.nextBipolar()) *
            bEnv *
            amp *
            irProf.burstAmpScale;
          const prev = tailBuf[idx];
          const next = prev + added;
          tailBuf[idx] = next;
          tailEnergy += next * next - prev * prev;
        }
      }
    }

    const erNorm = erEnergy > 1e-12 ? Math.sqrt(spec.erRatio / erEnergy) : 0;
    const tailNorm =
      tailEnergy > 1e-12 ? Math.sqrt(spec.tailRatio / tailEnergy) : 0;
    const out = channels[ch];
    const cleanHpf =
      irProf.irHpfHz > 0
        ? new BiquadFilterState(
            designBiquad('highpass', irProf.irHpfHz, sr, Math.SQRT1_2)
          )
        : null;

    let mean = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rawCombined = erBuf[i] * erNorm + tailBuf[i] * tailNorm;
      const v = cleanHpf ? cleanHpf.process(rawCombined) : rawCombined;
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
    venue,
    profile,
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

/**
 * ISO 3382 quantitative room acoustics analyzer for generated venue impulse responses:
 * measures Schroeder backward-integrated RT60 (T30 extrapolated), C50 clarity index (dB),
 * early-50ms energy share, HF brightness ratio, and early interaural cross-correlation (IACC).
 */
export function measureImpulseAcousticMetrics(
  ir: ConcertVenueImpulseResult
): ConcertImpulseAcousticMetrics {
  const { left, right, sampleRate, preDelaySec } = ir;
  const len = left.length;
  const preIdx = Math.min(len - 1, Math.max(0, Math.floor(preDelaySec * sampleRate)));
  const fiftyMsIdx = Math.min(len, preIdx + Math.floor(0.05 * sampleRate));

  // Backward Schroeder cumulative energy curve on stereo average power
  const span = Math.max(1, len - preIdx);
  const schroeder = new Float64Array(span);
  let accum = 0;
  for (let i = len - 1; i >= preIdx; i--) {
    const p = 0.5 * (left[i] * left[i] + right[i] * right[i]);
    accum += p;
    schroeder[i - preIdx] = accum;
  }
  const totalEnergy = Math.max(1e-18, schroeder[0]);

  let t5Idx = -1;
  let t35Idx = -1;
  for (let i = 0; i < span; i++) {
    const db = 10 * Math.log10(Math.max(1e-18, schroeder[i]) / totalEnergy);
    if (t5Idx < 0 && db <= -5) t5Idx = i;
    if (t35Idx < 0 && db <= -35) {
      t35Idx = i;
      break;
    }
  }
  const rt60Sec =
    t5Idx >= 0 && t35Idx > t5Idx
      ? round3((((t35Idx - t5Idx) / sampleRate) * 60) / 30)
      : round3(ir.durationSec * 0.85);

  let earlyE = 0;
  let lateE = 0;
  for (let i = preIdx; i < fiftyMsIdx; i++) {
    earlyE += 0.5 * (left[i] * left[i] + right[i] * right[i]);
  }
  for (let i = fiftyMsIdx; i < len; i++) {
    lateE += 0.5 * (left[i] * left[i] + right[i] * right[i]);
  }
  const c50Db = round3(10 * Math.log10(Math.max(1e-12, earlyE) / Math.max(1e-12, lateE)));
  const early50EnergyRatio = round3(earlyE / Math.max(1e-12, earlyE + lateE));

  // Multi-bin stereo Goertzel RMS probes for robust HF brightness (4.5..6.0kHz vs 0.8..1.2kHz)
  const probeBandPower = (freqHz: number): number => {
    const w = (2 * Math.PI * freqHz) / sampleRate;
    const cosW = Math.cos(w);
    const sinW = Math.sin(w);
    let c = 1;
    let s = 0;
    let reL = 0;
    let imL = 0;
    let reR = 0;
    let imR = 0;
    for (let i = preIdx; i < len; i++) {
      const vl = left[i];
      const vr = right[i];
      reL += vl * c;
      imL -= vl * s;
      reR += vr * c;
      imR -= vr * s;
      const nc = c * cosW - s * sinW;
      s = s * cosW + c * sinW;
      c = nc;
    }
    return (reL * reL + imL * imL + reR * reR + imR * imR) / (2 * span);
  };
  const hfFreqs = [4550, 4800, 5050, 5350, 5650, 5950];
  const midFreqs = [800, 880, 960, 1040, 1120, 1200];
  let hfPow = 0;
  for (const f of hfFreqs) hfPow += probeBandPower(f);
  let midPow = 0;
  for (const f of midFreqs) midPow += probeBandPower(f);
  const hfMag = Math.sqrt(hfPow / hfFreqs.length);
  const midMag = Math.sqrt(midPow / midFreqs.length);
  const hfBrightnessRatio = round3(hfMag / Math.max(1e-9, midMag));

  // Early interaural cross-correlation (first 80ms after pre-delay)
  const iaccEnd = Math.min(len, preIdx + Math.floor(0.08 * sampleRate));
  let dot = 0;
  let eL = 0;
  let eR = 0;
  for (let i = preIdx; i < iaccEnd; i++) {
    dot += left[i] * right[i];
    eL += left[i] * left[i];
    eR += right[i] * right[i];
  }
  const earlyIacc = round3(Math.abs(dot / Math.sqrt(Math.max(1e-12, eL * eR))));

  return {
    rt60Sec,
    c50Db,
    early50EnergyRatio,
    hfBrightnessRatio,
    earlyIacc,
  };
}

// ---------------------------------------------------------------------------
// 6. Three Venue-Specific 14-Second Realistic Human-Voice Stereo Crowd Synthesizers
// ---------------------------------------------------------------------------

interface HumanCrowdVenueConfig {
  /** Ultra-subtle low-frequency hall warmth floor (<650Hz only — zero broadband wind hiss!) */
  floorWeight: number;
  floorHpHz: number;
  floorLpHz: number;
  /** Layered voiced glottal-harmonic human cheer voices ("Woooo~!" / "Yeahhh!" / "哇——！") */
  voiceCount: number;
  femaleShare: number;
  voiceMinSec: number;
  voiceMaxSec: number;
  voiceAmp: number;
  voiceEchoMs: number;
  voiceEchoGain: number;
  /** Rhythmic dual-palm hand-clap bursts (950Hz cupped palm + 2400Hz crisp slap) */
  clapBurstCount: number;
  clapAmp: number;
  clapFastMsMin: number;
  clapFastMsMax: number;
  clapRoomMsMin: number;
  clapRoomMsMax: number;
  clapSlapHzMin: number;
  clapSlapHzMax: number;
  /** Restrained authentic crowd cheer whistles */
  whistleCount: number;
  whistleAmp: number;
  whistleHzMin: number;
  whistleHzMax: number;
  /** Final wrap-primed venue spectral contour */
  postHpHz: number;
  postLpHz: number;
}

const HUMAN_CROWD_VENUE_CONFIGS: Record<ConcertVenueId, HumanCrowdVenueConfig> = {
  livehouse: {
    floorWeight: 0.045,
    floorHpHz: 220,
    floorLpHz: 520,
    voiceCount: 150,
    femaleShare: 0.54,
    voiceMinSec: 0.34,
    voiceMaxSec: 1.05,
    voiceAmp: 0.34,
    voiceEchoMs: 14,
    voiceEchoGain: 0.14,
    clapBurstCount: 155,
    clapAmp: 1.45,
    clapFastMsMin: 4.0,
    clapFastMsMax: 7.0,
    clapRoomMsMin: 9.0,
    clapRoomMsMax: 15.0,
    clapSlapHzMin: 2550,
    clapSlapHzMax: 3650,
    whistleCount: 8,
    whistleAmp: 0.14,
    whistleHzMin: 2100,
    whistleHzMax: 2950,
    postHpHz: 250,
    postLpHz: 6600,
  },
  arena: {
    floorWeight: 0.11,
    floorHpHz: 155,
    floorLpHz: 480,
    voiceCount: 205,
    femaleShare: 0.44,
    voiceMinSec: 0.44,
    voiceMaxSec: 1.32,
    voiceAmp: 0.42,
    voiceEchoMs: 24,
    voiceEchoGain: 0.22,
    clapBurstCount: 170,
    clapAmp: 0.88,
    clapFastMsMin: 6.5,
    clapFastMsMax: 10.5,
    clapRoomMsMin: 15.0,
    clapRoomMsMax: 24.0,
    clapSlapHzMin: 2150,
    clapSlapHzMax: 2850,
    whistleCount: 10,
    whistleAmp: 0.13,
    whistleHzMin: 2000,
    whistleHzMax: 2800,
    postHpHz: 155,
    postLpHz: 4550,
  },
  stadium: {
    floorWeight: 0.145,
    floorHpHz: 120,
    floorLpHz: 330,
    voiceCount: 260,
    femaleShare: 0.34,
    voiceMinSec: 0.55,
    voiceMaxSec: 1.58,
    voiceAmp: 0.58,
    voiceEchoMs: 38,
    voiceEchoGain: 0.28,
    clapBurstCount: 150,
    clapAmp: 0.5,
    clapFastMsMin: 9.0,
    clapFastMsMax: 14.0,
    clapRoomMsMin: 23.0,
    clapRoomMsMax: 35.0,
    clapSlapHzMin: 1750,
    clapSlapHzMax: 2350,
    whistleCount: 12,
    whistleAmp: 0.11,
    whistleHzMin: 1900,
    whistleHzMax: 2550,
    postHpHz: 112,
    postLpHz: 3300,
  },
};

function renderWarmHallFloorChannel(
  dst: Float32Array,
  length: number,
  fadeSamples: number,
  sr: number,
  venue: ConcertVenueId,
  cfg: HumanCrowdVenueConfig,
  seed: number,
  ch: number
): void {
  const rawLength = length + fadeSamples;
  const raw = new Float32Array(rawLength);
  const rng = new XorShift32((seed ^ (ch === 0 ? 0x19a34c21 : 0x6c8e9cf5)) | 1);
  const pink = new PinkNoiseFilter();
  const hp = new BiquadFilterState(designBiquad('highpass', cfg.floorHpHz, sr, 0.707));
  const lp = new BiquadFilterState(designBiquad('lowpass', cfg.floorLpHz, sr, 0.707));
  const bodyPeak = new BiquadFilterState(
    designBiquad(
      'bandpass',
      (venue === 'stadium' ? 225 : venue === 'arena' ? 290 : 340) *
        (ch === 0 ? 0.96 : 1.04),
      sr,
      1.15
    )
  );
  const twoPiOverLen = (2 * Math.PI) / length;
  const p1 = ch === 0 ? 0.25 : venue === 'stadium' ? 1.85 : 2.35;
  const p2 = ch === 0 ? 1.2 : 4.05;

  for (let i = 0; i < rawLength; i++) {
    const pk = pink.next(rng.nextBipolar());
    const theta = (i % length) * twoPiOverLen;
    const swell =
      1 +
      (venue === 'stadium' ? 0.28 : 0.18) * Math.sin(theta + p1) +
      0.14 * Math.sin((ch === 0 ? 2 : 3) * theta + p2);
    const warmMurmur = (lp.process(hp.process(pk)) * 0.55 + bodyPeak.process(pk) * 1.15) * cfg.floorWeight;
    raw[i] = warmMurmur * swell;
  }

  dst.set(raw.subarray(0, length));
  for (let i = 0; i < fadeSamples; i++) {
    const u = i / fadeSamples;
    const angle = u * Math.PI * 0.5;
    dst[i] = dst[i] * Math.sin(angle) + raw[length + i] * Math.cos(angle);
  }
}

/**
 * Render one realistic voiced glottal-harmonic human cheer event ("Woooo~!" / "Yeahhh!" / "哇——！")
 * directly into circular stereo buffers (100% wraparound-seamless!).
 * Uses zero-trig inner-loop complex phasor + Chebyshev 7-harmonic glottal pulse source
 * routed through dual vowel-tract formant resonators (/a/, /o/, /e-i/).
 */
function renderHumanCheerVoiceEvent(
  left: Float32Array,
  right: Float32Array,
  length: number,
  sr: number,
  venue: ConcertVenueId,
  cfg: HumanCrowdVenueConfig,
  rng: XorShift32,
  waveCenters: Float32Array,
  voiceIndex: number
): void {
  const isClustered = rng.nextUnit() < 0.68;
  let startIdx: number;
  if (isClustered) {
    const center = waveCenters[voiceIndex % waveCenters.length];
    const spreadSec = venue === 'livehouse' ? 0.42 : venue === 'arena' ? 0.72 : 1.05;
    const spread = (rng.nextUnit() + rng.nextUnit() - 1) * sr * spreadSec;
    startIdx = Math.floor((((center + spread) % length) + length) % length);
  } else {
    startIdx = Math.floor(rng.nextUnit() * length);
  }

  const durSec = rng.range(cfg.voiceMinSec, cfg.voiceMaxSec);
  const voiceLen = Math.max(64, Math.floor(durSec * sr));
  const invLen = 1 / voiceLen;
  const attackFrac = rng.range(0.11, 0.22);
  const releaseFrac = rng.range(0.32, 0.52);

  const isFemale = rng.nextUnit() < cfg.femaleShare;
  const baseF0 = isFemale
    ? venue === 'stadium'
      ? rng.range(250, 445)
      : rng.range(270, 515)
    : venue === 'stadium'
      ? rng.range(140, 228)
      : rng.range(155, 255);

  // Pick natural cheering vowel tract (/a/ "Ahhh!", /o/ "Woooo~", /e-i/ "Yeahhh!")
  const vowelRoll = rng.nextUnit();
  const tractScale = isFemale ? rng.range(1.04, 1.15) : rng.range(0.92, 1.02);
  let f1Hz: number;
  let f2Hz: number;
  let f3Weight: number;
  if (venue === 'stadium' ? vowelRoll < 0.5 : vowelRoll < 0.36) {
    // /o/ "Woooo~!" warm resonant stadium cheer
    f1Hz = 475 * tractScale;
    f2Hz = 880 * tractScale;
    f3Weight = venue === 'livehouse' ? 0.26 : 0.14;
  } else if (vowelRoll < 0.76) {
    // /a/ "Ahhh! / 哇——！" wide open joyous shout
    f1Hz = 740 * tractScale;
    f2Hz = 1220 * tractScale;
    f3Weight = venue === 'livehouse' ? 0.32 : 0.18;
  } else {
    // /e-i/ "Yeahhh! / 耶！" bright excited cheer
    f1Hz = 580 * tractScale;
    f2Hz = 1850 * tractScale;
    f3Weight = venue === 'livehouse' ? 0.36 : 0.2;
  }

  const f1 = new BiquadFilterState(designBiquad('bandpass', f1Hz, sr, rng.range(3.8, 5.2)));
  const f2 = new BiquadFilterState(designBiquad('bandpass', f2Hz, sr, rng.range(4.4, 5.8)));
  const f3 = new BiquadFilterState(
    designBiquad('bandpass', rng.range(2450, 2900) * (isFemale ? 1.05 : 0.96), sr, 4.8)
  );

  // Natural vocal pitch contour: rising-crest "Woooo~" vs excited descending shout "Yeahhh!"
  const risingArc = rng.nextUnit() < 0.62;
  const vibHz = rng.range(5.0, 6.8);
  const vibDepth = rng.range(0.008, 0.017);
  const vibPhase0 = rng.range(0, Math.PI * 2);

  // Bimodal audience stereo placement + acoustic cross-ear reflection for ultra-wide natural decorrelation
  const side = rng.nextUnit() < 0.5 ? -1 : 1;
  const panMag = 0.28 + 0.68 * Math.pow(rng.nextUnit(), 0.72);
  const pan = side * panMag;
  const panAngle = (pan + 1) * 0.25 * Math.PI;
  const gainL = Math.cos(panAngle);
  const gainR = Math.sin(panAngle);
  const itdSamples = Math.round(pan * sr * 0.00068);
  const echoDelaySamples = Math.floor(
    ((cfg.voiceEchoMs * rng.range(0.75, 1.35)) / 1000) * sr
  );
  const echoPolarity = rng.nextUnit() < 0.5 ? 1 : -1;
  const amp = cfg.voiceAmp * rng.range(0.58, 1.38) * (isFemale ? 0.95 : 1.08);
  const chestMix = !isFemale && venue === 'stadium' ? 0.18 : !isFemale ? 0.12 : 0.04;

  // Incremental complex phasor for zero-trig 7-harmonic glottal pulse train
  let re = Math.cos(rng.range(0, Math.PI * 2));
  let im = Math.sqrt(Math.max(0, 1 - re * re));
  let cosW = Math.cos((2 * Math.PI * baseF0) / sr);
  let sinW = Math.sin((2 * Math.PI * baseF0) / sr);
  const twoPiOverSr = (2 * Math.PI) / sr;
  const f1Gain = venue === 'stadium' ? 1.55 : 1.25;
  const f2Gain = venue === 'livehouse' ? 1.08 : venue === 'arena' ? 0.92 : 0.76;

  for (let k = 0; k < voiceLen; k++) {
    const u = k * invLen;
    if ((k & 31) === 0) {
      const contour = risingArc
        ? 0.86 + 0.27 * Math.sin(Math.PI * Math.pow(u, 0.72))
        : 1.13 - 0.27 * Math.pow(u, 0.84);
      const vib = 1 + vibDepth * Math.sin(vibPhase0 + k * twoPiOverSr * vibHz);
      const instF0 = baseF0 * contour * vib;
      const w = instF0 * twoPiOverSr;
      cosW = Math.cos(w);
      sinW = Math.sin(w);
      // Periodic unit-circle renormalization prevents floating drift over 1.6s voices
      const invMag = 1 / Math.max(1e-6, Math.hypot(re, im));
      re *= invMag;
      im *= invMag;
    }

    const nextRe = re * cosW - im * sinW;
    const nextIm = re * sinW + im * cosW;
    re = nextRe;
    im = nextIm;

    // Chebyshev 7-harmonic Rosenberg-like glottal pulse excitation (warm human vocal cords!)
    const s1 = im;
    const c1 = re;
    const s2 = 2 * s1 * c1;
    const c2 = 2 * c1 * c1 - 1;
    const s3 = s2 * c1 + c2 * s1;
    const c3 = c2 * c1 - s2 * s1;
    const s4 = 2 * s2 * c2;
    const c4 = 2 * c2 * c2 - 1;
    const s5 = s4 * c1 + c4 * s1;
    const c5 = c4 * c1 - s4 * s1;
    const s6 = 2 * s3 * c3;
    const s7 = s6 * c1 + (2 * c3 * c3 - 1) * s1;

    const aspiration = rng.nextBipolar() * 0.04;
    const glottal =
      0.44 * s1 +
      0.28 * s2 +
      0.17 * s3 +
      0.1 * s4 +
      0.06 * s5 +
      0.035 * s6 +
      0.02 * s7 +
      aspiration;

    // Smooth human breath envelope
    let env = 1;
    if (u < attackFrac) {
      const a = u / attackFrac;
      env = a * a * (3 - 2 * a);
    } else if (u > 1 - releaseFrac) {
      const r = (1 - u) / releaseFrac;
      env = r * r * (3 - 2 * r);
    }

    const voiced =
      (f1.process(glottal) * f1Gain +
        f2.process(glottal) * f2Gain +
        f3.process(glottal) * f3Weight +
        (0.65 * s1 + 0.35 * s2) * chestMix) *
      env *
      amp;

    const idxL = (startIdx + k) % length;
    const idxR = (startIdx + k + itdSamples + length) % length;
    left[idxL] += voiced * gainL;
    right[idxR] += voiced * gainR;

    // Subtle opposite-ear acoustic hall reflection diffuses the crowd into 3D space
    const echoSample = voiced * cfg.voiceEchoGain * echoPolarity;
    const echoIdx = (startIdx + k + echoDelaySamples) % length;
    if (side < 0) {
      right[echoIdx] += echoSample * gainL;
    } else {
      left[echoIdx] += echoSample * gainR;
    }
  }
}

/**
 * Render one fan's rhythmic dual-palm applause burst (2..5 hand claps from a consistent seat pan).
 * Each impact combines a 1.5ms crisp attack, dual-exponential palm+room decay, a 950Hz cupped-palm
 * cavity peak, and a 2400Hz crisp finger-slap peak.
 */
function renderDualPalmClapBurst(
  left: Float32Array,
  right: Float32Array,
  length: number,
  sr: number,
  venue: ConcertVenueId,
  cfg: HumanCrowdVenueConfig,
  rng: XorShift32,
  waveCenters: Float32Array,
  burstIndex: number
): void {
  const isClustered = rng.nextUnit() < 0.64;
  let burstStart: number;
  if (isClustered) {
    const center = waveCenters[burstIndex % waveCenters.length];
    const spreadSec = venue === 'livehouse' ? 0.36 : venue === 'arena' ? 0.68 : 1.05;
    const spread = (rng.nextUnit() + rng.nextUnit() - 1) * sr * spreadSec;
    burstStart = Math.floor((((center + spread) % length) + length) % length);
  } else {
    burstStart = Math.floor(rng.nextUnit() * length);
  }

  const side = rng.nextUnit() < 0.5 ? -1 : 1;
  const panMag = 0.24 + 0.72 * Math.pow(rng.nextUnit(), 0.75);
  const pan = side * panMag;
  const panAngle = (pan + 1) * 0.25 * Math.PI;
  const gainL = Math.cos(panAngle);
  const gainR = Math.sin(panAngle);
  const itdSamples = Math.round(pan * sr * 0.00072);

  const clapsInBurst = 2 + Math.floor(rng.nextUnit() * 4); // 2..5 claps per fan burst
  const cadenceSamples = Math.floor(rng.range(0.155, 0.235) * sr);
  const palmHz = rng.range(820, 1120);
  const slapHz = rng.range(cfg.clapSlapHzMin, cfg.clapSlapHzMax);
  const burstAmpBase = cfg.clapAmp * rng.range(0.55, 1.35);

  for (let c = 0; c < clapsInBurst; c++) {
    const jitter = Math.floor(rng.range(-0.016, 0.016) * sr);
    const clapStart = (((burstStart + c * cadenceSamples + jitter) % length) + length) % length;
    const attackSamples = Math.max(4, Math.floor((rng.range(1.1, 2.2) / 1000) * sr));
    const tauFast = (rng.range(cfg.clapFastMsMin, cfg.clapFastMsMax) / 1000) * sr;
    const tauRoom = (rng.range(cfg.clapRoomMsMin, cfg.clapRoomMsMax) / 1000) * sr;
    const clapLen = Math.max(
      attackSamples + 32,
      Math.min(Math.floor(sr * 0.085), Math.floor(attackSamples + tauRoom * 3.6))
    );
    const fastStep = Math.exp(-1 / Math.max(1, tauFast));
    const roomStep = Math.exp(-1 / Math.max(1, tauRoom));

    const palmBp = new BiquadFilterState(
      designBiquad('bandpass', palmHz * rng.range(0.95, 1.05), sr, 2.5)
    );
    const slapBp = new BiquadFilterState(
      designBiquad('bandpass', slapHz * rng.range(0.94, 1.06), sr, 2.0)
    );
    const clapAmp = burstAmpBase * rng.range(0.78, 1.18);
    const slapShare = venue === 'livehouse' ? 1.15 : venue === 'arena' ? 0.88 : 0.65;

    let fastEnv = 1;
    let roomEnv = 1;
    for (let k = 0; k < clapLen; k++) {
      let env: number;
      if (k < attackSamples) {
        env = k / attackSamples;
      } else {
        env = 0.66 * fastEnv + 0.34 * roomEnv;
        fastEnv *= fastStep;
        roomEnv *= roomStep;
      }
      const exc = rng.nextBipolar();
      // Natural fleshy palm cavity (950Hz) + crisp skin slap (2400Hz)
      const sample = (palmBp.process(exc) * 0.92 + slapBp.process(exc) * slapShare) * env * clapAmp;
      const idxL = (clapStart + k) % length;
      const idxR = (clapStart + k + itdSamples + length) % length;
      left[idxL] += sample * gainL;
      right[idxR] += sample * gainR;
    }
  }
}

/**
 * Render one restrained authentic stadium cheer whistle (1900..2950Hz curved pitch + lip vibrato).
 */
function renderCheerWhistleEvent(
  left: Float32Array,
  right: Float32Array,
  length: number,
  sr: number,
  cfg: HumanCrowdVenueConfig,
  rng: XorShift32,
  waveCenters: Float32Array,
  idx: number
): void {
  const center = waveCenters[idx % waveCenters.length];
  const spread = (rng.nextUnit() + rng.nextUnit() - 1) * sr * 0.55;
  const startIdx = Math.floor((((center + spread) % length) + length) % length);
  const durSec = rng.range(0.22, 0.48);
  const len = Math.max(64, Math.floor(durSec * sr));
  const invLen = 1 / len;
  const baseHz = rng.range(cfg.whistleHzMin, cfg.whistleHzMax);
  const vibHz = rng.range(6.0, 9.2);
  const side = rng.nextUnit() < 0.5 ? -1 : 1;
  const pan = side * rng.range(0.35, 0.92);
  const panAngle = (pan + 1) * 0.25 * Math.PI;
  const gainL = Math.cos(panAngle);
  const gainR = Math.sin(panAngle);
  const itdSamples = Math.round(pan * sr * 0.00065);
  const amp = cfg.whistleAmp * rng.range(0.65, 1.25);

  const twoPiOverSr = (2 * Math.PI) / sr;
  let phase = rng.range(0, Math.PI * 2);
  for (let k = 0; k < len; k++) {
    const u = k * invLen;
    const pitchContour = 0.9 + 0.16 * Math.sin(Math.PI * Math.pow(u, 0.65));
    const vib = 1 + 0.011 * Math.sin(k * twoPiOverSr * vibHz);
    phase += baseHz * pitchContour * vib * twoPiOverSr;
    const env = Math.sin(Math.PI * u) * Math.pow(Math.sin(Math.PI * u), 0.45);
    const tone = (Math.sin(phase) + 0.06 * Math.sin(phase * 2) + 0.025 * rng.nextBipolar()) * env * amp;
    const iL = (startIdx + k) % length;
    const iR = (startIdx + k + itdSamples + length) % length;
    left[iL] += tone * gainL;
    right[iR] += tone * gainR;
  }
}

function finalizeConcertCrowdBuffer(
  left: Float32Array<ArrayBuffer>,
  right: Float32Array<ArrayBuffer>,
  length: number,
  sr: number,
  venue: ConcertVenueId,
  cfg: HumanCrowdVenueConfig
): ConcertCrowdBufferResult {
  const outChannels = [left, right];
  const warmSamples = Math.min(256, length);

  // Wrap-primed circular venue spectral shaping ensures seamless loop boundary + zero HF wind hiss
  for (let ch = 0; ch < 2; ch++) {
    const dst = outChannels[ch];
    const postHp = new BiquadFilterState(designBiquad('highpass', cfg.postHpHz, sr, Math.SQRT1_2));
    const postLp = new BiquadFilterState(designBiquad('lowpass', cfg.postLpHz, sr, Math.SQRT1_2));
    for (let i = length - warmSamples; i < length; i++) {
      postLp.process(postHp.process(dst[i]));
    }
    for (let i = 0; i < length; i++) {
      dst[i] = postLp.process(postHp.process(dst[i]));
    }
  }

  let sumSq = 0;
  for (let ch = 0; ch < 2; ch++) {
    const dst = outChannels[ch];
    let mean = 0;
    for (let i = 0; i < length; i++) mean += dst[i];
    mean /= length;
    for (let i = 0; i < length; i++) {
      const centered = dst[i] - mean;
      dst[i] = centered;
      sumSq += centered * centered;
    }
  }

  const rawRms = Math.sqrt(sumSq / (2 * length));
  const targetRms = 0.162;
  const scale = rawRms > 1e-8 ? targetRms / rawRms : 1;
  const peakCeiling = 0.72;

  for (let i = 0; i < length; i++) {
    // Transparent soft-ceiling protects against multi-clap/cheer peaks while preserving organic dynamics
    left[i] = peakCeiling * Math.tanh((left[i] * scale) / peakCeiling);
    right[i] = peakCeiling * Math.tanh((right[i] * scale) / peakCeiling);
  }

  // Strip any residual DC introduced by asymmetric transient soft-clipping
  let postMeanL = 0;
  let postMeanR = 0;
  for (let i = 0; i < length; i++) {
    postMeanL += left[i];
    postMeanR += right[i];
  }
  postMeanL /= length;
  postMeanR /= length;

  let peak = 0;
  let finalSq = 0;
  let dot = 0;
  let eL = 0;
  let eR = 0;
  for (let i = 0; i < length; i++) {
    const l = left[i] - postMeanL;
    const r = right[i] - postMeanR;
    left[i] = l;
    right[i] = r;
    const aL = Math.abs(l);
    const aR = Math.abs(r);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
    finalSq += l * l + r * r;
    dot += l * r;
    eL += l * l;
    eR += r * r;
  }

  const rms = Math.sqrt(finalSq / (2 * length));
  const stereoCorrelation = dot / Math.sqrt(Math.max(1e-12, eL * eR));
  const loopSeamDelta = Math.max(
    Math.abs(left[length - 1] - left[0]),
    Math.abs(right[length - 1] - right[0])
  );

  return {
    venue,
    left,
    right,
    sampleRate: sr,
    durationSec: length / sr,
    peak,
    rms,
    loopSeamDelta,
    stereoCorrelation,
  };
}

/**
 * Time-sliced non-blocking 14-second stereo concert crowd generator built from real human vocal-cord
 * glottal-harmonic cheers, rhythmic dual-palm applause bursts, restrained cheer whistles, and an
 * ultra-subtle <520Hz warm hall body floor (cutting continuous broadband wind/pink hiss by >85%):
 * - `livehouse`: close-mic intimate 650-person cheers, crisp punchy dual-palm claps & bright energy
 * - `arena`:     18,000-person enclosed dome vocal chorus, dome-reflected shouts & rhythmic applause
 * - `stadium`:   70,000-person SoFi rolling wave cheers, deep male/choir bowl roar & wide applause
 *
 * Defaults to `venue = 'arena'` when omitted for 100% backward compatibility.
 */
export async function synthesizeConcertCrowdSamplesAsync(
  sampleRate = 32000,
  options: ConcertSynthesisOptions = {}
): Promise<ConcertCrowdBufferResult> {
  const venue: ConcertVenueId = isConcertVenueId(options.venue)
    ? options.venue
    : 'arena';
  const spec = CONCERT_VENUE_SPECS[venue];
  const cfg = HUMAN_CROWD_VENUE_CONFIGS[venue];
  const nativeSr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 32000;
  const sr = Math.max(16000, Math.min(nativeSr, CONCERT_CROWD_MAX_SAMPLE_RATE));
  const durationSec = CONCERT_CROWD_DURATION_SEC;
  const length = Math.max(4096, Math.floor(sr * durationSec));
  const fadeSamples = Math.min(Math.floor(sr * 0.45), Math.floor(length / 6));
  const allowYield = options.allowYield !== false;
  const sliceBudgetMs = Math.max(
    0.5,
    options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS
  );

  const left = new Float32Array(new ArrayBuffer(length * 4));
  const right = new Float32Array(new ArrayBuffer(length * 4));
  const baseSeed = options.seed ?? spec.crowdSeedSalt;

  let sliceStart = nowPerfMs();

  // Layer 1: Ultra-subtle low-frequency warm hall murmur (<520Hz only — zero broadband wind hiss!)
  renderWarmHallFloorChannel(left, length, fadeSamples, sr, venue, cfg, baseSeed, 0);
  if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
    await yieldSlice();
    sliceStart = nowPerfMs();
  }
  renderWarmHallFloorChannel(right, length, fadeSamples, sr, venue, cfg, baseSeed, 1);
  if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
    await yieldSlice();
    sliceStart = nowPerfMs();
  }

  // Organic crowd wave centers shared across voices, claps & whistles for natural swell surges
  const waveRng = new XorShift32((baseSeed ^ 0x3c6ef372) | 1);
  const waveCount = venue === 'livehouse' ? 14 : venue === 'arena' ? 10 : 7;
  const waveCenters = new Float32Array(waveCount);
  for (let w = 0; w < waveCount; w++) {
    waveCenters[w] = ((w + waveRng.range(0.15, 0.85)) / waveCount) * length;
  }

  // Layer 2: Multi-voice human glottal-harmonic cheer choir ("Woooo~!" / "Yeahhh!" / "哇——！")
  const voiceRng = new XorShift32((baseSeed ^ 0x517cc1b7) | 1);
  for (let v = 0; v < cfg.voiceCount; v++) {
    renderHumanCheerVoiceEvent(left, right, length, sr, venue, cfg, voiceRng, waveCenters, v);
    if (allowYield && (v & 3) === 3 && nowPerfMs() - sliceStart >= sliceBudgetMs) {
      await yieldSlice();
      sliceStart = nowPerfMs();
    }
  }

  // Layer 3: Realistic rhythmic dual-palm applause bursts (950Hz palm cavity + 2400Hz crisp slap)
  const clapRng = new XorShift32((baseSeed ^ 0x4b9d2e77) | 1);
  for (let b = 0; b < cfg.clapBurstCount; b++) {
    renderDualPalmClapBurst(left, right, length, sr, venue, cfg, clapRng, waveCenters, b);
    if (allowYield && (b & 7) === 7 && nowPerfMs() - sliceStart >= sliceBudgetMs) {
      await yieldSlice();
      sliceStart = nowPerfMs();
    }
  }

  // Layer 4: Restrained authentic stadium/venue cheer whistles
  const whistleRng = new XorShift32((baseSeed ^ 0x85ebca6b) | 1);
  for (let w = 0; w < cfg.whistleCount; w++) {
    renderCheerWhistleEvent(left, right, length, sr, cfg, whistleRng, waveCenters, w);
  }

  if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
    await yieldSlice();
  }

  return finalizeConcertCrowdBuffer(left, right, length, sr, venue, cfg);
}

/**
 * Synchronous convenience wrapper for deterministic offline unit testing of venue crowd textures.
 * Produces bit-for-bit identical output to `synthesizeConcertCrowdSamplesAsync`.
 */
export function synthesizeConcertCrowdSamples(
  sampleRate = 32000,
  options: Omit<ConcertSynthesisOptions, 'allowYield'> = {}
): ConcertCrowdBufferResult {
  const venue: ConcertVenueId = isConcertVenueId(options.venue)
    ? options.venue
    : 'arena';
  const spec = CONCERT_VENUE_SPECS[venue];
  const cfg = HUMAN_CROWD_VENUE_CONFIGS[venue];
  const nativeSr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 32000;
  const sr = Math.max(16000, Math.min(nativeSr, CONCERT_CROWD_MAX_SAMPLE_RATE));
  const durationSec = CONCERT_CROWD_DURATION_SEC;
  const length = Math.max(4096, Math.floor(sr * durationSec));
  const fadeSamples = Math.min(Math.floor(sr * 0.45), Math.floor(length / 6));

  const left = new Float32Array(new ArrayBuffer(length * 4));
  const right = new Float32Array(new ArrayBuffer(length * 4));
  const baseSeed = options.seed ?? spec.crowdSeedSalt;

  renderWarmHallFloorChannel(left, length, fadeSamples, sr, venue, cfg, baseSeed, 0);
  renderWarmHallFloorChannel(right, length, fadeSamples, sr, venue, cfg, baseSeed, 1);

  const waveRng = new XorShift32((baseSeed ^ 0x3c6ef372) | 1);
  const waveCount = venue === 'livehouse' ? 14 : venue === 'arena' ? 10 : 7;
  const waveCenters = new Float32Array(waveCount);
  for (let w = 0; w < waveCount; w++) {
    waveCenters[w] = ((w + waveRng.range(0.15, 0.85)) / waveCount) * length;
  }

  const voiceRng = new XorShift32((baseSeed ^ 0x517cc1b7) | 1);
  for (let v = 0; v < cfg.voiceCount; v++) {
    renderHumanCheerVoiceEvent(left, right, length, sr, venue, cfg, voiceRng, waveCenters, v);
  }

  const clapRng = new XorShift32((baseSeed ^ 0x4b9d2e77) | 1);
  for (let b = 0; b < cfg.clapBurstCount; b++) {
    renderDualPalmClapBurst(left, right, length, sr, venue, cfg, clapRng, waveCenters, b);
  }

  const whistleRng = new XorShift32((baseSeed ^ 0x85ebca6b) | 1);
  for (let w = 0; w < cfg.whistleCount; w++) {
    renderCheerWhistleEvent(left, right, length, sr, cfg, whistleRng, waveCenters, w);
  }

  return finalizeConcertCrowdBuffer(left, right, length, sr, venue, cfg);
}

// ---------------------------------------------------------------------------
// 7. Real-Time Dynamic Vocal-Clearing Reverb Ducker & Hushed-to-Climax Crowd Engine
// ---------------------------------------------------------------------------

/**
 * Step the real-time Transient-Differential Vocal-Clearing Reverb Ducker (active in `imax-film`):
 * - Tracks a fast transient envelope (~25ms attack / ~90ms release, catching vocal consonants & snare hits)
 *   alongside a slow phrase envelope (~320ms attack / ~650ms release, tracking current section loudness).
 * - On rapid syllable / drum transient peaks (`fastEnv > phraseEnv + delta`): crisply ducks reverb
 *   -2.0..-3.2 dB (0.70..0.79x) so every word and drum hit stays laser-clear and unmuddied.
 * - On sustained high-energy chorus climaxes (`fastEnv ≈ phraseEnv` at high energy): NEVER squashes the
 *   hall dry; naturally opens stereo IMAX wrap to `chorusSwellGain` (1.02..1.09x) for huge stadium grandeur!
 * - On phrase endings / breath gaps (`phraseEnv - fastEnv > bloomThreshold`): smoothly blossoms within ~180ms
 *   up to `bloomPeakGain` (1.14..1.22x) so vocal tails shimmer cleanly across the starry SoFi canopy without overloading!
 */
export function stepConcertReverbDucker(
  state: ConcertReverbDuckerState,
  rawDryEnergyNorm: number,
  ducker: ConcertReverbDuckerParams,
  dtSec = 0.04
): ConcertReverbDuckerState {
  const energy = clampRange(Number.isFinite(rawDryEnergyNorm) ? rawDryEnergyNorm : 0, 0, 1);
  const dt = clampRange(Number.isFinite(dtSec) ? dtSec : 0.04, 0.008, 0.5);

  if (!ducker.enabled) {
    return {
      fastEnergy: energy,
      phraseEnergy: energy,
      reverbGainMult: 1,
      echoGainMult: 1,
    };
  }

  const curFast = clampRange(Number.isFinite(state.fastEnergy) ? state.fastEnergy : 0, 0, 1);
  const curPhrase = clampRange(Number.isFinite(state.phraseEnergy) ? state.phraseEnergy : 0, 0, 1);
  const chorusSwellGain = clampRange(
    Number.isFinite(ducker.chorusSwellGain) ? ducker.chorusSwellGain : 1,
    1.0,
    1.2
  );
  const curMult = clampRange(
    Number.isFinite(state.reverbGainMult) ? state.reverbGainMult : 1,
    0.5,
    1.45
  );

  // Dual envelope trackers: fast (~25ms atk / ~90ms rel) vs slow phrase (~320ms atk / ~650ms rel)
  const fastTau = energy >= curFast ? 0.025 : 0.09;
  const nextFast = clampRange(
    curFast + (energy - curFast) * (1 - Math.exp(-dt / fastTau)),
    0,
    1
  );

  const phraseTau = energy >= curPhrase ? 0.32 : 0.65;
  const nextPhrase = clampRange(
    curPhrase + (energy - curPhrase) * (1 - Math.exp(-dt / phraseTau)),
    0,
    1
  );

  // 1) Transient syllable/drum differential excess -> crisp vocal-clearing duck (0.70..0.79)
  const transientDelta = 0.055;
  const transientRaw = clampRange(
    (nextFast - nextPhrase - transientDelta) / 0.26,
    0,
    1
  );
  const transientSmooth = transientRaw * transientRaw * (3 - 2 * transientRaw);
  const signalActivity = clampRange((nextFast - 0.08) / 0.2, 0, 1);
  const duckFactor = transientSmooth * signalActivity;

  // 2) Sustained high-energy chorus climax (fast ≈ phrase & high loudness) -> majestic IMAX swell (1.02..1.14x)
  const sustainedLevel = clampRange((Math.min(nextFast, nextPhrase) - 0.38) / 0.44, 0, 1);
  const sustainedSmooth = sustainedLevel * sustainedLevel * (3 - 2 * sustainedLevel);
  const phraseStability = 1 - clampRange(Math.abs(nextFast - nextPhrase) / 0.24, 0, 1);
  const chorusSwellFactor = sustainedSmooth * (0.42 + 0.58 * phraseStability);

  // 3) Phrase-ending / breath gap (phraseEnv - fastEnv > bloomThreshold) -> 180ms starry canopy bloom (1.26..1.40x)
  const bloomThreshold = 0.09;
  const dropRaw = clampRange(
    (nextPhrase - nextFast - bloomThreshold) / 0.28,
    0,
    1
  );
  const dropSmooth = dropRaw * dropRaw * (3 - 2 * dropRaw);
  const phraseMemory = clampRange((nextPhrase - 0.14) / 0.28, 0, 1);
  const bloomFactor = dropSmooth * phraseMemory;

  // Smooth unified target blend across idle / chorus swell / phrase-tail bloom / transient duck
  const chorusTarget = 1 + (chorusSwellGain - 1) * chorusSwellFactor;
  const nonDuckedTarget =
    chorusTarget + (ducker.bloomPeakGain - chorusTarget) * bloomFactor;
  const targetMult =
    nonDuckedTarget - (nonDuckedTarget - ducker.duckFloorGain) * duckFactor;

  const baseAttack = clampRange(ducker.attackSec, 0.015, 0.12);
  const baseRelease = clampRange(ducker.releaseSec, 0.12, 0.3);
  const multTau =
    targetMult < curMult
      ? duckFactor > 0.15
        ? baseAttack
        : baseRelease * 1.15
      : bloomFactor > 0.2
        ? baseRelease * 0.52
        : baseRelease * 0.95;

  const nextReverbMult = clampRange(
    curMult + (targetMult - curMult) * (1 - Math.exp(-dt / multTau)),
    ducker.duckFloorGain,
    ducker.bloomPeakGain
  );
  const nextEchoMult = clampRange(
    1 + (nextReverbMult - 1) * clampRange(ducker.echoDuckDepth, 0, 1),
    0.68,
    1.4
  );

  return {
    fastEnergy: round3(nextFast),
    phraseEnergy: round3(nextPhrase),
    reverbGainMult: round3(nextReverbMult),
    echoGainMult: round3(nextEchoMult),
  };
}

/**
 * Asymmetric musical envelope follower for live crowd excitement:
 * responds crisply to chorus drops (~0.36s attack) and hushes gracefully into quiet bridges (~1.12s release).
 */
export function stepConcertCrowdEnvelope(
  currentEnergy: number,
  targetEnergy: number,
  dtSec = 0.125
): number {
  const cur = clampRange(Number.isFinite(currentEnergy) ? currentEnergy : 0, 0, 1);
  const tgt = clampRange(Number.isFinite(targetEnergy) ? targetEnergy : 0, 0, 1);
  const dt = clampRange(Number.isFinite(dtSec) ? dtSec : 0.125, 0.01, 1.0);
  const tau = tgt >= cur ? 0.36 : 1.12;
  const alpha = 1 - Math.exp(-dt / tau);
  return clampRange(cur + (tgt - cur) * alpha, 0, 1);
}

/**
 * Track both sustained musical excitement and sudden chorus-drop / beat-eruption surges
 * so quiet piano verses stay hushed while chorus entries erupt with roaring stadium cheers.
 */
export function stepConcertCrowdDynamicState(
  state: ConcertCrowdDynamicState,
  targetEnergy: number,
  dtSec = 0.125
): ConcertCrowdDynamicState {
  const tgt = clampRange(Number.isFinite(targetEnergy) ? targetEnergy : 0, 0, 1);
  const dt = clampRange(Number.isFinite(dtSec) ? dtSec : 0.125, 0.01, 1.0);

  const curSmoothed = clampRange(
    Number.isFinite(state.smoothedEnergy) ? state.smoothedEnergy : 0,
    0,
    1
  );
  const curBase = clampRange(
    Number.isFinite(state.baselineEnergy) ? state.baselineEnergy : 0,
    0,
    1
  );
  const curOnset = clampRange(
    Number.isFinite(state.onsetBoost) ? state.onsetBoost : 0,
    0,
    1
  );

  const nextSmoothed = stepConcertCrowdEnvelope(curSmoothed, tgt, dt);
  const baseTau = tgt >= curBase ? 2.6 : 1.8;
  const nextBase = clampRange(
    curBase + (tgt - curBase) * (1 - Math.exp(-dt / baseTau)),
    0,
    1
  );

  // Chorus drop / drum eruption detector: triggers strongly when loud energy leaps above recent verse baseline
  const positiveJump = Math.max(0, tgt - curBase);
  const rawOnset =
    clampRange((positiveJump - 0.15) / 0.42, 0, 1) *
    clampRange((tgt - 0.28) / 0.34, 0, 1);
  const onsetTau = rawOnset >= curOnset ? 0.14 : 1.65;
  const nextOnset = clampRange(
    curOnset + (rawOnset - curOnset) * (1 - Math.exp(-dt / onsetTau)),
    0,
    1
  );

  return {
    smoothedEnergy: round3(nextSmoothed),
    baselineEnergy: round3(nextBase),
    onsetBoost: round3(nextOnset),
  };
}

/**
 * Map live music short-term RMS [0..1] to normalized musical excitement energy [0..1]
 * (-34 dBFS quiet intro -> 0.0, -9 dBFS chorus climax -> 1.0).
 */
export function computeConcertMusicEnergyNorm(musicRms: number): number {
  if (!Number.isFinite(musicRms) || musicRms <= 1e-5) return 0;
  const dbfs = 20 * Math.log10(musicRms);
  const u = clampRange((dbfs + 34) / 25, 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * Compute final music-reactive venue crowd linear gain & dynamic LP brightness scale.
 * - Strictly 0 when paused, bypassed, concert mode disabled, or crowdLevel === 0.
 * - Hushed & breath-soft during quiet piano intros/verses (0.17x..0.22x + warm dimmed crowd LP).
 * - Erupts dramatically into roaring chorus climaxes & beat drops (1.85x..2.35x + bright open crowd LP).
 */
export function computeConcertCrowdReactiveGain(params: {
  crowdLevel: number;
  venue: ConcertVenueId;
  musicRms: number;
  active: boolean;
  /** Optional pre-smoothed energy norm [0..1] (overrides raw RMS conversion if supplied) */
  smoothedEnergyNorm?: number;
  /** Optional elevation gain scale from 2D seat telemetry (default 1.0) */
  elevationGainScale?: number;
  /** Optional chorus-drop / beat-eruption transient boost [0..1] */
  onsetBoost?: number;
  /** Optional acoustic profile for subtle audience proximity balance */
  profile?: ConcertAcousticProfile;
}): ConcertCrowdReactiveResult {
  const level = clampConcertUnit(params.crowdLevel, 0);
  if (!params.active || level <= 0.001) {
    return { gain: 0, surgeMultiplier: 1, energyNorm: 0, lpCutoffScale: 0.45 };
  }

  const spec = CONCERT_VENUE_SPECS[params.venue];
  const energyNorm =
    typeof params.smoothedEnergyNorm === 'number' &&
    Number.isFinite(params.smoothedEnergyNorm)
      ? clampRange(params.smoothedEnergyNorm, 0, 1)
      : computeConcertMusicEnergyNorm(params.musicRms);
  const onset =
    typeof params.onsetBoost === 'number' && Number.isFinite(params.onsetBoost)
      ? clampRange(params.onsetBoost, 0, 1)
      : 0;

  // Dramatic concert dynamics: hushed expectant silence at quiet intros -> roaring eruption at chorus drops!
  const baseQuietFloor =
    params.venue === 'livehouse' ? 0.22 : params.venue === 'arena' ? 0.19 : 0.17;
  const quietFloor =
    params.profile === 'fancam-live' ? round3(baseQuietFloor * 0.9) : baseQuietFloor;
  const energyCurve = Math.pow(energyNorm, 1.45);
  const baseOnsetSpan =
    params.venue === 'stadium' ? 0.34 : params.venue === 'arena' ? 0.3 : 0.26;
  const onsetSpan =
    params.profile === 'fancam-live' ? baseOnsetSpan * 1.14 : baseOnsetSpan;
  const maxSurgeCap = params.profile === 'fancam-live' ? 2.4 : 2.35;
  const rawSurge =
    quietFloor +
    (spec.crowdMaxSurge - quietFloor) * energyCurve +
    onset * onsetSpan * (0.35 + 0.65 * energyNorm);
  const surgeMultiplier = round3(clampRange(rawSurge, quietFloor, maxSurgeCap));

  // Dynamic crowd LP dims warmly in quiet verses (zero air-hiss distraction) and blooms bright on chorus cheer!
  const lpCutoffScale = round3(
    clampRange(0.42 + 0.64 * Math.pow(energyNorm, 0.85) + 0.14 * onset, 0.42, 1.18)
  );

  const elevScale =
    typeof params.elevationGainScale === 'number' &&
    Number.isFinite(params.elevationGainScale)
      ? clampRange(params.elevationGainScale, 0.7, 1.3)
      : 1;
  const profileScale =
    params.profile === 'fancam-live'
      ? 1.16
      : params.profile === 'imax-film'
        ? 0.96
        : 1.0;
  const baseGain = Math.pow(level, 1.32) * spec.crowdScale * elevScale * profileScale;
  const gain = Math.min(0.72, baseGain * surgeMultiplier);

  return {
    gain,
    surgeMultiplier,
    energyNorm: round3(energyNorm),
    lpCutoffScale,
  };
}
