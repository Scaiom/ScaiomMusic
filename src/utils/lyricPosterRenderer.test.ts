import type { PosterAspectRatio } from '../types/music.ts';
import {
  DEFAULT_POSTER_STUDIO_PREFS,
  MAX_POSTER_LYRIC_LINES,
  POSTER_ALIGNMENTS,
  POSTER_FONTS,
  POSTER_FONT_SCALES,
  POSTER_PLATFORM_MODES,
  POSTER_STUDIO_PREFS_STORAGE_KEY,
  POSTER_STYLES,
  getPosterFontMeta,
  getPosterFontScaleMultiplier,
  loadPosterStudioPrefs,
  normalizePosterStudioPrefs,
  renderLyricPosterToCanvas,
  resolvePosterPlatformBadge,
  resolvePosterTextAlign,
  savePosterStudioPrefs,
  solveAdaptivePosterLyricLayout,
  type PosterCanvasLike,
  type PosterCoverSource,
  type PosterFontId,
  type PosterPlatformMode,
  type PosterStyleId,
} from './lyricPosterRenderer.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

interface RecordedTextDraw {
  text: string;
  x: number;
  y: number;
  font: string;
  textAlign: string;
}

function createMockPosterCanvas(): {
  canvas: PosterCanvasLike;
  drawnTexts: RecordedTextDraw[];
} {
  const drawnTexts: RecordedTextDraw[] = [];
  const fakeGrad = {
    addColorStop: () => {},
  };

  let currentFont = '400 24px sans-serif';
  let currentAlign = 'left';

  const parseFontSize = (fontStr: string): number => {
    const m = fontStr.match(/(\d+(?:\.\d+)?)px/);
    return m ? Number.parseFloat(m[1]) : 24;
  };

  const ctx = {
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    textBaseline: 'alphabetic',
    letterSpacing: '0px',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetY: 0,
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get textAlign() {
      return currentAlign;
    },
    set textAlign(v: string) {
      currentAlign = v;
    },
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    arcTo: () => {},
    fill: () => {},
    stroke: () => {},
    clip: () => {},
    save: () => {},
    restore: () => {},
    drawImage: () => {},
    createLinearGradient: () => fakeGrad,
    createRadialGradient: () => fakeGrad,
    measureText: (txt: string) => {
      const fs = parseFontSize(currentFont);
      let width = 0;
      for (const ch of Array.from(txt)) {
        width += /[\u0020-\u007e]/.test(ch) ? fs * 0.56 : fs * 0.98;
      }
      return { width };
    },
    fillText: (text: string, x: number, y: number) => {
      assert(
        Number.isFinite(x) && Number.isFinite(y),
        `fillText coordinates must be finite for "${text}" (got x=${x}, y=${y})`
      );
      drawnTexts.push({
        text: String(text),
        x,
        y,
        font: currentFont,
        textAlign: currentAlign,
      });
    },
  } as unknown as CanvasRenderingContext2D;

  const canvas: PosterCanvasLike = {
    width: 0,
    height: 0,
    getContext: (id: '2d') => (id === '2d' ? ctx : null),
  };

  return { canvas, drawnTexts };
}

const MOCK_COVER: PosterCoverSource = {
  image: {} as HTMLCanvasElement,
  width: 600,
  height: 600,
  palette: [
    [28, 24, 48],
    [214, 108, 152],
    [116, 168, 242],
    [252, 206, 224],
  ],
};

const FORBIDDEN_APP_BRAND_PATTERNS: ReadonlyArray<RegExp> = [
  /scaiom/i,
  /流光工坊/,
  /scaiommusic/i,
  /scaiom\s*studio/i,
  /scaiom\s*aurora/i,
];

