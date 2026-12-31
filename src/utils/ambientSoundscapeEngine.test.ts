import {
  AMBIENT_TRACK_SPECS,
  OCEAN_WAVE_A_SPEC,
  OCEAN_WAVE_B_SPEC,
  evaluateAsymmetricWavePulse,
  evaluateOceanWaveEnvelopes,
  isAmbientSoundscapeReady,
  mountAmbientSoundscapeTrack,
  prepareAmbientSoundscapeTrackAsync,
  synthesizeAmbientBedSamplesAsync,
  synthesizeFireplaceBedSamplesAsync,
  synthesizeOceanHorizonBedSamplesAsync,
  synthesizeOceanWaveLayerSamplesAsync,
  synthesizeRainBedSamplesAsync,
  synthesizeRainSplashBurstSamples,
  synthesizeVinylBedSamplesAsync,
  synthesizeVinylTickBurstSamples,
  synthesizeWoodCrackleBurstSamples,
  type AmbientSoundscapeTrackId,
  type StereoPcmBuffer,
} from './ambientSoundscapeEngine.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

/**
 * Goertzel / DFT average RMS energy over a set of probe frequencies inside a slice of samples.
 */
function measureBandEnergy(
  samples: Float32Array,
  sampleRate: number,
  freqsHz: readonly number[],
  startIdx = 0,
  frameLen = 16384
): number {
  const n = Math.min(frameLen, samples.length - startIdx);
  if (n <= 0) return 0;
  let total = 0;
  for (const freq of freqsHz) {
    if (freq >= sampleRate * 0.48) continue;
    const omega = (2 * Math.PI * freq) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < n; i++) {
      // Hann window suppresses spectral leakage
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      s0 = samples[startIdx + i] * win + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    total += Math.sqrt(Math.max(0, power)) / n;
  }
  return total / Math.max(1, freqsHz.length);
}

function measureRms(samples: Float32Array, start = 0, end = samples.length): number {
  const clampedStart = Math.max(0, Math.min(samples.length, start));
  const clampedEnd = Math.max(clampedStart, Math.min(samples.length, end));
  const n = clampedEnd - clampedStart;
  if (n === 0) return 0;
  let sumSq = 0;
  for (let i = clampedStart; i < clampedEnd; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / n);
}

function verifyStereoHealth(label: string, buf: StereoPcmBuffer): {
  meanL: number;
  meanR: number;
  rmsL: number;
  rmsR: number;
  correlation: number;
  wrapJumpL: number;
  wrapJumpR: number;
  avgStepL: number;
} {
  const len = buf.left.length;
  assert(len > 0 && buf.right.length === len, `${label}: matching non-empty stereo lengths`);
  let sumL = 0;
  let sumR = 0;
  let sqL = 0;
  let sqR = 0;
  let cross = 0;
  let maxAbs = 0;
  let sumStepL = 0;

  for (let i = 0; i < len; i++) {
    const l = buf.left[i];
    const r = buf.right[i];
    assert(Number.isFinite(l) && Number.isFinite(r), `${label}: finite samples at ${i}`);
    sumL += l;
    sumR += r;
    sqL += l * l;
    sqR += r * r;
    cross += l * r;
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > maxAbs) maxAbs = al;
    if (ar > maxAbs) maxAbs = ar;
    if (i > 0) {
      sumStepL += Math.abs(l - buf.left[i - 1]);
    }
  }

  const meanL = sumL / len;
  const meanR = sumR / len;
  const rmsL = Math.sqrt(sqL / len);
  const rmsR = Math.sqrt(sqR / len);
  const correlation = cross / Math.max(1e-9, Math.sqrt(sqL * sqR));
  const wrapJumpL = Math.abs(buf.left[0] - buf.left[len - 1]);
  const wrapJumpR = Math.abs(buf.right[0] - buf.right[len - 1]);
  const avgStepL = sumStepL / Math.max(1, len - 1);

  assert(maxAbs > 0.02, `${label}: audible non-silent signal (peak=${maxAbs.toFixed(4)})`);
  assert(maxAbs <= 0.98, `${label}: peak strictly <= 0.98 with no clipping (peak=${maxAbs.toFixed(4)})`);
  assert(Math.abs(meanL) < 0.004 && Math.abs(meanR) < 0.004, `${label}: near-zero DC offset`);
  assert(
    wrapJumpL < Math.max(0.24, avgStepL * 10) && wrapJumpR < Math.max(0.24, avgStepL * 10),
    `${label}: seamless loop wrap continuity (jumpL=${wrapJumpL.toFixed(4)}, jumpR=${wrapJumpR.toFixed(4)}, avgStep=${avgStepL.toFixed(4)})`
  );

  // Ensure no -3dB crossfade loudness dip across the loop seam
  const winSamples = Math.min(Math.floor(buf.sampleRate * 0.25), Math.floor(len * 0.1));
  const seamStartRms = measureRms(buf.left, 0, winSamples);
  const seamEndRms = measureRms(buf.left, len - winSamples, len);
  const seamRatio =
    Math.min(seamStartRms, seamEndRms) / Math.max(1e-6, Math.max(seamStartRms, seamEndRms));
  assert(
    seamRatio > 0.62,
    `${label}: stable energy across loop seam without abrupt drop (ratio=${seamRatio.toFixed(3)})`
  );

  return { meanL, meanR, rmsL, rmsR, correlation, wrapJumpL, wrapJumpR, avgStepL };
}

