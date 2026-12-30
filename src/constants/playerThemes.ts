import { hexToRgb, hslToRgb, rgbToHsl, type RGB } from '../services/artwork';
import type { LyricFontMode, LyricStyle, PlayerStyle } from '../types/music';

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

export const PLAYER_STYLE_OPTIONS: PlayerStyleMeta[] = [
  {
    id: 'editorial',
    name: '杂志左封双栏',
    shortName: '杂志双栏',
    subtitle: '左侧大尺寸微倾专辑封面，右侧醒目歌词流与完整浮岛底栏',
    badge: '默认',
  },
  {
    id: 'apple',
    name: 'Apple Music / AMLL',
    shortName: 'Apple 风格',
    subtitle: '复刻 AMLL 经典左控右词布局：抓手条、粗圆角进度条与极简五键',
    badge: 'AMLL',
  },
  {
    id: 'lyricify',
    name: 'Lyricify 全屏沉浸',
    shortName: 'Lyricify',
    subtitle: '纯净无 Logo 宽幅居中歌词，左下小封面 + 右下极简图标与贴底进度条',
    badge: '沉浸',
  },
];

export const LYRIC_STYLE_OPTIONS: LyricStyleMeta[] = [
  {
    id: 'apple-glow',
    name: '苹果景深光晕',
    shortName: '苹果光晕',
    pickerHint: '纯白柔焦光晕',
    subtitle: '柔和光学景深虚化、纯白焦点柔光与经典苹果逐字推进感',
    fontLabel: 'SF Pro / HarmonyOS Sans SC',
    mainFontFamily:
      "'SF Pro Display', 'Inter', 'HarmonyOS Sans SC', 'Noto Sans SC', 'Source Han Sans CN', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
    subFontFamily:
      "'SF Pro Text', 'Inter', 'HarmonyOS Sans SC', 'Noto Sans SC', 'Source Han Sans CN', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
    defaultDepthBlur: true,
  },
  {
    id: 'amll-duet',
    name: '诗意黑胶衬线',
    shortName: '黑胶衬线',
    pickerHint: '暖金衬线书卷',
    subtitle:
      '典雅衬线书卷排版、暖象牙金白柔光与斜体诗意译文，保留双人对唱分声部',
    fontLabel: 'Playfair Display / Noto Serif SC',
    mainFontFamily:
      "'Playfair Display', 'Noto Serif SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
    subFontFamily:
      "'Playfair Display', 'Noto Serif SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
    defaultDepthBlur: true,
  },
  {
    id: 'editorial-bold',
    name: '主题色流光大字',
    shortName: '流光大字',
    pickerHint: '专辑主题霓虹',
    subtitle:
      '超粗几何大字、专辑主题色动态扫光霓虹与静谧幕后对比，零回流纯 GPU 弹簧',
    fontLabel: 'Plus Jakarta / 几何粗黑',
    mainFontFamily:
      "'Plus Jakarta Sans', 'Inter', 'Noto Sans SC', 'HarmonyOS Sans SC', 'Source Han Sans CN', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
    subFontFamily:
      "'Inter', 'Noto Sans SC', 'HarmonyOS Sans SC', 'Source Han Sans CN', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
    defaultDepthBlur: true,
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
  /** 16-stop shortest-arc HSL lookup table for O(1) zero-GC per-word aurora sweep */
  stops: EditorialAuroraStop[];
}

function lerpHueShortestArc(h1: number, h2: number, t: number): number {
  let diff = h2 - h1;
  if (diff > 0.5) diff -= 1;
  if (diff < -0.5) diff += 1;
  return (((h1 + diff * t) % 1) + 1) % 1;
}

function rgbToCss([r, g, b]: RGB): string {
  return `rgb(${r}, ${g}, ${b})`;
}

function rgbToTriplet([r, g, b]: RGB): string {
  return `${r}, ${g}, ${b}`;
}

/**
 * Derive a vivid, high-contrast dark-stage aurora gradient palette from the active album's
 * extracted `accentPalette`, guaranteeing luminous legibility and clear chromatic character
 * on both colorful and monochrome/dark album covers.
 */
export function buildEditorialAuroraPalette(
  accentPalette?: readonly string[]
): EditorialAuroraPalette {
  const p1: RGB = hexToRgb(accentPalette?.[1] ?? '') ?? [242, 139, 168];
  const p2: RGB = hexToRgb(accentPalette?.[2] ?? '') ?? [142, 168, 255];

  let [h1, s1, l1] = rgbToHsl(p1);
  let [h2, s2, l2] = rgbToHsl(p2);

  const isMonochrome = s1 < 0.1 && s2 < 0.1;

  let hStart: number;
  let hEnd: number;
  let sStart: number;
  let sEnd: number;
  let lStart: number;
  let lEnd: number;
  let glowS: number;
  let glowL: number;

  if (isMonochrome) {
    // High-fashion icy platinum-chrome sheen for grayscale / B&W covers
    hStart = 222 / 360;
    hEnd = 202 / 360;
    sStart = 0.28;
    sEnd = 0.44;
    lStart = 0.9;
    lEnd = 0.8;
    glowS = 0.54;
    glowL = 0.68;
  } else {
    if (s1 < 0.12 && s2 >= 0.12) {
      h1 = (h2 - 0.08 + 1) % 1;
      s1 = s2 * 0.9;
    } else if (s2 < 0.12 && s1 >= 0.12) {
      h2 = (h1 + 0.12) % 1;
      s2 = s1 * 0.9;
    }

    const rawDist = Math.abs(h2 - h1);
    const hueDist = Math.min(rawDist, 1 - rawDist);
    if (hueDist < 0.06) {
      h2 = (h1 + 0.11) % 1;
    }

    hStart = h1;
    hEnd = h2;
    sStart = Math.max(0.76, Math.min(0.95, s1 * 1.12 + 0.12));
    sEnd = Math.max(0.72, Math.min(0.94, s2 * 1.08 + 0.1));
    lStart = Math.max(0.76, Math.min(0.84, 0.78 + (l1 - 0.5) * 0.12));
    lEnd = Math.max(0.73, Math.min(0.82, 0.76 + (l2 - 0.5) * 0.12));
    glowS = Math.min(0.98, Math.max(0.84, Math.max(s1, s2) * 1.15));
    glowL = 0.6;
  }

  const stops: EditorialAuroraStop[] = [];
  for (let k = 0; k < 16; k++) {
    const t = k / 15;
    const h = lerpHueShortestArc(hStart, hEnd, t);
    const s = sStart + (sEnd - sStart) * t;
    const l = lStart + (lEnd - lStart) * t;
    const textRgb = hslToRgb([h, s, l]);
    const glowRgb = hslToRgb([h, glowS, glowL]);
    stops.push({
      textCss: rgbToCss(textRgb),
      glowRgb: rgbToTriplet(glowRgb),
    });
  }

  const transRgb = hslToRgb([
    hStart,
    isMonochrome ? 0.18 : Math.min(0.55, sStart * 0.48),
    0.89,
  ]);

  return {
    startCss: stops[0].textCss,
    midCss: stops[7].textCss,
    endCss: stops[15].textCss,
    glowPrimaryRgb: stops[0].glowRgb,
    glowSecondaryRgb: stops[15].glowRgb,
    glowPrimaryCss: `rgba(${stops[0].glowRgb}, 0.68)`,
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
  { label: 'Playfair Display', value: 'Playfair Display', sample: '黑胶西文衬线' },
  { label: 'Alibaba PuHuiTi', value: 'Alibaba PuHuiTi', sample: '阿里普惠体' },
  { label: 'MiSans', value: 'MiSans', sample: '小米现代黑体' },
  { label: 'OPPOSans', value: 'OPPOSans', sample: '清透几何黑体' },
  { label: 'Plus Jakarta Sans', value: 'Plus Jakarta Sans', sample: '现代几何西文' },
  { label: 'Inter', value: 'Inter', sample: '极简现代无衬线' },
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

function quoteFontIfNeeded(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  if (trimmed.includes(',') || trimmed.startsWith("'") || trimmed.startsWith('"')) {
    return trimmed;
  }
  return `'${trimmed.replace(/'/g, "\\'")}'`;
}

/**
 * Resolve final CSS font-family stack for main lyrics and subtitle translations.
 * In 'preset' mode returns the faithful replica stack for Figure 4 / 5 / 6.
 * In 'custom' mode prepends the user's chosen font before a clean fallback stack.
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