export async function runLyricPosterRendererTests(): Promise<{
  passed: number;
}> {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };
  const asyncTest = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running lyricPosterRenderer unit tests...');

  test('exposes 6 curated poster styles, 5 fonts, 5 platform modes, 3 alignments, 3 font scales, and 6-line cap', () => {
    assert(MAX_POSTER_LYRIC_LINES === 6, 'max lyric lines is 6');
    assert(POSTER_STYLES.length === 6, `expected 6 styles, got ${POSTER_STYLES.length}`);
    assert(
      POSTER_STYLES.map((s) => s.id).join(',') ===
        'aurora,apple,vinyl,magazine,polaroid,poetic',
      'exact 6 style IDs match specification'
    );
    assert(POSTER_FONTS.length === 5, `expected 5 fonts, got ${POSTER_FONTS.length}`);
    assert(
      POSTER_FONTS.map((f) => f.id).join(',') === 'sans,serif,kai,fangsong,mono',
      'exact 5 font IDs match specification'
    );
    assert(
      POSTER_PLATFORM_MODES.length === 5,
      `expected 5 platform modes, got ${POSTER_PLATFORM_MODES.length}`
    );
    assert(
      POSTER_PLATFORM_MODES.map((m) => m.id).join(',') ===
        'auto,qq,netease,dual,none',
      'exact 5 platform mode IDs match specification'
    );
    assert(POSTER_ALIGNMENTS.length === 3, '3 text alignments available');
    assert(POSTER_FONT_SCALES.length === 3, '3 font scale tiers available');

    assert(
      getPosterFontMeta('sans').family.includes('HarmonyOS Sans SC'),
      'sans stack includes HarmonyOS Sans SC'
    );
    assert(
      getPosterFontMeta('serif').family.includes('Noto Serif SC'),
      'serif stack includes Noto Serif SC'
    );
    assert(
      getPosterFontMeta('kai').family.includes('LXGW WenKai'),
      'kai stack includes LXGW WenKai'
    );
    assert(
      getPosterFontMeta('fangsong').family.includes('FangSong'),
      'fangsong stack includes FangSong'
    );
    assert(
      getPosterFontMeta('mono').family.includes('JetBrains Mono'),
      'mono stack includes JetBrains Mono'
    );

    assert(
      getPosterFontScaleMultiplier('compact') <
        getPosterFontScaleMultiplier('normal') &&
        getPosterFontScaleMultiplier('normal') <
          getPosterFontScaleMultiplier('large'),
      'font scale multipliers increase strictly compact < normal < large'
    );
    assert(resolvePosterTextAlign('auto', 'vinyl') === 'center', 'vinyl defaults to center');
    assert(resolvePosterTextAlign('auto', 'apple') === 'left', 'apple defaults to left');
    assert(resolvePosterTextAlign('center', 'magazine') === 'center', 'explicit center overrides style default');
    assert(resolvePosterTextAlign('left', 'vinyl') === 'left', 'explicit left overrides vinyl default');
  });

  test('resolvePosterPlatformBadge handles auto / qq / netease / dual / none accurately', () => {
    const autoQq = resolvePosterPlatformBadge('auto', 'qq');
    assert(autoQq.visible && autoQq.kind === 'qq' && autoQq.label === 'QQ 音乐', 'auto + qq -> QQ 音乐');
    assert(autoQq.dots.length === 1, 'qq badge has 1 emerald dot');

    const autoNe = resolvePosterPlatformBadge('auto', 'netease');
    assert(
      autoNe.visible && autoNe.kind === 'netease' && autoNe.label === '网易云音乐',
      'auto + netease -> 网易云音乐'
    );

    const autoNull = resolvePosterPlatformBadge('auto', null);
    assert(autoNull.visible && autoNull.kind === 'qq' && autoNull.label === 'QQ 音乐', 'auto + null falls back to QQ 音乐');

    const manualQq = resolvePosterPlatformBadge('qq', 'netease');
    assert(manualQq.visible && manualQq.label === 'QQ 音乐', 'manual qq overrides netease song');

    const manualNe = resolvePosterPlatformBadge('netease', 'qq');
    assert(manualNe.visible && manualNe.label === '网易云音乐', 'manual netease overrides qq song');

    const dual = resolvePosterPlatformBadge('dual', 'qq');
    assert(
      dual.visible &&
        dual.kind === 'dual' &&
        dual.label === 'QQ 音乐 · 网易云音乐' &&
        dual.dots.length === 2,
      'dual renders both QQ and NetEase with two dots'
    );

    const none = resolvePosterPlatformBadge('none', 'netease');
    assert(
      !none.visible && none.kind === 'none' && none.label === '' && none.dots.length === 0,
      'none hides attribution cleanly'
    );
  });

  test('normalizePosterStudioPrefs & localStorage persistence sanitize corrupt data and round-trip cleanly', () => {
    const fallback = normalizePosterStudioPrefs(null);
    assert(
      fallback.style === DEFAULT_POSTER_STUDIO_PREFS.style &&
        fallback.font === 'sans' &&
        fallback.platformMode === 'auto',
      'null input falls back to defaults'
    );

    const sanitized = normalizePosterStudioPrefs({
      style: 'invalid-style',
      aspect: '16:9',
      font: 'kai',
      platformMode: 'dual',
      textAlign: 'center',
      fontScale: 'large',
      showDate: false,
      showAlbum: 'yes',
      showTrans: false,
    });
    assert(sanitized.style === 'aurora', 'invalid style falls back to aurora');
    assert(sanitized.aspect === '3:4', 'invalid aspect falls back to 3:4');
    assert(sanitized.font === 'kai', 'valid font preserved');
    assert(sanitized.platformMode === 'dual', 'valid platformMode preserved');
    assert(sanitized.textAlign === 'center', 'valid align preserved');
    assert(sanitized.fontScale === 'large', 'valid scale preserved');
    assert(sanitized.showDate === false, 'boolean false preserved');
    assert(sanitized.showAlbum === true, 'non-boolean falls back to default true');
    assert(sanitized.showTrans === false, 'showTrans false preserved');

    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    const custom = {
      ...DEFAULT_POSTER_STUDIO_PREFS,
      style: 'poetic' as PosterStyleId,
      aspect: '9:16' as PosterAspectRatio,
      font: 'fangsong' as PosterFontId,
      platformMode: 'netease' as PosterPlatformMode,
      textAlign: 'center' as const,
      fontScale: 'compact' as const,
      showDate: false,
      showAlbum: false,
      showTrans: true,
    };
    savePosterStudioPrefs(custom, fakeStorage);
    assert(mem.has(POSTER_STUDIO_PREFS_STORAGE_KEY), 'saved under expected key');
    const loaded = loadPosterStudioPrefs(fakeStorage);
    assert(
      JSON.stringify(loaded) === JSON.stringify(custom),
      'round-tripped prefs match exactly'
    );

    // Corrupt JSON resilience
    mem.set(POSTER_STUDIO_PREFS_STORAGE_KEY, '{not-valid-json');
    const recovered = loadPosterStudioPrefs(fakeStorage);
    assert(
      JSON.stringify(recovered) === JSON.stringify(DEFAULT_POSTER_STUDIO_PREFS),
      'corrupt JSON recovers safely to defaults'
    );
  });

  test('solveAdaptivePosterLyricLayout fits all 1–6 verbose lines + translations without dropping any line', () => {
    const sixVerboseLines = [
      { text: '风穿过山谷与旧城屋檐落在你的肩头', trans: 'The wind crosses the valley and lands gently on your shoulders' },
      { text: '我们在漫长仲夏夜里把星火写成诗行', trans: 'We write sparks into verses throughout the long midsummer night' },
      { text: '潮汐一次次退去却留下潮湿温热的回声', trans: 'Tides recede again and again yet leave warm echoes behind' },
      { text: '如果时光可以折成信笺寄给明年的自己', trans: 'If time could be folded into stationery for next year' },
      { text: '愿你在喧嚣世界依然听见心底最轻的旋律', trans: 'May you still hear the softest melody inside amidst the noise' },
      { text: '天亮之前所有未说出口的心事都化作晴光', trans: 'Before dawn every unspoken thought turns into clear sunlight' },
    ];

    const wrapMock = (text: string, fs: number, maxLines: number, maxW: number): string[] => {
      const charsPerLine = Math.max(4, Math.floor(maxW / (fs * 0.95)));
      const out: string[] = [];
      let rem = text;
      while (rem.length > 0 && out.length < maxLines) {
        if (rem.length <= charsPerLine || out.length === maxLines - 1) {
          out.push(rem.length > charsPerLine ? `${rem.slice(0, charsPerLine - 1)}…` : rem);
          break;
        }
        out.push(rem.slice(0, charsPerLine));
        rem = rem.slice(charsPerLine);
      }
      return out;
    };

    const tightHeight = 360;
    const result = solveAdaptivePosterLyricLayout({
      lines: sixVerboseLines,
      showTrans: true,
      availableHeight: tightHeight,
      baseFontSize: 38,
      minFontSize: 20,
      fontScale: 'normal',
      wrapMain: (txt, fs, maxL) => wrapMock(txt, fs, maxL, 760),
      wrapTrans: (txt, tfs, maxL) => wrapMock(txt, tfs, maxL, 760),
    });

    assert(result.blocks.length === 6, `must retain all 6 lines, got ${result.blocks.length}`);
    assert(
      result.totalHeight <= tightHeight,
      `6 lines + trans totalHeight (${result.totalHeight}) must fit within ${tightHeight}`
    );
    assert(
      result.blocks.every((b) => b.mainLines.length >= 1 && b.transLines.length >= 1),
      'every block contains both main lyric and translation'
    );

    // Extra lines beyond 6 are clamped cleanly to MAX_POSTER_LYRIC_LINES
    const clamped = solveAdaptivePosterLyricLayout({
      lines: [...sixVerboseLines, { text: '第7行应被截断' }],
      showTrans: false,
      availableHeight: 800,
      baseFontSize: 36,
      wrapMain: (txt) => [txt],
      wrapTrans: (txt) => [txt],
    });
    assert(clamped.blocks.length === 6, 'lines beyond 6 are capped cleanly at 6');

    // Font scale tier ordering on spacious canvas
    const shortLines = [{ text: '月光洒满窗台' }, { text: '旋律轻轻响起' }];
    const compactL = solveAdaptivePosterLyricLayout({
      lines: shortLines,
      showTrans: false,
      availableHeight: 900,
      baseFontSize: 44,
      fontScale: 'compact',
      wrapMain: (txt) => [txt],
      wrapTrans: (txt) => [txt],
    });
    const normalL = solveAdaptivePosterLyricLayout({
      lines: shortLines,
      showTrans: false,
      availableHeight: 900,
      baseFontSize: 44,
      fontScale: 'normal',
      wrapMain: (txt) => [txt],
      wrapTrans: (txt) => [txt],
    });
    const largeL = solveAdaptivePosterLyricLayout({
      lines: shortLines,
      showTrans: false,
      availableHeight: 900,
      baseFontSize: 44,
      fontScale: 'large',
      wrapMain: (txt) => [txt],
      wrapTrans: (txt) => [txt],
    });
    assert(
      compactL.fontSize < normalL.fontSize && normalL.fontSize < largeL.fontSize,
      `fontScale yields compact(${compactL.fontSize}) < normal(${normalL.fontSize}) < large(${largeL.fontSize})`
    );
  });

  test('renders all 6 styles × 3 aspects × 5 platform modes with exact platform names and ZERO app logos', () => {
    const aspects: PosterAspectRatio[] = ['3:4', '9:16', '1:1'];
    const modes: Array<{
      mode: PosterPlatformMode;
      songPlatform: 'qq' | 'netease';
      expected: string | null;
    }> = [
      { mode: 'auto', songPlatform: 'qq', expected: 'QQ 音乐' },
      { mode: 'auto', songPlatform: 'netease', expected: '网易云音乐' },
      { mode: 'qq', songPlatform: 'netease', expected: 'QQ 音乐' },
      { mode: 'netease', songPlatform: 'qq', expected: '网易云音乐' },
      { mode: 'dual', songPlatform: 'qq', expected: 'QQ 音乐 · 网易云音乐' },
      { mode: 'none', songPlatform: 'netease', expected: null },
    ];

    const sampleLines = [
      { text: '第一句温柔的歌词', trans: 'First gentle line' },
      { text: '第二句穿过夜色的风', trans: 'Second breeze through night' },
      { text: '第三句星辰落在水面', trans: 'Third starlight on water' },
      { text: '第四句微光映照窗台', trans: 'Fourth shimmer on the sill' },
      { text: '第五句旋律缓缓流淌', trans: 'Fifth melody flowing softly' },
      { text: '第六句把此刻温柔收藏', trans: 'Sixth moment kept with care' },
    ];

    for (const styleMeta of POSTER_STYLES) {
      for (const aspect of aspects) {
        for (const m of modes) {
          const { canvas, drawnTexts } = createMockPosterCanvas();
          renderLyricPosterToCanvas(canvas, {
            style: styleMeta.id,
            aspect,
            font: 'serif',
            platformMode: m.mode,
            songPlatform: m.songPlatform,
            textAlign: 'auto',
            fontScale: 'normal',
            showDate: true,
            showAlbum: true,
            dateText: '2026.12.31',
            songTitle: '七里香',
            artistText: '周杰伦',
            albumName: '七里香',
            lines: sampleLines,
            showTrans: true,
            cover: MOCK_COVER,
            accentPaletteHex: ['#1c1830', '#d66c98', '#74a8f2', '#fccee0'],
          });

          assert(canvas.width > 0 && canvas.height > 0, `canvas resized for ${styleMeta.id}/${aspect}`);
          const allText = drawnTexts.map((d) => d.text).join('\n');

          // Hard zero-brand check on rendered text
          for (const pat of FORBIDDEN_APP_BRAND_PATTERNS) {
            assert(
              !pat.test(allText),
              `style=${styleMeta.id} aspect=${aspect} mode=${m.mode} must NOT render app brand matching ${pat}`
            );
          }

          // Platform attribution check
          if (m.expected) {
            assert(
              drawnTexts.some((d) => d.text === m.expected),
              `style=${styleMeta.id} aspect=${aspect} mode=${m.mode} must draw "${m.expected}"`
            );
          } else {
            assert(
              !allText.includes('QQ 音乐') && !allText.includes('网易云音乐'),
              `style=${styleMeta.id} aspect=${aspect} mode=none must omit platform text`
            );
          }

          // All 6 lyric lines rendered
          for (const line of sampleLines) {
            assert(
              allText.includes(line.text.slice(0, 5)),
              `style=${styleMeta.id} aspect=${aspect} must render lyric "${line.text}"`
            );
          }
        }
      }
    }
  });

  test('respects font selection, showDate/showAlbum/showTrans toggles across all 6 styles', () => {
    for (const fontMeta of POSTER_FONTS) {
      const { canvas, drawnTexts } = createMockPosterCanvas();
      renderLyricPosterToCanvas(canvas, {
        style: 'apple',
        aspect: '3:4',
        font: fontMeta.id,
        platformMode: 'qq',
        songPlatform: 'qq',
        textAlign: 'center',
        fontScale: 'large',
        showDate: false,
        showAlbum: false,
        dateText: '2026.12.31',
        songTitle: '晴天',
        artistText: '周杰伦',
        albumName: '叶惠美',
        lines: [{ text: '故事的小黄花', trans: 'Little yellow flower of the story' }],
        showTrans: false,
        cover: MOCK_COVER,
        accentPaletteHex: ['#1c1830', '#d66c98', '#74a8f2', '#fccee0'],
      });

      const lyricDraw = drawnTexts.find((d) => d.text.includes('故事的小黄花'));
      assert(Boolean(lyricDraw), `lyric drawn for font=${fontMeta.id}`);
      assert(
        lyricDraw!.font.includes(fontMeta.family),
        `font=${fontMeta.id} applies family "${fontMeta.family}" (got "${lyricDraw!.font}")`
      );
      assert(lyricDraw!.textAlign === 'center', 'explicit center alignment applied');

      const joined = drawnTexts.map((d) => d.text).join('\n');
      assert(!joined.includes('2026.12.31'), 'showDate=false omits date');
      assert(!joined.includes('叶惠美'), 'showAlbum=false omits album name');
      assert(!joined.includes('Little yellow flower'), 'showTrans=false omits translation');
    }

    // Verify showDate=false and showAlbum=false across every single style
    for (const styleMeta of POSTER_STYLES) {
      const { canvas, drawnTexts } = createMockPosterCanvas();
      renderLyricPosterToCanvas(canvas, {
        style: styleMeta.id,
        aspect: '1:1',
        font: 'kai',
        platformMode: 'none',
        showDate: false,
        showAlbum: false,
        dateText: '2026.12.31',
        songTitle: '稻香',
        artistText: '周杰伦',
        albumName: '魔杰座',
        lines: [{ text: '还记得你说家是唯一的城堡' }],
        showTrans: false,
        cover: MOCK_COVER,
        accentPaletteHex: ['#1c1830', '#d66c98', '#74a8f2', '#fccee0'],
      });
      const joined = drawnTexts.map((d) => d.text).join('\n');
      assert(!joined.includes('2026'), `style=${styleMeta.id} showDate=false hides date`);
      assert(!joined.includes('魔杰座'), `style=${styleMeta.id} showAlbum=false hides album`);
    }
  });

  await asyncTest(
    'lyricPosterRenderer.ts source file & exported metadata contain ZERO residual application brand or watermark tokens',
    async () => {
      const metadataBlob = JSON.stringify({
        POSTER_STYLES,
        POSTER_FONTS,
        POSTER_PLATFORM_MODES,
        POSTER_ALIGNMENTS,
        POSTER_FONT_SCALES,
        DEFAULT_POSTER_STUDIO_PREFS,
        rendererFn: renderLyricPosterToCanvas.toString(),
      });
      for (const pat of FORBIDDEN_APP_BRAND_PATTERNS) {
        assert(
          !pat.test(metadataBlob),
          `exported poster metadata & renderer must contain 0 matches for ${pat}`
        );
      }

      const fsSpec = `node:${'fs'}`;
      const pathSpec = `node:${'path'}`;
      const urlSpec = `node:${'url'}`;
      const fsMod = (await import(fsSpec)) as {
        readFileSync: (p: string, enc: string) => string;
      };
      const pathMod = (await import(pathSpec)) as {
        dirname: (p: string) => string;
        resolve: (...segs: string[]) => string;
      };
      const urlMod = (await import(urlSpec)) as {
        fileURLToPath: (u: string) => string;
      };

      const here = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
      const rendererSource = fsMod.readFileSync(
        pathMod.resolve(here, 'lyricPosterRenderer.ts'),
        'utf8'
      );
      for (const pat of FORBIDDEN_APP_BRAND_PATTERNS) {
        assert(
          !pat.test(rendererSource),
          `lyricPosterRenderer.ts source must contain 0 matches for ${pat}`
        );
      }
    }
  );

  console.log(`All ${passed} lyricPosterRenderer tests passed!`);
  return { passed };
}

await runLyricPosterRendererTests();