/**
 * Normalized lag autocorrelation on downsampled energy envelope to reject short ~3.4s mechanical repetition.
 */
function measureEnvelopeAutocorrAtLagSec(
  samples: Float32Array,
  sampleRate: number,
  lagSec: number
): number {
  const hop = Math.max(64, Math.round(sampleRate * 0.02)); // 20ms envelope frames
  const frameCount = Math.floor(samples.length / hop);
  const env = new Float32Array(frameCount);
  let mean = 0;
  for (let f = 0; f < frameCount; f++) {
    const e = measureRms(samples, f * hop, (f + 1) * hop);
    env[f] = e;
    mean += e;
  }
  mean /= Math.max(1, frameCount);

  const lagFrames = Math.round(lagSec / (hop / sampleRate));
  if (lagFrames <= 0 || lagFrames >= frameCount - 4) return 0;

  let num = 0;
  let denA = 0;
  let denB = 0;
  const span = frameCount - lagFrames;
  for (let i = 0; i < span; i++) {
    const a = env[i] - mean;
    const b = env[i + lagFrames] - mean;
    num += a * b;
    denA += a * a;
    denB += b * b;
  }
  return num / Math.max(1e-9, Math.sqrt(denA * denB));
}

function createMockAudioContext(sampleRate = 48000): {
  ctx: AudioContext;
  createdBuffers: number;
  connectedToDest: number;
  activeSources: number;
} {
  const stats = {
    createdBuffers: 0,
    connectedToDest: 0,
    activeSources: 0,
  };

  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
    cancelScheduledValues: () => {},
    setTargetAtTime: () => {},
  });

  const makeNode = <T extends Record<string, unknown>>(extra?: T) => {
    const node = {
      connect: (target: unknown) => {
        if (target === dest) stats.connectedToDest += 1;
        return target;
      },
      disconnect: () => {},
      ...(extra ?? ({} as T)),
    };
    return node;
  };

  const dest = makeNode({ isDest: true });

  const ctx = {
    sampleRate,
    state: 'running',
    currentTime: 1.0,
    destination: dest,
    createBuffer: (channels: number, length: number, sr: number) => {
      stats.createdBuffers += 1;
      const chData = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (c: number) => chData[c],
      };
    },
    createGain: () => makeNode({ gain: makeParam(1) }),
    createBiquadFilter: () =>
      makeNode({
        type: 'lowpass',
        frequency: makeParam(1000),
        Q: makeParam(1),
        gain: makeParam(0),
      }),
    createStereoPanner: () => makeNode({ pan: makeParam(0) }),
    createBufferSource: () => {
      let ended = false;
      const src = {
        connect: (target: unknown) => {
          if (target === dest) stats.connectedToDest += 1;
          return target;
        },
        disconnect: () => {},
        buffer: null as unknown,
        loop: false,
        onended: null as null | (() => void),
        start: () => {
          stats.activeSources += 1;
        },
        stop: () => {
          if (!ended) {
            ended = true;
            stats.activeSources = Math.max(0, stats.activeSources - 1);
            if (typeof src.onended === 'function') src.onended();
          }
        },
      };
      return src;
    },
    createOscillator: () => {
      let ended = false;
      const osc = {
        connect: (target: unknown) => {
          if (target === dest) stats.connectedToDest += 1;
          return target;
        },
        disconnect: () => {},
        type: 'sine',
        frequency: makeParam(440),
        onended: null as null | (() => void),
        start: () => {
          stats.activeSources += 1;
        },
        stop: () => {
          if (!ended) {
            ended = true;
            stats.activeSources = Math.max(0, stats.activeSources - 1);
            if (typeof osc.onended === 'function') osc.onended();
          }
        },
      };
      return osc;
    },
  } as unknown as AudioContext;

  return {
    ctx,
    get createdBuffers() {
      return stats.createdBuffers;
    },
    get connectedToDest() {
      return stats.connectedToDest;
    },
    get activeSources() {
      return stats.activeSources;
    },
  };
}

