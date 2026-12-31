import {
  blendPalettes,
  buildMonochromePalette,
  buildPaletteFromAccent,
  harmonizePalette,
  mixRgbPerceptual,
  oklabToRgb,
  rgbToHsl,
  rgbToOklab,
  type Palette4,
  type RGB,
} from './backdropColorMath.ts';
import {
  CURATED_WALLPAPER_PRESETS,
  DEFAULT_WALLPAPER_FRAMING,
  MAX_WALLPAPER_ZOOM,
  MIN_WALLPAPER_ZOOM,
  WALLPAPER_ACCENT_SOURCE_OPTIONS,
  WALLPAPER_BLEND_MODE_OPTIONS,
  clampFraming,
} from './wallpaperPresets.ts';
import {
  acquireWallpaperObjectUrl,
  clearAllBakedWallpaperCache,
  clearBakedWallpaperCacheForId,
  computeBakedWallpaperBlurPx,
  invalidateWallpaperObjectUrl,
  registerBakedCacheEntryForTest,
  type StoredWallpaperBlobRecord,
} from '../services/wallpaperStorage.ts';
import {
  CUSTOM_TUNING_PRESETS_STORAGE_KEY,
  MAX_CUSTOM_WALLPAPER_TUNING_PRESETS,
  WALLPAPER_TUNING_DEFAULTS,
  analyzeWallpaperRgbaSamples,
  clearCustomWallpaperTuningPresets,
  clearWallpaperEnhancementEntries,
  computePureFluidTuningStyle,
  computeWallpaperBlurEdgeMargin,
  deleteCustomWallpaperTuningPreset,
  getActiveWallpaperPaletteSnapshot,
  getCustomWallpaperTuningPresets,
  isWallpaperTuningMatchingPreset,
  isWallpaperTuningSectionModified,
  parseCustomWallpaperTuningPresets,
  reloadCustomWallpaperTuningPresetsFromStorage,
  removeWallpaperEnhancementEntry,
  saveCustomWallpaperTuningPreset,
  setCustomWallpaperTuningPresetsStorageForTest,
  setWallpaperFraming,
  subscribeCustomWallpaperTuningPresets,
  syncWallpaperAccentPalette,
} from './wallpaperEnhancements.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

