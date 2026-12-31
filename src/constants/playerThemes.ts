import {
  hexToRgb,
  oklchToRgbGamutMapped,
  rgbToOklch,
  type RGB,
} from '../utils/backdropColorMath';
import type {
  LyricFontMode,
  LyricMotionStyle,
  LyricStyle,
  PlayerStyle,
} from '../types/music';

export interface PlayerStyleMeta {
  id: PlayerStyle;
  name: string;
  shortName: string;
  subtitle: string;
  badge: string;
}

export interface LyricStyleMeta {
  id: LyricStyle;
  name: string;
  shortName: string;
  pickerHint: string;
  subtitle: string;
  fontLabel: string;
  mainFontFamily: string;
  subFontFamily: string;
  defaultDepthBlur: boolean;
}

export interface LyricMotionStyleMeta {
  id: LyricMotionStyle;
  name: string;
  shortName: string;
  badge: string;
  pickerHint: string;
  subtitle: string;
  pairingHint: string;
}

export const PLAYER_STYLE_OPTIONS: PlayerStyleMeta[] = [
  {
    id: 'editorial',
    name: '杂志双栏',
    shortName: '杂志双栏',
    subtitle: '左封右词双栏布局',
    badge: '默认',
  },
  {
    id: 'apple',
    name: 'Apple Music / AMLL',
    shortName: 'Apple 风格',
    subtitle: '左控右词布局',
    badge: 'AMLL',
  },
  {
    id: 'lyricify',
    name: 'Lyricify 全屏',
    shortName: 'Lyricify',
    subtitle: '全屏居中歌词',
    badge: '全屏',
  },
];

export const LYRIC_STYLE_OPTIONS: LyricStyleMeta[] = [
  {
    id: 'apple-glow',
    name: '苹果景深光晕',
    shortName: '苹果光晕',
    pickerHint: '柔焦光晕',
    subtitle: '景深虚化与白色柔光',
    fontLabel: 'SF Pro / HarmonyOS Sans SC',
    mainFontFamily:
      "'SF Pro Display', 'Inter', 'HarmonyOS Sans SC', 'Noto Sans SC', 'Source Han Sans CN', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, sans-serif",
    subFontFamily:
      "'SF Pro Text', 'Inter', 'HarmonyOS Sans SC', 'Noto Sans SC', 'Source Han Sans CN', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, sans-serif",
    defaultDepthBlur: true,
  },
  {
    id: 'amll-duet',
    name: '黑胶衬线',
    shortName: '黑胶衬线',
    pickerHint: '暖金衬线',
    subtitle: '衬线排版与对唱分声部',
    fontLabel: 'Playfair Display / Noto Serif SC',
    mainFontFamily:
      "'Playfair Display', 'Noto Serif SC', 'Source Han Serif CN', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
    subFontFamily:
      "'Playfair Display', 'Noto Serif SC', 'Source Han Serif CN', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
    defaultDepthBlur: true,
  },
  {
    id: 'editorial-bold',
    name: '主题色大字',
    shortName: '主题色大字',
    pickerHint: '主题色扫光',
    subtitle: '粗体大字与专辑主题色霓虹',
    fontLabel: 'Plus Jakarta / 几何粗黑',
    mainFontFamily:
      "'Plus Jakarta Sans', 'Inter', 'HarmonyOS Sans SC', 'Noto Sans SC', 'Source Han Sans CN', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, sans-serif",
    subFontFamily:
      "'Inter', 'HarmonyOS Sans SC', 'Noto Sans SC', 'Source Han Sans CN', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, sans-serif",
    defaultDepthBlur: true,
  },
];

export const LYRIC_MOTION_STYLE_OPTIONS: LyricMotionStyleMeta[] = [
  {
    id: 'amll-spring',
    name: 'AMLL 灵动弹簧',
    shortName: '灵动弹簧',
    badge: '默认',
    pickerHint: '柔和回弹',
    subtitle: '手风琴层叠与柔和弹簧回弹',
    pairingHint: '',
  },
  {
    id: 'silky-fluid',
    name: '平滑流体',
    shortName: '平滑流体',
    badge: '平顺',
    pickerHint: '无过冲上滑',
    subtitle: '平顺连贯上滑，无回弹过冲',
    pairingHint: '',
  },
  {
    id: 'jelly-bounce',
    name: '果冻律动',
    shortName: '果冻律动',
    badge: '高弹性',
    pickerHint: '弹性跃动',
    subtitle: '强弹性回弹与逐字跃起',
    pairingHint: '',
  },
  {
    id: 'cinema-focus',
    name: '胶片柔焦',
    shortName: '胶片柔焦',
    badge: '柔焦',
    pickerHint: '虚实对焦',
    subtitle: '缓慢推镜与虚实对焦过渡',
    pairingHint: '',
  },
  {
    id: 'kinetic-slide',
    name: '风动微入',
    shortName: '风动微入',
    badge: '动能',
    pickerHint: '横向滑入',
    subtitle: '焦点行横向弹簧归位',
    pairingHint: '',
  },
  {
    id: 'ink-handwrite',
    name: '墨迹手写',
    shortName: '墨迹手写',
    badge: '落墨',
    pickerHint: '斜锋落墨',
    subtitle: '斜角笔锋自左至右书写显现',
    pairingHint: '',
  },
];

