import { computeEqPreampHeadroom } from './audioDspMath.ts';
import {
  BUILTIN_EQ_PRESETS,
  EQ_EXPORT_FORMAT_VERSION,
  EQ_EXPORT_SCHEMA,
  EQ_GAIN_MAX_DB,
  EQ_GAIN_MIN_DB,
  EQ_ISO_FREQUENCIES,
  MAX_CUSTOM_EQ_PRESETS_LIMIT,
  buildEqExportFilename,
  clampEqGainDb,
  derivePresetNameFromFilename,
  evaluateParametricFilterDb,
  evaluateParametricFiltersToIso10,
  interpolateLogFreqToIso10,
  parseEqPresetsFromText,
  serializeEqPresetToApoText,
  serializeEqPresetsToJson,
} from './eqPresetCodec.ts';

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
      `[FAIL] ${label}: expected ${expected.toFixed(4)} ± ${eps}, got ${actual.toFixed(4)}`
    );
  }
}

export function runEqPresetCodecTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running eqPresetCodec unit tests...');

  test('5 original built-in presets match exact legacy IDs, labels, gains, and safe preamp headroom', () => {
    const expectedOriginalPresets = [
      {
        id: 'flat',
        name: '原声',
        desc: '默认均衡',
        gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      },
      {
        id: 'live',
        name: '现场 Live',
        desc: '增强空间感',
        gains: [3.5, 2.5, 1.0, -1.5, -1.0, 1.5, 3.0, 4.0, 3.5, 2.5],
      },
      {
        id: 'night-bass',
        name: '低音增强',
        desc: '增强低频，柔化高频',
        gains: [5.5, 4.5, 3.0, 1.5, -0.5, -1.0, -1.5, -2.0, -1.5, -1.0],
      },
      {
        id: 'clear-vocal',
        name: '清澈人声',
        desc: '突出人声中频',
        gains: [-2.0, -1.5, -0.5, 1.5, 3.5, 4.5, 3.5, 1.5, 0.5, 0.0],
      },
      {
        id: 'airy-space',
        name: '空间通透',
        desc: '增强高频延展',
        gains: [1.5, 0.5, -1.0, -1.5, 0.0, 1.5, 3.0, 4.5, 5.5, 4.5],
      },
    ] as const;

    assert(
      BUILTIN_EQ_PRESETS.length === expectedOriginalPresets.length,
      `expected exactly ${expectedOriginalPresets.length} built-in presets, got ${BUILTIN_EQ_PRESETS.length}`
    );
    assert(
      MAX_CUSTOM_EQ_PRESETS_LIMIT === 32,
      `MAX_CUSTOM_EQ_PRESETS_LIMIT must be 32, got ${MAX_CUSTOM_EQ_PRESETS_LIMIT}`
    );

    const ids = new Set<string>();
    for (let idx = 0; idx < expectedOriginalPresets.length; idx++) {
      const preset = BUILTIN_EQ_PRESETS[idx];
      const expected = expectedOriginalPresets[idx];
      assert(!ids.has(preset.id), `duplicate preset id ${preset.id}`);
      ids.add(preset.id);
      assert(
        preset.id === expected.id,
        `preset[${idx}] id mismatch: expected ${expected.id}, got ${preset.id}`
      );
      assert(
        preset.name === expected.name,
        `preset ${preset.id} name mismatch: expected "${expected.name}", got "${preset.name}"`
      );
      assert(
        preset.desc === expected.desc,
        `preset ${preset.id} desc mismatch: expected "${expected.desc}", got "${preset.desc}"`
      );
      assert(
        preset.reference === undefined,
        `preset ${preset.id} should not carry reference metadata`
      );
      assert(
        preset.gains.length === 10,
        `preset ${preset.id} has 10 bands`
      );

      for (let i = 0; i < 10; i++) {
        const g = preset.gains[i];
        assert(
          g === expected.gains[i],
          `preset ${preset.id} band ${i} mismatch: expected ${expected.gains[i]}, got ${g}`
        );
        assert(
          Number.isFinite(g) && g >= EQ_GAIN_MIN_DB && g <= EQ_GAIN_MAX_DB,
          `preset ${preset.id} band ${i} out of bounds: ${g}`
        );
        assert(
          Math.abs(g * 2 - Math.round(g * 2)) < 1e-9,
          `preset ${preset.id} band ${i} must align to 0.5 dB step: ${g}`
        );
      }

      // Acoustic anti-clipping headroom verification via real stacked biquad probe
      const headroom = computeEqPreampHeadroom(
        EQ_ISO_FREQUENCIES,
        preset.gains,
        true
      );
      assert(
        Number.isFinite(headroom.preampDb) &&
          headroom.preampDb <= 0 &&
          headroom.preampDb >= -12,
        `preset ${preset.id} headroom safe (got ${headroom.preampDb} dB)`
      );
      assert(
        Number.isFinite(headroom.peakBoostDb) && headroom.peakBoostDb >= 0,
        `preset ${preset.id} stacked peak boost is valid (got ${headroom.peakBoostDb} dB)`
      );
    }
  });

  test('Scaiom EQ JSON round-trip preserves single, batch, and varied JSON shapes', () => {
    const samplePresets = [
      {
        name: '我的夜听曲线',
        gains: [3.5, 3.0, 1.0, -1.0, -0.5, 0.5, 2.0, 3.0, 2.0, 1.0],
      },
      {
        name: 'HD650 监听',
        gains: [4.0, 2.5, 0.5, -1.5, 0.0, 0.5, 1.5, 2.5, 1.5, 0.5],
      },
    ];

    const jsonText = serializeEqPresetsToJson(samplePresets);
    const parsedJson = JSON.parse(jsonText) as {
      schema: string;
      version: number;
      presets: Array<{ name: string; gains: number[] }>;
    };
    assert(parsedJson.schema === EQ_EXPORT_SCHEMA, 'export schema matches');
    assert(
      parsedJson.version === EQ_EXPORT_FORMAT_VERSION,
      'export version is 1'
    );

    const decoded = parseEqPresetsFromText(jsonText);
    assert(decoded.ok, `round-trip JSON decode succeeded: ${decoded.error}`);
    assert(decoded.format === 'scaiom-json', 'detected scaiom-json format');
    assert(decoded.presets.length === 2, 'decoded both presets');
    for (let p = 0; p < 2; p++) {
      assert(
        decoded.presets[p].name === samplePresets[p].name,
        `preset ${p} name preserved`
      );
      for (let i = 0; i < 10; i++) {
        assert(
          decoded.presets[p].gains[i] === samplePresets[p].gains[i],
          `preset ${p} band ${i} exact round-trip`
        );
      }
    }

    // Single preset object with BOM prefix and out-of-range values
    const singleRes = parseEqPresetsFromText(
      '\uFEFF' +
        JSON.stringify({
          name: 'Extreme Test',
          gains: [18, 12.2, 0.26, -0.24, -15, 1.24, 1.26, 0, -0, 5.75],
        })
    );
    assert(singleRes.ok && singleRes.presets.length === 1, 'single JSON object ok');
    assert(singleRes.warnings.length > 0, 'clamping emits warning');
    assert(
      singleRes.presets[0].gains[0] === 12 &&
        singleRes.presets[0].gains[4] === -12 &&
        singleRes.presets[0].gains[2] === 0.5 &&
        singleRes.presets[0].gains[3] === 0,
      'gains clamped to [-12, +12] and quantized to 0.5 dB'
    );

    // Preset array + bare 10-band array + custom frequency map
    const bareRes = parseEqPresetsFromText(
      '[1, 2, 3, 0, -1, -2, 0, 1.5, 2.5, 3]',
      { filename: 'Custom_Curve.json' }
    );
    assert(
      bareRes.ok &&
        bareRes.presets[0].name === 'Custom Curve' &&
        bareRes.presets[0].gains[8] === 2.5,
      'bare 10-number JSON array supported'
    );

    const freqMapRes = parseEqPresetsFromText(
      JSON.stringify({
        name: 'MapEQ',
        gains: { '31': 3, '250': -1, '1k': 2, '16k': 4 },
      })
    );
    assert(
      freqMapRes.ok &&
        freqMapRes.presets[0].gains[0] === 3 &&
        freqMapRes.presets[0].gains[3] === -1 &&
        freqMapRes.presets[0].gains[5] === 2 &&
        freqMapRes.presets[0].gains[9] === 4,
      'frequency-keyed JSON object interpolated cleanly'
    );
  });

  test('AutoEq GraphicEQ log-frequency interpolation and APO export round-trip are exact', () => {
    // Analytic log-frequency midpoint test: ln(1000) is exact midpoint of ln(500) and ln(2000)
    const interp = interpolateLogFreqToIso10([
      { freq: 500, gainDb: 0 },
      { freq: 2000, gainDb: 4 },
    ]);
    assertNear(interp.rawGains[4], 0, 1e-6, '500 Hz exact anchor');
    assertNear(interp.rawGains[5], 2.0, 1e-6, '1000 Hz exact log midpoint');
    assertNear(interp.rawGains[6], 4.0, 1e-6, '2000 Hz exact anchor');
    assertNear(interp.rawGains[0], 0, 1e-6, '31 Hz edge-clamped to lowest anchor');
    assertNear(interp.rawGains[9], 4.0, 1e-6, '16 kHz edge-clamped to highest anchor');

    // Real-world GitHub AutoEq GraphicEQ.txt sample
    const autoEqSample = [
      '# Sony WH-1000XM4 (Harman over-ear 2018)',
      'GraphicEQ: 20 -4.8; 25 -4.4; 31.5 -3.9; 40 -3.5; 50 -3.1; 63 -2.6; 125 -3.2; 250 -4.1; 500 -1.4; 1000 -0.2; 2000 1.4; 4000 2.8; 8000 1.1; 16000 -2.4; 20000 -3.1',
    ].join('\n');

    const res = parseEqPresetsFromText(autoEqSample, {
      filename: 'Sony WH-1000XM4 GraphicEQ.txt',
    });
    assert(res.ok, `AutoEq GraphicEQ parse ok: ${res.error}`);
    assert(res.format === 'autoeq-graphic', 'format detected as autoeq-graphic');
    assert(
      res.presets[0].name === 'Sony WH-1000XM4',
      `filename stripped cleanly (got "${res.presets[0].name}")`
    );
    assert(res.presets[0].gains[0] === -4.0, `31 Hz interpolated to -4.0 (got ${res.presets[0].gains[0]})`);
    assert(res.presets[0].gains[3] === -4.0, `250 Hz quantized to -4.0 (got ${res.presets[0].gains[3]})`);
    assert(res.presets[0].gains[7] === 3.0, `4 kHz quantized to 3.0 (got ${res.presets[0].gains[7]})`);
    assert(res.presets[0].gains[9] === -2.5, `16 kHz quantized to -2.5 (got ${res.presets[0].gains[9]})`);

    // Every single built-in preset must round-trip losslessly via EqualizerAPO GraphicEQ export
    for (const preset of BUILTIN_EQ_PRESETS) {
      const apoText = serializeEqPresetToApoText(preset.name, preset.gains);
      assert(apoText.includes('GraphicEQ:'), 'APO text contains GraphicEQ directive');
      assert(apoText.includes('Preamp:'), 'APO text contains Preamp directive');
      if (preset.id === 'flat') {
        assert(apoText.includes('Preamp: 0.0 dB'), 'flat APO preamp is 0.0 dB');
      } else {
        const preampMatch = apoText.match(/Preamp:\s*([+-]?\d+(?:\.\d+)?)\s*dB/);
        assert(
          Boolean(preampMatch) && Number.parseFloat(preampMatch![1]) <= 0,
          `${preset.id} APO preamp is non-positive`
        );
      }

      const reimported = parseEqPresetsFromText(apoText);
      assert(reimported.ok, `APO re-import ok for ${preset.id}`);
      assert(
        reimported.presets[0].name === preset.name,
        `APO header comment preserves preset name "${preset.name}"`
      );
      for (let i = 0; i < 10; i++) {
        assert(
          reimported.presets[0].gains[i] === preset.gains[i],
          `APO round-trip exact for ${preset.id} band ${i}: expected ${preset.gains[i]}, got ${reimported.presets[0].gains[i]}`
        );
      }
    }
  });

  test('Oratory1990 / AutoEq ParametricEQ biquad response & automatic DC offset removal work accurately', () => {
    // 1. Analytic RBJ biquad checks
    const pkAtCenter = evaluateParametricFilterDb(
      { type: 'peaking', fc: 1000, gainDb: 6.0, q: 1.414 },
      1000
    );
    assertNear(pkAtCenter, 6.0, 0.01, 'PK gain at center frequency');
    const pkFar = evaluateParametricFilterDb(
      { type: 'peaking', fc: 1000, gainDb: 6.0, q: 2.0 },
      31
    );
    assert(Math.abs(pkFar) < 0.15, `PK gain far from fc ~0 dB (got ${pkFar})`);

    const lsLow = evaluateParametricFilterDb(
      { type: 'lowshelf', fc: 105, gainDb: 6.0, q: 0.7071 },
      20
    );
    const lsCenter = evaluateParametricFilterDb(
      { type: 'lowshelf', fc: 105, gainDb: 6.0, q: 0.7071 },
      105
    );
    const lsHigh = evaluateParametricFilterDb(
      { type: 'lowshelf', fc: 105, gainDb: 6.0, q: 0.7071 },
      10000
    );
    assertNear(lsLow, 6.0, 0.15, 'LSC approaches full gain at 20 Hz');
    assertNear(lsCenter, 3.0, 0.1, 'LSC reaches half gain at fc');
    assert(Math.abs(lsHigh) < 0.05, 'LSC approaches 0 dB at 10 kHz');

    const hsLow = evaluateParametricFilterDb(
      { type: 'highshelf', fc: 8000, gainDb: -4.0, q: 0.7071 },
      100
    );
    const hsCenter = evaluateParametricFilterDb(
      { type: 'highshelf', fc: 8000, gainDb: -4.0, q: 0.7071 },
      8000
    );
    assert(Math.abs(hsLow) < 0.05, 'HSC approaches 0 dB at 100 Hz');
    assertNear(hsCenter, -2.0, 0.15, 'HSC reaches half gain at fc');

    // 2. Real Sennheiser HD 650 Oratory1990 / AutoEq ParametricEQ.txt
    const hd650Parametric = [
      'Preamp: -6.2 dB',
      'Filter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70',
      'Filter 2: ON PK Fc 200 Hz Gain -2.2 dB Q 0.80',
      'Filter 3: ON PEQ Fc 1450 Hz Gain -1.2 dB Q 1.60',
      'Filter 4: ON PK Fc 3200 Hz Gain 2.0 dB Q 2.00',
      'Filter 5: ON HSC Fc 10000 Hz Gain 2.5 dB Q 0.70',
      'Filter 6: OFF PK Fc 500 Hz Gain 12.0 dB Q 1.00',
      'Filter 7: ON NONE Fc 1000 Hz Gain 9.0 dB Q 1.00',
    ].join('\n');

    const parsed = parseEqPresetsFromText(hd650Parametric, {
      filename: 'Sennheiser HD 650 ParametricEQ.txt',
    });
    assert(parsed.ok, `ParametricEQ parse succeeded: ${parsed.error}`);
    assert(parsed.format === 'autoeq-parametric', 'format detected as autoeq-parametric');
    assert(
      parsed.presets[0].name === 'Sennheiser HD 650',
      `filename derived name (got "${parsed.presets[0].name}")`
    );

    const g = parsed.presets[0].gains;
    // Sub-bass (31 Hz) must be significantly higher than 250 Hz mud dip & 500 Hz (proving OFF +12dB filter was ignored!)
    assert(
      g[0] - g[3] >= 5.0,
      `HD650 sub-bass 31Hz (${g[0]}) clearly boosted over 250Hz (${g[3]})`
    );
    assert(
      g[4] < 1.0,
      `OFF 500Hz +12dB filter strictly ignored (500Hz got ${g[4]} dB)`
    );
    assert(
      g[9] > g[5],
      `16kHz high-shelf (${g[9]}) rises above 1kHz (${g[5]})`
    );
    for (const val of g) {
      assert(
        val >= EQ_GAIN_MIN_DB && val <= EQ_GAIN_MAX_DB,
        `ParametricEQ band stays in [-12, +12] dB (got ${val})`
      );
    }

    // 3. Heavy positive DC-biased parametric filter stack auto-centers without clipping
    const dcBiased = evaluateParametricFiltersToIso10([
      { type: 'lowshelf', fc: 500, gainDb: 11.0, q: 0.71 },
      { type: 'highshelf', fc: 500, gainDb: 9.0, q: 0.71 },
      { type: 'peaking', fc: 2000, gainDb: 5.0, q: 1.5 },
    ]);
    assert(
      dcBiased.dcOffsetRemovedDb > 8.0,
      `large positive DC bias removed (offset=${dcBiased.dcOffsetRemovedDb} dB)`
    );
    assert(!dcBiased.wasClamped, 'auto-centered curve fits inside [-12, +12] without clipping');
    const meanAfter =
      dcBiased.gains.reduce((s, v) => s + v, 0) / dcBiased.gains.length;
    assert(
      Math.abs(meanAfter) <= 0.6,
      `centered gains hover around 0 dB (mean=${meanAfter.toFixed(2)} dB)`
    );

    // 4. BW Oct syntax support
    const bwText = 'Filter 1: ON PK Fc 1000 Hz Gain 4.0 dB BW Oct 1.0';
    const bwParsed = parseEqPresetsFromText(bwText);
    assert(
      bwParsed.ok && bwParsed.presets[0].gains[5] > bwParsed.presets[0].gains[0],
      'BW Oct syntax parsed and peaks at 1000 Hz'
    );
  });

  test('Fault tolerance: malformed inputs, empty strings, OFF-only filters, and helper utilities behave safely', () => {
    const emptyRes = parseEqPresetsFromText('   \n\t  ');
    assert(!emptyRes.ok && Boolean(emptyRes.error), 'empty text rejected cleanly');

    const badJsonRes = parseEqPresetsFromText('{ "name": "broken", "gains": [1, 2');
    assert(!badJsonRes.ok && Boolean(badJsonRes.error), 'malformed JSON rejected cleanly');

    const noGainsJson = parseEqPresetsFromText('{"version": 1, "presets": []}');
    assert(!noGainsJson.ok && Boolean(noGainsJson.error), 'empty presets JSON rejected cleanly');

    const garbageRes = parseEqPresetsFromText('hello world this is not an eq file');
    assert(!garbageRes.ok && Boolean(garbageRes.error), 'unrecognized text rejected cleanly');

    const shortGraphicRes = parseEqPresetsFromText('GraphicEQ: 1000 3.0');
    assert(!shortGraphicRes.ok && Boolean(shortGraphicRes.error), 'single-point GraphicEQ rejected');

    const offOnlyRes = parseEqPresetsFromText(
      'Filter 1: OFF PK Fc 1000 Hz Gain 4.0 dB Q 1.0\nFilter 2: ON NONE Fc 200 Hz Gain 2 dB Q 1.0'
    );
    assert(!offOnlyRes.ok && Boolean(offOnlyRes.error), 'OFF/NONE-only ParametricEQ rejected');

    assert(clampEqGainDb(Number.NaN) === 0, 'NaN clamps to 0');
    assert(clampEqGainDb(Number.POSITIVE_INFINITY) === 0, 'Inf clamps to 0');
    assert(clampEqGainDb(-0.01) === 0 && !Object.is(clampEqGainDb(-0.01), -0), 'no -0');

    assert(
      derivePresetNameFromFilename('GraphicEQ.txt') === '',
      'generic GraphicEQ.txt falls back to default name'
    );
    assert(
      derivePresetNameFromFilename('Moondrop Blessing 3 ParametricEQ.txt') ===
        'Moondrop Blessing 3',
      'AutoEq filename cleaned properly'
    );
    assert(
      buildEqExportFilename('ACG · 女声毒:Test/1', 'json') ===
        'ScaiomEQ_ACG_·_女声毒Test1.json',
      'Windows-unsafe characters stripped from export filename'
    );
    assert(
      buildEqExportFilename('哈曼曲线', 'apo') ===
        'ScaiomEQ_哈曼曲线_GraphicEQ.txt',
      'APO export filename formatted properly'
    );
  });

  console.log(`All ${passed} eqPresetCodec tests passed.`);
  return { passed };
}

runEqPresetCodecTests();