export function runWallpaperAndColorTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running backdrop / color / wallpaper unit tests...');

  test('OKLab round-trip preserves sRGB within ±2 LSB across gamut', () => {
    const samples: RGB[] = [
      [18, 26, 62],
      [242, 134, 82],
      [56, 168, 232],
      [216, 102, 168],
      [128, 128, 128],
      [240, 240, 244],
    ];
    for (const rgb of samples) {
      const roundTrip = oklabToRgb(rgbToOklab(rgb));
      const maxErr = Math.max(
        Math.abs(roundTrip[0] - rgb[0]),
        Math.abs(roundTrip[1] - rgb[1]),
        Math.abs(roundTrip[2] - rgb[2])
      );
      assert(
        maxErr <= 2,
        `OKLab round-trip error ${maxErr} too high for [${rgb.join(',')}] -> [${roundTrip.join(',')}]`
      );
    }
  });

  test('mixRgbPerceptual preserves chroma between complementary warm & cool colors (no muddy gray)', () => {
    const warmOrange: RGB = [245, 110, 42];
    const coolCyan: RGB = [24, 178, 230];
    const mid = mixRgbPerceptual(warmOrange, coolCyan, 0.5);
    const [, midSat] = rgbToHsl(mid);
    const [, linearMidSat] = rgbToHsl([
      Math.round((warmOrange[0] + coolCyan[0]) / 2),
      Math.round((warmOrange[1] + coolCyan[1]) / 2),
      Math.round((warmOrange[2] + coolCyan[2]) / 2),
    ]);
    assert(
      midSat > linearMidSat + 0.25 && midSat > 0.55,
      `expected vivid chroma midpoint (>0.55 and above linear ${linearMidSat.toFixed(2)}), got sat=${midSat.toFixed(2)} rgb=[${mid.join(',')}]`
    );
  });

  test('mixRgbPerceptual handles near-gray -> color smoothly without hue spike', () => {
    const gray: RGB = [120, 120, 124];
    const rose: RGB = [235, 98, 148];
    const start = mixRgbPerceptual(gray, rose, 0);
    const end = mixRgbPerceptual(gray, rose, 1);
    const mid = mixRgbPerceptual(gray, rose, 0.5);
    assert(
      start[0] === gray[0] && end[0] === rose[0],
      'exact endpoints preserved'
    );
    assert(
      mid[0] > gray[0] && mid[0] < rose[0],
      'monotonic lightness/red channel transition from gray to rose'
    );
  });

  test('monochrome & low-saturation covers never drift into yellow-green tint', () => {
    const neutralSlightlyGreen = buildPaletteFromAccent('#80827f');
    const monoPalette = buildMonochromePalette(0.45, 1);
    const harmonizedLowChroma = harmonizePalette(
      [
        [42, 44, 41],
        [105, 108, 102],
        [142, 145, 138],
        [192, 195, 188],
      ],
      true
    );

    for (const group of [neutralSlightlyGreen, monoPalette, harmonizedLowChroma]) {
      for (const swatch of group) {
        const [h, s] = rgbToHsl(swatch);
        const isSicklyYellowGreen = h >= 0.13 && h <= 0.42 && s > 0.2;
        assert(
          !isSicklyYellowGreen,
          `monochrome swatch drifted to yellow-green h=${h.toFixed(2)} s=${s.toFixed(2)}`
        );
        assert(
          s <= 0.22,
          `monochrome saturation stayed restrained (s=${s.toFixed(2)})`
        );
      }
    }
  });

  test('blendPalettes fuses album and wallpaper palettes cleanly', () => {
    const pA: Palette4 = [
      [30, 20, 50],
      [230, 90, 110],
      [245, 160, 80],
      [250, 210, 190],
    ];
    const pB: Palette4 = [
      [15, 30, 60],
      [40, 175, 225],
      [80, 130, 240],
      [180, 230, 250],
    ];
    const fused = blendPalettes(pA, pB, 0.5);
    assert(fused.length === 4, 'returns 4 swatches');
    const [, fusedPrimarySat] = rgbToHsl(fused[1]);
    assert(
      fusedPrimarySat > 0.45,
      `fused primary stays luminous (sat=${fusedPrimarySat.toFixed(2)})`
    );
  });

  test('clampFraming bounds focalX/focalY/zoom safely', () => {
    const low = clampFraming({ focalX: -20, focalY: -5, zoom: 0.2 });
    assert(
      low.focalX === 0 && low.focalY === 0 && low.zoom === MIN_WALLPAPER_ZOOM,
      'clamps low bounds'
    );
    const high = clampFraming({ focalX: 140, focalY: 200, zoom: 9 });
    assert(
      high.focalX === 100 && high.focalY === 100 && high.zoom === MAX_WALLPAPER_ZOOM,
      'clamps high bounds'
    );
    const fallback = clampFraming({
      focalX: Number.NaN,
      focalY: undefined,
      zoom: Infinity,
    });
    assert(
      fallback.focalX === DEFAULT_WALLPAPER_FRAMING.focalX &&
        fallback.focalY === DEFAULT_WALLPAPER_FRAMING.focalY &&
        fallback.zoom === DEFAULT_WALLPAPER_FRAMING.zoom,
      'sanitizes non-finite inputs to defaults'
    );
  });

  test('curated presets, blend modes and accent source catalogs are complete', () => {
    assert(CURATED_WALLPAPER_PRESETS.length === 6, 'exactly 6 curated art presets');
    const ids = new Set(CURATED_WALLPAPER_PRESETS.map((p) => p.id));
    assert(ids.size === 6, 'all 6 preset ids are unique');
    assert(
      WALLPAPER_BLEND_MODE_OPTIONS.map((o) => o.id).join(',') ===
        'normal,screen,soft-light,overlay',
      'all 4 blend modes present'
    );
    assert(
      WALLPAPER_ACCENT_SOURCE_OPTIONS.map((o) => o.id).join(',') ===
        'album,wallpaper,blend',
      'all 3 accent sources present'
    );
    for (const preset of CURATED_WALLPAPER_PRESETS) {
      assert(
        typeof preset.meanLuma === 'number' &&
          Number.isFinite(preset.meanLuma) &&
          preset.meanLuma > 0.05 &&
          preset.meanLuma < 0.65,
        `preset ${preset.id} carries valid precomputed meanLuma=${preset.meanLuma}`
      );
    }
  });

  test('analyzeWallpaperRgbaSamples handles transparent PNGs (<1% opaque -> null palette, dual-theme composite luma)', () => {
    const transparentBuf = new Uint8ClampedArray(16 * 16 * 4); // all zeros (alpha = 0)
    const transparentMetrics = analyzeWallpaperRgbaSamples(transparentBuf, 16, 16);
    assert(
      transparentMetrics.palette === null,
      'fully transparent wallpaper returns palette=null to fall back to album accent'
    );
    assert(
      transparentMetrics.opaqueRatio === 0,
      `expected opaqueRatio=0, got ${transparentMetrics.opaqueRatio}`
    );
    assert(
      transparentMetrics.darkMeanLuma < 0.03 &&
        transparentMetrics.lightMeanLuma > 0.8,
      `expected dark/light composite luma separation, got dark=${transparentMetrics.darkMeanLuma} light=${transparentMetrics.lightMeanLuma}`
    );

    // 50% translucent vivid cyan sticker over center
    const stickerBuf = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < 16 * 16; i++) {
      const off = i * 4;
      stickerBuf[off] = 28;
      stickerBuf[off + 1] = 192;
      stickerBuf[off + 2] = 238;
      stickerBuf[off + 3] = 128;
    }
    const stickerMetrics = analyzeWallpaperRgbaSamples(stickerBuf, 16, 16);
    assert(
      stickerMetrics.palette !== null && stickerMetrics.palette.length === 4,
      'translucent PNG with >1% coverage extracts 4-color palette'
    );
    assert(
      stickerMetrics.lightMeanLuma > stickerMetrics.darkMeanLuma + 0.25,
      'composite luma reflects light vs dark backing behind 50% alpha wallpaper'
    );
  });

  test('orphaned baked cache entries revoke ObjectURL immediately when active refCount drops to 0', () => {
    const origRevoke = URL.revokeObjectURL;
    const revoked: string[] = [];
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };
    try {
      const handleA = registerBakedCacheEntryForTest({
        wallpaperId: 'wp-orphan-1',
        url: 'blob:test-orphan-1',
      });
      // Delete wallpaper while React still holds refCount = 1
      clearBakedWallpaperCacheForId('wp-orphan-1');
      assert(
        revoked.length === 0,
        'must not revoke while active consumer still holds refCount > 0'
      );
      // React cleanup releases handle -> must revoke immediately even though entry left bakedCache
      handleA.release();
      assert(
        revoked.includes('blob:test-orphan-1'),
        'orphaned baked blob URL must revoke immediately on release()'
      );

      const handleB = registerBakedCacheEntryForTest({
        wallpaperId: 'wp-orphan-2',
        url: 'blob:test-orphan-2',
      });
      clearAllBakedWallpaperCache();
      assert(!revoked.includes('blob:test-orphan-2'), 'still held before release');
      handleB.release();
      assert(
        revoked.includes('blob:test-orphan-2'),
        'clearAllBakedWallpaperCache orphan revokes on release()'
      );
    } finally {
      URL.revokeObjectURL = origRevoke;
    }
  });

  test('computeWallpaperBlurEdgeMargin is continuous without 0->1px jump and matches live/baked scale', () => {
    assert(computeWallpaperBlurEdgeMargin(0) === 1, '0px blur keeps exact 1.0 scale');
    const marginAt1 = computeWallpaperBlurEdgeMargin(1);
    assert(
      marginAt1 > 1 && marginAt1 < 1.01,
      `1px blur must not jump by 6% (got ${marginAt1})`
    );
    assert(
      computeWallpaperBlurEdgeMargin(10) === 1.03 &&
        computeWallpaperBlurEdgeMargin(20) === 1.06 &&
        computeWallpaperBlurEdgeMargin(40) === 1.12,
      'monotonic linear edge margin across 0..40px range'
    );
    assert(
      computeWallpaperBlurEdgeMargin(-5) === 1 &&
        computeWallpaperBlurEdgeMargin(Number.NaN) === 1 &&
        computeWallpaperBlurEdgeMargin(999) === 1.12,
      'safely clamps out-of-range and non-finite inputs'
    );
  });

  test('computeBakedWallpaperBlurPx preserves exact 1:1 screen blur under object-fit: cover', () => {
    const cases = [
      // Standard 16:9 image downscaled to 1024x576 on 1440x900 viewport
      { blurPx: 20, targetWidth: 1024, targetHeight: 576, viewportWidth: 1440, viewportHeight: 900 },
      // Ultrawide 21:9 image downscaled to 1024x432 on 1440x900 viewport
      { blurPx: 24, targetWidth: 1024, targetHeight: 432, viewportWidth: 1440, viewportHeight: 900 },
      // Tall portrait 9:16 image downscaled to 576x1024 on 1440x900 viewport
      { blurPx: 16, targetWidth: 576, targetHeight: 1024, viewportWidth: 1440, viewportHeight: 900 },
    ];
    for (const c of cases) {
      const bakedBlur = computeBakedWallpaperBlurPx(c);
      const coverScale = Math.max(
        c.viewportWidth / c.targetWidth,
        c.viewportHeight / c.targetHeight
      );
      const reconstructedScreenBlur = bakedBlur * coverScale;
      assert(
        Math.abs(reconstructedScreenBlur - c.blurPx) < 1e-6,
        `expected screen blur ${c.blurPx}, got ${reconstructedScreenBlur}`
      );
    }
    assert(
      computeBakedWallpaperBlurPx({
        blurPx: 0,
        targetWidth: 1024,
        targetHeight: 576,
        viewportWidth: 1440,
        viewportHeight: 900,
      }) === 0,
      '0px blur stays strictly 0'
    );
  });

  test('computePureFluidTuningStyle stays 1.0x neutral at defaults and responds across presets', () => {
    const neutral = computePureFluidTuningStyle({
      brightness: WALLPAPER_TUNING_DEFAULTS.brightness,
      saturate: WALLPAPER_TUNING_DEFAULTS.saturate,
      gradientOpacity: WALLPAPER_TUNING_DEFAULTS.gradientOpacity,
    });
    assert(
      neutral.isNeutral &&
        neutral.opacity === 1 &&
        neutral.filter === 'none' &&
        neutral.brightnessRatio === 1 &&
        neutral.saturateRatio === 1 &&
        neutral.contrastRatio === 1,
      'default parameters keep pure-fluid mode strictly 1.0x neutral with zero filter overhead'
    );

    const cinema = computePureFluidTuningStyle({
      brightness: 56,
      saturate: 105,
      gradientOpacity: 64,
    });
    assert(
      !cinema.isNeutral &&
        cinema.brightnessRatio < 0.85 &&
        cinema.filter.includes('brightness('),
      'cinema preset noticeably darkens pure-fluid layer'
    );

    const crisp = computePureFluidTuningStyle({
      brightness: 92,
      saturate: 108,
      gradientOpacity: 24,
    });
    assert(
      !crisp.isNeutral &&
        crisp.opacity < 0.5 &&
        crisp.brightnessRatio > 1.08,
      'crisp preset softens fluid opacity and lifts brightness'
    );

    const dreamy = computePureFluidTuningStyle({
      brightness: 72,
      saturate: 132,
      gradientOpacity: 74,
    });
    assert(
      !dreamy.isNeutral &&
        dreamy.saturateRatio > 1.25 &&
        dreamy.contrastRatio > 1.02,
      'dreamy preset boosts fluid saturation and richness'
    );

    const zeroAll = computePureFluidTuningStyle({
      brightness: 25,
      saturate: 0,
      gradientOpacity: 0,
    });
    assert(
      zeroAll.opacity === 0 && zeroAll.saturateRatio === 0,
      '0% gradient opacity maps cleanly to 0 and 0% saturate yields pure grayscale'
    );
  });

  test('custom wallpaper tuning presets support save, overwrite, clamping, limit, delete, persistence & default reset checks', () => {
    const mem = new Map<string, string>();
    const mockStorage: Storage = {
      get length() {
        return mem.size;
      },
      clear() {
        mem.clear();
      },
      getItem(key: string) {
        return mem.has(key) ? mem.get(key)! : null;
      },
      key(index: number) {
        return Array.from(mem.keys())[index] ?? null;
      },
      removeItem(key: string) {
        mem.delete(key);
      },
      setItem(key: string, value: string) {
        mem.set(key, String(value));
      },
    };
    setCustomWallpaperTuningPresetsStorageForTest(mockStorage);

    try {
      clearCustomWallpaperTuningPresets();
      assert(
        getCustomWallpaperTuningPresets().length === 0,
        'starts empty after clear'
      );

      let notifyCount = 0;
      const unsub = subscribeCustomWallpaperTuningPresets(() => {
        notifyCount += 1;
      });

      // Blank names are rejected
      assert(
        saveCustomWallpaperTuningPreset({ name: '   ' }) === null,
        'blank preset name must return null'
      );

      // Save with out-of-range values -> clamped safely
      const savedA = saveCustomWallpaperTuningPreset({
        name: '  深夜   微醺  ',
        blurPx: 99,
        brightness: 5,
        saturate: 999,
        gradientOpacity: -10,
        blendMode: 'screen',
        accentSource: 'blend',
      });
      assert(savedA !== null && !savedA.updatedExisting, 'creates new preset');
      assert(
        savedA!.preset.name === '深夜 微醺' &&
          savedA!.preset.blurPx === 40 &&
          savedA!.preset.brightness === 25 &&
          savedA!.preset.saturate === 160 &&
          savedA!.preset.gradientOpacity === 0 &&
          savedA!.preset.blendMode === 'screen' &&
          savedA!.preset.accentSource === 'blend',
        'normalizes whitespace and clamps all tuning values into valid ranges'
      );

      // Matching & default-modified detectors
      assert(
        isWallpaperTuningMatchingPreset(
          {
            blurPx: 40,
            brightness: 25,
            saturate: 160,
            gradientOpacity: 0,
            blendMode: 'screen',
            accentSource: 'blend',
          },
          savedA!.preset
        ),
        'exact preset matching returns true'
      );
      assert(
        !isWallpaperTuningSectionModified({
          blurPx: WALLPAPER_TUNING_DEFAULTS.blurPx,
          brightness: WALLPAPER_TUNING_DEFAULTS.brightness,
          saturate: WALLPAPER_TUNING_DEFAULTS.saturate,
          gradientOpacity: WALLPAPER_TUNING_DEFAULTS.gradientOpacity,
          blendMode: 'normal',
        }),
        'default values report unmodified'
      );
      assert(
        isWallpaperTuningSectionModified({
          blurPx: WALLPAPER_TUNING_DEFAULTS.blurPx,
          brightness: WALLPAPER_TUNING_DEFAULTS.brightness,
          saturate: WALLPAPER_TUNING_DEFAULTS.saturate,
          gradientOpacity: WALLPAPER_TUNING_DEFAULTS.gradientOpacity,
          blendMode: 'overlay',
        }),
        'non-default blendMode reports tuning section modified'
      );

      // Same-name overwrite preserves id and does not duplicate
      const updatedA = saveCustomWallpaperTuningPreset({
        name: '深夜 微醺',
        blurPx: 18,
        brightness: 62,
        saturate: 120,
        gradientOpacity: 70,
        blendMode: 'soft-light',
        accentSource: 'wallpaper',
      });
      assert(
        updatedA !== null &&
          updatedA.updatedExisting &&
          updatedA.preset.id === savedA!.preset.id &&
          getCustomWallpaperTuningPresets().length === 1 &&
          updatedA.preset.blurPx === 18 &&
          updatedA.preset.blendMode === 'soft-light',
        'same-name save overwrites in place while keeping preset id'
      );

      // Persistence round-trip via localStorage reload
      assert(
        Boolean(mem.get(CUSTOM_TUNING_PRESETS_STORAGE_KEY)),
        'writes serialized presets into localStorage'
      );
      const reloaded = reloadCustomWallpaperTuningPresetsFromStorage();
      assert(
        reloaded.length === 1 &&
          reloaded[0].id === savedA!.preset.id &&
          reloaded[0].brightness === 62 &&
          reloaded[0].accentSource === 'wallpaper',
        'reloads persisted presets cleanly from localStorage'
      );

      // Capacity cap (MAX = 12) evicts oldest entry
      for (let i = 1; i <= MAX_CUSTOM_WALLPAPER_TUNING_PRESETS + 3; i++) {
        saveCustomWallpaperTuningPreset({
          name: `预设-${i}`,
          blurPx: i % 40,
          brightness: 70,
          saturate: 110,
          gradientOpacity: 50,
          blendMode: 'normal',
          accentSource: 'album',
        });
      }
      const capped = getCustomWallpaperTuningPresets();
      assert(
        capped.length === MAX_CUSTOM_WALLPAPER_TUNING_PRESETS,
        `enforces max ${MAX_CUSTOM_WALLPAPER_TUNING_PRESETS} custom presets (got ${capped.length})`
      );

      // Delete existing & missing id
      const targetId = capped[0].id;
      assert(
        deleteCustomWallpaperTuningPreset(targetId) === true &&
          getCustomWallpaperTuningPresets().length ===
            MAX_CUSTOM_WALLPAPER_TUNING_PRESETS - 1,
        'deletes preset by id'
      );
      assert(
        deleteCustomWallpaperTuningPreset('non-existent-id') === false,
        'deleting missing id returns false'
      );

      // Corrupt storage payload parses gracefully & sanitizes dirty fields
      assert(
        parseCustomWallpaperTuningPresets('{broken-json').length === 0,
        'corrupt JSON degrades cleanly to empty list'
      );
      const sanitized = parseCustomWallpaperTuningPresets(
        JSON.stringify([
          {
            id: 'dirty-1',
            name: '  测试预设  ',
            blurPx: -20,
            brightness: 500,
            saturate: Number.NaN,
            gradientOpacity: 150,
            blendMode: 'invalid-mode',
            accentSource: 'invalid-accent',
          },
          { id: 'empty-name', name: '   ' },
        ])
      );
      assert(
        sanitized.length === 1 &&
          sanitized[0].name === '测试预设' &&
          sanitized[0].blurPx === 0 &&
          sanitized[0].brightness === 130 &&
          sanitized[0].saturate === WALLPAPER_TUNING_DEFAULTS.saturate &&
          sanitized[0].gradientOpacity === 100 &&
          sanitized[0].blendMode === 'normal' &&
          sanitized[0].accentSource === 'album',
        'parseCustomWallpaperTuningPresets strips invalid entries and clamps dirty fields'
      );

      unsub();
      assert(notifyCount > 0, 'listeners receive reactive store updates');
    } finally {
      clearCustomWallpaperTuningPresets();
      setCustomWallpaperTuningPresetsStorageForTest(null);
    }
  });

  console.log(`All ${passed} synchronous backdrop/wallpaper tests passed!`);
  return { passed };
}