export interface EditorialAuroraStop {
  textCss: string;
  glowRgb: string;
}

export interface EditorialAuroraPalette {
  startCss: string;
  midCss: string;
  endCss: string;
  glowPrimaryRgb: string;
  glowSecondaryRgb: string;
  glowPrimaryCss: string;
  transCss: string;
  /** 16-stop equal-lightness OKLCh lookup table for O(1) zero-GC per-word aurora sweep */
  stops: EditorialAuroraStop[];
}

const DEFAULT_AURORA_ANCHOR_A: RGB = [242, 139, 168];
const DEFAULT_AURORA_ANCHOR_B: RGB = [142, 168, 255];
const MONOCHROME_CHROMA_THRESHOLD = 0.045;

interface AuroraCandidateSwatch {
  slot: number;
  rgb: RGB;
  L: number;
  C: number;
  h: number;
}

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapHueDeg(hDeg: number): number {
  return ((hDeg % 360) + 360) % 360;
}

function shortestHueDiffDeg(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg) % 360 + 360) % 360;
  if (diff > 180) diff -= 360;
  return diff;
}

function isInHarshYellowGreenBand(hDeg: number): boolean {
  const h = wrapHueDeg(hDeg);
  return h >= 85 && h <= 155;
}

/**
 * Resolve signed hue sweep delta (degrees) between two OKLCh anchors.
 * When |Δh| > 115° and neither anchor itself is yellow-green, flips away from
 * the harsh [85°, 155°] chartreuse/lime band onto the clean magenta/violet arc.
 */
function resolveAuroraHueDeltaDeg(hStart: number, hEnd: number): number {
  let delta = shortestHueDiffDeg(hStart, hEnd);
  if (
    Math.abs(delta) > 115 &&
    !isInHarshYellowGreenBand(hStart) &&
    !isInHarshYellowGreenBand(hEnd)
  ) {
    const midShortest = wrapHueDeg(hStart + delta * 0.5);
    if (isInHarshYellowGreenBand(midShortest)) {
      delta = delta > 0 ? delta - 360 : delta + 360;
    }
  }
  return delta;
}

function rgbToCss([r, g, b]: RGB): string {
  return `rgb(${r}, ${g}, ${b})`;
}

function rgbToTriplet([r, g, b]: RGB): string {
  return `${r}, ${g}, ${b}`;
}

function extractAuroraCandidates(
  accentPalette?: readonly string[]
): AuroraCandidateSwatch[] {
  const swatches: AuroraCandidateSwatch[] = [];
  if (accentPalette) {
    for (const slot of [1, 2, 3]) {
      const rgb = hexToRgb(accentPalette[slot] ?? '');
      if (!rgb) continue;
      const [L, C, h] = rgbToOklch(rgb);
      swatches.push({ slot, rgb, L, C, h });
    }
  }
  if (swatches.length === 0) {
    const [L1, C1, h1] = rgbToOklch(DEFAULT_AURORA_ANCHOR_A);
    const [L2, C2, h2] = rgbToOklch(DEFAULT_AURORA_ANCHOR_B);
    swatches.push(
      { slot: 1, rgb: DEFAULT_AURORA_ANCHOR_A, L: L1, C: C1, h: h1 },
      { slot: 2, rgb: DEFAULT_AURORA_ANCHOR_B, L: L2, C: C2, h: h2 }
    );
  }
  return swatches;
}

/**
 * Select the two most expressive chromatic anchors from `accentPalette[1..3]` so
 * dark-ground single-spotlight covers are never trapped in a dim/gray slot `[1]`.
 */
function pickBestChromaticPair(
  candidates: readonly AuroraCandidateSwatch[]
): [AuroraCandidateSwatch, AuroraCandidateSwatch] {
  if (candidates.length === 1) {
    return [candidates[0], candidates[0]];
  }

  let primary = candidates[0];
  let bestPrimaryScore = -1;
  for (const item of candidates) {
    const slotWeight = item.slot === 3 ? 0.92 : 1.0;
    const score = item.C * slotWeight;
    if (score > bestPrimaryScore) {
      bestPrimaryScore = score;
      primary = item;
    }
  }

  let secondary = candidates.find((c) => c !== primary) ?? primary;
  let bestSecondaryScore = -1;
  for (const item of candidates) {
    if (item === primary) continue;
    const hueDist = Math.abs(shortestHueDiffDeg(primary.h, item.h));
    const diversityBonus = 0.55 + 0.45 * Math.min(1, hueDist / 45);
    const score = item.C * diversityBonus;
    if (score > bestSecondaryScore) {
      bestSecondaryScore = score;
      secondary = item;
    }
  }

  // Keep natural darker-to-brighter slot order when both anchors carry real chroma
  if (
    primary.slot > secondary.slot &&
    secondary.C >= MONOCHROME_CHROMA_THRESHOLD
  ) {
    return [secondary, primary];
  }
  return [primary, secondary];
}

