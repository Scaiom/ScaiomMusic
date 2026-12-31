import {
  CONCERT_ACOUSTIC_PROFILES,
  CONCERT_CROWD_DURATION_SEC,
  CONCERT_MODE_DEFAULTS,
  CONCERT_SPEED_OF_SOUND_MPS,
  CONCERT_VENUES,
  computeConcertCrowdReactiveGain,
  computeConcertDspParams,
  computeConcertMusicEnergyNorm,
  computeConcertPaResponseDb,
  computeWoodworthItdSec,
  estimateConcertStageDistanceMeters,
  formatConcertSeatLabel,
  isConcertAcousticProfile,
  isConcertVenueId,
  measureImpulseAcousticMetrics,
  normalizeConcertSettings,
  stepConcertCrowdDynamicState,
  stepConcertCrowdEnvelope,
  stepConcertReverbDucker,
  synthesizeConcertCrowdSamples,
  synthesizeConcertCrowdSamplesAsync,
  synthesizeConcertVenueImpulseAsync,
  synthesizeConcertVenueImpulseSamples,
  type ConcertAcousticProfile,
  type ConcertSeatTelemetry,
  type ConcertVenueId,
} from './concertModeEngine.ts';
import { getVenueSections } from './concertSeatGeometry.ts';
import { ConcertWebAudioSubgraph } from './concertWebAudioGraph.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

function assertNear(
  actual: number,
  expected: number,
  eps: number,
  label: string
): void {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
    throw new Error(
      `[FAIL] ${label}: expected ${expected.toFixed(5)} +/- ${eps}, got ${actual}`
    );
  }
}

function measureBandMag(
  samples: Float32Array,
  sampleRate: number,
  freqHz: number,
  maxSamples = samples.length
): number {
  const len = Math.min(samples.length, maxSamples);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  let c = 1;
  let s = 0;
  let re = 0;
  let im = 0;
  for (let i = 0; i < len; i++) {
    const v = samples[i];
    re += v * c;
    im -= v * s;
    const nc = c * cosW - s * sinW;
    s = s * cosW + c * sinW;
    c = nc;
  }
  return Math.sqrt(re * re + im * im) / Math.sqrt(Math.max(1, len));
}

/** Measure local close-mic clap transient punch (99th percentile ratio of 8ms RMS to surrounding 400ms local RMS) */
function measureTransientSpikiness(samples: Float32Array, sampleRate: number): number {
  const shortWin = Math.max(64, Math.floor(sampleRate * 0.008));
  const macroBlocks = 50; // 50 * 8ms = 400ms local baseline (isolates claps from slow 14s stadium wave)
  const blockRms: number[] = [];
  for (let i = 0; i + shortWin <= samples.length; i += shortWin) {
    let sq = 0;
    for (let k = 0; k < shortWin; k++) {
      const v = samples[i + k];
      sq += v * v;
    }
    blockRms.push(Math.sqrt(sq / shortWin));
  }
  const ratios: number[] = [];
  for (let b = 0; b < blockRms.length; b++) {
    const start = Math.max(0, b - Math.floor(macroBlocks / 2));
    const end = Math.min(blockRms.length, start + macroBlocks);
    let localSq = 0;
    for (let j = start; j < end; j++) localSq += blockRms[j] * blockRms[j];
    const localRms = Math.sqrt(localSq / Math.max(1, end - start));
    ratios.push(blockRms[b] / Math.max(1e-9, localRms));
  }
  ratios.sort((a, b) => a - b);
  return ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.99))];
}