async function runAsyncWallpaperLifecycleTests(): Promise<void> {
  console.log('Running async wallpaper lifecycle & race-guard tests...');

  // 1. invalidationEpoch prevents acquireWallpaperObjectUrl from creating dirty ObjectURL after mid-flight invalidation
  let resolveSlowBlob!: (val: StoredWallpaperBlobRecord | null) => void;
  const slowLoader = () =>
    new Promise<StoredWallpaperBlobRecord | null>((resolve) => {
      resolveSlowBlob = resolve;
    });

  const acquirePromise = acquireWallpaperObjectUrl('wp-race-blob', slowLoader);
  invalidateWallpaperObjectUrl('wp-race-blob');
  resolveSlowBlob({
    id: 'wp-race-blob',
    mediaKind: 'image',
    mimeType: 'image/webp',
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
    sizeBytes: 3,
    updatedAt: Date.now(),
  });
  const staleAcquired = await acquirePromise;
  assert(
    staleAcquired === null,
    'acquireWallpaperObjectUrl must abort and return null when invalidated mid-IDB-read'
  );

  // 2. syncWallpaperAccentPalette early-return sequence guard prevents stale custom extraction from overwriting preset / disabled state
  let resolveSlowPixels!: (
    val: { data: Uint8ClampedArray; width: number; height: number } | null
  ) => void;
  const slowPixelDecoder = () =>
    new Promise<{ data: Uint8ClampedArray; width: number; height: number } | null>(
      (resolve) => {
        resolveSlowPixels = resolve;
      }
    );

  const staleExtractPromise = syncWallpaperAccentPalette(
    'wp-custom-stale',
    'blob:custom-stale',
    slowPixelDecoder
  );
  // Immediately switch to curated preset before custom extraction resolves
  await syncWallpaperAccentPalette('preset:velvet-aurora', 'preset:velvet-aurora');
  const presetSnap = getActiveWallpaperPaletteSnapshot();
  assert(
    presetSnap.wallpaperId === 'preset:velvet-aurora' &&
      presetSnap.meanLuma === 0.168,
    'preset palette and meanLuma applied synchronously'
  );

  // Resolve slow custom pixels (bright red) -> must NOT overwrite preset:velvet-aurora!
  const redPixels = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    redPixels[i * 4] = 240;
    redPixels[i * 4 + 1] = 40;
    redPixels[i * 4 + 2] = 60;
    redPixels[i * 4 + 3] = 255;
  }
  resolveSlowPixels({ data: redPixels, width: 8, height: 8 });
  await staleExtractPromise;

  const afterStaleSnap = getActiveWallpaperPaletteSnapshot();
  assert(
    afterStaleSnap.wallpaperId === 'preset:velvet-aurora',
    `stale custom extraction must not overwrite active preset (got ${afterStaleSnap.wallpaperId})`
  );

  // 3. Corrupt wallpaper decode failure sets palette=null (graceful fallback to album color)
  await syncWallpaperAccentPalette('wp-corrupt', 'blob:corrupt', async () => null);
  const corruptSnap = getActiveWallpaperPaletteSnapshot();
  assert(
    corruptSnap.wallpaperId === 'wp-corrupt' && corruptSnap.palette === null,
    'corrupt wallpaper must broadcast palette=null rather than locking default pink-purple palette'
  );

  // 4. removeWallpaperEnhancementEntry & clearWallpaperEnhancementEntries reset activeWallpaperPaletteState
  await syncWallpaperAccentPalette(
    'wp-active-del',
    'blob:valid',
    async () => ({ data: redPixels, width: 8, height: 8 })
  );
  setWallpaperFraming('wp-active-del', { zoom: 1.3 });
  assert(
    getActiveWallpaperPaletteSnapshot().wallpaperId === 'wp-active-del' &&
      getActiveWallpaperPaletteSnapshot().palette !== null,
    'custom wallpaper palette active before delete'
  );
  removeWallpaperEnhancementEntry('wp-active-del');
  assert(
    getActiveWallpaperPaletteSnapshot().wallpaperId === null &&
      getActiveWallpaperPaletteSnapshot().palette === null,
    'removeWallpaperEnhancementEntry resets activeWallpaperPaletteState when deleting active wallpaper'
  );

  await syncWallpaperAccentPalette('preset:jade-ink', 'preset:jade-ink');
  clearWallpaperEnhancementEntries();
  assert(
    getActiveWallpaperPaletteSnapshot().wallpaperId === null &&
      getActiveWallpaperPaletteSnapshot().palette === null,
    'clearWallpaperEnhancementEntries resets activeWallpaperPaletteState'
  );

  console.log('  PASS  async ObjectURL invalidationEpoch & palette extraction race guards');
}

runWallpaperAndColorTests();
await runAsyncWallpaperLifecycleTests();