/**
 * Derive a vivid, equal-lightness OKLCh dark-stage aurora gradient palette from the active
 * album's `accentPalette`:
 * - Accurately detects grayscale, silver, and warm sepia covers (`maxC < 0.045`) without
 *   false-negative saturation blowups;
 * - Picks optimal dual anchors across slots `[1..3]` to avoid dark-cover slot `[1]` blind spots;
 * - Interpolates 16 gamut-mapped OKLCh stops with Chroma Valley Bridge (`C_mid = C_lerp * 0.72`)
 *   and anti-chartreuse arc routing on wide complementary covers (`|Δh| > 115°`).
 */
export function buildEditorialAuroraPalette(
  accentPalette?: readonly string[]
): EditorialAuroraPalette {
  const candidates = extractAuroraCandidates(accentPalette);
  let maxC = 0;
  let dominantSwatch = candidates[0];
  for (const item of candidates) {
    if (item.C > maxC) {
      maxC = item.C;
      dominantSwatch = item;
    }
  }

  const isMonochrome = maxC < MONOCHROME_CHROMA_THRESHOLD;

  let hStart: number;
  let hueDelta: number;
  let shortestAbsHueDiff: number;
  let lStart: number;
  let lEnd: number;
  let cStart: number;
  let cEnd: number;
  let glowC: number;
  const glowL = 0.7;

  if (isMonochrome) {
    // Warm sepia vs cool platinum-chrome grayscale classification
    const isWarmSepia =
      maxC >= 0.008 && dominantSwatch.h >= 20 && dominantSwatch.h <= 110;
    if (isWarmSepia) {
      hStart = 70;
      hueDelta = -18; // 70° -> 52° champagne warm silver
      cStart = 0.042;
      cEnd = 0.058;
      glowC = 0.072;
    } else {
      hStart = 248;
      hueDelta = -24; // 248° -> 224° icy platinum-chrome
      cStart = 0.038;
      cEnd = 0.054;
      glowC = 0.068;
    }
    shortestAbsHueDiff = Math.abs(hueDelta);
    lStart = 0.89;
    lEnd = 0.83;
  } else {
    const [anchorA, anchorB] = pickBestChromaticPair(candidates);
    let h1 = anchorA.h;
    let c1 = anchorA.C;
    let h2 = anchorB.h;
    let c2 = anchorB.C;

    if (c1 < MONOCHROME_CHROMA_THRESHOLD && c2 >= MONOCHROME_CHROMA_THRESHOLD) {
      h1 = wrapHueDeg(h2 - 29);
      c1 = c2 * 0.92;
    } else if (
      c2 < MONOCHROME_CHROMA_THRESHOLD &&
      c1 >= MONOCHROME_CHROMA_THRESHOLD
    ) {
      h2 = wrapHueDeg(h1 + 34);
      c2 = c1 * 0.92;
    }

    const initialDiff = shortestHueDiffDeg(h1, h2);
    if (Math.abs(initialDiff) < 27) {
      const sign = initialDiff < 0 ? -1 : 1;
      h2 = wrapHueDeg(h1 + sign * 34);
    }

    hStart = h1;
    shortestAbsHueDiff = Math.abs(shortestHueDiffDeg(h1, h2));
    hueDelta = resolveAuroraHueDeltaDeg(h1, h2);
    lStart = 0.845;
    lEnd = 0.815;
    cStart = clampNum(c1 * 1.08 + 0.025, 0.115, 0.185);
    cEnd = clampNum(c2 * 1.06 + 0.022, 0.11, 0.18);
    glowC = clampNum(Math.max(cStart, cEnd) * 1.12, 0.14, 0.21);
  }

  const useChromaValley = !isMonochrome && shortestAbsHueDiff > 115;

  const stops: EditorialAuroraStop[] = [];
  for (let k = 0; k < 16; k++) {
    const t = k / 15;
    const h = wrapHueDeg(hStart + hueDelta * t);
    const l = lStart + (lEnd - lStart) * t;
    const cLerp = cStart + (cEnd - cStart) * t;
    // Cosine Chroma Valley Bridge: t=0 -> 1.0, t=0.5 -> 0.72, t=1 -> 1.0
    const valleyScale = useChromaValley
      ? 1 - 0.28 * 0.5 * (1 - Math.cos(2 * Math.PI * t))
      : 1;
    const textRgb = oklchToRgbGamutMapped(l, cLerp * valleyScale, h);
    const glowRgb = oklchToRgbGamutMapped(glowL, glowC * valleyScale, h);
    stops.push({
      textCss: rgbToCss(textRgb),
      glowRgb: rgbToTriplet(glowRgb),
    });
  }

  const transRgb = oklchToRgbGamutMapped(
    0.9,
    isMonochrome ? 0.022 : Math.min(0.075, cStart * 0.46),
    hStart
  );

  return {
    startCss: stops[0].textCss,
    midCss: stops[7].textCss,
    endCss: stops[15].textCss,
    glowPrimaryRgb: stops[0].glowRgb,
    glowSecondaryRgb: stops[15].glowRgb,
    glowPrimaryCss: `rgba(${stops[0].glowRgb}, 0.48)`,
    transCss: rgbToCss(transRgb),
    stops,
  };
}

