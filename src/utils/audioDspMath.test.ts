import {
  SPATIAL_STEREO_WIDTH_MAX,
  SPATIAL_WET_DEFAULT,
  SPATIAL_WET_MAX,
  buildEqualPowerFadeCurves,
  clampSpatialWetValue,
  clampStereoWidthValue,
  computeAdaptiveEqSmoothTau,
  computeCrossfeedGains,
  computeEqPreampHeadroom,
  computeEqualPowerGains,
  computeLoudnessTargetGain,
  computePerceptualVolume,
  computeRetryBackoffMs,
  computeSleepFadeFactor,
  computeSpatialReverbMix,
  computeSpatialWidthParams,
  computeStackedEqResponseDb,
  displayPercentToSpatialWet,
  getNextLowerQuality,
  getPosterDimensions,
  solveAdaptivePosterLyricLayout,
  spatialWetToDisplayPercent,
  synthesizeProceduralRoomImpulseSamples,
} from './audioDspMath.ts';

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
  if (!(Math.abs(actual - expected) <= eps)) {
    throw new Error(
      `[FAIL] ${label}: expected ${expected.toFixed(5)} ± ${eps}, got ${actual.toFixed(5)}`
    );
  }
}

export function runAudioDspMathTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running audioDspMath unit tests...');

  test('computePerceptualVolume is strictly monotonic with exact 0/1 bounds and finer low-end resolution', () => {
    assert(computePerceptualVolume(0) === 0, '0 maps to 0');
    assert(computePerceptualVolume(-0.2) === 0, 'negative clamps to 0');
    assert(computePerceptualVolume(1) === 1, '1 maps to 1');
    assert(computePerceptualVolume(1.5) === 1, '>1 clamps to 1');

    let prev = 0;
    for (let i = 1; i <= 20; i++) {
      const v = i / 20;
      const mapped = computePerceptualVolume(v);
      assert(mapped > prev, `volume must increase monotonically at v=${v}`);
      prev = mapped;
    }

    const mid = computePerceptualVolume(0.5);
    assert(mid > 0.1 && mid < 0.35, `50% slider maps softly below linear (got ${mid.toFixed(3)})`);
  });

  test('equal-power crossfade gains satisfy cos^2 + sin^2 === 1 across entire curve', () => {
    const start = computeEqualPowerGains(0);
    assertNear(start.fadeOut, 1, 1e-6, 't=0 fadeOut=1');
    assertNear(start.fadeIn, 0, 1e-6, 't=0 fadeIn=0');

    const mid = computeEqualPowerGains(0.5);
    assertNear(mid.fadeOut, Math.SQRT1_2, 1e-6, 't=0.5 fadeOut=sqrt(0.5)');
    assertNear(mid.fadeIn, Math.SQRT1_2, 1e-6, 't=0.5 fadeIn=sqrt(0.5)');

    const { fadeOutCurve, fadeInCurve } = buildEqualPowerFadeCurves(64);
    assert(fadeOutCurve.length === 64 && fadeInCurve.length === 64, 'curve length matches');
    for (let i = 0; i < 64; i++) {
      const power =
        fadeOutCurve[i] * fadeOutCurve[i] + fadeInCurve[i] * fadeInCurve[i];
      assertNear(power, 1.0, 1e-5, `constant equal power at sample ${i}`);
    }
  });

  test('computeSleepFadeFactor produces smooth 15s exponential decay', () => {
    assert(computeSleepFadeFactor(20_000, 15_000) === 1, 'above window stays 1');
    assert(computeSleepFadeFactor(0, 15_000) === 0, 'at 0 reaches 0');
    const half = computeSleepFadeFactor(7_500, 15_000);
    assert(half > 0.18 && half < 0.28, `halfway exponential curve < 0.5 (got ${half.toFixed(3)})`);
  });

  test('quality fallback state machine walks sq -> hq -> std -> null with bounded exponential backoff', () => {
    assert(getNextLowerQuality('sq') === 'hq', 'sq steps down to hq');
    assert(getNextLowerQuality('hq') === 'std', 'hq steps down to std');
    assert(getNextLowerQuality('std') === null, 'std terminates cleanly');

    const b0 = computeRetryBackoffMs(0);
    const b1 = computeRetryBackoffMs(1);
    const b2 = computeRetryBackoffMs(2);
    const b9 = computeRetryBackoffMs(9);
    assert(b0 < b1 && b1 < b2, 'backoff grows exponentially');
    assert(b9 <= 2400, 'backoff is safely capped');
  });

  test('computeLoudnessTargetGain differentiates off / gentle / night modes safely', () => {
    const off = computeLoudnessTargetGain(-8, 'off');
    assert(off.gainLinear === 1 && off.gainDb === 0, 'off leaves unity gain');

    const loudGentle = computeLoudnessTargetGain(-8, 'gentle');
    const loudNight = computeLoudnessTargetGain(-8, 'night');
    assert(loudGentle.gainDb < 0, 'loud track attenuated in gentle mode');
    assert(loudNight.gainDb < loudGentle.gainDb, 'night mode attenuates louder tracks more');

    const quietGentle = computeLoudnessTargetGain(-24, 'gentle');
    assert(quietGentle.gainDb > 0 && quietGentle.gainDb <= 5.5, 'quiet track gently boosted within cap');
  });

  test('computeStackedEqResponseDb accurately reflects peaking boost & bypass', () => {
    const bands = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const gains = [0, 0, 0, 0, 0, 6, 0, 0, 0, 0];
    const freqs = [100, 1000, 10000];

    const bypassed = computeStackedEqResponseDb(bands, gains, freqs, false);
    assert(bypassed[0] === 0 && bypassed[1] === 0 && bypassed[2] === 0, 'bypass returns flat 0dB');

    const active = computeStackedEqResponseDb(bands, gains, freqs, true);
    assertNear(active[1], 6.0, 0.25, '1kHz peaking +6dB reads ~+6dB at 1kHz');
    assert(Math.abs(active[0]) < 0.8 && Math.abs(active[2]) < 0.8, 'distant octaves stay near 0dB');
  });

  test('computeEqPreampHeadroom & computeAdaptiveEqSmoothTau prevent stacked EQ clipping and low-end thumps', () => {
    const bands = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const flat = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const microBoost = [0, 0, 0, 0, 1.0, 0, 0, 0, 0, 0];
    const nightBass = [5.5, 4.5, 3.0, 1.5, -0.5, -1.0, -1.5, -2.0, -1.5, -1.0];
    const allMax = [12, 12, 12, 12, 12, 12, 12, 12, 12, 12];

    const bypassed = computeEqPreampHeadroom(bands, nightBass, false);
    assert(bypassed.preampDb === 0 && bypassed.preampLinear === 1, 'disabled EQ keeps unity preamp');

    const gentle = computeEqPreampHeadroom(bands, microBoost, true);
    assert(gentle.peakBoostDb <= 1.5 && gentle.preampDb === 0, '<=1.5dB micro tweak applies 0dB attenuation');

    const bassHeadroom = computeEqPreampHeadroom(bands, nightBass, true);
    assert(
      bassHeadroom.peakBoostDb > 5.0 && bassHeadroom.peakBoostDb < 6.5,
      `stacked night-bass boost ~5.38dB (got ${bassHeadroom.peakBoostDb})`
    );
    assert(
      bassHeadroom.preampDb < -2.2 && bassHeadroom.preampDb > -4.0,
      `night-bass auto preamp compensates musically (got ${bassHeadroom.preampDb}dB)`
    );
    assert(
      bassHeadroom.preampLinear > 0.6 && bassHeadroom.preampLinear < 0.8,
      'linear gain matches dB'
    );

    const extreme = computeEqPreampHeadroom(bands, allMax, true);
    assertNear(extreme.preampDb, -10.5, 1e-4, 'extreme boost caps cleanly at -10.5dB');

    assertNear(computeAdaptiveEqSmoothTau(flat, microBoost), 0.016, 1e-6, '<=2dB step uses fast 16ms tau');
    assertNear(computeAdaptiveEqSmoothTau(flat, nightBass), 0.034, 1e-6, '>2dB preset jump uses 34ms low-end-safe tau');
  });

  test('B5 solveAdaptivePosterLyricLayout fits ALL 4 translated lines without dropping the 4th line', () => {
    const fourVerboseLines = [
      {
        text: '这是一句非常长非常长用来测试极限双行换行的第一句歌词正文内容',
        trans: 'This is a verbose English translation line one for layout stress testing.',
      },
      {
        text: '这是一句非常长非常长用来测试极限双行换行的第二句歌词正文内容',
        trans: 'This is a verbose English translation line two for layout stress testing.',
      },
      {
        text: '这是一句非常长非常长用来测试极限双行换行的第三句歌词正文内容',
        trans: 'This is a verbose English translation line three for layout stress testing.',
      },
      {
        text: '第四句歌词绝对不能因为高度溢出而被静默丢弃掉必须完整呈现',
        trans: 'Line four must NEVER be silently dropped even in compact 1:1 posters.',
      },
    ];

    // Simulate tight 1:1 square poster quote area (320px tall)
    const tightHeight = 320;
    const result = solveAdaptivePosterLyricLayout({
      lines: fourVerboseLines,
      showTrans: true,
      availableHeight: tightHeight,
      baseFontSize: 36,
      minFontSize: 22,
      wrapMain: (txt, fs, maxL) => {
        // Approximate wrap: longer text wraps to 2 lines when fs > 24
        if (maxL >= 2 && txt.length * fs > 700) {
          return [txt.slice(0, 16), txt.slice(16)];
        }
        return [txt];
      },
      wrapTrans: (txt) => [txt],
    });

    assert(result.blocks.length === 4, 'ALL 4 lyric blocks preserved');
    assert(
      result.blocks[3].mainLines.length > 0 && result.blocks[3].transLines.length > 0,
      '4th line and its translation both rendered'
    );
    assert(
      result.totalHeight <= tightHeight,
      `adaptive font size shrunk to fit (${result.totalHeight}px <= ${tightHeight}px at ${result.fontSize}px)`
    );

    const d34 = getPosterDimensions('3:4');
    const d916 = getPosterDimensions('9:16');
    const d11 = getPosterDimensions('1:1');
    assert(d34.width === 1080 && d34.height === 1440, '3:4 is 1080x1440');
    assert(d916.width === 1080 && d916.height === 1920, '9:16 is 1080x1920');
    assert(d11.width === 1200 && d11.height === 1200, '1:1 is 1200x1200');
  });

  test('spatial parameter clamping & 0..100% reverb UI mapping cover full 0..2.0 width and 0..0.75 wet ranges', () => {
    assert(SPATIAL_STEREO_WIDTH_MAX === 2.0, 'stereoWidth max is 2.0 (200%)');
    assert(SPATIAL_WET_MAX === 0.75, 'spatialWet max is 0.75');
    assert(SPATIAL_WET_DEFAULT === 0.34, 'spatialWet golden default is 0.34');

    assertNear(clampStereoWidthValue(-0.5), 0, 1e-6, 'width clamps lower bound to 0');
    assertNear(clampStereoWidthValue(1.0), 1.0, 1e-6, 'width preserves 1.0');
    assertNear(clampStereoWidthValue(2.0), 2.0, 1e-6, 'width allows 2.0 (200%)');
    assertNear(clampStereoWidthValue(2.6), 2.0, 1e-6, 'width clamps above 2.0');
    assertNear(clampStereoWidthValue(Number.NaN), 1.0, 1e-6, 'NaN width falls back to 1.0');

    assertNear(clampSpatialWetValue(-0.1), 0, 1e-6, 'wet clamps lower bound to 0');
    assertNear(clampSpatialWetValue(0.34), 0.34, 1e-6, 'wet preserves 0.34');
    assertNear(clampSpatialWetValue(0.75), 0.75, 1e-6, 'wet allows 0.75');
    assertNear(clampSpatialWetValue(1.2), 0.75, 1e-6, 'wet clamps above 0.75');
    assertNear(clampSpatialWetValue(Number.NaN), 0.34, 1e-6, 'NaN wet falls back to 0.34');

    assert(spatialWetToDisplayPercent(0) === 0, '0 maps to 0%');
    assert(spatialWetToDisplayPercent(0.34) === 45, 'golden default 0.34 maps to 45%');
    assert(spatialWetToDisplayPercent(0.75) === 100, 'max 0.75 maps to 100%');
    assertNear(displayPercentToSpatialWet(0), 0, 1e-6, '0% -> 0');
    assertNear(displayPercentToSpatialWet(100), 0.75, 1e-6, '100% -> 0.75');
  });

  test('bass-anchored psychoacoustic widener & Bauer/Meier crossfeed maintain unity bypass and exact target calibration', () => {
    const unity = computeSpatialWidthParams(1.0, false);
    assert(
      unity.midGain === 1 &&
        unity.sideGain === 1 &&
        unity.sideBassShelfDb === 0 &&
        unity.airGainL === 0 &&
        unity.airGainR === 0,
      'width=1.0 is strictly bit-transparent unity with zero air coloration'
    );

    const mono = computeSpatialWidthParams(0, false);
    assert(
      mono.midGain === 1 &&
        mono.sideGain === 0 &&
        mono.airGainL === 0 &&
        mono.airGainR === 0,
      'width=0 collapses cleanly to mono without air injection'
    );

    const wideMax = computeSpatialWidthParams(2.0, false);
    assertNear(wideMax.midGain, 0.86, 1e-5, '200% mid gain settles gently at 0.86');
    assertNear(wideMax.sideGain, 2.15, 1e-5, '200% side gain expands smoothly to 2.15x');
    assertNear(wideMax.sideBassShelfDb, -10.5, 1e-5, '145Hz bass anchor shelf attenuates sub-145Hz side by -10.5dB');
    const netBassSideGain =
      wideMax.sideGain * Math.pow(10, wideMax.sideBassShelfDb / 20);
    assert(
      netBassSideGain < 0.75,
      `sub-145Hz side stays strictly anchored below 1.0x (got ${netBassSideGain.toFixed(3)})`
    );
    assertNear(wideMax.airGainL, 0.22, 1e-5, '200% left air branch reaches +0.22');
    assertNear(wideMax.airGainR, -0.22, 1e-5, '200% right air branch uses opposing polarity -0.22');

    const bypassedWidth = computeSpatialWidthParams(2.0, true);
    assert(
      bypassedWidth.midGain === 1 &&
        bypassedWidth.sideGain === 1 &&
        bypassedWidth.sideBassShelfDb === 0 &&
        bypassedWidth.airGainL === 0 &&
        bypassedWidth.airGainR === 0,
      'masterBypass resets spatial widener to strict unity'
    );

    const cfOff = computeCrossfeedGains(false, false);
    assert(cfOff.directGain === 1 && cfOff.crossGain === 0, 'crossfeed off is strict 1.0 / 0.0');
    const cfBypass = computeCrossfeedGains(true, true);
    assert(cfBypass.directGain === 1 && cfBypass.crossGain === 0, 'bypassed crossfeed is strict 1.0 / 0.0');
    const cfOn = computeCrossfeedGains(true, false);
    assertNear(cfOn.directGain, 0.86, 1e-6, 'Bauer/Meier direct compensation is 0.86');
    assertNear(cfOn.crossGain, 0.3, 1e-6, 'Bauer/Meier crossfeed level is 0.30');
    assertNear(cfOn.delaySec, 0.00034, 1e-7, 'Bauer/Meier ITD delay is 0.34ms');
    assertNear(cfOn.lowpassHz, 950, 1e-6, 'Bauer/Meier head-shadow cutoff is 950Hz');
    assertNear(cfOn.lowpassQ, 0.68, 1e-6, 'Bauer/Meier lowpass Q is 0.68');
  });

  test('computeSpatialReverbMix delivers audible wet calibration and constant-loudness dry compensation', () => {
    const offMix = computeSpatialReverbMix(0.34, 'off', false);
    assert(offMix.wetGain === 0 && offMix.dryGain === 1, 'off room stays dry 1 / wet 0');

    const bypassMix = computeSpatialReverbMix(0.5, 'hall', true);
    assert(bypassMix.wetGain === 0 && bypassMix.dryGain === 1, 'bypass stays dry 1 / wet 0');

    const legacy24 = computeSpatialReverbMix(0.24, 'hall', false);
    const default34 = computeSpatialReverbMix(0.34, 'hall', false);
    const max75 = computeSpatialReverbMix(0.75, 'hall', false);

    assert(
      legacy24.effectiveWet > 0.28 && legacy24.effectiveWet < default34.effectiveWet,
      `legacy 0.24 stays clearly audible (${legacy24.effectiveWet.toFixed(3)}) and < 0.34`
    );
    assert(
      default34.effectiveWet > 0.37 && default34.effectiveWet < max75.effectiveWet,
      `default 0.34 lifts smoothly (${default34.effectiveWet.toFixed(3)})`
    );
    assertNear(max75.effectiveWet, 0.75, 1e-5, 'max 0.75 reaches 0.75 effective wet');
    assertNear(default34.dryGain, 1 - default34.effectiveWet * 0.18, 1e-6, 'dryGain obeys 1 - effectiveWet * 0.18');
    assertNear(max75.dryGain, 1 - 0.75 * 0.18, 1e-6, 'max dryGain stays safe at 0.865');
  });

  test('procedural room IR synthesis matches room durations, RMS calibration, stereo decorrelation, tonal character & sample-rate invariance', () => {
    const sr = 48000;
    const studio = synthesizeProceduralRoomImpulseSamples('studio', sr);
    const hall = synthesizeProceduralRoomImpulseSamples('hall', sr);
    const vinyl = synthesizeProceduralRoomImpulseSamples('vinyl-room', sr);

    assertNear(studio.durationSec, 0.78, 1e-6, 'studio duration is 0.78s');
    assertNear(hall.durationSec, 2.45, 1e-6, 'hall duration is 2.45s');
    assertNear(vinyl.durationSec, 1.32, 1e-6, 'vinyl-room duration is 1.32s');
    assert(studio.left.length === Math.floor(sr * 0.78), 'studio buffer sample count');
    assert(hall.left.length === Math.floor(sr * 2.45), 'hall buffer sample count');
    assert(vinyl.left.length === Math.floor(sr * 1.32), 'vinyl-room buffer sample count');

    const measureRoom = (ir: ReturnType<typeof synthesizeProceduralRoomImpulseSamples>) => {
      const preSamples = Math.floor(ir.sampleRate * ir.preDelaySec);
      // Pre-delay window must be strictly silent
      let preMax = 0;
      for (let i = 0; i < preSamples; i++) {
        preMax = Math.max(preMax, Math.abs(ir.left[i]), Math.abs(ir.right[i]));
      }
      assert(preMax === 0, `pre-delay window must be strictly 0 (got ${preMax})`);

      // Exact L2 RMS energy calibration & safe peak ceiling
      assertNear(ir.measuredL2, ir.targetL2, 1e-3, 'measured L2 energy matches target calibration');
      assert(ir.peak > 0.05 && ir.peak <= 0.85, `IR peak stays clean & non-clipping (${ir.peak.toFixed(3)})`);

      // Near-zero DC offset
      let meanL = 0;
      for (let i = 0; i < ir.left.length; i++) meanL += ir.left[i];
      assert(Math.abs(meanL / ir.left.length) < 1e-4, 'DC offset is removed');

      // Stereo decorrelation in early reflection zone (first 100ms)
      const erEnd = Math.min(ir.left.length, Math.floor(ir.sampleRate * 0.1));
      let dot = 0;
      let eL = 0;
      let eR = 0;
      for (let i = preSamples; i < erEnd; i++) {
        dot += ir.left[i] * ir.right[i];
        eL += ir.left[i] * ir.left[i];
        eR += ir.right[i] * ir.right[i];
      }
      const corr = dot / Math.sqrt(Math.max(1e-12, eL * eR));
      assert(Math.abs(corr) < 0.25, `early reflections are stereo-decorrelated (corr=${corr.toFixed(3)})`);

      // Decay envelope monotonicity: early half RMS > final 15% tail RMS
      const tailStart = Math.floor(ir.left.length * 0.85);
      let earlySq = 0;
      let lateSq = 0;
      for (let i = preSamples; i < Math.floor(ir.left.length * 0.35); i++) {
        earlySq += ir.left[i] * ir.left[i];
      }
      for (let i = tailStart; i < ir.left.length; i++) {
        lateSq += ir.left[i] * ir.left[i];
      }
      const earlyRms = Math.sqrt(earlySq / Math.max(1, Math.floor(ir.left.length * 0.35) - preSamples));
      const lateRms = Math.sqrt(lateSq / Math.max(1, ir.left.length - tailStart));
      assert(earlyRms > lateRms * 5, `IR decays naturally (${earlyRms.toFixed(4)} >> ${lateRms.toFixed(5)})`);

      // Helper to measure band power via DFT at frequency f
      const bandMag = (f: number) => {
        const w = (2 * Math.PI * f) / ir.sampleRate;
        const cosW = Math.cos(w);
        const sinW = Math.sin(w);
        let c = 1;
        let s = 0;
        let re = 0;
        let im = 0;
        for (let i = 0; i < ir.left.length; i++) {
          re += ir.left[i] * c;
          im -= ir.left[i] * s;
          const nc = c * cosW - s * sinW;
          s = s * cosW + c * sinW;
          c = nc;
        }
        return Math.sqrt(re * re + im * im);
      };
      return { bandMag };
    };

    const studioM = measureRoom(studio);
    const hallM = measureRoom(hall);
    const vinylM = measureRoom(vinyl);

    // Vinyl room has unmistakably warmer HF rolloff (6kHz / 1kHz ratio strictly lower than studio)
    const studioHfRatio =
      (studioM.bandMag(5500) + studioM.bandMag(6500)) /
      Math.max(1e-6, studioM.bandMag(900) + studioM.bandMag(1100));
    const vinylHfRatio =
      (vinylM.bandMag(5500) + vinylM.bandMag(6500)) /
      Math.max(1e-6, vinylM.bandMag(900) + vinylM.bandMag(1100));
    assert(
      vinylHfRatio < studioHfRatio * 0.72,
      `vinyl-room HF rolloff (${vinylHfRatio.toFixed(3)}) is strictly warmer than studio (${studioHfRatio.toFixed(3)})`
    );

    // Hall maintains audible long reverb tail well beyond studio's 0.78s buffer length
    let hallLateEnergy = 0;
    for (let i = Math.floor(sr * 0.8); i < Math.floor(sr * 1.6); i++) {
      hallLateEnergy += hall.left[i] * hall.left[i];
    }
    assert(
      Math.sqrt(hallLateEnergy) > 0.04,
      `hall sustains lush tail between 0.8s and 1.6s (L2=${Math.sqrt(hallLateEnergy).toFixed(4)})`
    );
    assert(hallM.bandMag(1000) > 0.4, 'hall 1kHz passband gain stays strong without normalize attenuation');

    // Sample-rate invariance across 44.1kHz, 48kHz, and 96kHz
    const hall44 = synthesizeProceduralRoomImpulseSamples('hall', 44100);
    const hall96 = synthesizeProceduralRoomImpulseSamples('hall', 96000);
    assertNear(
      hall44.measuredL2 * Math.sqrt(44100 / 48000),
      hall.measuredL2,
      1e-3,
      '44.1kHz IR scales Parseval-invariantly to 48kHz'
    );
    assertNear(
      hall96.measuredL2 * Math.sqrt(96000 / 48000),
      hall.measuredL2,
      1e-3,
      '96kHz IR scales Parseval-invariantly to 48kHz'
    );
  });

  console.log(`All ${passed} audioDspMath tests passed!`);
  return { passed };
}

runAudioDspMathTests();