export async function runConcertModeEngineTests(): Promise<{ passed: number }> {
  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running deep 7-stage concertModeEngine unit tests...');

  await test('1. defaults, validation, 2D seat normalization, SoFi metadata & stage distance scaling', () => {
    assert(CONCERT_SPEED_OF_SOUND_MPS === 343, 'speed of sound is 343 m/s');
    assert(CONCERT_VENUES.length === 3, 'three physical venues registered');
    assert(CONCERT_VENUES[2].name.includes('SoFi'), 'stadium venue reflects SoFi 360° identity');
    assert(CONCERT_MODE_DEFAULTS.enabled === false, 'concert mode defaults to off');
    assert(CONCERT_MODE_DEFAULTS.venue === 'stadium', 'SoFi stadium is default preferred venue');
    assert(CONCERT_MODE_DEFAULTS.profile === 'classic', 'classic is default preferred profile');
    assert(CONCERT_ACOUSTIC_PROFILES.length === 3, 'three acoustic profiles exported');
    assert(
      CONCERT_ACOUSTIC_PROFILES.map((p) => p.id).join(',') === 'classic,imax-film,fancam-live',
      'frozen acoustic profile ids match contract'
    );
    assert(
      isConcertAcousticProfile('classic') &&
        isConcertAcousticProfile('imax-film') &&
        isConcertAcousticProfile('fancam-live') &&
        !isConcertAcousticProfile('cinema') &&
        !isConcertAcousticProfile(null),
      'acoustic profile guard validates strictly'
    );
    assertNear(CONCERT_MODE_DEFAULTS.presence, 0.62, 1e-6, 'default presence is 62%');
    assertNear(CONCERT_MODE_DEFAULTS.bassPunch, 0.58, 1e-6, 'default bassPunch is 58%');
    assertNear(CONCERT_MODE_DEFAULTS.seatDistance, 0.38, 1e-6, 'default seatDistance is 38%');
    assertNear(CONCERT_MODE_DEFAULTS.crowdLevel, 0.2, 1e-6, 'default crowdLevel is 20%');

    assert(isConcertVenueId('livehouse') && isConcertVenueId('arena') && isConcertVenueId('stadium'), 'valid venues accepted');
    assert(!isConcertVenueId('bedroom') && !isConcertVenueId(null), 'invalid venues rejected');

    const normalized = normalizeConcertSettings({
      enabled: true,
      venue: 'invalid' as ConcertVenueId,
      profile: 'bad-profile' as ConcertAcousticProfile,
      presence: 1.8,
      bassPunch: -0.4,
      seatDistance: Number.NaN,
      crowdLevel: 0.42,
      seatX: -1.6,
      seatY: 0.55,
    });
    assert(normalized.venue === 'stadium', 'invalid venue falls back to stadium (SoFi)');
    assert(normalized.profile === 'classic', 'invalid profile falls back to classic');
    assert(
      normalizeConcertSettings({ profile: 'imax-film' }).profile === 'imax-film' &&
        normalizeConcertSettings({ profile: 'fancam-live' }).profile === 'fancam-live',
      'valid profiles preserved during normalization'
    );
    assertNear(normalized.presence, 1.0, 1e-6, 'presence clamps to 1');
    assertNear(normalized.bassPunch, 0.0, 1e-6, 'bassPunch clamps to 0');
    assertNear(normalized.seatDistance, 0.38, 1e-6, 'NaN seatDistance falls back to 0.38');
    assertNear(normalized.crowdLevel, 0.42, 1e-6, 'valid crowdLevel preserved');
    assertNear(normalized.seatX ?? 99, -1.0, 1e-6, 'seatX clamps to [-1, 1]');
    assertNear(normalized.seatY ?? 99, 0.55, 1e-6, 'valid seatY preserved');

    assert(formatConcertSeatLabel(0.0) === '前排 VIP', '0% is VIP front row');
    assert(formatConcertSeatLabel(0.24) === '内场前区', '24% is floor front');
    assert(formatConcertSeatLabel(0.38) === '内场黄金位', '38% default is golden floor seat');
    assert(formatConcertSeatLabel(0.65) === '看台前排', '65% is lower stand');
    assert(formatConcertSeatLabel(0.95) === '山顶看台', '95% is upper stand');

    assert(
      estimateConcertStageDistanceMeters('livehouse', 0.5) <
        estimateConcertStageDistanceMeters('arena', 0.5) &&
        estimateConcertStageDistanceMeters('arena', 0.5) <
          estimateConcertStageDistanceMeters('stadium', 0.5),
      'venue physical distance scales livehouse < arena < stadium'
    );
  });

  await test('2. strict 100% zero-loss, zero-phase bypass when disabled or masterBypassed', () => {
    const offParams = computeConcertDspParams({ enabled: false, venue: 'stadium', presence: 1, bassPunch: 1, crowdLevel: 1, seatX: 0.7, seatY: -0.5 }, false);
    const bypassedParams = computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 1, bassPunch: 1, crowdLevel: 1, seatX: 0.7, seatY: -0.5 }, true);

    for (const [label, p] of [
      ['disabled', offParams],
      ['masterBypassed', bypassedParams],
    ] as const) {
      assert(p.active === false, `${label}: active is false`);
      assert(p.bypassGain === 1 && p.activeGain === 0, `${label}: strict 1/0 parallel wire bypass`);
      assert(
        p.pa.subWallDb === 0 &&
          p.pa.chestBodyDb === 0 &&
          p.pa.mudCutDb === 0 &&
          p.pa.hornPresenceDb === 0 &&
          p.pa.delayRingActive === false &&
          p.pa.delayRingPresenceDb === 0 &&
          p.pa.airAbsorptionDb === 0 &&
          p.pa.warmthDrive === 0,
        `${label}: all PA filters, delay-ring & saturation strictly flat`
      );
      assert(p.pa.headroomLinear === 1 && p.pa.headroomDb === 0, `${label}: zero headroom attenuation`);
      assert(
        p.binaural.subAnchorCrossoverHz === 145 &&
          p.binaural.subCoreIldGainLeft === 1 &&
          p.binaural.subCoreIldGainRight === 1 &&
          p.binaural.woodworthItdSec === 0 &&
          p.binaural.haasLeadSec === 0 &&
          p.binaural.headShadowFreqHz === 2400 &&
          p.binaural.headShadowLeftDb === 0 &&
          p.binaural.headShadowRightDb === 0 &&
          p.binaural.headShadowLpLeftHz === 20000 &&
          p.binaural.headShadowLpRightHz === 20000 &&
          p.binaural.stageMatrixLtoL === 1 &&
          p.binaural.stageMatrixRtoL === 0 &&
          p.binaural.stageMatrixRtoR === 1 &&
          p.binaural.stageMatrixLtoR === 0 &&
          p.binaural.pinnaConchaDb === 0 &&
          p.binaural.pinnaNotchDb === 0 &&
          p.binaural.floorBounceGain === 0 &&
          p.binaural.crossPaGainLtoR === 0 &&
          p.binaural.crossPaGainRtoL === 0,
        `${label}: binaural stage completely transparent`
      );
      assert(
        p.earlyReflections.leftWallGainL === 0 &&
          p.earlyReflections.rightWallGainR === 0 &&
          p.earlyReflections.rearWallGain === 0 &&
          p.earlyReflections.rearWallGainL === 0 &&
          p.earlyReflections.rearWallGainR === 0 &&
          p.earlyReflections.canopyGain === 0 &&
          p.earlyReflections.canopyGainL === 0 &&
          p.earlyReflections.canopyGainR === 0,
        `${label}: 2D early reflections muted`
      );
      assert(
        p.slapback.mixGain === 0 &&
          p.slapback.mixGainLeft === 0 &&
          p.slapback.mixGainRight === 0 &&
          p.slapback.feedback === 0,
        `${label}: slapback muted`
      );
      assert(
        p.stadiumEcho.enabled === false &&
          p.stadiumEcho.mixGain === 0 &&
          p.stadiumEcho.mixGainLeft === 0 &&
          p.stadiumEcho.mixGainRight === 0 &&
          p.stadiumEcho.feedback === 0,
        `${label}: stadium echo muted`
      );
      assert(
        p.reverb.wetGain === 0 &&
          p.reverb.wetGainLeft === 0 &&
          p.reverb.wetGainRight === 0 &&
          p.reverb.wetPanGainLeft === 1 &&
          p.reverb.wetPanGainRight === 1 &&
          p.reverb.extraPreDelaySec === 0,
        `${label}: reverb muted`
      );
      assert(p.crowd.enabled === false && p.crowd.level === 0, `${label}: crowd muted`);
      assert(
        p.reverbDucker.enabled === false &&
          p.reverbDucker.duckFloorGain === 1 &&
          p.reverbDucker.chorusSwellGain === 1 &&
          p.reverbDucker.bloomPeakGain === 1,
        `${label}: reverb ducker strictly bypassed`
      );
      for (const f of [20, 46, 58, 120, 265, 1000, 2850, 8000, 14000]) {
        assert(computeConcertPaResponseDb(p, f) === 0, `${label}: PA curve strictly 0dB at ${f}Hz`);
      }
    }

    // Verify true bypass holds equally for 'imax-film' and 'fancam-live' profiles
    for (const profile of ['imax-film', 'fancam-live'] as ConcertAcousticProfile[]) {
      const bp = computeConcertDspParams(
        { enabled: true, venue: 'stadium', profile, presence: 1, bassPunch: 1, crowdLevel: 1 },
        true
      );
      assert(
        bp.active === false &&
          bp.profile === profile &&
          bp.bypassGain === 1 &&
          bp.activeGain === 0 &&
          bp.reverbDucker.enabled === false &&
          computeConcertPaResponseDb(bp, 3650) === 0,
        `${profile}: masterBypassed guarantees strict 100% zero-loss true bypass`
      );
    }
  });

  await test('3. Stage 1 FOH Anti-Boxiness (310..350Hz), 10.5kHz Live Air Sheen, Oculus 500-Level Clarity & Spacious Stage Width (>=1.30)', () => {
    const lhFront = computeConcertDspParams({ enabled: true, venue: 'livehouse', bassPunch: 0.7, presence: 0.65, seatDistance: 0.12 });
    const arMid = computeConcertDspParams({ enabled: true, venue: 'arena', bassPunch: 0.6, presence: 0.65, seatDistance: 0.38 });

    const makeSoFiTelem = (seatDistance: number, elevationNorm: number, paOffAxisNorm: number): ConcertSeatTelemetry => ({
      venue: 'stadium',
      seatX: 0,
      seatY: 0.15 + seatDistance * 0.7,
      seatDistance,
      stageDistanceMeters: 14 + seatDistance * 108,
      compassAngleDeg: 0,
      binauralAzimuthDeg: 0,
      paOffAxisNorm,
      tier: seatDistance < 0.2 ? 'pit' : seatDistance > 0.75 ? 'upper-stand' : 'lower-bowl',
      elevationNorm,
      wallAsymmetry: 0,
      leftBoundaryMeters: 105,
      rightBoundaryMeters: 105,
      rearBoundaryMeters: 140 - seatDistance * 90,
      canopyHeightMeters: 55 - elevationNorm * 35,
      sectionId: seatDistance < 0.2 ? 'sofi-vip' : 'sofi-500-top',
      sectionName: seatDistance < 0.2 ? 'SoFi VIP' : 'SoFi 500 山顶',
      compassLabel: '正南',
    });

    const stVip = computeConcertDspParams(
      { enabled: true, venue: 'stadium', bassPunch: 0.65, presence: 0.65 },
      false,
      makeSoFiTelem(0.0, 0.0, 0.0)
    );
    const stMid = computeConcertDspParams(
      { enabled: true, venue: 'stadium', bassPunch: 0.65, presence: 0.65 },
      false,
      makeSoFiTelem(0.36, 0.25, 0.2)
    );
    const stCanopy = computeConcertDspParams(
      { enabled: true, venue: 'stadium', bassPunch: 0.65, presence: 0.65 },
      false,
      makeSoFiTelem(1.0, 1.0, 0.85)
    );

    // Distinct sub-bass frequencies & voicing across 3 venues + near-field 115Hz chest snap (fading cleanly >0.35)
    assert(lhFront.pa.subWallHz > arMid.pa.subWallHz && arMid.pa.subWallHz > stVip.pa.subWallHz, 'venue sub frequencies descend livehouse > arena > stadium');
    assert(lhFront.pa.subWallHz >= 55 && lhFront.pa.subWallHz <= 58, `livehouse sub wall ~57Hz (got ${lhFront.pa.subWallHz}Hz)`);
    assert(lhFront.pa.subWallDb >= 5.5 && lhFront.pa.subWallDb <= 9.5, `livehouse near sub punch in +5.5..+9.5dB (got ${lhFront.pa.subWallDb})`);
    assert(lhFront.pa.chestBodyDb >= 0.7 && lhFront.pa.chestBodyDb <= 1.5, `livehouse near-field 115Hz chest snap in +0.7..+1.5dB (got ${lhFront.pa.chestBodyDb}dB)`);
    assert(lhFront.pa.hornPresenceHz === 2600 && lhFront.pa.hornPresenceDb >= 2.8 && lhFront.pa.hornPresenceDb <= 3.9, `livehouse 2600Hz near horn bite in +2.8..+3.9dB (got ${lhFront.pa.hornPresenceDb})`);

    // Surgical FOH Anti-Boxiness Scoop in 310..350Hz (-2.5..-4.2dB, Q=1.05) across all 3 venues
    for (const [label, p] of [
      ['livehouse', lhFront],
      ['arena', arMid],
      ['stadium', stVip],
    ] as const) {
      assert(
        p.pa.mudCutHz >= 310 && p.pa.mudCutHz <= 350 && p.pa.mudCutQ === 1.05,
        `${label}: FOH anti-boxiness scoop centered in 310..350Hz @ Q=1.05 (got ${p.pa.mudCutHz}Hz, Q=${p.pa.mudCutQ})`
      );
      assert(
        p.pa.mudCutDb <= -2.5 && p.pa.mudCutDb >= -4.2,
        `${label}: anti-boxiness cut in -2.5..-4.2dB (got ${p.pa.mudCutDb}dB)`
      );
      assert(
        p.pa.chestBodyDb >= 0 && p.pa.chestBodyDb <= 1.5,
        `${label}: 115Hz chestBody cleanly bounded in 0..+1.5dB (got ${p.pa.chestBodyDb}dB)`
      );
    }

    assert(arMid.pa.hornPresenceHz === 3150, 'arena 3150Hz clear vocal throw active');
    assert(stVip.pa.subWallHz === 48 && stVip.pa.subWallDb >= 6.5 && stVip.pa.subWallDb <= 9.0, `SoFi VIP 48Hz sub slam in +6.5..+9.0dB (got ${stVip.pa.subWallDb})`);
    assert(
      stVip.pa.chestBodyDb >= 1.0 &&
        stCanopy.pa.chestBodyHz >= 175 &&
        stCanopy.pa.chestBodyHz <= 205 &&
        stCanopy.pa.chestBodyDb <= -2.0,
      `SoFi 115Hz near chest punch (${stVip.pa.chestBodyDb}dB) transitions to far-field open-air de-proximity at 500 canopy (${stCanopy.pa.chestBodyHz}Hz ${stCanopy.pa.chestBodyDb}dB)`
    );
    assert(stCanopy.pa.subWallQ < stVip.pa.subWallQ - 0.12 && stCanopy.pa.subWallHz < stVip.pa.subWallHz - 3, 'SoFi sub broadens & deepens into stadium ground-wave at 500 canopy');

    // 10.5kHz Live Air Sheen -> Authentic ISO 9613-1 100m Night-Air HF Absorption (strictly monotonic Front > Mid > Back!)
    assert(lhFront.pa.airAbsorptionHz === 10500 && arMid.pa.airAbsorptionHz === 10500 && stVip.pa.airAbsorptionHz === 10500, 'all venues apply 10.5kHz live air sheen shelf');
    const stVip105 = computeConcertPaResponseDb(stVip, 10500);
    const stMid105 = computeConcertPaResponseDb(stMid, 10500);
    const stCanopy105 = computeConcertPaResponseDb(stCanopy, 10500);
    assert(stVip105 >= 1.9 && stVip105 <= 2.6, `SoFi VIP 10.5kHz near air sheen ~+2.2dB (got ${stVip105.toFixed(2)}dB)`);
    assert(stMid105 >= 0.0 && stMid105 <= 1.1, `SoFi mid-bowl 10.5kHz natural transition ~+0.5dB (got ${stMid105.toFixed(2)}dB)`);
    assert(stCanopy105 >= -8.5 && stCanopy105 <= -5.0, `SoFi 500 canopy 10.5kHz authentic 100m air absorption (got ${stCanopy105.toFixed(2)}dB)`);

    // SoFi 500-level Oculus / Canopy Delay-Ring: keeps 2k..4.2kHz horn throw crystal-clear (+1.1dB+ @ 3.3kHz) WITHOUT inverting brighter than Front!
    assert(stVip.pa.delayRingActive === false && stCanopy.pa.delayRingActive === true, 'Oculus delay ring engages on upper 500-level canopy');
    const stVip3300 = computeConcertPaResponseDb(stVip, 3300);
    const stMid3300 = computeConcertPaResponseDb(stMid, 3300);
    const stCanopy3300 = computeConcertPaResponseDb(stCanopy, 3300);
    assert(
      stVip3300 > stMid3300 && stMid3300 > stCanopy3300 && stCanopy3300 >= 1.1,
      `SoFi 3.3kHz horn clarity monotonically softens with distance without ever getting muffled (${stVip3300.toFixed(2)} > ${stMid3300.toFixed(2)} > ${stCanopy3300.toFixed(2)} >= +1.1dB)`
    );
    assert(stCanopy.pa.offAxisLpHz >= 8600 && stCanopy.pa.offAxisLpHz <= 9600, `SoFi 500 offAxisLpHz settles smoothly into authentic 8.6..9.6kHz far-field PA bandwidth (got ${stCanopy.pa.offAxisLpHz}Hz)`);

    for (const vocalHz of [2000, 2900, 4200]) {
      const db = computeConcertPaResponseDb(stCanopy, vocalHz);
      assert(
        db > 0.5,
        `SoFi 500 Canopy preserves crystal-clear positive PA horn vocal throw at ${vocalHz}Hz (got ${db.toFixed(2)}dB)`
      );
    }
    const stCanopy11k = computeConcertPaResponseDb(stCanopy, 11000);
    const stVip11k = computeConcertPaResponseDb(stVip, 11000);
    const stCanopy14k = computeConcertPaResponseDb(stCanopy, 14000);
    const stVip14k = computeConcertPaResponseDb(stVip, 14000);
    assert(
      stCanopy11k < stVip11k - 7.0 && stCanopy14k < stVip14k - 10.0,
      `SoFi 500 Canopy transitions cleanly from VIP live air sheen to authentic 100m night-air HF rolloff (11k: ${stVip11k.toFixed(2)}->${stCanopy11k.toFixed(2)}dB, 14k: ${stVip14k.toFixed(2)}->${stCanopy14k.toFixed(2)}dB)`
    );

    // Direct Stage Angular Perspective Convergence (VIP 1.85..1.92 -> 500 Canopy 0.58..0.68) + 360° Bowl Reverb Wrap (1.52..1.66) + >=10dB effective DRR depth
    assert(
      stVip.stage.midDirectGain >= 1.08 &&
        stCanopy.stage.midDirectGain >= 0.66 &&
        stCanopy.stage.midDirectGain <= 0.72,
      `direct gain pulls back cleanly VIP(${stVip.stage.midDirectGain}) -> 500 Canopy(${stCanopy.stage.midDirectGain})`
    );
    assert(stVip.stage.sideWidth >= 1.85 && stVip.stage.sideWidth <= 1.94, `VIP stage unfolds widescreen (${stVip.stage.sideWidth})`);
    assert(stCanopy.stage.sideWidth >= 0.58 && stCanopy.stage.sideWidth <= 0.68, `500 Canopy converges into authentic distant stage angular width (${stCanopy.stage.sideWidth})`);
    assert(
      stCanopy.stage.venueSendSideGain >= 1.52 &&
        stCanopy.stage.venueSendSideGain <= 1.66 &&
        stCanopy.stage.venueSendSideGain > stVip.stage.venueSendSideGain,
      `surrounding 360° bowl venue reverb widens at far canopy (${stCanopy.stage.venueSendSideGain})`
    );

    const vipEffWet = stVip.stage.venueSendMidGain * stVip.reverb.wetGain;
    const canopyEffWet = stCanopy.stage.venueSendMidGain * stCanopy.reverb.wetGain;
    const vipDrrDb = 20 * Math.log10(stVip.stage.midDirectGain / Math.max(1e-4, vipEffWet));
    const canopyDrrDb = 20 * Math.log10(stCanopy.stage.midDirectGain / Math.max(1e-4, canopyEffWet));
    assert(
      vipDrrDb - canopyDrrDb >= 10.0,
      `VIP Pit vs 500 Canopy effective Mid DRR spans >=10dB perspective depth (VIP=${vipDrrDb.toFixed(1)}dB vs 500=${canopyDrrDb.toFixed(1)}dB)`
    );

    // Near/mid seats (<=0.55) keep wide stage >=1.14 & open LP >=13400Hz; far seats (1.0) converge realistically while keeping floorBounceGain === 0
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      for (const dist of [0.0, 0.38, 1.0]) {
        const extreme = computeConcertDspParams(
          { enabled: true, venue, seatDistance: dist, presence: 0.0, bassPunch: 0.5 },
          false,
          { ...makeSoFiTelem(dist, dist, dist), venue }
        );
        if (dist <= 0.55) {
          assert(extreme.stage.sideWidth >= 1.14, `${venue} dist=${dist}: near/mid sideWidth stays wide >=1.14 (got ${extreme.stage.sideWidth})`);
          assert(extreme.pa.offAxisLpHz >= 13400, `${venue} dist=${dist}: near/mid offAxisLpHz stays >=13400Hz (got ${extreme.pa.offAxisLpHz}Hz)`);
        } else {
          assert(extreme.stage.sideWidth >= 0.54 && extreme.stage.sideWidth <= 0.92, `${venue} dist=${dist}: far-field sideWidth converges realistically (got ${extreme.stage.sideWidth})`);
          assert(extreme.pa.offAxisLpHz >= 8000 && extreme.pa.offAxisLpHz <= 13400, `${venue} dist=${dist}: far-field offAxisLpHz reflects air absorption (got ${extreme.pa.offAxisLpHz}Hz)`);
        }
        assert(extreme.binaural.floorBounceGain === 0, `${venue} dist=${dist}: zero 3ms floorBounce comb coloration`);
      }
    }

    // Venue warmth drive hierarchy: Livehouse > Arena > Stadium
    assert(lhFront.pa.warmthDrive > arMid.pa.warmthDrive && arMid.pa.warmthDrive > stVip.pa.warmthDrive, 'PA analog saturation drive livehouse > arena > stadium');
  });

  await test('4. Stage 2/3/4 Natural Haas Precedence 3D Localization (>=0.9ms @ ±50°), Golden ILD (3.0..4.8dB), Non-Muffled Contra Ear (>-7.5dB) & Natural Spatial Parallax (1.8..3.0dB)', () => {
    // Woodworth spherical-head ITD bounds (0..0.72ms) & strict symmetry
    const itd0 = computeWoodworthItdSec(0, 0.38);
    const itd25 = computeWoodworthItdSec(25, 0.38);
    const itd50 = computeWoodworthItdSec(50, 0.38);
    const itd65 = computeWoodworthItdSec(65, 0.0);
    assertNear(itd0, 0, 1e-7, '0 deg ITD is strictly 0');
    assert(itd25 > 0.0002 && itd25 < 0.00032, `25 deg Woodworth ITD ~0.27ms (got ${(itd25 * 1000).toFixed(3)}ms)`);
    assert(itd50 >= 0.00045 && itd50 <= 0.00062, `50 deg Woodworth ITD in 0.45..0.62ms (got ${(itd50 * 1000).toFixed(3)}ms)`);
    assert(itd65 > 0.0006 && itd65 <= 0.00072, `65 deg max ITD bounded <=0.72ms (got ${(itd65 * 1000).toFixed(3)}ms)`);
    assertNear(computeWoodworthItdSec(-50, 0.38), computeWoodworthItdSec(50, 0.38), 1e-7, 'ITD magnitude is symmetric');

    // Deterministic Left Stand (-50°) vs Center (0°) vs Right Stand (+50°) in SoFi Stadium
    const makeStandTelem = (azimuthDeg: number): ConcertSeatTelemetry => ({
      venue: 'stadium',
      seatX: azimuthDeg < 0 ? -0.68 : azimuthDeg > 0 ? 0.68 : 0,
      seatY: 0.12,
      seatDistance: 0.48,
      stageDistanceMeters: 62,
      compassAngleDeg: azimuthDeg < 0 ? -75 : azimuthDeg > 0 ? 75 : 0,
      binauralAzimuthDeg: azimuthDeg,
      paOffAxisNorm: Math.abs(azimuthDeg) > 0 ? 0.42 : 0.05,
      tier: 'lower-bowl',
      elevationNorm: 0.32,
      wallAsymmetry: azimuthDeg < 0 ? -0.72 : azimuthDeg > 0 ? 0.72 : 0,
      leftBoundaryMeters: azimuthDeg < 0 ? 32 : azimuthDeg > 0 ? 172 : 105,
      rightBoundaryMeters: azimuthDeg > 0 ? 32 : azimuthDeg < 0 ? 172 : 105,
      rearBoundaryMeters: 115,
      canopyHeightMeters: 40,
      sectionId: azimuthDeg < 0 ? 'sofi-c111-west' : azimuthDeg > 0 ? 'sofi-c131-east' : 'sofi-121-south',
      sectionName: azimuthDeg < 0 ? '西看台 C111' : azimuthDeg > 0 ? '东看台 C131' : '正南看台 121',
      compassLabel: azimuthDeg < 0 ? '正西' : azimuthDeg > 0 ? '正东' : '正南',
    });

    const stLeft = computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 0.68 }, false, makeStandTelem(-50));
    const stCenter = computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 0.68 }, false, makeStandTelem(0));
    const stRight = computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 0.68 }, false, makeStandTelem(50));
    const st60 = computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 0.68 }, false, makeStandTelem(60));
    const st65 = computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 0.68 }, false, makeStandTelem(65));

    // 1) Clear Natural Haas Precedence Time Lead (>= 0.9ms at ±50°, strictly bounded 0..1.45ms)
    const leftHaasLeadMs = (stLeft.binaural.directDelayRightSec - stLeft.binaural.directDelayLeftSec) * 1000;
    const rightHaasLeadMs = (stRight.binaural.directDelayLeftSec - stRight.binaural.directDelayRightSec) * 1000;
    const maxHaasLeadMs = (st65.binaural.directDelayLeftSec - st65.binaural.directDelayRightSec) * 1000;
    assert(leftHaasLeadMs >= 0.9 && leftHaasLeadMs <= 1.45, `Left Stand (-50°) Haas precedence lead in 0.9..1.45ms (got ${leftHaasLeadMs.toFixed(3)}ms)`);
    assertNear(leftHaasLeadMs, rightHaasLeadMs, 1e-3, 'Haas precedence delay strictly antisymmetric L/R');
    assert(maxHaasLeadMs >= 1.15 && maxHaasLeadMs <= 1.46, `Extreme 65° Haas lead stays natural <=1.45ms (got ${maxHaasLeadMs.toFixed(3)}ms)`);
    assertNear(stLeft.binaural.directDelayLeftSec, 0.0005, 1e-6, 'Ipsilateral ear holds exact 0.50ms baseline');

    // 2) Comfortable Golden-Zone Broadband Equal-Power ILD (3.0..4.3 dB at ±50..65°, L²+R² === 2.0)
    const leftIldDb = 20 * Math.log10(stLeft.binaural.directIldGainLeft / stLeft.binaural.directIldGainRight);
    const rightIldDb = 20 * Math.log10(stRight.binaural.directIldGainRight / stRight.binaural.directIldGainLeft);
    const ild60Db = 20 * Math.log10(st60.binaural.directIldGainRight / st60.binaural.directIldGainLeft);
    const ild65Db = 20 * Math.log10(st65.binaural.directIldGainRight / st65.binaural.directIldGainLeft);
    assert(leftIldDb >= 3.0 && leftIldDb <= 4.3, `Left Stand (-50°) broadband ILD in golden 3.0..4.3dB zone (got ${leftIldDb.toFixed(2)}dB)`);
    assert(ild60Db >= 3.2 && ild60Db <= 4.3, `60° Stand broadband ILD in golden 3.2..4.3dB zone (got ${ild60Db.toFixed(2)}dB)`);
    assert(ild65Db <= 4.25, `Extreme 65° broadband ILD capped <=4.2dB (got ${ild65Db.toFixed(2)}dB)`);
    assertNear(leftIldDb, rightIldDb, 0.05, 'Left/Right Stand broadband ILD strictly mirror-symmetric');
    assertNear(
      stLeft.binaural.directIldGainLeft ** 2 + stLeft.binaural.directIldGainRight ** 2,
      2.0,
      0.015,
      'Equal-power broadband ILD preserves L² + R² === 2.0'
    );

    // 3) Gentle Natural Head-Shadow High-Shelf (@2400Hz, max -3.2dB contra / +0.95dB ipsi) & Open LPF (>=16000Hz)
    assert(stLeft.binaural.headShadowFreqHz === 2400, 'natural head-shadow shelf centered at 2400Hz');
    assert(
      stLeft.binaural.headShadowRightDb <= -2.2 &&
        stLeft.binaural.headShadowRightDb >= -3.25 &&
        st65.binaural.headShadowLeftDb >= -3.25 &&
        stLeft.binaural.headShadowLeftDb >= 0.6 &&
        stLeft.binaural.headShadowLeftDb <= 1.1,
      `Left Stand (-50°) head-shadow contra=${stLeft.binaural.headShadowRightDb}dB (65°=${st65.binaural.headShadowLeftDb}dB), ipsi=+${stLeft.binaural.headShadowLeftDb}dB`
    );
    assert(
      stLeft.binaural.headShadowLpRightHz >= 16000 &&
        stLeft.binaural.headShadowLpLeftHz === 20000 &&
        st65.binaural.headShadowLpLeftHz >= 16000,
      `Contralateral skull LPF stays open >=16000Hz (50°=${stLeft.binaural.headShadowLpRightHz}Hz, 65°=${st65.binaural.headShadowLpLeftHz}Hz)`
    );
    assertNear(stLeft.binaural.headShadowRightDb, stRight.binaural.headShadowLeftDb, 1e-6, 'Head shadow mirrors cleanly L/R');
    assertNear(stLeft.binaural.headShadowLeftDb, stRight.binaural.headShadowRightDb, 1e-6, 'Ipsilateral pinna lift mirrors cleanly L/R');

    // 4) Strict Anti-Deaf-Ear Guard: total contralateral single-ear HF attenuation NEVER exceeds -7.5dB even at extreme 65°!
    for (const [label, p, contraGain, contraShelfDb] of [
      ['50° Stand', stLeft, stLeft.binaural.directIldGainRight, stLeft.binaural.headShadowRightDb],
      ['60° Stand', st60, st60.binaural.directIldGainLeft, st60.binaural.headShadowLeftDb],
      ['65° Extreme', st65, st65.binaural.directIldGainLeft, st65.binaural.headShadowLeftDb],
    ] as const) {
      const contraTotalHfDb = 20 * Math.log10(contraGain) + contraShelfDb;
      assert(
        contraTotalHfDb > -7.5,
        `${label}: contralateral ear total HF attenuation stays strictly above -7.5dB (got ${contraTotalHfDb.toFixed(2)}dB)`
      );
      assert(p.binaural.headShadowLpLeftHz >= 15000 && p.binaural.headShadowLpRightHz >= 15000, `${label}: skull LPF >= 15000Hz`);
    }

    // 5) Pure Uncolored Direct Dry Path (ZERO stageMatrix fold, ZERO crossPa comb, ZERO pinna peaking/notch, ZERO 3ms floorBounce!)
    assert(
      stLeft.binaural.stageMatrixLtoL === 1 &&
        stLeft.binaural.stageMatrixRtoR === 1 &&
        stLeft.binaural.stageMatrixRtoL === 0 &&
        stLeft.binaural.stageMatrixLtoR === 0 &&
        stLeft.binaural.crossPaGainLtoR === 0 &&
        stLeft.binaural.crossPaGainRtoL === 0 &&
        stLeft.binaural.pinnaConchaDb === 0 &&
        stLeft.binaural.pinnaNotchDb === 0 &&
        stLeft.binaural.floorBounceGain === 0,
      'Direct dry stage is 100% free of stageMatrix mono collapse, crossPa comb, pinna EQ & 3ms floorBounce'
    );

    // 6) Smooth 145Hz M/S Side Bass Anchor + Reconnected db9b695 13.50ms/13.82ms Front-Stage Early Arrival Air Cluster
    assert(stLeft.binaural.subAnchorCrossoverHz === 145 && stLeft.stage.sideBassAnchorHz === 145, 'smooth 145Hz M/S Side bass anchor active');
    assert(stLeft.stage.sideBassAnchorDb <= -4.5 && stLeft.stage.sideBassAnchorDb >= -9.5, `Side bass anchor smoothly tames <145Hz side (${stLeft.stage.sideBassAnchorDb}dB)`);
    assertNear(stCenter.stage.frontArrivalLeftSec, 0.0135, 1e-6, 'center seat frontArrival L === 13.50ms');
    assertNear(stCenter.stage.frontArrivalRightSec, 0.01382, 1e-6, 'center seat frontArrival R === 13.82ms');
    assert(
      stCenter.stage.frontPinnaHpHz === 1600 &&
        stCenter.stage.frontPinnaLpHz === 4600 &&
        stCenter.stage.frontArrivalGain >= 0.12 &&
        stCenter.stage.frontArrivalGain <= 0.24,
      `soulful front-stage air cluster active (1600..4600Hz, gain=${stCenter.stage.frontArrivalGain})`
    );
    assert(
      stLeft.stage.frontArrivalLeftSec < stLeft.stage.frontArrivalRightSec &&
        stLeft.stage.frontArrivalRightSec > stCenter.stage.frontArrivalRightSec,
      'frontArrival micro-timing tracks 2D seat azimuth smoothly'
    );

    // 7) Natural Opposite-Bowl Spatial Echo Parallax (1.8..3.0 dB at 50°..65° — immersive dialogue without KTV ping-pong!)
    assert(
      stLeft.earlyReflections.rearWallGainR > stLeft.earlyReflections.rearWallGainL &&
        stLeft.earlyReflections.canopyGainR > stLeft.earlyReflections.canopyGainL,
      `Left Stand (-50°) opposite-bowl ER gently blooms from Right ear (rear L=${stLeft.earlyReflections.rearWallGainL} vs R=${stLeft.earlyReflections.rearWallGainR})`
    );
    assert(
      stRight.earlyReflections.rearWallGainL > stRight.earlyReflections.rearWallGainR &&
        stRight.earlyReflections.canopyGainL > stRight.earlyReflections.canopyGainR,
      'Right Stand (+50°) opposite-bowl ER mirrors cleanly to Left ear'
    );
    const slapParallaxLeftDb = 20 * Math.log10(stLeft.slapback.mixGainRight / stLeft.slapback.mixGainLeft);
    const stEchoParallaxLeftDb = 20 * Math.log10(stLeft.stadiumEcho.mixGainRight / stLeft.stadiumEcho.mixGainLeft);
    const revParallaxLeftDb = 20 * Math.log10(stLeft.reverb.wetGainRight / stLeft.reverb.wetGainLeft);
    const stEchoParallax65Db = 20 * Math.log10(st65.stadiumEcho.mixGainLeft / st65.stadiumEcho.mixGainRight);
    assert(slapParallaxLeftDb >= 1.6 && slapParallaxLeftDb <= 2.8, `Left Stand slapback parallax in natural 1.6..2.8dB (got +${slapParallaxLeftDb.toFixed(2)}dB)`);
    assert(stEchoParallaxLeftDb >= 1.8 && stEchoParallaxLeftDb <= 3.0, `Left Stand SoFi wave-echo parallax in natural 1.8..3.0dB (got +${stEchoParallaxLeftDb.toFixed(2)}dB)`);
    assert(stEchoParallax65Db <= 2.85, `Extreme 65° wave-echo parallax capped <=2.85dB (got +${stEchoParallax65Db.toFixed(2)}dB)`);
    assert(revParallaxLeftDb >= 1.1 && revParallaxLeftDb <= 2.2, `Left Stand open-bowl reverb parallax natural (+${revParallaxLeftDb.toFixed(2)}dB)`);
    assertNear(
      20 * Math.log10(stRight.stadiumEcho.mixGainLeft / stRight.stadiumEcho.mixGainRight),
      stEchoParallaxLeftDb,
      0.08,
      'Right Stand opposite-bowl echo parallax mirrors Left Stand cleanly'
    );

    // 8) Center seat (0°): strictly symmetric across direct stage, ER, slapback, stadium echo & reverb
    assertNear(stCenter.binaural.directDelayLeftSec, stCenter.binaural.directDelayRightSec, 1e-6, 'center seat zero Haas lead');
    assertNear(stCenter.binaural.directIldGainLeft, stCenter.binaural.directIldGainRight, 1e-6, 'center seat zero ILD');
    assertNear(stCenter.binaural.headShadowLeftDb, 0, 1e-6, 'center seat zero head shadow L');
    assertNear(stCenter.binaural.headShadowRightDb, 0, 1e-6, 'center seat zero head shadow R');
    assertNear(stCenter.earlyReflections.rearWallGainL, stCenter.earlyReflections.rearWallGainR, 1e-6, 'center seat symmetric opposite ER');
    assertNear(stCenter.slapback.mixGainLeft, stCenter.slapback.mixGainRight, 1e-6, 'center seat symmetric slapback');
    assertNear(stCenter.stadiumEcho.mixGainLeft, stCenter.stadiumEcho.mixGainRight, 1e-6, 'center seat symmetric stadium echo');
    assertNear(stCenter.reverb.wetGainLeft, stCenter.reverb.wetGainRight, 1e-6, 'center seat symmetric reverb');

    // 9) Livehouse L/R end-to-end resolved coordinate verification + all 3 venues anti-comb checks
    const lhLeft = computeConcertDspParams({ enabled: true, venue: 'livehouse', seatX: -0.78, seatY: -0.15 });
    const lhRight = computeConcertDspParams({ enabled: true, venue: 'livehouse', seatX: 0.78, seatY: -0.15 });
    assert(lhLeft.binaural.azimuthDeg < -20 && lhRight.binaural.azimuthDeg > 20, 'Livehouse resolved L/R azimuths active');
    assert(lhLeft.binaural.directIldGainLeft > lhLeft.binaural.directIldGainRight && lhRight.binaural.directIldGainRight > lhRight.binaural.directIldGainLeft, 'Livehouse L/R ILD mirrors cleanly');

    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const p = computeConcertDspParams({ enabled: true, venue, presence: 0.65, seatDistance: 0.35 });
      assert(p.binaural.subAnchorCrossoverHz === 145, `${venue}: smooth 145Hz M/S Side bass anchor`);
      assert(p.binaural.floorBounceGain === 0, `${venue}: zero <12ms comb floorBounceGain`);
      assert(p.binaural.crossPaGainLtoR === 0 && p.binaural.crossPaGainRtoL === 0, `${venue}: zero crossPa dry comb`);
      assert(p.binaural.pinnaConchaDb === 0 && p.binaural.pinnaNotchDb === 0, `${venue}: zero hollow pinna EQ on dry vocal`);
      assert(p.stage.frontArrivalLeftSec >= 0.0135 && p.stage.frontArrivalGain > 0.1, `${venue}: >13ms comb-free frontArrival air active`);
    }
  });

  await test('5. Stage 3 real-time 2D ray-traced binaural early reflections reverse cleanly from West to East wall', () => {
    for (const venue of ['livehouse', 'arena'] as ConcertVenueId[]) {
      const west = computeConcertDspParams({ enabled: true, venue, seatX: -0.78, seatY: 0.05, presence: 0.7 });
      const east = computeConcertDspParams({ enabled: true, venue, seatX: 0.78, seatY: 0.05, presence: 0.7 });

      assert(
        west.earlyReflections.leftWallDelaySec < west.earlyReflections.rightWallDelaySec,
        `${venue} West seat: left wall reflects earlier (${(west.earlyReflections.leftWallDelaySec * 1000).toFixed(1)}ms < ${(west.earlyReflections.rightWallDelaySec * 1000).toFixed(1)}ms)`
      );
      assert(
        west.earlyReflections.leftWallGainL > west.earlyReflections.rightWallGainR,
        `${venue} West seat: closer left wall reflection is louder`
      );
      assert(
        east.earlyReflections.rightWallDelaySec < east.earlyReflections.leftWallDelaySec,
        `${venue} East seat: right wall reflects earlier (${(east.earlyReflections.rightWallDelaySec * 1000).toFixed(1)}ms < ${(east.earlyReflections.leftWallDelaySec * 1000).toFixed(1)}ms)`
      );
      assert(
        east.earlyReflections.rightWallGainR > east.earlyReflections.leftWallGainL,
        `${venue} East seat: closer right wall reflection is louder`
      );
    }

    // Physical scale ordering of early reflections across venues: Livehouse < Arena < Stadium
    const lh = computeConcertDspParams({ enabled: true, venue: 'livehouse', seatDistance: 0.4 });
    const ar = computeConcertDspParams({ enabled: true, venue: 'arena', seatDistance: 0.4 });
    const st = computeConcertDspParams({ enabled: true, venue: 'stadium', seatDistance: 0.4 });
    assert(
      lh.earlyReflections.leftWallDelaySec < ar.earlyReflections.leftWallDelaySec &&
        ar.earlyReflections.leftWallDelaySec < st.earlyReflections.leftWallDelaySec,
      'ER wing wall reflection time scales livehouse < arena < stadium'
    );
    assert(
      lh.earlyReflections.canopyDelaySec < ar.earlyReflections.canopyDelaySec &&
        ar.earlyReflections.canopyDelaySec < st.earlyReflections.canopyDelaySec,
      'ER overhead canopy reflection time scales livehouse < arena < stadium'
    );
  });

  await test('6. Stage 4A all-pass diffused venue slapback separation & signature SoFi 115..255ms 3-tier Wavefront Echo Cluster', () => {
    const lh = computeConcertDspParams({ enabled: true, venue: 'livehouse', seatDistance: 0.38, presence: 0.7 });
    const ar = computeConcertDspParams({ enabled: true, venue: 'arena', seatDistance: 0.38, presence: 0.7 });
    const stSouth = computeConcertDspParams({ enabled: true, venue: 'stadium', seatX: 0, seatY: 0.55, presence: 0.7 });
    const stEast = computeConcertDspParams({ enabled: true, venue: 'stadium', seatX: 0.65, seatY: 0, presence: 0.7 });

    // Slapback delay separation across venues
    assert(lh.slapback.delayLeftSec >= 0.026 && lh.slapback.delayLeftSec <= 0.042, `livehouse tight brick slap 26..42ms (got ${(lh.slapback.delayLeftSec * 1000).toFixed(1)}ms)`);
    assert(ar.slapback.delayLeftSec >= 0.072 && ar.slapback.delayLeftSec <= 0.11, `arena concrete ring bloom 72..110ms (got ${(ar.slapback.delayLeftSec * 1000).toFixed(1)}ms)`);
    assert(stSouth.slapback.delayLeftSec >= 0.08 && stSouth.slapback.delayLeftSec <= 0.125, `stadium lower-ring diffuse slap 80..125ms (got ${(stSouth.slapback.delayLeftSec * 1000).toFixed(1)}ms)`);

    // Livehouse & Arena stay clean without stadium echo; SoFi Stadium has velvety 3-tier 115..255ms diffused air ripples (360..2800Hz vocal-only bandpass, zero snare double-hits!)
    assert(lh.stadiumEcho.enabled === false && lh.stadiumEcho.mixGain === 0, 'livehouse never triggers stadium multi-tap echo');
    assert(ar.stadiumEcho.enabled === false && ar.stadiumEcho.mixGain === 0, 'arena stays pure enclosed dome without stadium multi-tap echo');
    assert(stSouth.stadiumEcho.enabled === true && stSouth.stadiumEcho.mixGain >= 0.04 && stSouth.stadiumEcho.mixGain <= 0.1, `SoFi stadium wave-echo velvety & rhythm-clean (mix=${stSouth.stadiumEcho.mixGain})`);
    assert(stSouth.stadiumEcho.hpfHz === 360 && stSouth.stadiumEcho.lpfHz >= 2200 && stSouth.stadiumEcho.lpfHz <= 2800, `SoFi wave-echo uses smooth 360..2800Hz vocal-air bandpass (got ${stSouth.stadiumEcho.hpfHz}..${stSouth.stadiumEcho.lpfHz}Hz)`);
    assert(stSouth.stadiumEcho.feedback >= 0.09 && stSouth.stadiumEcho.feedback <= 0.13, 'SoFi echo feedback gentle, clean & zero-stutter');
    assert(
      stSouth.stadiumEcho.tap1LeftSec >= 0.112 &&
        stSouth.stadiumEcho.tap1LeftSec < stSouth.stadiumEcho.tap2LeftSec &&
        stSouth.stadiumEcho.tap2LeftSec < stSouth.stadiumEcho.tap3LeftSec &&
        stSouth.stadiumEcho.tap3RightSec <= 0.258,
      `SoFi 3-tier wave-echo taps strictly ordered across 115..255ms (${(stSouth.stadiumEcho.tap1LeftSec * 1000).toFixed(0)} / ${(stSouth.stadiumEcho.tap2LeftSec * 1000).toFixed(0)} / ${(stSouth.stadiumEcho.tap3RightSec * 1000).toFixed(0)}ms)`
    );
    // Elliptical axis stretching: South (long axis) vs East (short axis) shifts stadium echo taps
    assert(
      Math.abs(stSouth.stadiumEcho.tap2LeftSec - stEast.stadiumEcho.tap2LeftSec) > 0.003,
      `SoFi elliptical axis modulates echo cluster timing (S=${(stSouth.stadiumEcho.tap2LeftSec * 1000).toFixed(1)}ms vs E=${(stEast.stadiumEcho.tap2LeftSec * 1000).toFixed(1)}ms)`
    );
  });

  await test('7. Stage 4B ISO 3382 quantitative IR verification: huge measurable separation between Livehouse, Arena & SoFi Stadium', () => {
    const sr = 48000;
    const lhIr = synthesizeConcertVenueImpulseSamples('livehouse', sr);
    const arIr = synthesizeConcertVenueImpulseSamples('arena', sr);
    const stIr = synthesizeConcertVenueImpulseSamples('stadium', sr);

    assertNear(lhIr.durationSec, 0.92, 1e-6, 'livehouse duration 0.92s');
    assertNear(lhIr.preDelaySec, 0.01, 1e-6, 'livehouse base pre-delay 10ms');
    assertNear(arIr.durationSec, 2.9, 1e-6, 'arena duration 2.90s');
    assertNear(arIr.preDelaySec, 0.014, 1e-6, 'arena base pre-delay 14ms');
    assertNear(stIr.durationSec, 4.55, 1e-6, 'stadium duration 4.55s');
    assertNear(stIr.preDelaySec, 0.018, 1e-6, 'stadium base pre-delay 18ms');

    // Huge Parseval L2 energy separation (no longer 0.62/0.60/0.58!)
    assert(lhIr.targetL2 < arIr.targetL2 - 0.14 && arIr.targetL2 < stIr.targetL2 - 0.1, `target L2 well separated (${lhIr.targetL2.toFixed(2)} < ${arIr.targetL2.toFixed(2)} < ${stIr.targetL2.toFixed(2)})`);

    const lhM = measureImpulseAcousticMetrics(lhIr);
    const arM = measureImpulseAcousticMetrics(arIr);
    const stM = measureImpulseAcousticMetrics(stIr);

    // 1) RT60 reverberation time separation (>1.3s gap between every adjacent venue!)
    assert(lhM.rt60Sec >= 0.55 && lhM.rt60Sec <= 1.05, `livehouse tight RT60 ~0.8s (got ${lhM.rt60Sec}s)`);
    assert(arM.rt60Sec >= 2.15 && arM.rt60Sec <= 3.1, `arena dome RT60 ~2.6s (got ${arM.rt60Sec}s)`);
    assert(stM.rt60Sec >= 3.7 && stM.rt60Sec <= 4.9, `SoFi stadium RT60 ~4.2s (got ${stM.rt60Sec}s)`);
    assert(arM.rt60Sec - lhM.rt60Sec > 1.3, `Arena RT60 exceeds Livehouse by >1.3s (${arM.rt60Sec} vs ${lhM.rt60Sec}s)`);
    assert(stM.rt60Sec - arM.rt60Sec > 1.2, `Stadium RT60 exceeds Arena by >1.2s (${stM.rt60Sec} vs ${arM.rt60Sec}s)`);

    // 2) C50 clarity index (early 0..50ms vs late >50ms energy ratio) separates tight club vs dome vs mega-bowl
    assert(lhM.c50Db > 2.5, `livehouse high C50 early clarity >+2.5dB (got ${lhM.c50Db}dB)`);
    assert(arM.c50Db < lhM.c50Db - 4.0, `arena C50 is >4dB more diffuse than livehouse (${arM.c50Db} vs ${lhM.c50Db}dB)`);
    assert(stM.c50Db < arM.c50Db - 3.5, `stadium C50 is >3.5dB deeper than arena (${stM.c50Db} vs ${arM.c50Db}dB)`);

    // 3) Spectral HF brightness: bright Livehouse brick >> warm Arena dome >> dark SoFi sky
    assert(
      lhM.hfBrightnessRatio > arM.hfBrightnessRatio * 1.15 &&
        arM.hfBrightnessRatio > stM.hfBrightnessRatio * 1.35 &&
        stM.hfBrightnessRatio < lhM.hfBrightnessRatio * 0.52,
      `HF brightness clearly ordered livehouse (${lhM.hfBrightnessRatio}) > arena (${arM.hfBrightnessRatio}) > stadium (${stM.hfBrightnessRatio})`
    );

    // 4) Strict signal integrity across all 3 IRs
    for (const [ir, metrics] of [
      [lhIr, lhM],
      [arIr, arM],
      [stIr, stM],
    ] as const) {
      assert(ir.left.length === Math.floor(sr * ir.durationSec), `${ir.venue}: exact sample length`);
      assert(ir.right.length === ir.left.length, `${ir.venue}: stereo length match`);
      const preSamples = Math.floor(sr * ir.preDelaySec);
      let preMax = 0;
      for (let i = 0; i < preSamples; i++) {
        preMax = Math.max(preMax, Math.abs(ir.left[i]), Math.abs(ir.right[i]));
      }
      assert(preMax === 0, `${ir.venue}: strict zero pre-delay window`);

      let meanL = 0;
      let meanR = 0;
      for (let i = 0; i < ir.left.length; i++) {
        const l = ir.left[i];
        const r = ir.right[i];
        assert(Number.isFinite(l) && Number.isFinite(r), `${ir.venue}: zero NaN/Inf`);
        assert(Math.abs(l) <= 0.851 && Math.abs(r) <= 0.851, `${ir.venue}: peak <= 0.85`);
        meanL += l;
        meanR += r;
      }
      assert(Math.abs(meanL / ir.left.length) < 1e-4 && Math.abs(meanR / ir.right.length) < 1e-4, `${ir.venue}: DC offset stripped`);
      assertNear(ir.measuredL2, ir.targetL2, 2e-3, `${ir.venue}: exact L2 calibration`);
      assert(metrics.earlyIacc < 0.28, `${ir.venue}: binaural early decorrelation (IACC=${metrics.earlyIacc})`);
    }
  });

  await test('8. Parseval L2 sample-rate invariance (44.1k / 48k / 96k) & async/sync determinism across all 3 venues', async () => {
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const ir44 = synthesizeConcertVenueImpulseSamples(venue, 44100);
      const ir48 = synthesizeConcertVenueImpulseSamples(venue, 48000);
      const ir96 = synthesizeConcertVenueImpulseSamples(venue, 96000);

      assertNear(
        ir44.measuredL2 * Math.sqrt(44100 / 48000),
        ir48.measuredL2,
        2e-3,
        `${venue} 44.1kHz Parseval-invariant to 48kHz`
      );
      assertNear(
        ir96.measuredL2 * Math.sqrt(96000 / 48000),
        ir48.measuredL2,
        2e-3,
        `${venue} 96kHz Parseval-invariant to 48kHz`
      );
    }

    const stAsync = await synthesizeConcertVenueImpulseAsync('stadium', 48000, {
      sliceBudgetMs: 1.5,
      allowYield: true,
    });
    const stSync = synthesizeConcertVenueImpulseSamples('stadium', 48000);
    assertNear(stAsync.measuredL2, stSync.measuredL2, 1e-6, 'stadium async IR matches sync L2 exactly');
    for (let i = 0; i < stSync.left.length; i += 509) {
      assertNear(stAsync.left[i], stSync.left[i], 1e-6, `stadium async IR sample ${i} deterministic`);
    }
  });

  await test('9. SoFi 360° compass azimuths (N/E/S/W) & radial tier physics (VIP Pit -> C100 -> 300 Club -> 500 Canopy)', () => {
    const radialCoords: Array<[string, number, number]> = [
      ['VIP Pit', 0, 0.17],
      ['C100 South', 0, 0.36],
      ['300 Club', 0, 0.6],
      ['500 Canopy', 0, 0.84],
    ];
    const series = radialCoords.map(([, seatX, seatY]) =>
      computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 0.65, bassPunch: 0.6, crowdLevel: 0.3, seatX, seatY })
    );

    for (let i = 1; i < series.length; i++) {
      const prev = series[i - 1];
      const cur = series[i];
      const prevEffMidWet = prev.stage.venueSendMidGain * prev.reverb.wetGain;
      const curEffMidWet = cur.stage.venueSendMidGain * cur.reverb.wetGain;
      assert(cur.stage.midDirectGain < prev.stage.midDirectGain, `SoFi radial ${i}: direct level drops outward`);
      assert(curEffMidWet > prevEffMidWet, `SoFi radial ${i}: effective Mid venue reverb rises outward (${prevEffMidWet.toFixed(3)} -> ${curEffMidWet.toFixed(3)})`);
      assert(cur.reverb.totalPreDelaySec > prev.reverb.totalPreDelaySec, `SoFi radial ${i}: propagation pre-delay grows outward`);
      assert(cur.pa.airAbsorptionDb < prev.pa.airAbsorptionDb, `SoFi radial ${i}: ISO 9613-1 air absorption deepens outward`);
      assert(cur.crowd.lpHz < prev.crowd.lpHz, `SoFi radial ${i}: crowd LP warms as listener ascends canopy`);
      assert(cur.crowd.stereoWidth < prev.crowd.stereoWidth, `SoFi radial ${i}: crowd width shifts from 360° Pit surround to perched panoramic`);
    }
    assert(
      series[0].reverb.totalPreDelaySec >= 0.018 &&
        series[0].reverb.totalPreDelaySec <= 0.025 &&
        series[3].reverb.totalPreDelaySec >= 0.035 &&
        series[3].reverb.totalPreDelaySec <= 0.041,
      `SoFi Haas-fused pre-delay spans ~18..25ms VIP (${(series[0].reverb.totalPreDelaySec * 1000).toFixed(1)}ms) to <=41ms 500 Canopy (${(series[3].reverb.totalPreDelaySec * 1000).toFixed(1)}ms)`
    );

    // 360° compass positions (North, East, South, West, Northeast, Southwest)
    const compassSeats = [
      { name: 'North', seatX: 0, seatY: -0.58 },
      { name: 'East', seatX: 0.66, seatY: 0 },
      { name: 'South', seatX: 0, seatY: 0.58 },
      { name: 'West', seatX: -0.66, seatY: 0 },
      { name: 'NE', seatX: 0.52, seatY: -0.42 },
      { name: 'SW', seatX: -0.52, seatY: 0.42 },
    ];
    const results = compassSeats.map((s) =>
      computeConcertDspParams({ enabled: true, venue: 'stadium', seatX: s.seatX, seatY: s.seatY })
    );
    for (const r of results) {
      assert(Number.isFinite(r.binaural.woodworthItdSec) && r.binaural.woodworthItdSec <= 0.00072, 'SoFi valid finite ITD');
      assert(r.earlyReflections.leftWallDelaySec >= 0.034 && r.earlyReflections.rightWallDelaySec >= 0.034, 'SoFi valid ER delays');
    }
    // East vs West must have opposite binaural ITD & head-shadow polarity
    const eastRes = results[1];
    const westRes = results[3];
    assert(
      eastRes.binaural.azimuthDeg * westRes.binaural.azimuthDeg < 0,
      `SoFi East (${eastRes.binaural.azimuthDeg}°) & West (${westRes.binaural.azimuthDeg}°) have opposite binaural azimuths`
    );
    const eastFavorsLeft = eastRes.binaural.azimuthDeg < 0;
    assert(
      eastFavorsLeft
        ? eastRes.binaural.headShadowRightDb < eastRes.binaural.headShadowLeftDb &&
            westRes.binaural.headShadowLeftDb < westRes.binaural.headShadowRightDb
        : eastRes.binaural.headShadowLeftDb < eastRes.binaural.headShadowRightDb &&
            westRes.binaural.headShadowRightDb < westRes.binaural.headShadowLeftDb,
      'SoFi East & West head-shadow polarity matches azimuth sign and reverses cleanly'
    );
  });

  await test('10. Stage 5 three bespoke venue crowd synthesizers: distinct spectra, transients, seamless loops & async determinism', async () => {
    const lhCrowd = synthesizeConcertCrowdSamples(32000, { venue: 'livehouse' });
    const arCrowd = synthesizeConcertCrowdSamples(32000, { venue: 'arena' });
    const stCrowd = synthesizeConcertCrowdSamples(32000, { venue: 'stadium' });

    for (const crowd of [lhCrowd, arCrowd, stCrowd]) {
      assertNear(crowd.durationSec, CONCERT_CROWD_DURATION_SEC, 1e-3, `${crowd.venue}: crowd duration 14.0s`);
      assert(crowd.sampleRate === 32000, `${crowd.venue}: sampleRate capped at 32kHz`);
      assert(crowd.peak > 0.25 && crowd.peak <= 0.721, `${crowd.venue}: safe peak (${crowd.peak.toFixed(3)})`);
      assert(crowd.rms > 0.11 && crowd.rms < 0.21, `${crowd.venue}: calibrated RMS (${crowd.rms.toFixed(3)})`);
      assert(Math.abs(crowd.stereoCorrelation) < 0.24, `${crowd.venue}: binaural decorrelation (${crowd.stereoCorrelation.toFixed(3)})`);
      assert(crowd.loopSeamDelta < 0.2, `${crowd.venue}: smooth wraparound seam (${crowd.loopSeamDelta.toFixed(4)})`);
      let meanL = 0;
      for (let i = 0; i < crowd.left.length; i++) {
        assert(Number.isFinite(crowd.left[i]) && Number.isFinite(crowd.right[i]), `${crowd.venue}: zero NaN/Inf`);
        meanL += crowd.left[i];
      }
      assert(Math.abs(meanL / crowd.left.length) < 1e-4, `${crowd.venue}: DC offset stripped`);
    }

    // Quantitative differentiation across the 3 venue crowd textures
    const probeLen = 32000 * 4;
    const bandProfile = (buf: Float32Array) => {
      const lowRoar = (measureBandMag(buf, 32000, 190, probeLen) + measureBandMag(buf, 32000, 290, probeLen)) * 0.5;
      const vocalBand =
        (measureBandMag(buf, 32000, 480, probeLen) +
          measureBandMag(buf, 32000, 760, probeLen) +
          measureBandMag(buf, 32000, 1180, probeLen) +
          measureBandMag(buf, 32000, 1650, probeLen)) *
        0.25;
      const highPresence = (measureBandMag(buf, 32000, 2600, probeLen) + measureBandMag(buf, 32000, 3800, probeLen)) * 0.5;
      const whiteHiss = (measureBandMag(buf, 32000, 9600, probeLen) + measureBandMag(buf, 32000, 12000, probeLen)) * 0.5;
      return {
        lowRoar,
        vocalBand,
        highPresence,
        whiteHiss,
        brightRatio: highPresence / Math.max(1e-6, lowRoar),
        vocalToHissRatio: vocalBand / Math.max(1e-7, whiteHiss),
      };
    };

    const lhP = bandProfile(lhCrowd.left);
    const arP = bandProfile(arCrowd.left);
    const stP = bandProfile(stCrowd.left);

    assert(
      lhP.brightRatio > arP.brightRatio * 1.4 && arP.brightRatio > stP.brightRatio * 1.4,
      `crowd brightness hierarchy livehouse (${lhP.brightRatio.toFixed(2)}) > arena (${arP.brightRatio.toFixed(2)}) > stadium (${stP.brightRatio.toFixed(2)})`
    );
    assert(
      stP.lowRoar > lhP.lowRoar * 1.6,
      `stadium 70k deep bowl roar (${stP.lowRoar.toFixed(4)}) far exceeds livehouse (${lhP.lowRoar.toFixed(4)})`
    );
    // Real human vocal-cord & dual-palm clap energy must dwarf 9.6..12kHz broadband wind hiss!
    assert(
      lhP.vocalToHissRatio >= 35 && arP.vocalToHissRatio >= 120 && stP.vocalToHissRatio >= 120,
      `human voiced cheers vastly outweigh HF wind hiss (LH=${lhP.vocalToHissRatio.toFixed(0)}x, AR=${arP.vocalToHissRatio.toFixed(0)}x, ST=${stP.vocalToHissRatio.toFixed(0)}x)`
    );
    const lhSpiky = measureTransientSpikiness(lhCrowd.left, 32000);
    const stSpiky = measureTransientSpikiness(stCrowd.left, 32000);
    assert(
      lhSpiky > stSpiky * 1.15,
      `livehouse close-mic claps have sharper local transient punch (${lhSpiky.toFixed(3)}) than diffuse stadium roar (${stSpiky.toFixed(3)})`
    );

    // Async matches sync identically
    const stCrowdAsync = await synthesizeConcertCrowdSamplesAsync(32000, {
      venue: 'stadium',
      sliceBudgetMs: 1.5,
      allowYield: true,
    });
    assertNear(stCrowdAsync.rms, stCrowd.rms, 1e-6, 'async stadium crowd matches sync RMS');
    assertNear(stCrowdAsync.peak, stCrowd.peak, 1e-6, 'async stadium crowd matches sync peak');
  });

  await test('11. Stage 5 dramatic hushed-intro (0.16..0.24x) <-> chorus-climax & drop-eruption (1.85..2.35x) crowd dynamics', () => {
    const offPaused = computeConcertCrowdReactiveGain({
      crowdLevel: 0.2,
      venue: 'arena',
      musicRms: 0.25,
      active: false,
    });
    assert(offPaused.gain === 0, 'paused/bypassed crowd gain is strictly 0');

    const mutedCrowd = computeConcertCrowdReactiveGain({
      crowdLevel: 0,
      venue: 'arena',
      musicRms: 0.25,
      active: true,
    });
    assert(mutedCrowd.gain === 0, 'crowdLevel=0 shuts crowd off completely');

    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const intro = computeConcertCrowdReactiveGain({
        crowdLevel: 0.2,
        venue,
        musicRms: 0.015,
        active: true,
      });
      const verse = computeConcertCrowdReactiveGain({
        crowdLevel: 0.2,
        venue,
        musicRms: 0.085,
        active: true,
      });
      const chorus = computeConcertCrowdReactiveGain({
        crowdLevel: 0.2,
        venue,
        musicRms: 0.38,
        active: true,
      });
      const chorusDrop = computeConcertCrowdReactiveGain({
        crowdLevel: 0.2,
        venue,
        musicRms: 0.38,
        active: true,
        onsetBoost: 1.0,
      });

      assert(
        intro.gain > 0 && intro.gain < verse.gain && verse.gain < chorus.gain && chorus.gain < chorusDrop.gain,
        `${venue}: crowd gain scales intro < verse < chorus < drop eruption`
      );
      assert(
        intro.surgeMultiplier >= 0.16 && intro.surgeMultiplier <= 0.24,
        `${venue}: quiet intro hushes deeply in 0.16..0.24x (got ${intro.surgeMultiplier}x)`
      );
      assert(
        intro.lpCutoffScale <= 0.48 && chorusDrop.lpCutoffScale >= 1.1,
        `${venue}: crowd LP dims in hushed intro (${intro.lpCutoffScale}x) and blooms open on drop (${chorusDrop.lpCutoffScale}x)`
      );
      assert(
        chorus.surgeMultiplier >= 1.85 && chorus.surgeMultiplier <= 2.2,
        `${venue}: sustained chorus climax swells to 1.85..2.20x (got ${chorus.surgeMultiplier}x)`
      );
      assert(
        chorusDrop.surgeMultiplier >= 2.05 && chorusDrop.surgeMultiplier <= 2.35,
        `${venue}: chorus drop eruption peaks in 2.05..2.35x (got ${chorusDrop.surgeMultiplier}x)`
      );
      assert(
        chorusDrop.gain / intro.gain >= 8.5,
        `${venue}: huge >8.5x (>18dB) dynamic contrast between quiet intro and roaring chorus drop`
      );
    }

    // Verify dynamic burst detector: quiet verse -> sudden chorus drop triggers high onsetBoost, then relaxes
    let dynState = { smoothedEnergy: 0.08, baselineEnergy: 0.08, onsetBoost: 0 };
    for (let i = 0; i < 6; i++) {
      dynState = stepConcertCrowdDynamicState(dynState, 0.94, 0.08);
    }
    assert(
      dynState.onsetBoost >= 0.72 && dynState.smoothedEnergy >= 0.65,
      `chorus drop erupts onsetBoost (${dynState.onsetBoost}) & smoothedEnergy (${dynState.smoothedEnergy})`
    );
    const peakOnset = dynState.onsetBoost;
    for (let i = 0; i < 30; i++) {
      dynState = stepConcertCrowdDynamicState(dynState, 0.08, 0.12);
    }
    assert(
      dynState.onsetBoost < peakOnset * 0.25 && dynState.smoothedEnergy < 0.22,
      `crowd naturally hushes back down after bridge enters (onset=${dynState.onsetBoost}, energy=${dynState.smoothedEnergy})`
    );

    const riseStep = stepConcertCrowdEnvelope(0.1, 0.9, 0.125) - 0.1;
    const fallStep = 0.9 - stepConcertCrowdEnvelope(0.9, 0.1, 0.125);
    assert(riseStep > fallStep * 1.8, `asymmetric envelope swells faster (${riseStep.toFixed(3)}) than it hushes (${fallStep.toFixed(3)})`);

    assert(computeConcertMusicEnergyNorm(0) === 0, 'silence maps to 0 energy');
    assert(computeConcertMusicEnergyNorm(0.5) === 1, 'loud climax saturates cleanly at 1');
  });

  await test('12. ConcertWebAudioSubgraph real-time 7-stage graph wiring, smooth 2D seat dragging, venue swaps & true bypass', () => {
    // Lightweight deterministic Web Audio API mock verifying every node, param transition & lifecycle hook
    const makeParam = (initial = 0) => {
      const param = {
        value: initial,
        lastTarget: initial,
        calls: 0,
        cancelScheduledValues: () => param,
        cancelAndHoldAtTime: () => param,
        setValueAtTime: (v: number) => {
          param.value = v;
          param.lastTarget = v;
          param.calls += 1;
          return param;
        },
        setTargetAtTime: (v: number) => {
          param.lastTarget = v;
          param.calls += 1;
          return param;
        },
        linearRampToValueAtTime: (v: number) => {
          param.lastTarget = v;
          param.calls += 1;
          return param;
        },
      };
      return param;
    };
    let nodeCount = 0;
    let connectionCount = 0;
    const createdBiquads: Array<{ type: string; frequency: { value: number }; Q: { value: number } }> = [];
    const createdDelays: Array<{ delayTime: { value: number } }> = [];
    const makeNode = <T extends Record<string, unknown>>(target: T = {} as T): T & { connect: () => void; disconnect: () => void } => {
      nodeCount += 1;
      return Object.assign(target, {
        connect: () => {
          connectionCount += 1;
        },
        disconnect: () => {},
      });
    };
    const mockCtx = {
      sampleRate: 48000,
      currentTime: 1.25,
      createGain: () => makeNode({ gain: makeParam(1) }),
      createBiquadFilter: () => {
        const bq = makeNode({
          type: 'peaking',
          frequency: makeParam(1000),
          Q: makeParam(0.707),
          gain: makeParam(0),
        });
        createdBiquads.push(bq);
        return bq;
      },
      createDelay: () => {
        const d = makeNode({ delayTime: makeParam(0) });
        createdDelays.push(d);
        return d;
      },
      createWaveShaper: () => makeNode({ curve: null, oversample: 'none' }),
      createChannelSplitter: () => makeNode(),
      createChannelMerger: () => makeNode(),
      createConvolver: () => makeNode({ normalize: true, buffer: null }),
      createAnalyser: () =>
        makeNode({
          fftSize: 256,
          smoothingTimeConstant: 0.65,
          getFloatTimeDomainData: (arr: Float32Array) => arr.fill(0.18),
        }),
      createBuffer: (ch: number, len: number, sr: number) => {
        const chans = Array.from({ length: ch }, () => new Float32Array(len));
        return {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          getChannelData: (idx: number) => chans[idx],
        };
      },
      createBufferSource: () =>
        makeNode({
          buffer: null,
          loop: false,
          start: () => {},
          stop: () => {},
        }),
    } as unknown as AudioContext;

    const mockInput = makeNode() as unknown as AudioNode;
    const mockOutput = makeNode() as unknown as AudioNode;
    const mockCrowdDest = makeNode() as unknown as AudioNode;

    const graph = new ConcertWebAudioSubgraph(
      mockCtx,
      mockInput,
      mockOutput,
      mockCrowdDest
    );
    assert(nodeCount >= 75 && connectionCount >= 95, `7-stage diffused graph created cleanly (nodes=${nodeCount}, edges=${connectionCount})`);

    // 1) Verify W3C Web Audio lowpass/highpass Q = 0 dB Butterworth invariant (zero resonance peak!)
    const lpHpNodes = createdBiquads.filter((b) => b.type === 'lowpass' || b.type === 'highpass');
    assert(lpHpNodes.length >= 16, `expected >=16 LP/HP filters in graph (got ${lpHpNodes.length})`);
    for (const f of lpHpNodes) {
      assert(
        f.Q.value === 0,
        `W3C Web Audio ${f.type} @ ${f.frequency.value}Hz must use Q=0 dB flat Butterworth (got Q=${f.Q.value} dB)`
      );
    }

    // 2) Verify 3-stage coprime all-pass diffusers across ER (6) + Slapback (6) + SoFi 3-Tier Echo (8) = 20 allpass filters!
    const allpassNodes = createdBiquads.filter((b) => b.type === 'allpass');
    assert(
      allpassNodes.length >= 20,
      `3-stage coprime all-pass diffusers wired across ER/Slapback/StadiumEcho (got ${allpassNodes.length} allpass nodes)`
    );
    for (const ap of allpassNodes) {
      assert(ap.Q.value >= 0.7 && ap.Q.value <= 1.2, `allpass diffuser Q stays smooth & non-ringing (got Q=${ap.Q.value})`);
    }

    // 3) Verify smooth 145Hz M/S Side lowshelf anchor exists, NO 85Hz LR2 crossover split, NO hollow pinna peaking/notch,
    //    NO 3ms floorBounce / 4ms crossPa comb delays, AND soulful 13.50ms/13.82ms frontArrival IS reconnected!
    const sideBassAnchor = createdBiquads.find((b) => b.type === 'lowshelf' && b.frequency.value === 145);
    const legacyLr2Split = createdBiquads.find((b) => b.frequency.value === 85);
    const hollowPinnaNotch = createdBiquads.find((b) => b.type === 'peaking' && b.frequency.value >= 8000);
    const combFloorOrCrossPa = createdDelays.find((d) => d.delayTime.value >= 0.002 && d.delayTime.value <= 0.005);
    const frontArrivalL = createdDelays.find((d) => Math.abs(d.delayTime.value - 0.0135) < 1e-5);
    const frontArrivalR = createdDelays.find((d) => Math.abs(d.delayTime.value - 0.01382) < 1e-5);
    assert(Boolean(sideBassAnchor), 'smooth 145Hz M/S Side lowshelf bass anchor mounted');
    assert(!legacyLr2Split, 'legacy phase-tearing 85Hz LR2 dual-delay split completely removed');
    assert(!hollowPinnaNotch, 'hollow 8.15kHz dry pinna notch filter completely removed');
    assert(!combFloorOrCrossPa, '3ms floorDelay & 4ms crossPaDelay dry comb nodes completely removed');
    assert(Boolean(frontArrivalL && frontArrivalR), 'soulful db9b695 13.50ms L / 13.82ms R frontArrival air cluster reconnected');

    // 1) Bypassed off state -> strict 1/0
    const dspOff = graph.applySettings(
      { ...CONCERT_MODE_DEFAULTS, enabled: false, venue: 'stadium', seatX: 0.5, seatY: -0.4 },
      false,
      true,
      true
    );
    assert(dspOff.bypassGain === 1 && dspOff.activeGain === 0, 'graph bypasses cleanly when disabled');

    // 2) Live 2D drag across SoFi 360° -> Arena -> Livehouse with zero errors
    const dragPath: Array<[ConcertVenueId, number, number]> = [
      ['stadium', 0, 0.34],
      ['stadium', 0.62, 0.12],
      ['stadium', -0.58, -0.35],
      ['stadium', 0, 0.84],
      ['arena', -0.7, 0.1],
      ['livehouse', 0.65, -0.25],
    ];
    for (const [venue, seatX, seatY] of dragPath) {
      const dsp = graph.applySettings(
        { enabled: true, venue, presence: 0.68, bassPunch: 0.62, seatDistance: 0.4, crowdLevel: 0.25, seatX, seatY },
        false,
        true,
        false
      );
      assert(dsp.active === true && dsp.venue === venue, `graph smoothly applied ${venue} (${seatX}, ${seatY})`);
      graph.updateCrowdReactiveEnvelope(
        { enabled: true, venue, presence: 0.68, bassPunch: 0.62, seatDistance: 0.4, crowdLevel: 0.25, seatX, seatY },
        false,
        true
      );
    }

    // 3) Master A/B bypass toggle & clean disposal
    const dspAb = graph.applySettings(
      { enabled: true, venue: 'stadium', presence: 0.7, bassPunch: 0.7, seatDistance: 0.4, crowdLevel: 0.3, seatX: 0.2, seatY: 0.4 },
      true,
      true,
      false
    );
    assert(dspAb.active === false && dspAb.bypassGain === 1 && dspAb.activeGain === 0, 'graph honors master A/B bypass');
    graph.dispose();
  });

  await test('13. End-to-end PR1+PR2 integration across real SoFi Eras Tour, Arena & Livehouse ticket-map blocks', () => {
    const findSection = (venue: ConcertVenueId, id: string) => {
      const hit = getVenueSections(venue).find((s) => s.id === id);
      assert(Boolean(hit), `${venue} section '${id}' exists in merged geometry`);
      return hit!;
    };

    const evalSection = (venue: ConcertVenueId, id: string) => {
      const sec = findSection(venue, id);
      return computeConcertDspParams({
        enabled: true,
        venue,
        presence: 0.65,
        bassPunch: 0.6,
        seatX: sec.anchor.seatX,
        seatY: sec.anchor.seatY,
      });
    };

    // SoFi Eras Tour West C111 vs South 121 vs East C131 -> Natural Haas >=1.0ms + Golden ILD (3.2..4.2dB) + Natural 1.8..3.0dB Echo Parallax
    const c111 = evalSection('stadium', 'sofi-c111');
    const s121 = evalSection('stadium', 'sofi-121');
    const c131 = evalSection('stadium', 'sofi-c131');
    const c111HaasMs = (c111.binaural.directDelayRightSec - c111.binaural.directDelayLeftSec) * 1000;
    const c111IldDb = 20 * Math.log10(c111.binaural.directIldGainLeft / c111.binaural.directIldGainRight);
    const c131IldDb = 20 * Math.log10(c131.binaural.directIldGainRight / c131.binaural.directIldGainLeft);
    const c111ContraEchoDb = 20 * Math.log10(c111.stadiumEcho.mixGainRight / c111.stadiumEcho.mixGainLeft);
    const c131ContraEchoDb = 20 * Math.log10(c131.stadiumEcho.mixGainLeft / c131.stadiumEcho.mixGainRight);
    const c111ContraTotalHfDb = 20 * Math.log10(c111.binaural.directIldGainRight) + c111.binaural.headShadowRightDb;
    assert(c111HaasMs >= 1.0 && c111HaasMs <= 1.45, `SoFi C111 real West stand Haas lead in 1.0..1.45ms (got ${c111HaasMs.toFixed(2)}ms)`);
    assert(c111IldDb >= 3.2 && c111IldDb <= 4.25, `SoFi C111 real West stand golden ILD in 3.2..4.25dB (got ${c111IldDb.toFixed(2)}dB)`);
    assert(c111ContraTotalHfDb > -7.5 && c111.binaural.headShadowLpRightHz >= 16000, `SoFi C111 contra ear never muffled (total=${c111ContraTotalHfDb.toFixed(2)}dB, LP=${c111.binaural.headShadowLpRightHz}Hz)`);
    assertNear(c111IldDb, c131IldDb, 0.08, 'SoFi C111 & C131 broadband ILD mirror cleanly');
    assert(c111ContraEchoDb >= 1.8 && c111ContraEchoDb <= 3.0 && c131ContraEchoDb >= 1.8 && c131ContraEchoDb <= 3.0, `SoFi C111/C131 opposite-bowl echo parallax in natural 1.8..3.0dB (got ${c111ContraEchoDb.toFixed(2)}dB)`);
    assertNear(s121.binaural.directIldGainLeft, s121.binaural.directIldGainRight, 1e-6, 'SoFi 121 South center exact 0dB ILD');
    assertNear(s121.stadiumEcho.mixGainLeft, s121.stadiumEcho.mixGainRight, 1e-6, 'SoFi 121 South center exact symmetric echo');

    // SoFi VIP C1 vs South 528 500-level Canopy -> clear 3k..4.2kHz Oculus delay-ring vocals + >=10dB effective DRR depth + authentic distant stage convergence
    const f5 = evalSection('stadium', 'sofi-floor-f5');
    const s528 = evalSection('stadium', 'sofi-528');
    const f5Drr = 20 * Math.log10(f5.stage.midDirectGain / Math.max(1e-4, f5.stage.venueSendMidGain * f5.reverb.wetGain));
    const s528Drr = 20 * Math.log10(s528.stage.midDirectGain / Math.max(1e-4, s528.stage.venueSendMidGain * s528.reverb.wetGain));
    assert(f5Drr - s528Drr >= 10.0, `SoFi C1 VIP vs 528 Canopy effective DRR delta >=10dB (${f5Drr.toFixed(1)} vs ${s528Drr.toFixed(1)}dB)`);
    assert(s528.pa.delayRingActive === true && s528.pa.offAxisLpHz >= 8800 && s528.pa.offAxisLpHz <= 10400, `SoFi 528 Canopy engages Oculus delay ring with authentic 110m LP (got ${s528.pa.offAxisLpHz}Hz)`);
    assert(
      computeConcertPaResponseDb(s528, 3000) >= 1.2 && computeConcertPaResponseDb(s528, 4200) >= 0.6,
      'SoFi 528 Canopy sustains crisp, clear 3k..4.2kHz PA horn vocal throw'
    );
    assert(
      f5.stage.sideWidth > s528.stage.sideWidth + 0.9 &&
        s528.stage.sideWidth >= 0.6 &&
        s528.stage.sideWidth <= 0.76,
      `SoFi direct stage converges cleanly from VIP C1 (${f5.stage.sideWidth}) to distant 528 Canopy (${s528.stage.sideWidth} in 0.60..0.76)`
    );

    // Arena West 1F-14 vs East 1F-2 & Livehouse Left Bar vs Right Booth -> Golden 3.0..4.2dB ILD + >=0.9ms Haas + Natural Slapback Parallax
    const arWest = evalSection('arena', 'arena-1f-14');
    const arEast = evalSection('arena', 'arena-1f-2');
    const arWestHaasMs = (arWest.binaural.directDelayRightSec - arWest.binaural.directDelayLeftSec) * 1000;
    const arWestIld = 20 * Math.log10(arWest.binaural.directIldGainLeft / arWest.binaural.directIldGainRight);
    const arWestSlap = 20 * Math.log10(arWest.slapback.mixGainRight / arWest.slapback.mixGainLeft);
    assert(
      arWestHaasMs >= 0.9 && arWestIld >= 3.0 && arWestIld <= 4.25 && arWestSlap >= 1.6 && arWestSlap <= 2.8,
      `Arena 1F-14 West Haas=${arWestHaasMs.toFixed(2)}ms, ILD=${arWestIld.toFixed(2)}dB, opposite slapback=${arWestSlap.toFixed(2)}dB`
    );
    assertNear(arWestIld, 20 * Math.log10(arEast.binaural.directIldGainRight / arEast.binaural.directIldGainLeft), 0.08, 'Arena West/East ILD symmetric');

    const lhWest = evalSection('livehouse', 'livehouse-left-bar');
    const lhEast = evalSection('livehouse', 'livehouse-right-booth');
    const lhWestHaasMs = (lhWest.binaural.directDelayRightSec - lhWest.binaural.directDelayLeftSec) * 1000;
    const lhWestIld = 20 * Math.log10(lhWest.binaural.directIldGainLeft / lhWest.binaural.directIldGainRight);
    assert(
      lhWestHaasMs >= 0.9 && lhWestIld >= 3.0 && lhWestIld <= 4.25 && lhWest.binaural.floorBounceGain === 0,
      `Livehouse left bar Haas=${lhWestHaasMs.toFixed(2)}ms, ILD=${lhWestIld.toFixed(2)}dB, zero 3ms floorBounce`
    );
    assertNear(lhWestIld, 20 * Math.log10(lhEast.binaural.directIldGainRight / lhEast.binaural.directIldGainLeft), 0.08, 'Livehouse L/R ILD symmetric');
  });

  await test('14. Three Acoustic Profiles (classic 100% preserved / imax-film transient-diff chorus-bloom / fancam-live warm-vocal 40m air & vivid echo)', async () => {
    // 1) 'classic' profile === omitted profile bit-for-bit AND golden invariants 100% unchanged across all 3 venues
    const classicGolden: Record<
      ConcertVenueId,
      {
        subWallHz: number;
        mudCutHz: number;
        hornPresenceHz: number;
        airAbsorptionHz: number;
        venueSendMidGain: number;
        postWarmthHz: number;
      }
    > = {
      livehouse: {
        subWallHz: 56.337,
        mudCutHz: 310,
        hornPresenceHz: 2600,
        airAbsorptionHz: 10500,
        venueSendMidGain: 0.48,
        postWarmthHz: 5200,
      },
      arena: {
        subWallHz: 53.782,
        mudCutHz: 320,
        hornPresenceHz: 3150,
        airAbsorptionHz: 10500,
        venueSendMidGain: 0.48,
        postWarmthHz: 3800,
      },
      stadium: {
        subWallHz: 45.228,
        mudCutHz: 335,
        hornPresenceHz: 2950,
        airAbsorptionHz: 10500,
        venueSendMidGain: 0.48,
        postWarmthHz: 3000,
      },
    };
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const fixedTelem: ConcertSeatTelemetry = {
        venue,
        seatX: 0,
        seatY: 0.25,
        seatDistance: 0.42,
        stageDistanceMeters: venue === 'livehouse' ? 10 : venue === 'arena' ? 33 : 59,
        compassAngleDeg: 0,
        binauralAzimuthDeg: 0,
        paOffAxisNorm: 0.1,
        tier: 'lower-bowl',
        elevationNorm: 0.28,
        wallAsymmetry: 0,
        leftBoundaryMeters: 40,
        rightBoundaryMeters: 40,
        rearBoundaryMeters: 60,
        canopyHeightMeters: 28,
        sectionId: `${venue}-golden`,
        sectionName: '黄金位',
        compassLabel: '正南',
      };
      const omitted = computeConcertDspParams({ enabled: true, venue, presence: 0.65, bassPunch: 0.6, seatDistance: 0.42 }, false, fixedTelem);
      const explicit = computeConcertDspParams({ enabled: true, venue, profile: 'classic', presence: 0.65, bassPunch: 0.6, seatDistance: 0.42 }, false, fixedTelem);
      assert(omitted.profile === 'classic' && explicit.profile === 'classic', `${venue}: default profile is classic`);
      assert(
        JSON.stringify(omitted) === JSON.stringify(explicit),
        `${venue}: explicit classic profile matches omitted baseline 100% identically`
      );
      assert(explicit.reverbDucker.enabled === false, `${venue}: classic keeps reverb ducker disabled`);
      const g = classicGolden[venue];
      assertNear(explicit.pa.subWallHz, g.subWallHz, 1e-3, `${venue} classic subWallHz untouched`);
      assert(
        explicit.pa.mudCutHz === g.mudCutHz &&
          explicit.pa.hornPresenceHz === g.hornPresenceHz &&
          explicit.pa.airAbsorptionHz === g.airAbsorptionHz &&
          explicit.stage.venueSendMidGain === g.venueSendMidGain &&
          explicit.reverb.postWarmthHz === g.postWarmthHz,
        `${venue}: classic golden acoustic parameters 100% preserved`
      );
    }

    // 2) 'imax-film' profile: elastic cinema sub, velvet highs, golden M/S separation & transient-differential chorus-bloom ducker
    const sofi500Telem: ConcertSeatTelemetry = {
      venue: 'stadium',
      seatX: 0,
      seatY: 0.84,
      seatDistance: 1.0,
      stageDistanceMeters: 122,
      compassAngleDeg: 0,
      binauralAzimuthDeg: 0,
      paOffAxisNorm: 0.8,
      tier: 'upper-stand',
      elevationNorm: 1.0,
      wallAsymmetry: 0,
      leftBoundaryMeters: 105,
      rightBoundaryMeters: 105,
      rearBoundaryMeters: 45,
      canopyHeightMeters: 20,
      sectionId: 'sofi-528',
      sectionName: 'SoFi 500 山顶',
      compassLabel: '正南',
    };

    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const classicMid = computeConcertDspParams({
        enabled: true,
        venue,
        profile: 'classic',
        presence: 0.65,
        bassPunch: 0.6,
        seatDistance: 0.38,
      });
      const imaxMid = computeConcertDspParams({
        enabled: true,
        venue,
        profile: 'imax-film',
        presence: 0.65,
        bassPunch: 0.6,
        seatDistance: 0.38,
      });
      assert(imaxMid.profile === 'imax-film', `${venue} imax-film: profile tagged`);
      // Golden IMAX M/S separation (Mid 0.42, wide Side 1.26..1.48, >=360Hz HPF) & translucent reverb sweet-spot (+3% vs classic)
      assert(
        imaxMid.stage.venueSendMidGain === 0.42 &&
          imaxMid.stage.venueSendSideGain >= 1.26 &&
          imaxMid.stage.venueSendSideGain <= 1.48 &&
          imaxMid.stage.venueSendHpHz >= 360 &&
          imaxMid.stage.venueSendLpHz >= 8600,
        `${venue} imax-film: golden M/S send (Mid=${imaxMid.stage.venueSendMidGain}, Side=${imaxMid.stage.venueSendSideGain}, ${imaxMid.stage.venueSendHpHz}..${imaxMid.stage.venueSendLpHz}Hz)`
      );
      assert(
        imaxMid.reverb.wetGain > classicMid.reverb.wetGain * 1.02,
        `${venue} imax-film: translucent cinema reverb sweet-spot (${imaxMid.reverb.wetGain} vs classic ${classicMid.reverb.wetGain})`
      );
      assert(
        imaxMid.reverb.postWarmthHz === 6200 &&
          imaxMid.reverb.postWarmthDb >= 1.8 &&
          imaxMid.reverb.postWarmthDb <= 2.4,
        `${venue} imax-film: crystal 6200Hz starlight sparkle +1.8..+2.4dB (got ${imaxMid.reverb.postWarmthDb}dB)`
      );
      assert(
        imaxMid.pa.chestBodyHz === 115 && imaxMid.pa.chestBodyDb >= 0 && imaxMid.pa.chestBodyDb <= 0.6,
        `${venue} imax-film: near-field 115Hz punch already relaxed at mid seat (${imaxMid.pa.chestBodyDb}dB)`
      );
      assert(
        imaxMid.pa.mudCutHz === 310 && imaxMid.pa.mudCutDb <= -3.6 && imaxMid.pa.mudCutDb >= -4.5,
        `${venue} imax-film: 310Hz clean scoop -3.6..-4.5dB (got ${imaxMid.pa.mudCutDb}dB)`
      );
      assert(
        imaxMid.pa.hornPresenceHz === 3550 &&
          imaxMid.pa.hornPresenceQ === 0.78 &&
          imaxMid.pa.hornPresenceDb >= 1.6 &&
          imaxMid.pa.hornPresenceDb <= 2.8,
        `${venue} imax-film: silky 3550Hz vocal presence at mid seat @ Q=0.78 (got ${imaxMid.pa.hornPresenceDb}dB)`
      );
      assert(
        imaxMid.pa.airAbsorptionHz === 10500 &&
          computeConcertPaResponseDb(imaxMid, 10500) >= 0.7 &&
          computeConcertPaResponseDb(imaxMid, 10500) <= 1.8,
        `${venue} imax-film: 10.5kHz cinema air at mid seat (got ${computeConcertPaResponseDb(imaxMid, 10500).toFixed(2)}dB)`
      );
      assert(
        imaxMid.pa.subWallHz >= 50.5 &&
          imaxMid.pa.subWallHz <= 53.5 &&
          imaxMid.pa.subWallQ === 0.84 &&
          imaxMid.pa.subWallDb >= 4.2 &&
          imaxMid.pa.subWallDb <= 5.8,
        `${venue} imax-film: elastic cinema dual-18 sub ~52Hz @ Q=0.84 at mid seat (got ${imaxMid.pa.subWallHz}Hz, +${imaxMid.pa.subWallDb}dB)`
      );
      assert(
        imaxMid.reverbDucker.enabled === true &&
          imaxMid.reverbDucker.duckFloorGain >= 0.7 &&
          imaxMid.reverbDucker.duckFloorGain <= 0.79 &&
          imaxMid.reverbDucker.chorusSwellGain >= 1.02 &&
          imaxMid.reverbDucker.chorusSwellGain <= 1.07 &&
          imaxMid.reverbDucker.bloomPeakGain >= 1.1 &&
          imaxMid.reverbDucker.bloomPeakGain <= 1.16 &&
          imaxMid.reverbDucker.attackSec <= 0.03 &&
          imaxMid.reverbDucker.releaseSec === 0.18,
        `${venue} imax-film: transient-differential ducker calibrated & capped <=1.16x (floor=${imaxMid.reverbDucker.duckFloorGain}, chorus=${imaxMid.reverbDucker.chorusSwellGain}, bloom=${imaxMid.reverbDucker.bloomPeakGain}, rel=${imaxMid.reverbDucker.releaseSec}s)`
      );
    }

    // Even at SoFi 500 Mountain Canopy, imax-film keeps authentic 100m cinema air absorption, 6200Hz canopy sparkle & <=1.16x bloom!
    const imax500 = computeConcertDspParams(
      { enabled: true, venue: 'stadium', profile: 'imax-film', presence: 0.65, bassPunch: 0.6 },
      false,
      sofi500Telem
    );
    assert(
      computeConcertPaResponseDb(imax500, 10500) >= -5.6 &&
        computeConcertPaResponseDb(imax500, 10500) <= -3.5 &&
        imax500.reverb.postWarmthDb >= 1.8 &&
        imax500.reverbDucker.bloomPeakGain <= 1.16,
      `SoFi 500 imax-film applies authentic cinema air absorption (10.5k=${computeConcertPaResponseDb(imax500, 10500).toFixed(2)}dB, postWarmth=+${imax500.reverb.postWarmthDb}dB, bloom=${imax500.reverbDucker.bloomPeakGain}x)`
    );

    // Transient-Differential Ducker 3-Phase Verification:
    // Phase A: Sudden syllable / snare transient attack (0.18 -> 0.92) -> crisp gentle duck (-2.0..-3.2 dB -> 0.70..0.79)
    let duckState = { fastEnergy: 0.18, phraseEnergy: 0.18, reverbGainMult: 1, echoGainMult: 1 };
    for (let i = 0; i < 3; i++) {
      duckState = stepConcertReverbDucker(duckState, 0.92, imax500.reverbDucker, 0.03);
    }
    assert(
      duckState.reverbGainMult >= 0.7 && duckState.reverbGainMult <= 0.79,
      `imax-film Phase A transient attack crisply ducks reverb to 0.70..0.79 (got ${duckState.reverbGainMult}x)`
    );
    assert(
      duckState.echoGainMult >= 0.76 && duckState.echoGainMult <= 0.88,
      `imax-film Phase A gently tucks echoes alongside reverb (${duckState.echoGainMult}x)`
    );

    // Phase B: Sustained high-energy chorus climax (0.92 held ~1.4s) -> NEVER choked dry! Swells to 1.02..1.07x!
    for (let i = 0; i < 48; i++) {
      duckState = stepConcertReverbDucker(duckState, 0.92, imax500.reverbDucker, 0.03);
    }
    assert(
      duckState.reverbGainMult >= 1.02 && duckState.reverbGainMult <= 1.07,
      `imax-film Phase B sustained chorus climax opens smoothly instead of choking dry (got ${duckState.reverbGainMult}x)`
    );

    // Phase C: Phrase ending / breath pause (0.92 -> 0.04) -> within 180ms (6 * 30ms), blooms cleanly into 1.11..1.16x!
    for (let i = 0; i < 6; i++) {
      duckState = stepConcertReverbDucker(duckState, 0.04, imax500.reverbDucker, 0.03);
    }
    assert(
      duckState.reverbGainMult >= 1.11 && duckState.reverbGainMult <= 1.16,
      `imax-film Phase C phrase-tail blossoms cleanly into 1.11..1.16x within 180ms (got ${duckState.reverbGainMult}x)`
    );

    // 3) 'fancam-live' profile: warm intact vocal body, 40m air wavefront + extra pre-delay, vivid >340Hz echoes & stand crowd fusion
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const classic = computeConcertDspParams({
        enabled: true,
        venue,
        profile: 'classic',
        presence: 0.65,
        bassPunch: 0.6,
        seatDistance: 0.42,
        crowdLevel: 0.25,
      });
      const fancam = computeConcertDspParams({
        enabled: true,
        venue,
        profile: 'fancam-live',
        presence: 0.65,
        bassPunch: 0.6,
        seatDistance: 0.42,
        crowdLevel: 0.25,
      });
      assert(fancam.profile === 'fancam-live', `${venue} fancam-live: profile tagged`);
      // Warm balanced vocal fundamental (no -6dB thin low-mid scoop!)
      assert(
        fancam.pa.chestBodyHz === 185 &&
          fancam.pa.chestBodyDb <= -1.5 &&
          fancam.pa.chestBodyDb >= -2.5,
        `${venue} fancam-live: refined 185Hz de-proximity trim -1.5..-2.5dB (got ${fancam.pa.chestBodyDb}dB)`
      );
      assert(
        fancam.pa.mudCutHz === 335 &&
          fancam.pa.mudCutDb <= -2.4 &&
          fancam.pa.mudCutDb >= -3.0,
        `${venue} fancam-live: refined 335Hz anti-boxiness -2.4..-3.0dB (got ${fancam.pa.mudCutDb}dB)`
      );
      const body240Db = computeConcertPaResponseDb(fancam, 240);
      const body260Db = computeConcertPaResponseDb(fancam, 260);
      assert(
        body240Db > -4.0 && body260Db > -4.2,
        `${venue} fancam-live: preserves warm vocal fundamental body at 240..260Hz (got ${body240Db.toFixed(2)} / ${body260Db.toFixed(2)}dB, never -6dB hollowed)`
      );
      assert(
        fancam.pa.hornPresenceHz === 2950 &&
          fancam.pa.hornPresenceQ === 0.8 &&
          fancam.pa.hornPresenceDb >= 1.6 &&
          fancam.pa.hornPresenceDb <= 2.9,
        `${venue} fancam-live: open 2950Hz PA line-array throw @ Q=0.80 (got ${fancam.pa.hornPresenceDb}dB)`
      );
      assert(
        fancam.pa.airAbsorptionHz === 9200 &&
          computeConcertPaResponseDb(fancam, 10500) >= -0.4 &&
          computeConcertPaResponseDb(fancam, 10500) <= 0.8,
        `${venue} fancam-live: 9.2kHz open night-sky clarity at mid seat (10.5k=${computeConcertPaResponseDb(fancam, 10500).toFixed(2)}dB)`
      );
      const pullbackRatio = fancam.stage.midDirectGain / classic.stage.midDirectGain;
      assert(
        pullbackRatio >= 0.88 && pullbackRatio <= 0.96,
        `${venue} fancam-live: direct vocal steps back cleanly into audience stands without drowning (ratio=${pullbackRatio.toFixed(3)})`
      );
      // 40m real audience-stand air cluster (16.5ms L / 17.4ms R, gain 0.18..0.30) + Haas-fused +2ms extra air pre-delay
      assertNear(fancam.stage.frontArrivalLeftSec, 0.0165, 5e-4, `${venue} fancam-live frontArrival L ~16.5ms`);
      assertNear(fancam.stage.frontArrivalRightSec, 0.0174, 5e-4, `${venue} fancam-live frontArrival R ~17.4ms`);
      assert(
        fancam.stage.frontArrivalGain >= 0.18 &&
          fancam.stage.frontArrivalGain <= 0.3 &&
          fancam.stage.frontArrivalGain > classic.stage.frontArrivalGain,
        `${venue} fancam-live: strengthened 40m stage air cluster (gain=${fancam.stage.frontArrivalGain})`
      );
      const extraPreDelayDeltaMs =
        (fancam.reverb.extraPreDelaySec - classic.reverb.extraPreDelaySec) * 1000;
      assert(
        extraPreDelayDeltaMs >= 1.8 && extraPreDelayDeltaMs <= 2.5,
        `${venue} fancam-live: adds Haas-fused +2ms stand air pre-delay (got +${extraPreDelayDeltaMs.toFixed(1)}ms)`
      );
      assert(
        fancam.stage.venueSendHpHz >= 350 && fancam.stage.venueSendMidGain === 0.56,
        `${venue} fancam-live: reverb send HPF >=350Hz & Mid=0.56 keeps rich echoes crystal clean (${fancam.stage.venueSendHpHz}Hz)`
      );
      assert(
        fancam.slapback.hpfHz === 360 &&
          fancam.slapback.lpfHz >= 2200 &&
          fancam.slapback.lpfHz <= 2800 &&
          fancam.slapback.mixGain >= classic.slapback.mixGain * 1.05,
        `${venue} fancam-live: silky mud-free cross-stand slapback (${fancam.slapback.mixGain} vs ${classic.slapback.mixGain}, ${fancam.slapback.hpfHz}..${fancam.slapback.lpfHz}Hz)`
      );
      assert(
        fancam.reverb.wetGain >= classic.reverb.wetGain * 1.05 && fancam.reverb.postWarmthDb >= 0.65,
        `${venue} fancam-live: open airy stand reverberation (${fancam.reverb.wetGain} vs ${classic.reverb.wetGain}, warmth=+${fancam.reverb.postWarmthDb}dB)`
      );
      // Audience-stand binaural crowd perspective fusion
      assert(
        fancam.crowd.elevationGainScale > classic.crowd.elevationGainScale &&
          fancam.crowd.stereoWidth > classic.crowd.stereoWidth,
        `${venue} fancam-live: richer adjacent-stand crowd fusion (elev=${fancam.crowd.elevationGainScale}>${classic.crowd.elevationGainScale}, width=${fancam.crowd.stereoWidth}>${classic.crowd.stereoWidth})`
      );
      const fancamIntroCrowd = computeConcertCrowdReactiveGain({
        crowdLevel: 0.25,
        venue,
        musicRms: 0.015,
        active: true,
        elevationGainScale: fancam.crowd.elevationGainScale,
        profile: 'fancam-live',
      });
      const fancamDropCrowd = computeConcertCrowdReactiveGain({
        crowdLevel: 0.25,
        venue,
        musicRms: 0.38,
        active: true,
        onsetBoost: 1.0,
        elevationGainScale: fancam.crowd.elevationGainScale,
        profile: 'fancam-live',
      });
      assert(
        fancamDropCrowd.gain / fancamIntroCrowd.gain >= 10.0,
        `${venue} fancam-live: audience crowd breathes quietly in intro and erupts vividly on chorus drop (${(fancamDropCrowd.gain / fancamIntroCrowd.gain).toFixed(1)}x)`
      );
      if (venue === 'stadium') {
        const echoBoost = fancam.stadiumEcho.mixGain / classic.stadiumEcho.mixGain;
        assert(
          echoBoost >= 1.05 &&
            echoBoost <= 1.15 &&
            fancam.stadiumEcho.hpfHz === 360 &&
            fancam.stadiumEcho.lpfHz >= 2200 &&
            fancam.stadiumEcho.lpfHz <= 2800,
          `SoFi fancam-live: silky night-sky 3-tier stadium echo boosted ${echoBoost.toFixed(2)}x (${fancam.stadiumEcho.hpfHz}..${fancam.stadiumEcho.lpfHz}Hz)`
        );
      }
    }

    // 4) Profile-aware SoFi Stadium IRs: imax-film & fancam-live are dramatically clearer than classic while keeping exact Parseval L2
    const classicStIr = synthesizeConcertVenueImpulseSamples('stadium', 48000, { profile: 'classic' });
    const imaxStIr = synthesizeConcertVenueImpulseSamples('stadium', 48000, { profile: 'imax-film' });
    const fancamStIr = synthesizeConcertVenueImpulseSamples('stadium', 48000, { profile: 'fancam-live' });
    const classicM = measureImpulseAcousticMetrics(classicStIr);
    const imaxM = measureImpulseAcousticMetrics(imaxStIr);
    const fancamM = measureImpulseAcousticMetrics(fancamStIr);

    assert(
      imaxM.hfBrightnessRatio > classicM.hfBrightnessRatio * 2.5 &&
        fancamM.hfBrightnessRatio > classicM.hfBrightnessRatio * 2.5,
      `SoFi profile IRs open up crystal clarity (classic=${classicM.hfBrightnessRatio}, imax=${imaxM.hfBrightnessRatio}, fancam=${fancamM.hfBrightnessRatio})`
    );
    assertNear(imaxStIr.measuredL2, classicStIr.measuredL2, 2e-3, 'imax-film SoFi IR exact Parseval L2');
    assertNear(fancamStIr.measuredL2, classicStIr.measuredL2, 2e-3, 'fancam-live SoFi IR exact Parseval L2');

    const imaxStAsync = await synthesizeConcertVenueImpulseAsync('stadium', 48000, {
      profile: 'imax-film',
      sliceBudgetMs: 1.5,
      allowYield: true,
    });
    assertNear(imaxStAsync.measuredL2, imaxStIr.measuredL2, 1e-6, 'async imax-film IR matches sync identically');
  });

  await test('15. ConcertWebAudioSubgraph real-time transient-diff chorus-bloom ducker (even when crowdLevel=0), open echo feedback LPF & 3-profile hot-swapping', () => {
    let mockSignalRms = 0.04;
    const makeParam = (initial = 0) => {
      const param = {
        value: initial,
        lastTarget: initial,
        calls: 0,
        cancelScheduledValues: () => param,
        cancelAndHoldAtTime: () => param,
        setValueAtTime: (v: number) => {
          param.value = v;
          param.lastTarget = v;
          param.calls += 1;
          return param;
        },
        setTargetAtTime: (v: number) => {
          param.value = v;
          param.lastTarget = v;
          param.calls += 1;
          return param;
        },
        linearRampToValueAtTime: (v: number) => {
          param.value = v;
          param.lastTarget = v;
          param.calls += 1;
          return param;
        },
      };
      return param;
    };
    const gainNodes: Array<{ gain: ReturnType<typeof makeParam> }> = [];
    const biquadNodes: Array<{
      type: string;
      frequency: ReturnType<typeof makeParam>;
      Q: ReturnType<typeof makeParam>;
      gain: ReturnType<typeof makeParam>;
    }> = [];
    const makeNode = <T extends Record<string, unknown>>(target: T = {} as T) =>
      Object.assign(target, { connect: () => {}, disconnect: () => {} });
    const mockCtx = {
      sampleRate: 48000,
      currentTime: 2.0,
      createGain: () => {
        const g = makeNode({ gain: makeParam(1) });
        gainNodes.push(g);
        return g;
      },
      createBiquadFilter: () => {
        const bq = makeNode({
          type: 'peaking',
          frequency: makeParam(1000),
          Q: makeParam(0.707),
          gain: makeParam(0),
        });
        biquadNodes.push(bq);
        return bq;
      },
      createDelay: () => makeNode({ delayTime: makeParam(0) }),
      createWaveShaper: () => makeNode({ curve: null, oversample: 'none' }),
      createChannelSplitter: () => makeNode(),
      createChannelMerger: () => makeNode(),
      createConvolver: () => makeNode({ normalize: true, buffer: null }),
      createAnalyser: () =>
        makeNode({
          fftSize: 256,
          smoothingTimeConstant: 0.5,
          getFloatTimeDomainData: (arr: Float32Array) => arr.fill(mockSignalRms),
        }),
      createBuffer: (ch: number, len: number, sr: number) => {
        const chans = Array.from({ length: ch }, () => new Float32Array(len));
        return {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          getChannelData: (idx: number) => chans[idx],
        };
      },
      createBufferSource: () =>
        makeNode({ buffer: null, loop: false, start: () => {}, stop: () => {} }),
    } as unknown as AudioContext;

    const graph = new ConcertWebAudioSubgraph(
      mockCtx,
      makeNode() as unknown as AudioNode,
      makeNode() as unknown as AudioNode,
      makeNode() as unknown as AudioNode
    );

    // Enable imax-film with crowdLevel=0: transient-differential reverb ducker MUST still run!
    const imaxSettings = {
      enabled: true,
      venue: 'stadium' as ConcertVenueId,
      profile: 'imax-film' as ConcertAcousticProfile,
      presence: 0.68,
      bassPunch: 0.6,
      seatDistance: 0.45,
      crowdLevel: 0,
    };
    const dspImax = graph.applySettings(imaxSettings, false, true, true);
    assert(dspImax.profile === 'imax-film' && dspImax.reverbDucker.enabled === true, 'graph activates imax-film ducker');

    // 1) Quiet baseline -> sudden transient syllable/drum strike (RMS 0.04 -> 0.34) -> crisp duck [0.70..0.80]
    mockSignalRms = 0.04;
    for (let i = 0; i < 6; i++) {
      graph.updateCrowdReactiveEnvelope(imaxSettings, false, true);
    }
    mockSignalRms = 0.34;
    for (let i = 0; i < 2; i++) {
      graph.updateCrowdReactiveEnvelope(imaxSettings, false, true);
    }
    const transientDuckedGains = gainNodes.filter(
      (g) => g.gain.lastTarget >= 0.7 && g.gain.lastTarget <= 0.82
    );
    assert(
      transientDuckedGains.length >= 1,
      `real-time imax-film graph crisply ducks reverb on sudden vocal/drum onset even when crowdLevel=0`
    );

    // 2) Sustained chorus climax (RMS 0.34 held ~1.5s) -> reverb opens smoothly into [1.02..1.10]!
    for (let i = 0; i < 38; i++) {
      graph.updateCrowdReactiveEnvelope(imaxSettings, false, true);
    }
    const chorusSwellGains = gainNodes.filter(
      (g) => g.gain.lastTarget >= 1.02 && g.gain.lastTarget <= 1.1
    );
    assert(
      chorusSwellGains.length >= 1,
      `real-time imax-film graph opens smooth IMAX chorus swell (>1.02x) during sustained loud chorus`
    );

    // 3) Phrase breath pause (RMS = 0.012) -> reverb blooms gently into starry sky (1.11..1.16x cap)!
    mockSignalRms = 0.012;
    for (let i = 0; i < 5; i++) {
      graph.updateCrowdReactiveEnvelope(imaxSettings, false, true);
    }
    const bloomedGains = gainNodes.filter(
      (g) => g.gain.lastTarget >= 1.11 && g.gain.lastTarget <= 1.16
    );
    assert(
      bloomedGains.length >= 1,
      `real-time imax-film graph blooms reverb tail cleanly (1.11..1.16x) within ~200ms on phrase breath gap`
    );

    // 4) Hot-switch to fancam-live (silky vocal-air echo feedback LPF <=2450Hz, zero snare double-hit) & classic (1850Hz)
    const dspFancam = graph.applySettings({ ...imaxSettings, profile: 'fancam-live', crowdLevel: 0.25 }, false, true, false);
    const openEchoFbLps = biquadNodes.filter(
      (b) => b.type === 'lowpass' && b.frequency.lastTarget >= 2100 && b.frequency.lastTarget <= 2450
    );
    assert(
      openEchoFbLps.length >= 2,
      `fancam-live tunes SoFi 3-tier echo feedback LPF smoothly into 2100..2450Hz for zero-snare stadium air ripples (found ${openEchoFbLps.length})`
    );
    const dspClassic = graph.applySettings({ ...imaxSettings, profile: 'classic', crowdLevel: 0.25 }, false, true, false);
    const classicEchoFbLps = biquadNodes.filter(
      (b) => b.type === 'lowpass' && b.frequency.lastTarget === 1850
    );
    assert(
      classicEchoFbLps.length >= 2,
      `classic preserves exact 1850Hz SoFi echo feedback LPF (found ${classicEchoFbLps.length})`
    );
    assert(dspFancam.profile === 'fancam-live' && dspClassic.profile === 'classic', 'graph hot-switches all 3 profiles cleanly');

    graph.dispose();
  });

  await test('16. 前-中-后全席位六维单调物理纵深梯度硬性门禁（三场馆 × 三模式 + SoFi C1/121/528 + 21步单调扫频 + 极限压测）', () => {
    const venues: ConcertVenueId[] = ['livehouse', 'arena', 'stadium'];
    const profiles: ConcertAcousticProfile[] = ['classic', 'imax-film', 'fancam-live'];
    const venuePreDelayCeilingSec: Record<ConcertVenueId, number> = {
      livehouse: 0.018,
      arena: 0.03,
      stadium: 0.041,
    };
    const profileMinDirect: Record<ConcertAcousticProfile, number> = {
      'imax-film': 0.7,
      classic: 0.66,
      'fancam-live': 0.62,
    };
    const farthestSections: Record<ConcertVenueId, string> = {
      livehouse: 'livehouse-balcony-left',
      arena: 'arena-2f-303',
      stadium: 'sofi-528',
    };

    const effDirectDb = (dsp: ReturnType<typeof computeConcertDspParams>) =>
      20 * Math.log10(dsp.pa.headroomLinear * dsp.stage.midDirectGain);

    for (const venue of venues) {
      const maxPreSec = venuePreDelayCeilingSec[venue];
      const farSec = getVenueSections(venue).find((s) => s.id === farthestSections[venue]);
      assert(Boolean(farSec), `${venue}: farthest map section '${farthestSections[venue]}' exists`);

      for (const profile of profiles) {
        const tag = `${venue}/${profile}`;
        const frontDsp = computeConcertDspParams({
          enabled: true,
          venue,
          profile,
          presence: 0.62,
          bassPunch: 0.58,
          seatDistance: 0.0,
          crowdLevel: 0.2,
        });
        const midDsp = computeConcertDspParams({
          enabled: true,
          venue,
          profile,
          presence: 0.62,
          bassPunch: 0.58,
          seatDistance: 0.32,
          crowdLevel: 0.2,
        });
        const backDsp = computeConcertDspParams({
          enabled: true,
          venue,
          profile,
          presence: 0.62,
          bassPunch: 0.58,
          seatDistance: 1.0,
          crowdLevel: 0.2,
        });

        // Dim 1: Effective Direct Level Drop (3.5..5.2dB Front->Back, >=1.4dB Front->Mid, Back midDirectGain >= 0.62)
        const dirF = effDirectDb(frontDsp);
        const dirM = effDirectDb(midDsp);
        const dirB = effDirectDb(backDsp);
        const dirDropFM = dirF - dirM;
        const dirDropFB = dirF - dirB;
        assert(
          dirDropFB >= 3.5 && dirDropFB <= 5.2,
          `${tag}: effDirectDb(Front)-effDirectDb(Back) must span 3.5..5.2dB (got ${dirDropFB.toFixed(2)}dB)`
        );
        assert(
          dirDropFM >= 1.4,
          `${tag}: effDirectDb(Front)-effDirectDb(Mid) must be >=1.4dB (got ${dirDropFM.toFixed(2)}dB)`
        );
        assert(
          backDsp.stage.midDirectGain >= 0.62 &&
            backDsp.stage.midDirectGain >= profileMinDirect[profile],
          `${tag}: Back midDirectGain (${backDsp.stage.midDirectGain}) stays >= ${profileMinDirect[profile]} (>=0.62)`
        );

        // Dim 2: Direct Stage Perspective Width Convergence (Front >=1.80 -> Mid 1.45..1.68 -> Authentic Far Angular Width) + 360° Wide Hall Send (1.48..1.66)
        const farSwBounds: Record<ConcertVenueId, readonly [number, number]> = {
          stadium: [0.55, 0.74],
          arena: [0.66, 0.8],
          livehouse: [0.8, 0.92],
        };
        const [swMin, swMax] = farSwBounds[venue];
        assert(
          frontDsp.stage.sideWidth >= 1.8 &&
            midDsp.stage.sideWidth >= 1.45 &&
            midDsp.stage.sideWidth <= 1.68 &&
            backDsp.stage.sideWidth >= swMin &&
            backDsp.stage.sideWidth <= swMax &&
            frontDsp.stage.sideWidth - backDsp.stage.sideWidth >= 0.9,
          `${tag}: sideWidth converges realistically >=0.90 (${frontDsp.stage.sideWidth} -> ${midDsp.stage.sideWidth} -> ${backDsp.stage.sideWidth})`
        );
        assert(
          backDsp.stage.venueSendSideGain >= 1.48 &&
            backDsp.stage.venueSendSideGain <= 1.66,
          `${tag}: far venueSendSideGain widens for 360° bowl wrap in 1.48..1.66 (got ${backDsp.stage.venueSendSideGain})`
        );

        // Dim 3: 55Hz Sub-Bass Chest Slam Drop (>=3.4dB Front->Back) while retaining deep ground-wave sub at far stands
        const r55F = computeConcertPaResponseDb(frontDsp, 55);
        const r55M = computeConcertPaResponseDb(midDsp, 55);
        const r55B = computeConcertPaResponseDb(backDsp, 55);
        assert(
          r55F > r55M && r55M > r55B && r55F - r55B >= 3.4,
          `${tag}: 55Hz drops monotonically >=3.4dB (${r55F.toFixed(2)} -> ${r55M.toFixed(2)} -> ${r55B.toFixed(2)}, drop=${(r55F - r55B).toFixed(2)}dB)`
        );
        assert(
          frontDsp.pa.subWallDb >= 6.6 &&
            frontDsp.pa.subWallDb <= 7.8 &&
            midDsp.pa.subWallDb >= 4.5 &&
            midDsp.pa.subWallDb <= 5.4 &&
            backDsp.pa.subWallDb >= 2.8 &&
            backDsp.pa.subWallDb <= 4.1,
          `${tag}: default subWallDb tracks 6.6..7.8 -> 4.5..5.4 -> 2.8..4.1 (${frontDsp.pa.subWallDb} -> ${midDsp.pa.subWallDb} -> ${backDsp.pa.subWallDb})`
        );

        // Dim 4: 3.3kHz Monotonic Horn Presence (Front > Mid > Back >= +1.2dB, ZERO inversion!) & Authentic ISO 9613-1 10.5kHz Air Absorption
        const r33F = computeConcertPaResponseDb(frontDsp, 3300);
        const r33M = computeConcertPaResponseDb(midDsp, 3300);
        const r33B = computeConcertPaResponseDb(backDsp, 3300);
        assert(
          r33F > r33M && r33M > r33B && r33B >= 1.2,
          `${tag}: 3.3kHz strictly monotonic Front > Mid > Back >= +1.2dB (${r33F.toFixed(2)} -> ${r33M.toFixed(2)} -> ${r33B.toFixed(2)}dB)`
        );
        const r105F = computeConcertPaResponseDb(frontDsp, 10500);
        const r105M = computeConcertPaResponseDb(midDsp, 10500);
        const r105B = computeConcertPaResponseDb(backDsp, 10500);
        const minAirDropDb = venue === 'stadium' ? 7.0 : venue === 'arena' ? 6.0 : 4.8;
        assert(
          r105F > r105M && r105M > r105B && r105F - r105B >= minAirDropDb,
          `${tag}: 10.5kHz air absorption drops monotonically >=${minAirDropDb}dB (${r105F.toFixed(2)} -> ${r105M.toFixed(2)} -> ${r105B.toFixed(2)}, drop=${(r105F - r105B).toFixed(2)}dB)`
        );
        const farLpBounds: Record<ConcertVenueId, readonly [number, number]> = {
          stadium: [8000, 11200],
          arena: [9600, 11800],
          livehouse: [11800, 13300],
        };
        const [lpMin, lpMax] = farLpBounds[venue];
        assert(
          backDsp.pa.offAxisLpHz >= lpMin && backDsp.pa.offAxisLpHz <= lpMax,
          `${tag}: Back offAxisLpHz settles in authentic far-field band ${lpMin}..${lpMax}Hz (got ${backDsp.pa.offAxisLpHz}Hz)`
        );

        // Dim 5: Effective Mid Reverb Depth Span (Mid >= 2.1*Front, Back >= 4.0*Front) + Restrained Anti-Swamp Convolver + <=41ms Haas Fusion
        const effRevF = frontDsp.stage.venueSendMidGain * frontDsp.reverb.wetGain;
        const effRevM = midDsp.stage.venueSendMidGain * midDsp.reverb.wetGain;
        const effRevB = backDsp.stage.venueSendMidGain * backDsp.reverb.wetGain;
        assert(
          effRevM >= 2.1 * effRevF && effRevB >= 4.0 * effRevF,
          `${tag}: effective Mid reverb spans Mid>=2.1x & Back>=4.0x Front (${effRevF.toFixed(3)} -> ${effRevM.toFixed(3)} -> ${effRevB.toFixed(3)})`
        );
        if (venue === 'stadium') {
          assert(
            backDsp.reverb.wetGain >= 0.34 && backDsp.reverb.wetGain <= 0.62,
            `${tag}: SoFi Back reverb.wetGain stays restrained for C50 clarity with 2x Mid send (got ${backDsp.reverb.wetGain})`
          );
        }
        assert(
          backDsp.reverb.totalPreDelaySec <= 0.041 &&
            backDsp.reverb.totalPreDelaySec <= maxPreSec + 1e-6,
          `${tag}: Back totalPreDelaySec (${(backDsp.reverb.totalPreDelaySec * 1000).toFixed(1)}ms) strictly <= ${(maxPreSec * 1000).toFixed(0)}ms (<=41ms Haas fusion)`
        );
        assert(
          backDsp.stage.venueSendHpHz >= 280,
          `${tag}: venueSendHpHz (${backDsp.stage.venueSendHpHz}Hz) >= 280Hz anti-mud floor`
        );
        if (profile === 'imax-film') {
          assert(
            backDsp.reverbDucker.bloomPeakGain <= 1.16,
            `${tag}: imax-film bloomPeakGain (${backDsp.reverbDucker.bloomPeakGain}) capped <= 1.16x`
          );
        }

        // Dim 6: Zero-Snare Far-Field Vocal-Horn Band Echo Gradient (400..440Hz HPF, <=2250Hz LPF, >=8x Front->Back span)
        assert(
          frontDsp.slapback.lpfHz <= 2900 &&
            backDsp.slapback.lpfHz <= 2250 &&
            backDsp.slapback.hpfHz >= 400 &&
            backDsp.slapback.hpfHz <= 440 &&
            backDsp.slapback.mixGain >= 8.0 * frontDsp.slapback.mixGain &&
            backDsp.slapback.feedback >= 0.08 &&
            backDsp.slapback.feedback <= 0.15,
          `${tag}: far-field slapback vocal-band gradient (${frontDsp.slapback.mixGain} -> ${midDsp.slapback.mixGain} -> ${backDsp.slapback.mixGain}, ${backDsp.slapback.hpfHz}..${backDsp.slapback.lpfHz}Hz, fb=${backDsp.slapback.feedback})`
        );
        if (venue === 'stadium') {
          assert(
            frontDsp.stadiumEcho.lpfHz <= 2900 &&
              backDsp.stadiumEcho.lpfHz <= 2250 &&
              backDsp.stadiumEcho.hpfHz >= 400 &&
              backDsp.stadiumEcho.hpfHz <= 440 &&
              backDsp.stadiumEcho.mixGain >= 0.34 &&
              backDsp.stadiumEcho.mixGain <= 0.5 &&
              backDsp.stadiumEcho.mixGain >= 15.0 * frontDsp.stadiumEcho.mixGain &&
              backDsp.stadiumEcho.feedback >= 0.09 &&
              backDsp.stadiumEcho.feedback <= 0.16,
            `${tag}: audible SoFi 3-tier bowl echo gradient (${frontDsp.stadiumEcho.mixGain} -> ${midDsp.stadiumEcho.mixGain} -> ${backDsp.stadiumEcho.mixGain}, ${backDsp.stadiumEcho.hpfHz}..${backDsp.stadiumEcho.lpfHz}Hz, fb=${backDsp.stadiumEcho.feedback})`
          );
        }

        // Fine-grained 11-step monotonicity sweep (zero wiggles across full seatDistance [0..1])
        let prevStep: {
          d: number;
          effDir: number;
          sideW: number;
          vSide: number;
          r55: number;
          r33: number;
          r105: number;
          effMidRev: number;
          slap: number;
        } | null = null;
        for (let step = 0; step <= 10; step++) {
          const sDsp = computeConcertDspParams({
            enabled: true,
            venue,
            profile,
            presence: 0.62,
            bassPunch: 0.58,
            seatDistance: step / 10,
            crowdLevel: 0.2,
          });
          const curStep = {
            d: sDsp.perspective.seatDistance,
            effDir: effDirectDb(sDsp),
            sideW: sDsp.stage.sideWidth,
            vSide: sDsp.stage.venueSendSideGain,
            r55: computeConcertPaResponseDb(sDsp, 55),
            r33: computeConcertPaResponseDb(sDsp, 3300),
            r105: computeConcertPaResponseDb(sDsp, 10500),
            effMidRev: sDsp.stage.venueSendMidGain * sDsp.reverb.wetGain,
            slap: sDsp.slapback.mixGain,
          };
          if (prevStep && curStep.d > prevStep.d + 1e-4) {
            assert(curStep.effDir <= prevStep.effDir + 1e-3, `${tag} step ${step}: effDirect monotonic`);
            assert(curStep.sideW <= prevStep.sideW + 1e-3, `${tag} step ${step}: sideWidth monotonic`);
            assert(curStep.vSide >= prevStep.vSide - 1e-3, `${tag} step ${step}: venueSendSide monotonic`);
            assert(curStep.r55 <= prevStep.r55 + 0.05, `${tag} step ${step}: 55Hz monotonic`);
            assert(curStep.r33 <= prevStep.r33 + 0.05, `${tag} step ${step}: 3.3kHz monotonic`);
            assert(curStep.r105 <= prevStep.r105 + 1e-3, `${tag} step ${step}: 10.5kHz monotonic`);
            assert(curStep.effMidRev >= prevStep.effMidRev - 1e-3, `${tag} step ${step}: effective Mid reverb monotonic`);
            assert(curStep.slap >= prevStep.slap - 1e-4, `${tag} step ${step}: slapback monotonic`);
          }
          prevStep = curStep;
        }

        // Extreme presence = 1.0 stress check at real farthest map section (528 / 303 / 2F balcony)
        const maxPresFar = computeConcertDspParams({
          enabled: true,
          venue,
          profile,
          presence: 1.0,
          bassPunch: 0.58,
          seatX: farSec!.anchor.seatX,
          seatY: farSec!.anchor.seatY,
          crowdLevel: 0.2,
        });
        assert(
          maxPresFar.stage.midDirectGain >= 0.62 &&
            maxPresFar.reverb.totalPreDelaySec <= 0.041 &&
            maxPresFar.stage.venueSendSideGain <= 1.66 &&
            maxPresFar.reverb.wetGain <= 0.88 &&
            maxPresFar.slapback.lpfHz <= 2800 &&
            maxPresFar.stadiumEcho.lpfHz <= 2800 &&
            (profile !== 'imax-film' || maxPresFar.reverbDucker.bloomPeakGain <= 1.16),
          `${tag} @ ${farthestSections[venue]} (presence=1.0 stress): all anti-swamp, Haas & vocal-clarity gates hold`
        );
      }
    }

    // Real SoFi map section progression check: C1 (sofi-floor-f5) -> 121 (sofi-121) -> 528 (sofi-528)
    const sofiSecs = getVenueSections('stadium');
    const secC1 = sofiSecs.find((s) => s.id === 'sofi-floor-f5')!;
    const sec121 = sofiSecs.find((s) => s.id === 'sofi-121')!;
    const sec528 = sofiSecs.find((s) => s.id === 'sofi-528')!;
    for (const profile of profiles) {
      const dC1 = computeConcertDspParams({ enabled: true, venue: 'stadium', profile, presence: 0.62, bassPunch: 0.58, seatX: secC1.anchor.seatX, seatY: secC1.anchor.seatY });
      const d121 = computeConcertDspParams({ enabled: true, venue: 'stadium', profile, presence: 0.62, bassPunch: 0.58, seatX: sec121.anchor.seatX, seatY: sec121.anchor.seatY });
      const d528 = computeConcertDspParams({ enabled: true, venue: 'stadium', profile, presence: 0.62, bassPunch: 0.58, seatX: sec528.anchor.seatX, seatY: sec528.anchor.seatY });
      const revC1 = dC1.stage.venueSendMidGain * dC1.reverb.wetGain;
      const rev121 = d121.stage.venueSendMidGain * d121.reverb.wetGain;
      const rev528 = d528.stage.venueSendMidGain * d528.reverb.wetGain;
      assert(
        effDirectDb(dC1) > effDirectDb(d121) + 1.1 &&
          effDirectDb(d121) > effDirectDb(d528) + 1.3 &&
          dC1.stage.sideWidth > d121.stage.sideWidth + 0.2 &&
          d121.stage.sideWidth > d528.stage.sideWidth + 0.7 &&
          d528.stage.sideWidth <= 0.76 &&
          d528.stage.venueSendSideGain >= 1.55 &&
          computeConcertPaResponseDb(dC1, 55) > computeConcertPaResponseDb(d121, 55) + 1.2 &&
          computeConcertPaResponseDb(d121, 55) > computeConcertPaResponseDb(d528, 55) + 0.9 &&
          computeConcertPaResponseDb(dC1, 3300) > computeConcertPaResponseDb(d121, 3300) &&
          computeConcertPaResponseDb(d121, 3300) > computeConcertPaResponseDb(d528, 3300) &&
          computeConcertPaResponseDb(d528, 3300) >= 1.3 &&
          computeConcertPaResponseDb(dC1, 10500) > computeConcertPaResponseDb(d121, 10500) + 0.9 &&
          computeConcertPaResponseDb(d121, 10500) > computeConcertPaResponseDb(d528, 10500) + 4.5 &&
          revC1 < rev121 &&
          rev121 < rev528 &&
          d528.reverb.totalPreDelaySec <= 0.04,
        `SoFi real map C1 -> 121 -> 528 (${profile}): all 6 acoustic depth dimensions step cleanly & monotonically`
      );
    }
  });

  await test('17. 前排与中场（seatDistance <= 0.55）100% 零改动锁死与 C1 无缝边界连续性门禁', () => {
    const sofiSecs = getVenueSections('stadium');
    const secA1 = sofiSecs.find((s) => s.id === 'sofi-floor-a1')!;
    const secC1 = sofiSecs.find((s) => s.id === 'sofi-floor-f5')!;
    const sec121 = sofiSecs.find((s) => s.id === 'sofi-121')!;

    // 1) Bit-exact golden snapshots locked to origin/main (0a3538eb) for d <= 0.55 across all 3 venues & 3 profiles
    const goldenSnapshots: Array<{
      label: string;
      venue: ConcertVenueId;
      profile: ConcertAcousticProfile;
      extra: Partial<{ seatDistance: number; seatX: number; seatY: number }>;
      expected: {
        sw: number;
        vM: number;
        vS: number;
        lp: number;
        air: number;
        chestHz: number;
        chestDb: number;
        frHp: number;
        frLp: number;
        frL: number;
        slap: number;
        stE: number;
        wet: number;
        crEl: number;
      };
    }> = [
      {
        label: 'stadium/classic d=0.00',
        venue: 'stadium',
        profile: 'classic',
        extra: { seatDistance: 0.0 },
        expected: { sw: 1.9, vM: 0.48, vS: 1.32, lp: 19200, air: 3.9, chestHz: 115, chestDb: 1.125, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0142, stE: 0.0158, wet: 0.14, crEl: 1.037 },
      },
      {
        label: 'stadium/classic d=0.38',
        venue: 'stadium',
        profile: 'classic',
        extra: { seatDistance: 0.38 },
        expected: { sw: 1.534, vM: 0.48, vS: 1.392, lp: 16526, air: 0.391, chestHz: 115, chestDb: 0.402, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0473, stE: 0.0528, wet: 0.426, crEl: 1.067 },
      },
      {
        label: 'stadium/classic d=0.55',
        venue: 'stadium',
        profile: 'classic',
        extra: { seatDistance: 0.55 },
        expected: { sw: 1.426, vM: 0.48, vS: 1.412, lp: 15745, air: -0.617, chestHz: 115, chestDb: 0.202, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0568, stE: 0.0634, wet: 0.509, crEl: 1.098 },
      },
      {
        label: 'stadium/imax-film d=0.55',
        venue: 'stadium',
        profile: 'imax-film',
        extra: { seatDistance: 0.55 },
        expected: { sw: 1.446, vM: 0.42, vS: 1.432, lp: 16285, air: 0.704, chestHz: 115, chestDb: 0.194, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0534, stE: 0.0596, wet: 0.524, crEl: 1.098 },
      },
      {
        label: 'stadium/fancam-live d=0.55',
        venue: 'stadium',
        profile: 'fancam-live',
        extra: { seatDistance: 0.55 },
        expected: { sw: 1.406, vM: 0.56, vS: 1.422, lp: 15673, air: -0.545, chestHz: 185, chestDb: -2.029, frHp: 1600, frLp: 4600, frL: 0.0165, slap: 0.0613, stE: 0.0684, wet: 0.545, crEl: 1.21 },
      },
      {
        label: 'arena/classic d=0.55',
        venue: 'arena',
        profile: 'classic',
        extra: { seatDistance: 0.55 },
        expected: { sw: 1.445, vM: 0.48, vS: 1.369, lp: 16116, air: -0.475, chestHz: 115, chestDb: 0.239, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0553, stE: 0, wet: 0.426, crEl: 1.057 },
      },
      {
        label: 'livehouse/classic d=0.55',
        venue: 'livehouse',
        profile: 'classic',
        extra: { seatDistance: 0.55 },
        expected: { sw: 1.434, vM: 0.48, vS: 1.332, lp: 16260, air: -0.601, chestHz: 115, chestDb: 0.225, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0558, stE: 0, wet: 0.315, crEl: 1.062 },
      },
      {
        label: 'SoFi A1 VIP',
        venue: 'stadium',
        profile: 'classic',
        extra: { seatX: secA1.anchor.seatX, seatY: secA1.anchor.seatY },
        expected: { sw: 1.695, vM: 0.48, vS: 1.359, lp: 17509, air: 1.972, chestHz: 115, chestDb: 0.777, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0324, stE: 0.0361, wet: 0.297, crEl: 1.044 },
      },
      {
        label: 'SoFi C1 VIP',
        venue: 'stadium',
        profile: 'classic',
        extra: { seatX: secC1.anchor.seatX, seatY: secC1.anchor.seatY },
        expected: { sw: 1.729, vM: 0.48, vS: 1.354, lp: 17933, air: 2.252, chestHz: 115, chestDb: 0.843, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0297, stE: 0.0332, wet: 0.274, crEl: 1.041 },
      },
      {
        label: 'SoFi 121 South',
        venue: 'stadium',
        profile: 'classic',
        extra: { seatX: sec121.anchor.seatX, seatY: sec121.anchor.seatY },
        expected: { sw: 1.502, vM: 0.48, vS: 1.398, lp: 16295, air: 0.096, chestHz: 115, chestDb: 0.338, frHp: 1600, frLp: 4600, frL: 0.0135, slap: 0.0501, stE: 0.0559, wet: 0.45, crEl: 1.077 },
      },
    ];

    for (const snap of goldenSnapshots) {
      const p = computeConcertDspParams({
        enabled: true,
        venue: snap.venue,
        profile: snap.profile,
        presence: 0.62,
        bassPunch: 0.58,
        crowdLevel: 0.2,
        ...snap.extra,
      });
      const e = snap.expected;
      assert(p.stage.sideWidth === e.sw, `${snap.label}: zero-regression sideWidth === ${e.sw} (got ${p.stage.sideWidth})`);
      assert(p.stage.venueSendMidGain === e.vM, `${snap.label}: zero-regression venueSendMidGain === ${e.vM} (got ${p.stage.venueSendMidGain})`);
      assert(p.stage.venueSendSideGain === e.vS, `${snap.label}: zero-regression venueSendSideGain === ${e.vS} (got ${p.stage.venueSendSideGain})`);
      assert(p.pa.offAxisLpHz === e.lp, `${snap.label}: zero-regression offAxisLpHz === ${e.lp} (got ${p.pa.offAxisLpHz})`);
      assert(p.pa.airAbsorptionDb === e.air, `${snap.label}: zero-regression airAbsorptionDb === ${e.air} (got ${p.pa.airAbsorptionDb})`);
      assert(p.pa.chestBodyHz === e.chestHz && p.pa.chestBodyDb === e.chestDb, `${snap.label}: zero-regression chestBody (${p.pa.chestBodyHz}Hz ${p.pa.chestBodyDb}dB)`);
      assert(p.stage.frontPinnaHpHz === e.frHp && p.stage.frontPinnaLpHz === e.frLp, `${snap.label}: zero-regression frontPinna (${p.stage.frontPinnaHpHz}..${p.stage.frontPinnaLpHz}Hz)`);
      assertNear(p.stage.frontArrivalLeftSec, e.frL, 1e-6, `${snap.label}: zero-regression frontArrivalLeftSec`);
      assert(p.slapback.mixGain === e.slap, `${snap.label}: zero-regression slapback.mixGain === ${e.slap}`);
      assert(p.stadiumEcho.mixGain === e.stE, `${snap.label}: zero-regression stadiumEcho.mixGain === ${e.stE}`);
      assert(p.reverb.wetGain === e.wet, `${snap.label}: zero-regression reverb.wetGain === ${e.wet}`);
      assert(p.crowd.elevationGainScale === e.crEl, `${snap.label}: zero-regression crowd.elevationGainScale === ${e.crEl}`);
    }

    // 2) C1 smoothness across the d = 0.55 boundary (zero step discontinuity)
    const makeBoundaryTelem = (d: number): ConcertSeatTelemetry => ({
      venue: 'stadium',
      seatX: 0,
      seatY: 0.5,
      seatDistance: d,
      stageDistanceMeters: 14 + d * 108,
      compassAngleDeg: 0,
      binauralAzimuthDeg: 0,
      paOffAxisNorm: 0.3,
      tier: 'club-mid',
      elevationNorm: 0.5,
      wallAsymmetry: 0,
      leftBoundaryMeters: 105,
      rightBoundaryMeters: 105,
      rearBoundaryMeters: 80,
      canopyHeightMeters: 35,
      sectionId: 'sofi-boundary',
      sectionName: '边界测试',
      compassLabel: '正南',
    });
    const pAt55 = computeConcertDspParams({ enabled: true, venue: 'stadium', profile: 'classic', presence: 0.62, bassPunch: 0.58 }, false, makeBoundaryTelem(0.55));
    const pPast55 = computeConcertDspParams({ enabled: true, venue: 'stadium', profile: 'classic', presence: 0.62, bassPunch: 0.58 }, false, makeBoundaryTelem(0.555));
    assert(Math.abs(pPast55.stage.sideWidth - pAt55.stage.sideWidth) < 0.006, 'C1 smooth sideWidth at d=0.55 boundary');
    assert(Math.abs(pPast55.stage.venueSendMidGain - pAt55.stage.venueSendMidGain) < 0.003, 'C1 smooth venueSendMidGain at d=0.55 boundary');
    assert(Math.abs(pPast55.pa.offAxisLpHz - pAt55.pa.offAxisLpHz) < 60, 'C1 smooth offAxisLpHz at d=0.55 boundary');
  });

  await test('18. 最远端（d=1.0 & SoFi 528 / Arena 306 / Livehouse 2F）五大真实演唱会物理声学支柱与动态 frontPinna 绑定验证', () => {
    const profiles: ConcertAcousticProfile[] = ['classic', 'imax-film', 'fancam-live'];

    // Pillar 1..5 across all 3 venues × 3 profiles at d=1.0
    for (const venue of ['stadium', 'arena', 'livehouse'] as ConcertVenueId[]) {
      for (const profile of profiles) {
        const tag = `${venue}/${profile} d=1.0`;
        const pFront = computeConcertDspParams({ enabled: true, venue, profile, presence: 0.62, bassPunch: 0.58, seatDistance: 0.0, crowdLevel: 0.25 });
        const pFar = computeConcertDspParams({ enabled: true, venue, profile, presence: 0.62, bassPunch: 0.58, seatDistance: 1.0, crowdLevel: 0.25 });

        // Pillar 1: Distant stage convergence vs 360° surround wrap
        if (venue === 'stadium') {
          assert(pFar.stage.sideWidth >= 0.56 && pFar.stage.sideWidth <= 0.74, `${tag}: SoFi far sideWidth converges to 0.56..0.74 (got ${pFar.stage.sideWidth})`);
          assert(pFar.stage.venueSendSideGain / pFar.stage.sideWidth >= 2.3, `${tag}: dramatic distant-stage vs 360° bowl contrast >=2.3x`);
        } else if (venue === 'arena') {
          assert(pFar.stage.sideWidth >= 0.68 && pFar.stage.sideWidth <= 0.78, `${tag}: Arena far sideWidth converges to 0.68..0.78 (got ${pFar.stage.sideWidth})`);
        } else {
          assert(pFar.stage.sideWidth >= 0.82 && pFar.stage.sideWidth <= 0.9, `${tag}: Livehouse far sideWidth converges to 0.82..0.90 (got ${pFar.stage.sideWidth})`);
        }
        assert(pFar.stage.venueSendSideGain >= 1.48 && pFar.stage.venueSendSideGain <= 1.66, `${tag}: venueSendSideGain in 1.48..1.66 (got ${pFar.stage.venueSendSideGain})`);

        // Pillar 2: Open-air de-proximity (185..310Hz) + deep stadium ground-wave sub + horn throw + ISO 9613-1 HF absorption
        const r185 = computeConcertPaResponseDb(pFar, 185);
        const r220 = computeConcertPaResponseDb(pFar, 220);
        const r310 = computeConcertPaResponseDb(pFar, 310);
        const r3300 = computeConcertPaResponseDb(pFar, 3300);
        const r10500Front = computeConcertPaResponseDb(pFront, 10500);
        const r10500Far = computeConcertPaResponseDb(pFar, 10500);
        assert(r220 <= -3.0 && r220 >= -5.0 && r310 <= -3.5 && r310 >= -5.0, `${tag}: open-air de-proximity 185/220/310Hz = ${r185.toFixed(1)}/${r220.toFixed(1)}/${r310.toFixed(1)}dB`);
        assert(r3300 - r220 >= 4.8, `${tag}: PA horn throw stands out +${(r3300 - r220).toFixed(1)}dB above de-prox zone (>=+4.8dB)`);
        if (venue === 'stadium') {
          const r48 = computeConcertPaResponseDb(pFar, 48);
          assert(r48 >= 2.35 && r48 <= 3.8, `${tag}: stadium 48Hz dual-18 ground-wave sub roll in +2.35..+3.8dB (got ${r48.toFixed(2)}dB)`);
          assert(r10500Front - r10500Far >= 7.0, `${tag}: stadium 10.5kHz air absorption drops >=7dB vs front (got ${(r10500Front - r10500Far).toFixed(2)}dB)`);
        }

        // Pillar 3: Far-field dual-array wavefront coupling (<28ms Haas fusion + widened 580..3900Hz passband + asymmetric L/R decorrelation)
        const frontDiffMs = (pFar.stage.frontArrivalRightSec - pFar.stage.frontArrivalLeftSec) * 1000;
        assert(
          pFar.stage.frontArrivalRightSec < 0.028 &&
            frontDiffMs >= 1.4 &&
            frontDiffMs <= 4.0 &&
            pFar.stage.frontPinnaHpHz <= 780 &&
            pFar.stage.frontPinnaLpHz <= 3950 &&
            pFar.stage.frontArrivalGain >= 0.21 &&
            pFar.stage.frontArrivalGain <= 0.31,
          `${tag}: dual-wavefront frontArrival (${(pFar.stage.frontArrivalLeftSec * 1000).toFixed(1)}/${(pFar.stage.frontArrivalRightSec * 1000).toFixed(1)}ms, ${pFar.stage.frontPinnaHpHz}..${pFar.stage.frontPinnaLpHz}Hz, gain=${pFar.stage.frontArrivalGain})`
        );

        // Pillar 4: Mid vocal stand/bowl echo audibility (-13.5..-18.5dB analytical tap-RMS window) + anti-mud <=2250Hz LPF + <=42ms pre-delay
        assert(pFar.stage.venueSendMidGain >= 0.86 && pFar.stage.venueSendMidGain <= 1.04, `${tag}: far venueSendMidGain lifted to 0.86..1.04 (got ${pFar.stage.venueSendMidGain})`);
        assert(pFar.slapback.lpfHz <= 2250 && pFar.slapback.hpfHz >= 400 && pFar.slapback.hpfHz <= 440, `${tag}: far slapback bandpass locked to 400..2250Hz (${pFar.slapback.hpfHz}..${pFar.slapback.lpfHz}Hz)`);
        assert(pFar.reverb.totalPreDelaySec <= 0.042, `${tag}: Haas-fused totalPreDelaySec <=42ms (${(pFar.reverb.totalPreDelaySec * 1000).toFixed(1)}ms)`);
        if (venue === 'stadium') {
          assert(pFar.stadiumEcho.lpfHz <= 2250 && pFar.stadiumEcho.hpfHz >= 400 && pFar.stadiumEcho.hpfHz <= 440, `${tag}: far stadiumEcho bandpass locked to 400..2250Hz`);
          // Effective Mid stadium multi-tap RMS relative to direct vocal:
          // tap weights sqrt(0.48^2+0.34^2+0.22^2)≈0.628 × cascaded venueSend+echo vocal-band attenuation (~0.50x / -6dB)
          const bandpassFactor = 0.5;
          const stTapRms = 0.628 * bandpassFactor * pFar.stadiumEcho.mixGain * pFar.stage.venueSendMidGain;
          const slapTapRms = 0.55 * bandpassFactor * pFar.slapback.mixGain * pFar.stage.venueSendMidGain;
          const echoEstDb = 20 * Math.log10(Math.hypot(stTapRms, slapTapRms) / pFar.stage.midDirectGain);
          assert(
            echoEstDb >= -18.5 && echoEstDb <= -13.0,
            `${tag}: Mid vocal bowl echo lifted cleanly into -13.0..-18.5dB audible window (est=${echoEstDb.toFixed(1)}dB)`
          );
        }

        // Pillar 5: Upper-stand rising 360° crowd blanket
        assert(
          pFar.crowd.elevationGainScale >= 1.1 &&
            pFar.crowd.elevationGainScale <= 1.28 &&
            pFar.crowd.lpHz >= 2100 &&
            pFar.crowd.lpHz <= 2750,
          `${tag}: upper-stand crowd rising blanket (elevScale=${pFar.crowd.elevationGainScale}, lp=${pFar.crowd.lpHz}Hz)`
        );
      }
    }

    // Real map farthest section SoFi 528 (111m, d=0.895) must also satisfy all 5 pillars across all 3 profiles
    const sofi528 = getVenueSections('stadium').find((s) => s.id === 'sofi-528')!;
    for (const profile of profiles) {
      const p528 = computeConcertDspParams({
        enabled: true,
        venue: 'stadium',
        profile,
        presence: 0.62,
        bassPunch: 0.58,
        seatX: sofi528.anchor.seatX,
        seatY: sofi528.anchor.seatY,
        crowdLevel: 0.25,
      });
      assert(
        p528.stage.sideWidth >= 0.56 &&
          p528.stage.sideWidth <= 0.74 &&
          p528.stage.venueSendSideGain >= 1.55 &&
          p528.stage.venueSendMidGain >= 0.8 &&
          p528.slapback.lpfHz <= 2250 &&
          p528.stadiumEcho.lpfHz <= 2250 &&
          p528.reverb.totalPreDelaySec <= 0.04 &&
          p528.crowd.elevationGainScale >= 1.12,
        `SoFi 528 (${profile}): real 111m top-tier section delivers full authentic far-field concert acoustics`
      );
    }

    // Distinct far-end architectural delay character: Livehouse (32..48ms) < Arena (85..118ms) < SoFi (125..255ms 3-tier)
    const lhFar = computeConcertDspParams({ enabled: true, venue: 'livehouse', presence: 0.62, seatDistance: 1.0 });
    const arFar = computeConcertDspParams({ enabled: true, venue: 'arena', presence: 0.62, seatDistance: 1.0 });
    const stFar = computeConcertDspParams({ enabled: true, venue: 'stadium', presence: 0.62, seatDistance: 1.0 });
    assert(
      lhFar.slapback.delayLeftSec >= 0.032 &&
        lhFar.slapback.delayRightSec <= 0.048 &&
        arFar.slapback.delayLeftSec >= 0.085 &&
        arFar.slapback.delayRightSec <= 0.118 &&
        stFar.stadiumEcho.enabled &&
        stFar.stadiumEcho.tap1LeftSec >= 0.12 &&
        stFar.stadiumEcho.tap3RightSec <= 0.255,
      'Three venues maintain unmistakable far-end architectural reflection signatures'
    );

    // Verify ConcertWebAudioSubgraph dynamically binds frontPinnaHp & frontPinnaLp in applySettings (d<=0.55 keeps 1600/4600Hz, SoFi 528 widens to <800 / <3600Hz)
    const makeParam = (initial = 0) => {
      const p = {
        value: initial,
        lastTarget: initial,
        cancelScheduledValues: () => p,
        cancelAndHoldAtTime: () => p,
        setValueAtTime: (v: number) => { p.value = v; p.lastTarget = v; return p; },
        setTargetAtTime: (v: number) => { p.lastTarget = v; return p; },
        linearRampToValueAtTime: (v: number) => { p.lastTarget = v; return p; },
      };
      return p;
    };
    const bqList: Array<{ type: string; frequency: ReturnType<typeof makeParam>; Q: ReturnType<typeof makeParam>; gain: ReturnType<typeof makeParam> }> = [];
    const mkNode = <T extends Record<string, unknown>>(t: T = {} as T) => Object.assign(t, { connect: () => {}, disconnect: () => {} });
    const mockCtx = {
      sampleRate: 48000,
      currentTime: 0,
      createGain: () => mkNode({ gain: makeParam(1) }),
      createBiquadFilter: () => {
        const bq = mkNode({ type: 'peaking', frequency: makeParam(1000), Q: makeParam(0.707), gain: makeParam(0) });
        bqList.push(bq);
        return bq;
      },
      createDelay: () => mkNode({ delayTime: makeParam(0) }),
      createWaveShaper: () => mkNode({ curve: null, oversample: 'none' }),
      createChannelSplitter: () => mkNode(),
      createChannelMerger: () => mkNode(),
      createConvolver: () => mkNode({ normalize: true, buffer: null }),
      createAnalyser: () => mkNode({ fftSize: 256, smoothingTimeConstant: 0.5, getFloatTimeDomainData: () => {} }),
      createBuffer: (ch: number, len: number, sr: number) => ({ numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: () => new Float32Array(len) }),
      createBufferSource: () => mkNode({ buffer: null, loop: false, start: () => {}, stop: () => {} }),
    } as unknown as AudioContext;

    const graph = new ConcertWebAudioSubgraph(mockCtx, mkNode() as unknown as AudioNode, mkNode() as unknown as AudioNode, mkNode() as unknown as AudioNode);
    const frontHpNode = bqList.find((b) => b.type === 'highpass' && b.frequency.value === 1600);
    const frontLpNode = bqList.find((b) => b.type === 'lowpass' && b.frequency.value === 4600);
    assert(Boolean(frontHpNode && frontLpNode), 'ConcertWebAudioSubgraph mounts frontPinnaHp (1600Hz) & frontPinnaLp (4600Hz)');

    // At mid seat (d=0.38 <= 0.55), frontPinnaHp/Lp stay untouched at 1600Hz / 4600Hz
    graph.applySettings({ enabled: true, venue: 'stadium', profile: 'classic', presence: 0.62, bassPunch: 0.58, seatDistance: 0.38, crowdLevel: 0.2 }, false, true, true);
    assert(frontHpNode!.frequency.lastTarget === 1600 && frontLpNode!.frequency.lastTarget === 4600, 'd<=0.55 preserves exact 1600..4600Hz frontPinna filter frequencies');

    // At far seat (d=1.0), frontPinnaHp/Lp dynamically widen to 580..3200Hz!
    graph.applySettings({ enabled: true, venue: 'stadium', profile: 'classic', presence: 0.62, bassPunch: 0.58, seatDistance: 1.0, crowdLevel: 0.2 }, false, true, false);
    assert(
      frontHpNode!.frequency.lastTarget <= 620 && frontLpNode!.frequency.lastTarget <= 3300,
      `d=1.0 dynamically widens frontPinnaHp/Lp via setSmooth (got ${frontHpNode!.frequency.lastTarget}..${frontLpNode!.frequency.lastTarget}Hz)`
    );
    graph.dispose();
  });

  console.log(`All ${passed} deep concertModeEngine tests passed!`);
  return { passed };
}

await runConcertModeEngineTests();