export const CURATED_CUSTOM_FONTS: Array<{
  label: string;
  value: string;
  sample: string;
}> = [
  { label: 'HarmonyOS Sans SC', value: 'HarmonyOS Sans SC', sample: '鸿蒙无衬线' },
  { label: 'Source Han Sans CN', value: 'Source Han Sans CN', sample: '思源黑体 CN' },
  { label: 'Noto Sans SC', value: 'Noto Sans SC', sample: 'Noto 无衬线' },
  { label: 'Noto Serif SC', value: 'Noto Serif SC', sample: '思源宋体' },
  { label: 'Playfair Display', value: 'Playfair Display', sample: '西文衬线' },
  { label: 'Alibaba PuHuiTi', value: 'Alibaba PuHuiTi', sample: '阿里普惠体' },
  { label: 'MiSans', value: 'MiSans', sample: '小米黑体' },
  { label: 'OPPOSans', value: 'OPPOSans', sample: 'OPPO 黑体' },
  { label: 'Plus Jakarta Sans', value: 'Plus Jakarta Sans', sample: '几何西文' },
  { label: 'Inter', value: 'Inter', sample: '无衬线西文' },
  { label: 'PingFang SC', value: 'PingFang SC', sample: '苹果苹方' },
  { label: 'Helvetica Neue', value: 'Helvetica Neue', sample: '瑞士经典' },
  { label: 'Microsoft YaHei UI', value: 'Microsoft YaHei UI', sample: '微软雅黑 UI' },
];

export function getPlayerStyleMeta(style: PlayerStyle): PlayerStyleMeta {
  return (
    PLAYER_STYLE_OPTIONS.find((item) => item.id === style) ??
    PLAYER_STYLE_OPTIONS[0]
  );
}

export function getLyricStyleMeta(style: LyricStyle): LyricStyleMeta {
  return (
    LYRIC_STYLE_OPTIONS.find((item) => item.id === style) ??
    LYRIC_STYLE_OPTIONS[0]
  );
}

export function getLyricMotionStyleMeta(
  style: LyricMotionStyle
): LyricMotionStyleMeta {
  return (
    LYRIC_MOTION_STYLE_OPTIONS.find((item) => item.id === style) ??
    LYRIC_MOTION_STYLE_OPTIONS[0]
  );
}

function quoteFontIfNeeded(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  if (trimmed.includes(',') || trimmed.startsWith("'") || trimmed.startsWith('"')) {
    return trimmed;
  }
  return `'${trimmed.replace(/'/g, "\\'")}'`;
}

/**
 * Shared lyric font synthesis guard — prevents Windows WebView2 from smearing
 * single-weight custom fonts with synthetic faux-bold outlines.
 */
export const LYRIC_FONT_RENDER_STYLE = {
  fontSynthesisWeight: 'none',
} as const;

/**
 * Resolve final CSS font-family stack for main lyrics and subtitle translations.
 * In 'preset' mode returns the faithful replica stack for Figure 4 / 5 / 6.
 * In 'custom' mode prepends the user's chosen font before a clean multi-weight CJK fallback stack.
 */
export function resolveLyricFontStacks(
  style: LyricStyle,
  fontMode: LyricFontMode,
  customFont: string
): { main: string; sub: string; displayLabel: string } {
  const meta = getLyricStyleMeta(style);
  const trimmed = customFont.trim();
  if (fontMode === 'custom' && trimmed) {
    const quoted = quoteFontIfNeeded(trimmed);
    return {
      main: `${quoted}, ${meta.mainFontFamily}`,
      sub: `${quoted}, ${meta.subFontFamily}`,
      displayLabel: trimmed,
    };
  }
  return {
    main: meta.mainFontFamily,
    sub: meta.subFontFamily,
    displayLabel: meta.fontLabel,
  };
}