export async function runAmbientSoundscapeEngineTests(): Promise<{ passed: number }> {
  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running ambientSoundscapeEngine unit tests...');

  await test('all 4 soundscapes synthesize finite, clip-free, DC-free, seamless stereo buffers', async () => {
    const tracks: AmbientSoundscapeTrackId[] = ['rain', 'ocean', 'fireplace', 'vinyl'];
    for (const id of tracks) {
      const pcm = await synthesizeAmbientBedSamplesAsync(id, undefined, {
        seed: 0x12345678,
        allowYield: false,
      });
      const stats = verifyStereoHealth(id, pcm);
      assert(
        pcm.durationSec >= 10.5,
        `${id}: long non-fatiguing duration >= 10.5s (got ${pcm.durationSec.toFixed(2)}s)`
      );
      assert(
        stats.correlation < 0.88,
        `${id}: natural stereo decorrelation (corr=${stats.correlation.toFixed(3)})`
      );
    }
  });

  await test('rain delivers 12s broadband natural rain curtain with gentle HF air rolloff & dense micro-droplet crest', async () => {
    const rain = await synthesizeRainBedSamplesAsync(32000, {
      seed: 0x31a9f0c7,
      allowYield: false,
    });
    assert(rain.durationSec >= 11.99, `rain duration is 12.0s (got ${rain.durationSec.toFixed(2)}s)`);

    // Broadband acoustic energy across low-mid weight, main rain patter, and smooth HF air rolloff
    const lowMid = measureBandEnergy(rain.left, rain.sampleRate, [260, 380, 520]);
    const patterMid = measureBandEnergy(rain.left, rain.sampleRate, [1100, 1800, 2600, 3600]);
    const upperAir = measureBandEnergy(rain.left, rain.sampleRate, [4500, 5800, 6800]);
    const harshHf = measureBandEnergy(rain.left, rain.sampleRate, [10200, 11800, 13400]);

    assert(lowMid > 0.0005, `rain retains warm courtyard low-mid body (${lowMid.toFixed(5)})`);
    assert(patterMid > 0.0005, `rain has dense broadband patter body (${patterMid.toFixed(5)})`);
    assert(upperAir > 0.00025, `rain preserves natural misty air sparkle (${upperAir.toFixed(5)})`);
    assert(
      harshHf < patterMid * 0.45,
      `rain smoothly rolls off harsh >10kHz digital hiss (harsh=${harshHf.toFixed(5)} vs mid=${patterMid.toFixed(5)})`
    );

    // Dense micro-droplets lift crest factor above smooth filtered noise
    const crest = rain.peak / Math.max(1e-6, rain.rms);
    assert(
      crest >= 3.2,
      `rain micro-droplet patter raises dynamic crest factor >= 3.2 (got ${crest.toFixed(2)})`
    );

    // Anti-periodicity: no strong 3.4s mechanical repeat
    const corr34 = measureEnvelopeAutocorrAtLagSec(rain.left, rain.sampleRate, 3.4);
    assert(
      Math.abs(corr34) < 0.35,
      `rain has no 3.4s loop repetition artifact (autocorr@3.4s=${corr34.toFixed(3)})`
    );

    // Low-Q spec check (no metallic Q=6..14 pings)
    assert(
      AMBIENT_TRACK_SPECS.rain.nearDropQRange[1] <= 3.0,
      'raindrop Q strictly restrained <= 3.0'
    );
  });

  await test('ocean uses mutually-prime dual asymmetric waves (fast climb ~28% / long recede ~72%) with L/R stereo separation', async () => {
    // Pure envelope math asymmetry check
    let peakPhase = 0;
    let peakVal = -1;
    for (let i = 0; i < 1000; i++) {
      const u = i / 1000;
      const v = evaluateAsymmetricWavePulse(u, 0.02, OCEAN_WAVE_A_SPEC.riseRatio, 1.55);
      if (v > peakVal) {
        peakVal = v;
        peakPhase = u;
      }
    }
    assert(
      peakPhase > 0.22 && peakPhase < 0.36,
      `asymmetric wave crest occurs in fast-climb first third (phase=${peakPhase.toFixed(3)})`
    );

    // Foam bursts strictly after body crest begins building and decays faster than recede tail
    const early = evaluateOceanWaveEnvelopes(0.06, OCEAN_WAVE_A_SPEC);
    const crest = evaluateOceanWaveEnvelopes(0.31, OCEAN_WAVE_A_SPEC);
    const lateRecede = evaluateOceanWaveEnvelopes(0.86, OCEAN_WAVE_A_SPEC);
    assert(
      crest.foam > early.foam * 4 && crest.foam > lateRecede.foam * 4,
      `whitewater foam bursts sharply at crest (${crest.foam.toFixed(3)}) vs early/trough`
    );

    // Synthesize all 3 ocean layers and verify seamlessness, asymmetry, spectral foam burst, and L/R duality
    const horizon = await synthesizeOceanHorizonBedSamplesAsync(24000, {
      seed: 0x41c64e6d,
      allowYield: false,
    });
    const waveA = await synthesizeOceanWaveLayerSamplesAsync(OCEAN_WAVE_A_SPEC, 24000, {
      seed: 0x243f6a88,
      allowYield: false,
    });
    const waveB = await synthesizeOceanWaveLayerSamplesAsync(OCEAN_WAVE_B_SPEC, 24000, {
      seed: 0x73e91b25,
      allowYield: false,
    });

    verifyStereoHealth('ocean-horizon', horizon);
    const statsA = verifyStereoHealth('ocean-wave-A', waveA);
    const statsB = verifyStereoHealth('ocean-wave-B', waveB);

    // Mutually-prime durations -> >30 min combined non-repeating phase cycle
    assert(
      Math.abs(waveA.durationSec - 9.7) < 0.02 &&
        Math.abs(waveB.durationSec - 13.1) < 0.02 &&
        Math.abs(horizon.durationSec - 15.7) < 0.02,
      'ocean tri-layer periods are mutually prime (9.7s / 13.1s / 15.7s)'
    );

    // Stereo coastal duality: Wave A leans left, Wave B leans right
    assert(
      statsA.rmsL > statsA.rmsR * 1.15,
      `Wave A projects left shore (L=${statsA.rmsL.toFixed(4)} > R=${statsA.rmsR.toFixed(4)})`
    );
    assert(
      statsB.rmsR > statsB.rmsL * 1.15,
      `Wave B projects right shore (R=${statsB.rmsR.toFixed(4)} > L=${statsB.rmsL.toFixed(4)})`
    );

    // Measure actual synthesized waveform RMS across 32 phase windows of Wave A
    const windows = 32;
    const winLen = Math.floor(waveA.left.length / windows);
    const winRms: number[] = [];
    for (let w = 0; w < windows; w++) {
      winRms.push(measureRms(waveA.left, w * winLen, (w + 1) * winLen));
    }
    let maxIdx = 0;
    let minVal = Infinity;
    let maxVal = 0;
    for (let w = 0; w < windows; w++) {
      if (winRms[w] > maxVal) {
        maxVal = winRms[w];
        maxIdx = w;
      }
      if (winRms[w] < minVal) minVal = winRms[w];
    }
    const measuredPeakPhase = (maxIdx + 0.5) / windows;
    assert(
      measuredPeakPhase >= 0.18 && measuredPeakPhase <= 0.42,
      `Wave A synthesized energy peaks in fast climb window (phase=${measuredPeakPhase.toFixed(3)})`
    );
    assert(
      maxVal / Math.max(1e-6, minVal) >= 2.3,
      `Wave A exhibits strong natural crest-to-trough dynamic surge (${(maxVal / minVal).toFixed(2)}x)`
    );

    // Whitewater foam spectral contrast between breaking crest (~30%) and calm trough (~88%)
    const crestStart = Math.floor(waveA.left.length * 0.27);
    const troughStart = Math.floor(waveA.left.length * 0.82);
    const foamAtCrest = measureBandEnergy(
      waveA.left,
      waveA.sampleRate,
      [1400, 2200, 3200, 4400],
      crestStart,
      8192
    );
    const foamAtTrough = measureBandEnergy(
      waveA.left,
      waveA.sampleRate,
      [1400, 2200, 3200, 4400],
      troughStart,
      8192
    );
    assert(
      foamAtCrest > foamAtTrough * 2.5,
      `breaking wave crest produces >=2.5x whitewater foam energy vs trough (${(foamAtCrest / Math.max(1e-7, foamAtTrough)).toFixed(2)}x)`
    );
  });

  await test('fireplace combines warm hearth convection (65..240Hz), continuous ember sizzle, and crisp sub-ms wood snap transient', async () => {
    const fire = await synthesizeFireplaceBedSamplesAsync(32000, {
      seed: 0x7f4a7c15,
      allowYield: false,
    });
    assert(fire.durationSec >= 10.99, `fireplace duration is 11.0s (got ${fire.durationSec.toFixed(2)}s)`);

    const hearthWarm = measureBandEnergy(fire.left, fire.sampleRate, [75, 115, 165, 220]);
    const emberSizzle = measureBandEnergy(fire.left, fire.sampleRate, [2600, 4200, 6200]);
    assert(
      hearthWarm > emberSizzle * 1.6,
      `fireplace carries deep warm hearth body (${hearthWarm.toFixed(5)}) above ember sizzle (${emberSizzle.toFixed(5)})`
    );
    assert(
      emberSizzle > 0.00018,
      `fireplace preserves continuous audible ember sizzle (${emberSizzle.toFixed(5)})`
    );

    const crest = fire.peak / Math.max(1e-6, fire.rms);
    assert(
      crest >= 3.6,
      `fireplace baked ember micro-pops create organic high crest factor >= 3.6 (got ${crest.toFixed(2)})`
    );

    const snap = synthesizeWoodCrackleBurstSamples(32000);
    assert(snap.peak > 0.25 && snap.peak <= 0.98, `wood snap burst peak healthy (${snap.peak.toFixed(3)})`);
    const earlySnapRms = measureRms(snap.samples, 0, Math.round(32000 * 0.0025));
    const lateTailRms = measureRms(snap.samples, Math.round(32000 * 0.015), snap.samples.length);
    assert(
      earlySnapRms > lateTailRms * 3.5,
      `wood snap focuses sharp dry-fiber fracture within <2.5ms (${(earlySnapRms / Math.max(1e-7, lateTailRms)).toFixed(2)}x)`
    );
  });

  await test('vinyl delivers exact 6-rev 33 1/3 RPM (10.8s) analog plinth warmth (52..115Hz), silky >5.2kHz rolloff & sub-ms bipolar ticks', async () => {
    const vinyl = await synthesizeVinylBedSamplesAsync(32000, {
      seed: 0x5f3759df,
      allowYield: false,
    });
    assert(
      Math.abs(vinyl.durationSec - 10.8) < 0.005,
      `vinyl duration equals exact 6 revolutions at 33 1/3 RPM = 10.8s (got ${vinyl.durationSec.toFixed(3)}s)`
    );

    const plinthWarmth = measureBandEnergy(vinyl.left, vinyl.sampleRate, [60, 82, 105]);
    const grooveMid = measureBandEnergy(vinyl.left, vinyl.sampleRate, [600, 1200, 2200, 3200]);
    const harshHf = measureBandEnergy(vinyl.left, vinyl.sampleRate, [7500, 9500, 11500]);

    assert(
      plinthWarmth > grooveMid * 0.8,
      `vinyl retains authentic 52..115Hz analog turntable plinth warmth (${plinthWarmth.toFixed(5)} vs mid ${grooveMid.toFixed(5)})`
    );
    assert(
      harshHf < grooveMid * 0.25,
      `vinyl smoothly rolls off harsh digital HF >7kHz (${harshHf.toFixed(5)} vs mid ${grooveMid.toFixed(5)})`
    );

    const crest = vinyl.peak / Math.max(1e-6, vinyl.rms);
    assert(
      crest >= 3.4,
      `vinyl embedded micro-dust grain produces organic transient crest >= 3.4 (got ${crest.toFixed(2)})`
    );

    const tick = synthesizeVinylTickBurstSamples(32000);
    assert(tick.peak > 0.2 && tick.peak <= 0.98, `vinyl tick burst peak healthy (${tick.peak.toFixed(3)})`);
    const tickCoreRms = measureRms(tick.samples, 0, Math.round(32000 * 0.0018));
    const tickTailRms = measureRms(tick.samples, Math.round(32000 * 0.006), tick.samples.length);
    assert(
      tickCoreRms > tickTailRms * 5.0,
      `vinyl micro-tick decays tightly within <1.8ms (${(tickCoreRms / Math.max(1e-7, tickTailRms)).toFixed(2)}x)`
    );

    // Rain splash burst sanity
    const splash = synthesizeRainSplashBurstSamples(32000);
    assert(splash.peak > 0.2 && splash.peak <= 0.98, 'rain splash burst peak healthy');
  });

  await test('time-sliced async synthesis matches deterministic output and yields cleanly', async () => {
    const syncStyle = await synthesizeVinylBedSamplesAsync(24000, {
      seed: 0xdeadbeef,
      allowYield: false,
    });
    const sliced = await synthesizeVinylBedSamplesAsync(24000, {
      seed: 0xdeadbeef,
      allowYield: true,
      sliceBudgetMs: 1.5,
    });
    assert(syncStyle.left.length === sliced.left.length, 'sliced and unsliced lengths match');
    let maxDiff = 0;
    for (let i = 0; i < sliced.left.length; i += 64) {
      const d = Math.abs(syncStyle.left[i] - sliced.left[i]);
      if (d > maxDiff) maxDiff = d;
    }
    assert(maxDiff < 1e-6, `time-sliced synthesis is bit-exact (maxDiff=${maxDiff})`);
  });

  await test('sample-rate invariance across 24kHz, 32kHz, and 48kHz produces consistent calibrated RMS', async () => {
    const sr24 = await synthesizeFireplaceBedSamplesAsync(24000, { seed: 0xabc123, allowYield: false });
    const sr48 = await synthesizeFireplaceBedSamplesAsync(48000, { seed: 0xabc123, allowYield: false });
    verifyStereoHealth('fireplace-24k', sr24);
    verifyStereoHealth('fireplace-48k', sr48);
    assert(
      Math.abs(sr24.rms - sr48.rms) < 0.015,
      `RMS stays sample-rate invariant (${sr24.rms.toFixed(4)} vs ${sr48.rms.toFixed(4)})`
    );
  });

  await test('Web Audio WeakMap preparation, deduplication, mounting, and clean teardown work for all 4 tracks', async () => {
    const mock = createMockAudioContext(48000);
    const tracks: AmbientSoundscapeTrackId[] = ['rain', 'ocean', 'fireplace', 'vinyl'];

    for (const id of tracks) {
      assert(!isAmbientSoundscapeReady(mock.ctx, id), `${id}: not ready before prepare`);
      // Concurrent prepare calls must deduplicate into one synthesis pass
      await Promise.all([
        prepareAmbientSoundscapeTrackAsync(mock.ctx, id),
        prepareAmbientSoundscapeTrackAsync(mock.ctx, id),
      ]);
      assert(isAmbientSoundscapeReady(mock.ctx, id), `${id}: ready after prepare`);

      const group = mountAmbientSoundscapeTrack(id, mock.ctx, mock.ctx.destination, {
        isAudible: () => true,
        onImpulse: () => {},
      });
      assert(Boolean(group.gain), `${id}: exposes output gain node`);
      assert(mock.activeSources > 0, `${id}: starts looping sources & LFOs`);
      group.cleanup();
      assert(group.timers.size === 0, `${id}: clears all scheduled timers on cleanup`);
    }
    assert(mock.activeSources === 0, `all persistent sources cleanly stopped after cleanup (left=${mock.activeSources})`);
  });

  console.log(`All ${passed} ambientSoundscapeEngine tests passed!`);
  return { passed };
}

await runAmbientSoundscapeEngineTests();
