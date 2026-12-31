/**
 * High-resolution anti-aliased Lyric Poster typography & Canvas 2D rendering engine.
 *
 * Pure music-focused editorial presentation with zero application branding/watermarks:
 * - 6 curated visual styles (aurora / apple / vinyl / magazine / polaroid / poetic)
 * - 5 curated CJK/Latin font stacks (sans / serif / kai / fangsong / mono)
 * - 5 flexible platform attribution modes (auto / qq / netease / dual / none)
 * - 1–6 lines adaptive multi-pass typography layout solver (with optional translations)
 * - Persistent user preferences with strict normalization
 */

import type { MusicPlatform, PosterAspectRatio } from '../types/music.ts';
import { getPosterDimensions } from './audioDspMath.ts';
import {
  clampByte,
  hexToRgb,
  rgbToHex,
  type Palette4,
  type RGB,
} from './backdropColorMath.ts';

export const MAX_POSTER_LYRIC_LINES = 6;
export const POSTER_STUDIO_PREFS_STORAGE_KEY = 'lyric_poster_studio_prefs_v2';

export type PosterStyleId =
  | 'aurora'
  | 'apple'
  | 'vinyl'
  | 'magazine'
  | 'polaroid'
  | 'poetic';

export type PosterFontId = 'sans' | 'serif' | 'kai' | 'fangsong' | 'mono';

export type PosterPlatformMode = 'auto' | 'qq' | 'netease' | 'dual' | 'none';

export type PosterTextAlignId = 'auto' | 'left' | 'center';

export type PosterFontScaleId = 'compact' | 'normal' | 'large';

export interface PosterStyleMeta {
  id: PosterStyleId;
  label: string;
  shortLabel: string;
  desc: string;
  defaultAlign: 'left' | 'center';
  theme: 'dark' | 'light';
  swatch: [string, string];
}

export const POSTER_STYLES: ReadonlyArray<PosterStyleMeta> = [
  {
    id: 'aurora',
    label: '流光毛玻璃',
    shortLabel: '流光玻璃',
    desc: '专辑四色流体极光弥散底与通透磨砂玻璃悬浮卡',
    defaultAlign: 'left',
    theme: 'dark',
    swatch: ['#23294d', '#d976a8'],
  },
  {
    id: 'apple',
    label: 'Apple 歌词卡',
    shortLabel: 'Apple卡',
    desc: '专辑主色深邃丝滑渐变、顶部圆角封面与大号现代粗体金句',
    defaultAlign: 'left',
    theme: 'dark',
    swatch: ['#61284b', '#c6507d'],
  },
  {
    id: 'vinyl',
    label: '黑胶典藏',
    shortLabel: '黑胶典藏',
    desc: '12 寸立体微纹黑胶唱盘、暗金细线边框与烫金铭牌',
    defaultAlign: 'center',
    theme: 'dark',
    swatch: ['#121521', '#e8c47a'],
  },
  {
    id: 'magazine',
    label: '画报杂志',
    shortLabel: '画报杂志',
    desc: '微暖艺术铜版纸、白边阴影封面、四色色卡与竖向引文线',
    defaultAlign: 'left',
    theme: 'light',
    swatch: ['#f5f2ea', '#2c3140'],
  },
  {
    id: 'polaroid',
    label: '复古拍立得',
    shortLabel: '拍立得',
    desc: '暗调胶片氛围背景与经典宽下摆白底拍立得相纸框',
    defaultAlign: 'left',
    theme: 'dark',
    swatch: ['#1c1f2b', '#f7f4ec'],
  },
  {
    id: 'poetic',
    label: '东方诗笺',
    shortLabel: '东方诗笺',
    desc: '温润宣纸米白底色、水墨细线留白排版与朱砂平台小印',
    defaultAlign: 'left',
    theme: 'light',
    swatch: ['#f4efe3', '#b83b32'],
  },
];

export interface PosterFontMeta {
  id: PosterFontId;
  label: string;
  shortLabel: string;
  family: string;
  lyricWeight: number;
  titleWeight: number;
  transFamily: string;
  letterSpacingPx: number;
}

export const POSTER_FONTS: ReadonlyArray<PosterFontMeta> = [
  {
    id: 'sans',
    label: '现代黑体',
    shortLabel: '现代黑体',
    family:
      '"Inter", "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif',
    lyricWeight: 700,
    titleWeight: 700,
    transFamily:
      '"Inter", "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif',
    letterSpacingPx: 0.3,
  },
  {
    id: 'serif',
    label: '人文宋体',
    shortLabel: '人文宋体',
    family: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", "Georgia", serif',
    lyricWeight: 600,
    titleWeight: 700,
    transFamily: '"Noto Serif SC", "PingFang SC", "Microsoft YaHei UI", serif',
    letterSpacingPx: 0.5,
  },
  {
    id: 'kai',
    label: '温润楷书',
    shortLabel: '温润楷书',
    family: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", serif',
    lyricWeight: 500,
    titleWeight: 600,
    transFamily: '"LXGW WenKai", "PingFang SC", "Microsoft YaHei UI", serif',
    letterSpacingPx: 0.6,
  },
  {
    id: 'fangsong',
    label: '清雅仿宋',
    shortLabel: '清雅仿宋',
    family: '"FangSong", "STFangsong", "Noto Serif SC", serif',
    lyricWeight: 500,
    titleWeight: 600,
    transFamily: '"FangSong", "Noto Serif SC", "PingFang SC", serif',
    letterSpacingPx: 0.6,
  },
  {
    id: 'mono',
    label: '等宽混排',
    shortLabel: '等宽混排',
    family:
      '"JetBrains Mono", "Cascadia Mono", "PingFang SC", "Microsoft YaHei UI", sans-serif',
    lyricWeight: 600,
    titleWeight: 700,
    transFamily:
      '"JetBrains Mono", "Cascadia Mono", "PingFang SC", "Microsoft YaHei UI", sans-serif',
    letterSpacingPx: 0.2,
  },
];

export interface PosterPlatformModeMeta {
  id: PosterPlatformMode;
  label: string;
  shortLabel: string;
  desc: string;
  dots: string[];
}

export const POSTER_PLATFORM_MODES: ReadonlyArray<PosterPlatformModeMeta> = [
  {
    id: 'auto',
    label: '跟随歌曲',
    shortLabel: '跟随',
    desc: '自动跟随当前播放曲目所属平台（QQ 音乐 / 网易云音乐）',
    dots: ['#14C97E', '#EC4141'],
  },
  {
    id: 'qq',
    label: 'QQ 音乐',
    shortLabel: 'QQ 音乐',
    desc: '展示 QQ 音乐标识',
    dots: ['#14C97E'],
  },
  {
    id: 'netease',
    label: '网易云音乐',
    shortLabel: '网易云',
    desc: '展示网易云音乐标识',
    dots: ['#EC4141'],
  },
  {
    id: 'dual',
    label: '双平台',
    shortLabel: '双平台',
    desc: '同时展示 QQ 音乐 · 网易云音乐双源署名',
    dots: ['#14C97E', '#EC4141'],
  },
  {
    id: 'none',
    label: '隐藏',
    shortLabel: '隐藏',
    desc: '极简纯享版，不展示任何平台名称',
    dots: [],
  },
];

export interface PosterAlignMeta {
  id: PosterTextAlignId;
  label: string;
}

export const POSTER_ALIGNMENTS: ReadonlyArray<PosterAlignMeta> = [
  { id: 'auto', label: '跟随样式' },
  { id: 'left', label: '左对齐' },
  { id: 'center', label: '居中' },
];

export interface PosterFontScaleMeta {
  id: PosterFontScaleId;
  label: string;
  shortLabel: string;
  multiplier: number;
}

export const POSTER_FONT_SCALES: ReadonlyArray<PosterFontScaleMeta> = [
  { id: 'compact', label: '舒朗小字', shortLabel: '舒朗', multiplier: 0.86 },
  { id: 'normal', label: '标准字号', shortLabel: '标准', multiplier: 1.0 },
  { id: 'large', label: '醒目大字', shortLabel: '醒目', multiplier: 1.16 },
];

export interface PosterStudioPrefs {
  style: PosterStyleId;
  aspect: PosterAspectRatio;
  font: PosterFontId;
  platformMode: PosterPlatformMode;
  textAlign: PosterTextAlignId;
  fontScale: PosterFontScaleId;
  showDate: boolean;
  showAlbum: boolean;
  showTrans: boolean;
}

export const DEFAULT_POSTER_STUDIO_PREFS: PosterStudioPrefs = {
  style: 'aurora',
  aspect: '3:4',
  font: 'sans',
  platformMode: 'auto',
  textAlign: 'auto',
  fontScale: 'normal',
  showDate: true,
  showAlbum: true,
  showTrans: true,
};

const VALID_STYLE_IDS = new Set<string>(POSTER_STYLES.map((s) => s.id));
const VALID_ASPECT_IDS = new Set<string>(['3:4', '9:16', '1:1']);
const VALID_FONT_IDS = new Set<string>(POSTER_FONTS.map((f) => f.id));
const VALID_PLATFORM_MODES = new Set<string>(
  POSTER_PLATFORM_MODES.map((p) => p.id)
);
const VALID_ALIGN_IDS = new Set<string>(POSTER_ALIGNMENTS.map((a) => a.id));
const VALID_FONT_SCALE_IDS = new Set<string>(
  POSTER_FONT_SCALES.map((s) => s.id)
);

export function normalizePosterStudioPrefs(raw: unknown): PosterStudioPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_POSTER_STUDIO_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  const style =
    typeof obj.style === 'string' && VALID_STYLE_IDS.has(obj.style)
      ? (obj.style as PosterStyleId)
      : DEFAULT_POSTER_STUDIO_PREFS.style;
  const aspect =
    typeof obj.aspect === 'string' && VALID_ASPECT_IDS.has(obj.aspect)
      ? (obj.aspect as PosterAspectRatio)
      : DEFAULT_POSTER_STUDIO_PREFS.aspect;
  const font =
    typeof obj.font === 'string' && VALID_FONT_IDS.has(obj.font)
      ? (obj.font as PosterFontId)
      : DEFAULT_POSTER_STUDIO_PREFS.font;
  const platformMode =
    typeof obj.platformMode === 'string' &&
    VALID_PLATFORM_MODES.has(obj.platformMode)
      ? (obj.platformMode as PosterPlatformMode)
      : DEFAULT_POSTER_STUDIO_PREFS.platformMode;
  const textAlign =
    typeof obj.textAlign === 'string' && VALID_ALIGN_IDS.has(obj.textAlign)
      ? (obj.textAlign as PosterTextAlignId)
      : DEFAULT_POSTER_STUDIO_PREFS.textAlign;
  const fontScale =
    typeof obj.fontScale === 'string' &&
    VALID_FONT_SCALE_IDS.has(obj.fontScale)
      ? (obj.fontScale as PosterFontScaleId)
      : DEFAULT_POSTER_STUDIO_PREFS.fontScale;

  return {
    style,
    aspect,
    font,
    platformMode,
    textAlign,
    fontScale,
    showDate:
      typeof obj.showDate === 'boolean'
        ? obj.showDate
        : DEFAULT_POSTER_STUDIO_PREFS.showDate,
    showAlbum:
      typeof obj.showAlbum === 'boolean'
        ? obj.showAlbum
        : DEFAULT_POSTER_STUDIO_PREFS.showAlbum,
    showTrans:
      typeof obj.showTrans === 'boolean'
        ? obj.showTrans
        : DEFAULT_POSTER_STUDIO_PREFS.showTrans,
  };
}

export function loadPosterStudioPrefs(
  storage?: Pick<Storage, 'getItem'> | null
): PosterStudioPrefs {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null;
    if (!store) return { ...DEFAULT_POSTER_STUDIO_PREFS };
    const raw = store.getItem(POSTER_STUDIO_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_POSTER_STUDIO_PREFS };
    return normalizePosterStudioPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_POSTER_STUDIO_PREFS };
  }
}

export function savePosterStudioPrefs(
  prefs: PosterStudioPrefs,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null;
    if (!store) return;
    const normalized = normalizePosterStudioPrefs(prefs);
    store.setItem(POSTER_STUDIO_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota/privacy failures
  }
}

export interface ResolvedPosterPlatformBadge {
  visible: boolean;
  kind: 'qq' | 'netease' | 'dual' | 'none';
  label: string;
  shortLabel: string;
  sealTop: string;
  sealBottom: string;
  dots: string[];
}

export function resolvePosterPlatformBadge(
  mode: PosterPlatformMode,
  songPlatform?: MusicPlatform | null
): ResolvedPosterPlatformBadge {
  if (mode === 'none') {
    return {
      visible: false,
      kind: 'none',
      label: '',
      shortLabel: '',
      sealTop: '',
      sealBottom: '',
      dots: [],
    };
  }

  if (mode === 'dual') {
    return {
      visible: true,
      kind: 'dual',
      label: 'QQ 音乐 · 网易云音乐',
      shortLabel: 'QQ · 网易云',
      sealTop: '双源',
      sealBottom: '乐韵',
      dots: ['#14C97E', '#EC4141'],
    };
  }

  const effective: 'qq' | 'netease' =
    mode === 'auto'
      ? songPlatform === 'netease'
        ? 'netease'
        : 'qq'
      : mode;

  if (effective === 'netease') {
    return {
      visible: true,
      kind: 'netease',
      label: '网易云音乐',
      shortLabel: '网易云音乐',
      sealTop: '云村',
      sealBottom: '乐记',
      dots: ['#EC4141'],
    };
  }

  return {
    visible: true,
    kind: 'qq',
    label: 'QQ 音乐',
    shortLabel: 'QQ 音乐',
    sealTop: '音乐',
    sealBottom: '雅集',
    dots: ['#14C97E'],
  };
}

export function getPosterFontMeta(fontId: PosterFontId): PosterFontMeta {
  return POSTER_FONTS.find((f) => f.id === fontId) ?? POSTER_FONTS[0];
}

export function getPosterStyleMeta(styleId: PosterStyleId): PosterStyleMeta {
  return POSTER_STYLES.find((s) => s.id === styleId) ?? POSTER_STYLES[0];
}

export function getPosterFontScaleMultiplier(scale: PosterFontScaleId): number {
  return (
    POSTER_FONT_SCALES.find((s) => s.id === scale)?.multiplier ?? 1.0
  );
}

export function resolvePosterTextAlign(
  align: PosterTextAlignId,
  style: PosterStyleId
): 'left' | 'center' {
  if (align === 'left' || align === 'center') return align;
  return getPosterStyleMeta(style).defaultAlign;
}

export interface MeasuredPosterBlock {
  mainLines: string[];
  transLines: string[];
}

export interface AdaptivePosterLayoutResult {
  fontSize: number;
  lineStep: number;
  transFontSize: number;
  transLineStep: number;
  itemGap: number;
  mainToTransGap: number;
  totalHeight: number;
  blocks: MeasuredPosterBlock[];
}

export interface AdaptivePosterLayoutParams {
  lines: Array<{ text: string; trans?: string }>;
  showTrans: boolean;
  availableHeight: number;
  baseFontSize: number;
  minFontSize?: number;
  fontScale?: PosterFontScaleId;
  wrapMain: (text: string, fontSize: number, maxLines: number) => string[];
  wrapTrans: (text: string, transFontSize: number, maxLines: number) => string[];
}

/**
 * Multi-pass adaptive lyric typography solver supporting 1–6 lines + translations.
 * Guarantees every selected lyric line renders cleanly inside `availableHeight`
 * without silently dropping trailing lines, even in compact 1:1 layouts.
 */
export function solveAdaptivePosterLyricLayout(
  params: AdaptivePosterLayoutParams
): AdaptivePosterLayoutResult {
  const {
    lines,
    showTrans,
    availableHeight,
    baseFontSize,
    minFontSize = 20,
    fontScale = 'normal',
    wrapMain,
    wrapTrans,
  } = params;

  const safeLines = lines.slice(0, MAX_POSTER_LYRIC_LINES);
  const scaleMul = getPosterFontScaleMultiplier(fontScale);
  const scaledBase = Math.max(
    minFontSize,
    Math.round(baseFontSize * scaleMul)
  );
  const isDense = safeLines.length >= 5;

  const measureAt = (
    fontSize: number,
    allowTwoLineMain: boolean,
    compactSpacing: boolean,
    transRatio = 0.56
  ): AdaptivePosterLayoutResult => {
    const lineHeightFactor = compactSpacing
      ? 1.22
      : isDense
        ? 1.34
        : 1.42;
    const transHeightFactor = compactSpacing ? 1.2 : 1.34;
    const gapFactor = compactSpacing ? 0.16 : isDense ? 0.24 : 0.34;

    const lineStep = Math.max(14, Math.round(fontSize * lineHeightFactor));
    const transFontSize = Math.max(
      11,
      Math.round(fontSize * transRatio)
    );
    const transLineStep = Math.max(
      13,
      Math.round(transFontSize * transHeightFactor)
    );
    const itemGap = Math.max(4, Math.round(fontSize * gapFactor));
    const mainToTransGap = Math.max(
      2,
      Math.round(fontSize * (compactSpacing ? 0.08 : 0.13))
    );
    const mainMaxLines = allowTwoLineMain ? 2 : 1;

    const blocks: MeasuredPosterBlock[] = [];
    let totalHeight = 0;

    for (let i = 0; i < safeLines.length; i++) {
      const item = safeLines[i];
      const mainLines = wrapMain(item.text, fontSize, mainMaxLines);
      const hasTrans = Boolean(showTrans && item.trans && item.trans.trim());
      const transLines = hasTrans
        ? wrapTrans(item.trans!.trim(), transFontSize, 1)
        : [];

      blocks.push({ mainLines, transLines });
      totalHeight += Math.max(1, mainLines.length) * lineStep;
      if (transLines.length > 0) {
        totalHeight += mainToTransGap + transLines.length * transLineStep;
      }
      if (i < safeLines.length - 1) {
        totalHeight += itemGap;
      }
    }

    return {
      fontSize,
      lineStep,
      transFontSize,
      transLineStep,
      itemGap,
      mainToTransGap,
      totalHeight,
      blocks,
    };
  };

  // Pass 1: natural generous spacing with up to 2 wrapped lines per lyric
  let best = measureAt(scaledBase, true, false);
  if (best.totalHeight <= availableHeight) {
    return best;
  }

  for (let fs = scaledBase - 2; fs >= minFontSize; fs -= 2) {
    const candidate = measureAt(fs, true, false);
    best = candidate;
    if (candidate.totalHeight <= availableHeight) {
      return candidate;
    }
  }

  // Pass 2: tighter rhythm for 5–6 line stanzas while keeping multi-line wrap
  const pass2Start = Math.min(scaledBase, Math.max(minFontSize + 6, 26));
  for (let fs = pass2Start; fs >= 16; fs -= 2) {
    const candidate = measureAt(fs, true, true, 0.54);
    best = candidate;
    if (candidate.totalHeight <= availableHeight) {
      return candidate;
    }
  }

  // Pass 3: single-line graceful ellipsis per lyric so ALL 6 lines + translations fit
  for (let fs = Math.max(minFontSize, 24); fs >= 13; fs -= 1) {
    const candidate = measureAt(fs, false, true, 0.52);
    best = candidate;
    if (candidate.totalHeight <= availableHeight) {
      return candidate;
    }
  }

  return best;
}

export interface PosterCoverSource {
  image: HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
  palette: Palette4;
}

export interface PosterRenderParams {
  style: PosterStyleId;
  aspect: PosterAspectRatio;
  font?: PosterFontId;
  platformMode?: PosterPlatformMode;
  songPlatform?: MusicPlatform | null;
  textAlign?: PosterTextAlignId;
  fontScale?: PosterFontScaleId;
  showDate?: boolean;
  showAlbum?: boolean;
  dateText?: string;
  songTitle: string;
  artistText: string;
  albumName: string;
  lines: Array<{ text: string; trans?: string }>;
  showTrans: boolean;
  cover: PosterCoverSource;
  accentPaletteHex: [string, string, string, string];
}

export interface PosterCanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}

// ---------------------------------------------------------------------------
// Internal Color & Canvas Helpers
// ---------------------------------------------------------------------------

export function formatPosterDate(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
}

function withHexAlpha(
  hex: string,
  alphaHex: string,
  fallback = '#e377a6'
): string {
  const raw = (hex || fallback).trim().replace(/^#/, '');
  let normalized = raw;
  if (raw.length === 3) {
    normalized = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
  } else if (raw.length >= 6) {
    normalized = raw.slice(0, 6);
  }
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    normalized = fallback.replace(/^#/, '');
  }
  return `#${normalized}${alphaHex}`;
}

function mixHex(hexA: string, hexB: string, t: number): string {
  const a = hexToRgb(hexA) ?? [30, 34, 54];
  const b = hexToRgb(hexB) ?? [14, 16, 26];
  const k = Math.max(0, Math.min(1, t));
  const mixed: RGB = [
    clampByte(a[0] + (b[0] - a[0]) * k),
    clampByte(a[1] + (b[1] - a[1]) * k),
    clampByte(a[2] + (b[2] - a[2]) * k),
  ];
  return rgbToHex(mixed);
}

function getRelativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex) ?? [40, 40, 48];
  const linear = rgb.map((ch) => {
    const v = ch / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function ensureRichDarkSurface(hex: string, maxLum = 0.22): string {
  const lum = getRelativeLuminance(hex);
  if (lum <= maxLum) return hex;
  const factor = Math.min(0.76, (lum - maxLum) / Math.max(0.15, lum) * 0.85 + 0.16);
  return mixHex(hex, '#0d1018', factor);
}

function setCanvasLetterSpacing(
  ctx: CanvasRenderingContext2D,
  spacing: string
): void {
  const extended = ctx as CanvasRenderingContext2D & {
    letterSpacing?: string;
  };
  if ('letterSpacing' in extended) {
    extended.letterSpacing = spacing;
  }
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 4
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const lines: string[] = [];
  let current = '';

  const chars = Array.from(clean);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const candidate = current + ch;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      const lastSpace = current.lastIndexOf(' ');
      if (lastSpace > current.length * 0.45 && /[A-Za-z0-9]/.test(ch)) {
        lines.push(current.slice(0, lastSpace).trimEnd());
        current = current.slice(lastSpace + 1) + ch;
      } else {
        if (current) lines.push(current.trimEnd());
        current = ch === ' ' ? '' : ch;
      }
      if (lines.length >= maxLines) {
        const lastIdx = lines.length - 1;
        let tail = lines[lastIdx];
        while (tail.length > 1 && ctx.measureText(`${tail}…`).width > maxWidth) {
          tail = tail.slice(0, -1);
        }
        lines[lastIdx] = `${tail}…`;
        return lines;
      }
    }
  }
  if (current) lines.push(current.trimEnd());
  return lines.slice(0, maxLines);
}

function drawCoverCenterCrop(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  srcW: number,
  srcH: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number
): void {
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const srcRatio = srcW / Math.max(1, srcH);
  const dstRatio = dw / Math.max(1, dh);
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (srcRatio > dstRatio) {
    sw = srcH * dstRatio;
    sx = (srcW - sw) / 2;
  } else {
    sh = srcW / dstRatio;
    sy = (srcH - sh) / 2;
  }
  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawSubtleTextureSpecks(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  color: string,
  count: number,
  seedInit: number
): void {
  ctx.save();
  ctx.fillStyle = color;
  let seed = seedInit | 1;
  const nextRand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967295;
  };
  for (let i = 0; i < count; i++) {
    const x = nextRand() * W;
    const y = nextRand() * H;
    const r = 0.8 + nextRand() * 1.4;
    ctx.fillRect(x, y, r, r);
  }
  ctx.restore();
}

function drawPlatformDots(
  ctx: CanvasRenderingContext2D,
  dots: string[],
  startX: number,
  centerY: number,
  radius: number,
  ringColor?: string
): number {
  const step = radius * 2.15;
  for (let i = 0; i < dots.length; i++) {
    const cx = startX + radius + i * step;
    ctx.beginPath();
    ctx.arc(cx, centerY, radius, 0, Math.PI * 2);
    ctx.fillStyle = dots[i];
    ctx.fill();
    if (ringColor) {
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }
  return dots.length > 0 ? radius * 2 + (dots.length - 1) * step : 0;
}

/**
 * Draw a right-aligned translucent frosted pill platform badge (used in Aurora & Apple styles).
 */
function drawPlatformCapsuleRight(
  ctx: CanvasRenderingContext2D,
  badge: ResolvedPosterPlatformBadge,
  rightX: number,
  centerY: number,
  options: {
    fontFamily: string;
    fontSize: number;
    bgColor: string;
    borderColor: string;
    textColor: string;
    dotRadius?: number;
    padX?: number;
    height?: number;
  }
): void {
  if (!badge.visible || !badge.label) return;
  const dotR = options.dotRadius ?? 5.5;
  const padX = options.padX ?? 18;
  const pillH = options.height ?? 40;
  const dotGap = 10;

  ctx.save();
  ctx.font = `600 ${options.fontSize}px ${options.fontFamily}`;
  setCanvasLetterSpacing(ctx, '0.4px');
  const textW = ctx.measureText(badge.label).width;
  const dotsW =
    badge.dots.length > 0
      ? dotR * 2 + (badge.dots.length - 1) * dotR * 2.15
      : 0;
  const pillW = Math.ceil(
    padX * 2 + dotsW + (dotsW > 0 ? dotGap : 0) + textW
  );
  const pillX = rightX - pillW;
  const pillY = centerY - pillH / 2;

  roundedRectPath(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.fillStyle = options.bgColor;
  ctx.fill();
  ctx.strokeStyle = options.borderColor;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  if (badge.dots.length > 0) {
    drawPlatformDots(
      ctx,
      badge.dots,
      pillX + padX,
      centerY,
      dotR,
      'rgba(255,255,255,0.35)'
    );
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = options.textColor;
  ctx.fillText(
    badge.label,
    pillX + padX + (dotsW > 0 ? dotsW + dotGap : 0),
    centerY + 1
  );
  ctx.restore();
}

/**
 * Draw right-aligned inline platform attribution with subtle colored dot(s)
 * (used in Vinyl, Magazine, Polaroid styles).
 */
function drawPlatformInlineRight(
  ctx: CanvasRenderingContext2D,
  badge: ResolvedPosterPlatformBadge,
  rightX: number,
  baselineY: number,
  options: {
    font: string;
    textColor: string;
    dotRadius?: number;
    dotRing?: string;
    letterSpacing?: string;
  }
): void {
  if (!badge.visible || !badge.label) return;
  const dotR = options.dotRadius ?? 5;
  const gap = 10;

  ctx.save();
  ctx.font = options.font;
  setCanvasLetterSpacing(ctx, options.letterSpacing ?? '0.4px');
  const textW = ctx.measureText(badge.label).width;
  const dotsW =
    badge.dots.length > 0
      ? dotR * 2 + (badge.dots.length - 1) * dotR * 2.15
      : 0;

  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = options.textColor;
  ctx.fillText(badge.label, rightX, baselineY);

  if (badge.dots.length > 0) {
    drawPlatformDots(
      ctx,
      badge.dots,
      rightX - textW - gap - dotsW,
      baselineY - dotR - 2,
      dotR,
      options.dotRing
    );
  }
  ctx.restore();
}

/**
 * Draw traditional cinnabar-red square seal stamp + crisp serif platform label
 * tailored for the Eastern Poetic Stationery (`poetic`) style.
 */
function drawPoeticPlatformSealRight(
  ctx: CanvasRenderingContext2D,
  badge: ResolvedPosterPlatformBadge,
  rightX: number,
  centerY: number,
  fontFamily: string
): void {
  if (!badge.visible || !badge.label) return;

  const sealSize = 44;
  const sealX = rightX - sealSize;
  const sealY = centerY - sealSize / 2;

  ctx.save();
  // Cinnabar red stamp box (#B83B32)
  roundedRectPath(ctx, sealX, sealY, sealSize, sealSize, 6);
  ctx.fillStyle = 'rgba(184, 59, 50, 0.92)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(156, 38, 30, 0.95)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Subtle inner relief hairline
  roundedRectPath(ctx, sealX + 3.5, sealY + 3.5, sealSize - 7, sealSize - 7, 3.5);
  ctx.strokeStyle = 'rgba(248, 242, 232, 0.42)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Two-row carved seal calligraphy inside cinnabar square
  ctx.fillStyle = '#f9f3e7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 13px "Noto Serif SC", "Songti SC", "KaiTi", serif`;
  setCanvasLetterSpacing(ctx, '1px');
  ctx.fillText(badge.sealTop || '音乐', sealX + sealSize / 2, sealY + 14.5);
  ctx.fillText(badge.sealBottom || '雅集', sealX + sealSize / 2, sealY + 30.5);

  // Refined platform name directly to the left of the cinnabar seal
  const textRight = sealX - 16;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(42, 37, 32, 0.84)';
  ctx.font = `600 21px ${fontFamily}`;
  setCanvasLetterSpacing(ctx, '1.2px');
  ctx.fillText(badge.label, textRight, centerY + 1);
  ctx.restore();
}

function getIdealBaseFontSize(
  lineCount: number,
  isTall: boolean,
  isSquare: boolean,
  style: PosterStyleId
): number {
  if (style === 'apple') {
    if (lineCount <= 1) return isTall ? 68 : isSquare ? 58 : 62;
    if (lineCount === 2) return isTall ? 60 : isSquare ? 52 : 56;
    if (lineCount === 3) return isTall ? 52 : isSquare ? 44 : 48;
    if (lineCount === 4) return isTall ? 44 : isSquare ? 38 : 42;
    return isTall ? 38 : isSquare ? 32 : 35;
  }
  if (lineCount <= 2) return isTall ? 48 : isSquare ? 40 : 44;
  if (lineCount === 3) return isTall ? 42 : isSquare ? 36 : 39;
  if (lineCount === 4) return isTall ? 36 : isSquare ? 32 : 34;
  return isTall ? 32 : isSquare ? 28 : 30;
}

// ---------------------------------------------------------------------------
// Main High-Resolution Poster Canvas Renderer
// ---------------------------------------------------------------------------

export function renderLyricPosterToCanvas(
  canvas: PosterCanvasLike,
  params: PosterRenderParams
): void {
  const dims = getPosterDimensions(params.aspect);
  const W = dims.width;
  const H = dims.height;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'alphabetic';
  setCanvasLetterSpacing(ctx, '0px');

  const style = params.style;
  const aspect = params.aspect;
  const fontMeta = getPosterFontMeta(params.font ?? 'sans');
  const fontScale = params.fontScale ?? 'normal';
  const resolvedAlign = resolvePosterTextAlign(
    params.textAlign ?? 'auto',
    style
  );
  const platformBadge = resolvePosterPlatformBadge(
    params.platformMode ?? 'auto',
    params.songPlatform
  );
  const showDate = params.showDate ?? true;
  const showAlbum = params.showAlbum ?? true;
  const showTrans = params.showTrans;
  const songTitle = (params.songTitle || '').trim() || '未命名曲目';
  const artistText = (params.artistText || '').trim() || '未知歌手';
  const albumName = showAlbum ? (params.albumName || '').trim() : '';
  const dateStr = params.dateText ?? formatPosterDate();

  const paletteHex = params.cover.palette.map(rgbToHex) as [
    string,
    string,
    string,
    string,
  ];
  const deepHex = paletteHex[0] || params.accentPaletteHex[0] || '#1c1830';
  const primaryHex = paletteHex[1] || params.accentPaletteHex[1] || '#e377a6';
  const secondaryHex =
    paletteHex[2] || params.accentPaletteHex[2] || '#7cb8f7';
  const highlightHex =
    paletteHex[3] || params.accentPaletteHex[3] || '#ffd0e2';

  const displayLines =
    params.lines.length > 0
      ? params.lines.slice(0, MAX_POSTER_LYRIC_LINES)
      : [{ text: '把旋律折进夜色里，让每一帧都泛起微光。' }];

  const isSquare = aspect === '1:1';
  const isTall = aspect === '9:16';
  const uiSans =
    '"Inter", "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const lyricFont = (fs: number, weightOverride?: number) =>
    `${weightOverride ?? fontMeta.lyricWeight} ${fs}px ${fontMeta.family}`;
  const transFont = (tfs: number) => `400 ${tfs}px ${fontMeta.transFamily}`;

  ctx.clearRect(0, 0, W, H);

  // =========================================================================
  // STYLE 1: 流光毛玻璃 (Aurora Glass)
  // =========================================================================
  if (style === 'aurora') {
    const auroraBase = ctx.createLinearGradient(0, 0, W, H);
    auroraBase.addColorStop(0, ensureRichDarkSurface(deepHex, 0.16));
    auroraBase.addColorStop(0.55, '#111526');
    auroraBase.addColorStop(1, '#080b15');
    ctx.fillStyle = auroraBase;
    ctx.fillRect(0, 0, W, H);

    const orbs: Array<[number, number, number, string]> = [
      [W * 0.22, H * 0.18, Math.max(W, H) * 0.4, withHexAlpha(primaryHex, 'b2')],
      [
        W * 0.84,
        H * 0.34,
        Math.max(W, H) * 0.38,
        withHexAlpha(secondaryHex, 'a6', '#7cb8f7'),
      ],
      [
        W * 0.56,
        H * 0.8,
        Math.max(W, H) * 0.4,
        withHexAlpha(highlightHex, '74', '#ffd0e2'),
      ],
      [W * 0.16, H * 0.78, Math.max(W, H) * 0.3, withHexAlpha(primaryHex, '56')],
    ];
    for (const [ox, oy, orad, color] of orbs) {
      const orbGrad = ctx.createRadialGradient(ox, oy, 20, ox, oy, orad);
      orbGrad.addColorStop(0, color);
      orbGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = orbGrad;
      ctx.fillRect(0, 0, W, H);
    }

    const veil = ctx.createLinearGradient(0, 0, 0, H);
    veil.addColorStop(0, 'rgba(10, 12, 22, 0.2)');
    veil.addColorStop(0.5, 'rgba(10, 12, 22, 0.35)');
    veil.addColorStop(1, 'rgba(8, 10, 18, 0.54)');
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);

    const cardX = 64;
    const cardY = isSquare ? 60 : isTall ? 84 : 74;
    const cardW = W - 128;
    const cardH = H - cardY * 2;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.44)';
    ctx.shadowBlur = 70;
    ctx.shadowOffsetY = 26;
    roundedRectPath(ctx, cardX, cardY, cardW, cardH, 44);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.085)';
    ctx.fill();
    ctx.restore();

    const glassGrad = ctx.createLinearGradient(
      cardX,
      cardY,
      cardX,
      cardY + cardH
    );
    glassGrad.addColorStop(0, 'rgba(255, 255, 255, 0.145)');
    glassGrad.addColorStop(0.28, 'rgba(255, 255, 255, 0.04)');
    glassGrad.addColorStop(1, 'rgba(10, 14, 26, 0.26)');
    roundedRectPath(ctx, cardX, cardY, cardW, cardH, 44);
    ctx.fillStyle = glassGrad;
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.23)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, cardX, cardY, cardW, cardH, 44);
    ctx.stroke();

    const thumbSize = isSquare ? 204 : isTall ? 256 : 228;
    const thumbX = cardX + 58;
    const thumbY = cardY + (isSquare ? 52 : 66);

    ctx.save();
    ctx.shadowColor = withHexAlpha(primaryHex, '88');
    ctx.shadowBlur = 46;
    ctx.shadowOffsetY = 18;
    roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 28);
    ctx.fillStyle = deepHex;
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 28);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      params.cover.image,
      params.cover.width,
      params.cover.height,
      thumbX,
      thumbY,
      thumbSize,
      thumbSize
    );
    ctx.restore();

    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 28);
    ctx.stroke();

    // Header metadata beside cover (pure music metadata, zero app logos)
    const metaX = thumbX + thumbSize + 38;
    const metaMaxW = cardX + cardW - 58 - metaX;
    ctx.textAlign = 'left';

    ctx.font = `${fontMeta.titleWeight} 40px ${fontMeta.family}`;
    const heroTitles = wrapCanvasText(ctx, songTitle, metaMaxW, 2);
    const metaBlockH =
      heroTitles.length * 50 + 34 + (albumName ? 34 : 0);
    let metaY =
      thumbY + Math.max(40, Math.round((thumbSize - metaBlockH) / 2) + 34);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
    for (const tLine of heroTitles) {
      ctx.fillText(tLine, metaX, metaY);
      metaY += 50;
    }

    ctx.fillStyle = 'rgba(240, 245, 255, 0.78)';
    ctx.font = `500 25px ${uiSans}`;
    ctx.fillText(wrapCanvasText(ctx, artistText, metaMaxW, 1)[0] || '', metaX, metaY + 6);

    if (albumName) {
      ctx.fillStyle = 'rgba(232, 240, 255, 0.54)';
      ctx.font = `400 20px ${uiSans}`;
      ctx.fillText(
        wrapCanvasText(ctx, `《${albumName}》`, metaMaxW, 1)[0] || '',
        metaX,
        metaY + 40
      );
    }

    const sepY = thumbY + thumbSize + (isSquare ? 36 : 48);
    const sepGrad = ctx.createLinearGradient(
      cardX + 58,
      sepY,
      cardX + cardW - 58,
      sepY
    );
    sepGrad.addColorStop(0, 'rgba(255,255,255,0.26)');
    sepGrad.addColorStop(0.5, withHexAlpha(highlightHex, '88', '#ffd0e2'));
    sepGrad.addColorStop(1, 'rgba(255,255,255,0.06)');
    ctx.strokeStyle = sepGrad;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cardX + 58, sepY);
    ctx.lineTo(cardX + cardW - 58, sepY);
    ctx.stroke();

    if (resolvedAlign === 'left') {
      ctx.fillStyle = withHexAlpha(highlightHex, '4c', '#ffd0e2');
      ctx.font = `700 ${isSquare ? 82 : 104}px "Georgia", serif`;
      ctx.fillText('“', cardX + 52, sepY + (isSquare ? 74 : 96));
    }

    const footY = cardY + cardH - 64;
    const quoteRegionTop =
      sepY + (resolvedAlign === 'left' ? (isSquare ? 68 : 96) : 34);
    const quoteRegionBottom = footY - 46;
    const availableH = Math.max(180, quoteRegionBottom - quoteRegionTop);
    const textMaxW = cardW - 136;
    const textAnchorX = resolvedAlign === 'center' ? W / 2 : cardX + 68;
    const idealFs = getIdealBaseFontSize(
      displayLines.length,
      isTall,
      isSquare,
      'aurora'
    );

    const layout = solveAdaptivePosterLyricLayout({
      lines: displayLines,
      showTrans,
      availableHeight: availableH,
      baseFontSize: idealFs,
      minFontSize: 20,
      fontScale,
      wrapMain: (txt, fs, maxL) => {
        ctx.font = lyricFont(fs);
        return wrapCanvasText(ctx, txt, textMaxW, maxL);
      },
      wrapTrans: (txt, tfs, maxL) => {
        ctx.font = transFont(tfs);
        return wrapCanvasText(ctx, txt, textMaxW, maxL);
      },
    });

    let cursorY =
      quoteRegionTop + Math.max(0, (availableH - layout.totalHeight) * 0.44);
    ctx.textAlign = resolvedAlign;
    ctx.textBaseline = 'top';
    setCanvasLetterSpacing(ctx, `${fontMeta.letterSpacingPx}px`);

    for (const blk of layout.blocks) {
      ctx.save();
      ctx.shadowColor = withHexAlpha(highlightHex, '52', '#ffd0e2');
      ctx.shadowBlur = 20;
      ctx.font = lyricFont(layout.fontSize);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
      for (const seg of blk.mainLines) {
        ctx.fillText(seg, textAnchorX, cursorY);
        cursorY += layout.lineStep;
      }
      ctx.restore();

      if (blk.transLines.length > 0) {
        cursorY += layout.mainToTransGap;
        ctx.font = transFont(layout.transFontSize);
        ctx.fillStyle = 'rgba(236, 242, 255, 0.7)';
        for (const tSeg of blk.transLines) {
          ctx.fillText(tSeg, textAnchorX, cursorY);
          cursorY += layout.transLineStep;
        }
      }
      cursorY += layout.itemGap;
    }
    ctx.textBaseline = 'alphabetic';
    setCanvasLetterSpacing(ctx, '0px');

    // Bottom left: acoustic waveform ornament
    const waveBars = [14, 26, 38, 22, 34, 44, 28, 18, 36, 24, 16];
    for (let i = 0; i < waveBars.length; i++) {
      const bh = waveBars[i];
      ctx.fillStyle =
        i % 2 === 0
          ? withHexAlpha(highlightHex, 'cc', '#ffd0e2')
          : 'rgba(255,255,255,0.46)';
      roundedRectPath(ctx, cardX + 66 + i * 14, footY - bh / 2 - 2, 6, bh, 3);
      ctx.fill();
    }

    // Bottom right: Platform capsule + optional date (zero app branding)
    const rightEdge = cardX + cardW - 62;
    if (platformBadge.visible) {
      drawPlatformCapsuleRight(
        ctx,
        platformBadge,
        rightEdge,
        showDate ? footY - 12 : footY,
        {
          fontFamily: uiSans,
          fontSize: 20,
          bgColor: 'rgba(255, 255, 255, 0.12)',
          borderColor: 'rgba(255, 255, 255, 0.24)',
          textColor: 'rgba(255, 255, 255, 0.94)',
          height: 38,
          padX: 16,
        }
      );
    }
    if (showDate) {
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
      ctx.font = '500 18px "Inter", monospace';
      ctx.fillText(dateStr, rightEdge - 4, platformBadge.visible ? footY + 30 : footY + 6);
    }
    return;
  }

  // =========================================================================
  // STYLE 2: Apple 歌词卡 (Apple Music Lyric Card)
  // =========================================================================
  if (style === 'apple') {
    const richTop = ensureRichDarkSurface(
      mixHex(primaryHex, deepHex, 0.22),
      0.24
    );
    const richMid = ensureRichDarkSurface(
      mixHex(primaryHex, secondaryHex, 0.36),
      0.19
    );
    const richBot = ensureRichDarkSurface(
      mixHex(deepHex, '#090b14', 0.45),
      0.12
    );

    const bgGrad = ctx.createLinearGradient(0, 0, W * 0.85, H);
    bgGrad.addColorStop(0, richTop);
    bgGrad.addColorStop(0.52, richMid);
    bgGrad.addColorStop(1, richBot);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Velvety ambient album blooms
    const bloomA = ctx.createRadialGradient(
      W * 0.16,
      H * 0.12,
      30,
      W * 0.16,
      H * 0.12,
      Math.max(W, H) * 0.62
    );
    bloomA.addColorStop(0, withHexAlpha(highlightHex, '50', '#ffd0e2'));
    bloomA.addColorStop(0.5, withHexAlpha(primaryHex, '24'));
    bloomA.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bloomA;
    ctx.fillRect(0, 0, W, H);

    const bloomB = ctx.createRadialGradient(
      W * 0.86,
      H * 0.82,
      30,
      W * 0.86,
      H * 0.82,
      Math.max(W, H) * 0.56
    );
    bloomB.addColorStop(0, withHexAlpha(secondaryHex, '4c', '#7cb8f7'));
    bloomB.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bloomB;
    ctx.fillRect(0, 0, W, H);

    // Subtle legibility shade across bottom
    const shade = ctx.createLinearGradient(0, 0, 0, H);
    shade.addColorStop(0, 'rgba(8, 10, 18, 0.14)');
    shade.addColorStop(0.45, 'rgba(8, 10, 18, 0.2)');
    shade.addColorStop(1, 'rgba(6, 8, 16, 0.42)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, W, H);

    // Hairline border inside card edge
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, 28, 28, W - 56, H - 56, 36);
    ctx.stroke();

    const padX = isSquare ? 88 : 84;
    const headerY = isTall ? 112 : isSquare ? 76 : 86;
    const thumbSize = isTall ? 132 : isSquare ? 112 : 122;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.36)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 14;
    roundedRectPath(ctx, padX, headerY, thumbSize, thumbSize, 20);
    ctx.fillStyle = deepHex;
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundedRectPath(ctx, padX, headerY, thumbSize, thumbSize, 20);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      params.cover.image,
      params.cover.width,
      params.cover.height,
      padX,
      headerY,
      thumbSize,
      thumbSize
    );
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1.5;
    roundedRectPath(ctx, padX, headerY, thumbSize, thumbSize, 20);
    ctx.stroke();

    // Header Song Title + Artist (+ Album)
    const metaX = padX + thumbSize + 28;
    const metaMaxW = W - padX - metaX;
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.font = `700 ${isSquare ? 34 : 36}px ${uiSans}`;
    const titleStr = wrapCanvasText(ctx, songTitle, metaMaxW, 1)[0] || songTitle;
    ctx.fillText(titleStr, metaX, headerY + Math.round(thumbSize * 0.44));

    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.font = `500 ${isSquare ? 24 : 25}px ${uiSans}`;
    const subStr = albumName ? `${artistText} · ${albumName}` : artistText;
    ctx.fillText(
      wrapCanvasText(ctx, subStr, metaMaxW, 1)[0] || artistText,
      metaX,
      headerY + Math.round(thumbSize * 0.78)
    );

    // Center Hero Lyric Stage
    const footerY = H - (isTall ? 112 : isSquare ? 84 : 98);
    const quoteRegionTop = headerY + thumbSize + (isTall ? 72 : isSquare ? 50 : 60);
    const quoteRegionBottom = footerY - (isTall ? 74 : 58);
    const availableH = Math.max(220, quoteRegionBottom - quoteRegionTop);
    const textMaxW = W - padX * 2;
    const textAnchorX = resolvedAlign === 'center' ? W / 2 : padX;
    const idealFs = getIdealBaseFontSize(
      displayLines.length,
      isTall,
      isSquare,
      'apple'
    );

    const layout = solveAdaptivePosterLyricLayout({
      lines: displayLines,
      showTrans,
      availableHeight: availableH,
      baseFontSize: idealFs,
      minFontSize: 22,
      fontScale,
      wrapMain: (txt, fs, maxL) => {
        ctx.font = lyricFont(fs, Math.max(600, fontMeta.lyricWeight));
        return wrapCanvasText(ctx, txt, textMaxW, maxL);
      },
      wrapTrans: (txt, tfs, maxL) => {
        ctx.font = transFont(tfs);
        return wrapCanvasText(ctx, txt, textMaxW, maxL);
      },
    });

    let cursorY =
      quoteRegionTop + Math.max(0, (availableH - layout.totalHeight) * 0.45);
    ctx.textAlign = resolvedAlign;
    ctx.textBaseline = 'top';
    setCanvasLetterSpacing(ctx, `${fontMeta.letterSpacingPx}px`);

    for (const blk of layout.blocks) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.24)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 4;
      ctx.font = lyricFont(layout.fontSize, Math.max(600, fontMeta.lyricWeight));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
      for (const seg of blk.mainLines) {
        ctx.fillText(seg, textAnchorX, cursorY);
        cursorY += layout.lineStep;
      }
      ctx.restore();

      if (blk.transLines.length > 0) {
        cursorY += layout.mainToTransGap;
        ctx.font = transFont(layout.transFontSize);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
        for (const tSeg of blk.transLines) {
          ctx.fillText(tSeg, textAnchorX, cursorY);
          cursorY += layout.transLineStep;
        }
      }
      cursorY += layout.itemGap;
    }
    ctx.textBaseline = 'alphabetic';
    setCanvasLetterSpacing(ctx, '0px');

    // Bottom subtle divider + Date (left) + Restrained Apple Source Badge (right)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, footerY - 38);
    ctx.lineTo(W - padX, footerY - 38);
    ctx.stroke();

    if (showDate) {
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
      ctx.font = '500 20px "Inter", monospace';
      ctx.fillText(dateStr, padX, footerY + 10);
    }

    if (platformBadge.visible) {
      drawPlatformCapsuleRight(ctx, platformBadge, W - padX, footerY + 4, {
        fontFamily: uiSans,
        fontSize: 21,
        bgColor: 'rgba(255, 255, 255, 0.15)',
        borderColor: 'rgba(255, 255, 255, 0.24)',
        textColor: 'rgba(255, 255, 255, 0.96)',
        height: 42,
        padX: 18,
      });
    }
    return;
  }

  // =========================================================================
  // STYLE 3: 黑胶典藏 (Vinyl Collector's Edition)
  // =========================================================================
  if (style === 'vinyl') {
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0c0f17');
    bg.addColorStop(0.48, '#141825');
    bg.addColorStop(1, '#080a10');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const cx = W / 2;
    const discR = isSquare ? 196 : isTall ? 326 : 276;
    const cy = isSquare ? 328 : isTall ? 534 : 434;

    const backGlow = ctx.createRadialGradient(cx, cy, 40, cx, cy, discR * 1.8);
    backGlow.addColorStop(0, withHexAlpha(primaryHex, '4a'));
    backGlow.addColorStop(0.5, withHexAlpha(deepHex, '42', '#1c1830'));
    backGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = backGlow;
    ctx.fillRect(0, 0, W, H);

    // Double champagne-gold hairline frame
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.24)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, 40, 40, W - 80, H - 80, 26);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(245, 207, 134, 0.1)';
    ctx.lineWidth = 1;
    roundedRectPath(ctx, 50, 50, W - 100, H - 100, 20);
    ctx.stroke();

    // Pure audiophile LP top header (zero app branding)
    ctx.fillStyle = 'rgba(245, 207, 134, 0.8)';
    ctx.font = `600 21px ${uiSans}`;
    ctx.textAlign = 'left';
    setCanvasLetterSpacing(ctx, '2.6px');
    ctx.fillText('33⅓ RPM · LONG PLAY', 84, 102);
    setCanvasLetterSpacing(ctx, '0px');

    if (showDate) {
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.46)';
      ctx.font = '500 21px "Inter", monospace';
      ctx.fillText(dateStr, W - 84, 102);
    }

    // 12-inch vinyl disc
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.68)';
    ctx.shadowBlur = 72;
    ctx.shadowOffsetY = 24;
    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, Math.PI * 2);
    ctx.fillStyle = '#0d0f16';
    ctx.fill();
    ctx.restore();

    const discGrad = ctx.createRadialGradient(
      cx - discR * 0.26,
      cy - discR * 0.28,
      24,
      cx,
      cy,
      discR
    );
    discGrad.addColorStop(0, '#2c303e');
    discGrad.addColorStop(0.35, '#13151e');
    discGrad.addColorStop(0.75, '#0b0d13');
    discGrad.addColorStop(1, '#1b1f2c');
    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, Math.PI * 2);
    ctx.fillStyle = discGrad;
    ctx.fill();

    const artR = Math.round(discR * 0.6);
    for (let r = artR + 12; r < discR - 8; r += 7) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle =
        r % 21 === 0 ? 'rgba(255,255,255,0.085)' : 'rgba(255,255,255,0.032)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, discR - 2, 0, Math.PI * 2);
    ctx.clip();
    const wedge = ctx.createLinearGradient(
      cx - discR,
      cy - discR,
      cx + discR,
      cy + discR
    );
    wedge.addColorStop(0, 'rgba(255,255,255,0)');
    wedge.addColorStop(0.46, 'rgba(255,255,255,0.095)');
    wedge.addColorStop(0.54, 'rgba(255,255,255,0.02)');
    wedge.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = wedge;
    ctx.fillRect(cx - discR, cy - discR, discR * 2, discR * 2);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, artR, 0, Math.PI * 2);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      params.cover.image,
      params.cover.width,
      params.cover.height,
      cx - artR,
      cy - artR,
      artR * 2,
      artR * 2
    );
    ctx.restore();

    ctx.beginPath();
    ctx.arc(cx, cy, artR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.58)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, Math.round(discR * 0.072), 0, Math.PI * 2);
    ctx.fillStyle = '#0e1017';
    ctx.fill();
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.48)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Diamond divider
    const divY = cy + discR + (isSquare ? 36 : 48);
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(106, divY);
    ctx.lineTo(cx - 24, divY);
    ctx.moveTo(cx + 24, divY);
    ctx.lineTo(W - 106, divY);
    ctx.stroke();

    ctx.fillStyle = 'rgba(245, 207, 134, 0.85)';
    ctx.beginPath();
    ctx.moveTo(cx, divY - 8);
    ctx.lineTo(cx + 8, divY);
    ctx.lineTo(cx, divY + 8);
    ctx.lineTo(cx - 8, divY);
    ctx.closePath();
    ctx.fill();

    // Adaptive Lyric Region
    const footerTopY = H - (isSquare ? 166 : 178);
    const quoteRegionTop = divY + 30;
    const quoteRegionBottom = footerTopY - 26;
    const availableH = Math.max(180, quoteRegionBottom - quoteRegionTop);
    const maxTextW = W - 196;
    const textAnchorX = resolvedAlign === 'center' ? cx : 98;
    const idealFs = getIdealBaseFontSize(
      displayLines.length,
      isTall,
      isSquare,
      'vinyl'
    );

    const layout = solveAdaptivePosterLyricLayout({
      lines: displayLines,
      showTrans,
      availableHeight: availableH,
      baseFontSize: idealFs,
      minFontSize: 20,
      fontScale,
      wrapMain: (txt, fs, maxL) => {
        ctx.font = lyricFont(fs);
        return wrapCanvasText(ctx, txt, maxTextW, maxL);
      },
      wrapTrans: (txt, tfs, maxL) => {
        ctx.font = transFont(tfs);
        return wrapCanvasText(ctx, txt, maxTextW - 16, maxL);
      },
    });

    let cursorY =
      quoteRegionTop + Math.max(0, (availableH - layout.totalHeight) * 0.46);
    ctx.textAlign = resolvedAlign;
    ctx.textBaseline = 'top';
    setCanvasLetterSpacing(ctx, `${fontMeta.letterSpacingPx}px`);

    for (const blk of layout.blocks) {
      ctx.font = lyricFont(layout.fontSize);
      ctx.fillStyle = 'rgba(252, 248, 240, 0.96)';
      for (const seg of blk.mainLines) {
        ctx.fillText(seg, textAnchorX, cursorY);
        cursorY += layout.lineStep;
      }
      if (blk.transLines.length > 0) {
        cursorY += layout.mainToTransGap;
        ctx.font = transFont(layout.transFontSize);
        ctx.fillStyle = 'rgba(232, 224, 210, 0.58)';
        for (const tSeg of blk.transLines) {
          ctx.fillText(tSeg, textAnchorX, cursorY);
          cursorY += layout.transLineStep;
        }
      }
      cursorY += layout.itemGap;
    }
    ctx.textBaseline = 'alphabetic';
    setCanvasLetterSpacing(ctx, '0px');

    // Bottom Metadata + Champagne-Gold Stamped Platform Plaque
    const metaBaseY = H - (isSquare ? 128 : 138);
    const metaMaxW = platformBadge.visible ? W - 460 : W - 180;
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.font = `${fontMeta.titleWeight} 34px ${fontMeta.family}`;
    const titleLines = wrapCanvasText(ctx, songTitle, metaMaxW, 1);
    ctx.fillText(titleLines[0] || songTitle, 90, metaBaseY);

    ctx.fillStyle = 'rgba(232, 238, 248, 0.64)';
    ctx.font = `400 24px ${uiSans}`;
    const subMeta = albumName
      ? `${artistText} · 《${albumName}》`
      : artistText;
    ctx.fillText(wrapCanvasText(ctx, subMeta, metaMaxW, 1)[0] || '', 90, metaBaseY + 42);

    if (platformBadge.visible) {
      drawPlatformCapsuleRight(ctx, platformBadge, W - 88, metaBaseY + 12, {
        fontFamily: uiSans,
        fontSize: 20,
        bgColor: 'rgba(245, 207, 134, 0.1)',
        borderColor: 'rgba(245, 207, 134, 0.42)',
        textColor: 'rgba(248, 224, 174, 0.94)',
        height: 40,
        padX: 16,
      });
    }
    return;
  }

  // =========================================================================
  // STYLE 4: 画报杂志 (Editorial Print Magazine)
  // =========================================================================
  if (style === 'magazine') {
    const paperGrad = ctx.createLinearGradient(0, 0, W, H);
    paperGrad.addColorStop(0, '#f8f5ef');
    paperGrad.addColorStop(1, '#ede8de');
    ctx.fillStyle = paperGrad;
    ctx.fillRect(0, 0, W, H);

    const cornerWash = ctx.createRadialGradient(
      W * 0.85,
      180,
      20,
      W * 0.85,
      180,
      460
    );
    cornerWash.addColorStop(0, withHexAlpha(primaryHex, '1b'));
    cornerWash.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = cornerWash;
    ctx.fillRect(0, 0, W, H);

    drawSubtleTextureSpecks(ctx, W, H, 'rgba(28, 30, 38, 0.025)', 140, 419);

    ctx.strokeStyle = 'rgba(23, 26, 36, 0.14)';
    ctx.lineWidth = 2;
    ctx.strokeRect(48, 48, W - 96, H - 96);

    // Editorial Masthead (pure music archive, zero app logo)
    ctx.fillStyle = '#191d27';
    ctx.font = `700 21px ${uiSans}`;
    ctx.textAlign = 'left';
    setCanvasLetterSpacing(ctx, '2.6px');
    ctx.fillText('ISSUE / LYRIC ARCHIVE', 88, 106);
    setCanvasLetterSpacing(ctx, '0px');

    if (showDate) {
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(25, 29, 39, 0.56)';
      ctx.font = '500 21px "Inter", monospace';
      ctx.fillText(dateStr, W - 88, 106);
    }

    ctx.strokeStyle = 'rgba(23, 26, 36, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(88, 130);
    ctx.lineTo(W - 88, 130);
    ctx.stroke();

    const artSize = isSquare ? 340 : isTall ? 576 : 468;
    const artX = (W - artSize) / 2;
    const artY = isSquare ? 162 : isTall ? 204 : 176;

    ctx.save();
    ctx.shadowColor = 'rgba(20, 24, 38, 0.18)';
    ctx.shadowBlur = 46;
    ctx.shadowOffsetY = 22;
    ctx.fillStyle = '#ffffff';
    roundedRectPath(ctx, artX - 14, artY - 14, artSize + 28, artSize + 28, 10);
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundedRectPath(ctx, artX, artY, artSize, artSize, 6);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      params.cover.image,
      params.cover.width,
      params.cover.height,
      artX,
      artY,
      artSize,
      artSize
    );
    ctx.restore();

    // 4-color extracted album palette swatches
    const swatchY = artY + artSize + (isSquare ? 30 : 38);
    const swatchW = 46;
    const swatchGap = 14;
    const totalSwatchW = swatchW * 4 + swatchGap * 3;
    let sx = (W - totalSwatchW) / 2;
    for (const hex of paletteHex) {
      ctx.fillStyle = hex;
      roundedRectPath(ctx, sx, swatchY, swatchW, 10, 5);
      ctx.fill();
      sx += swatchW + swatchGap;
    }

    const footerLineY = H - (isSquare ? 176 : 188);
    const quoteLeft = 128;
    const quoteRegionTop = swatchY + 42;
    const quoteRegionBottom = footerLineY - 28;
    const availableH = Math.max(180, quoteRegionBottom - quoteRegionTop);
    const maxTextW = resolvedAlign === 'center' ? W - 208 : W - 236;
    const textAnchorX = resolvedAlign === 'center' ? W / 2 : quoteLeft;
    const idealFs = getIdealBaseFontSize(
      displayLines.length,
      isTall,
      isSquare,
      'magazine'
    );

    const layout = solveAdaptivePosterLyricLayout({
      lines: displayLines,
      showTrans,
      availableHeight: availableH,
      baseFontSize: idealFs,
      minFontSize: 20,
      fontScale,
      wrapMain: (txt, fs, maxL) => {
        ctx.font = lyricFont(fs);
        return wrapCanvasText(ctx, txt, maxTextW, maxL);
      },
      wrapTrans: (txt, tfs, maxL) => {
        ctx.font = transFont(tfs);
        return wrapCanvasText(ctx, txt, maxTextW, maxL);
      },
    });

    const topOffset = Math.max(0, (availableH - layout.totalHeight) * 0.45);
    const startBarY = quoteRegionTop + topOffset + 2;
    let cursorY = quoteRegionTop + topOffset;
    let lastContentBottom = startBarY + layout.fontSize;
    ctx.textAlign = resolvedAlign;
    ctx.textBaseline = 'top';
    setCanvasLetterSpacing(ctx, `${fontMeta.letterSpacingPx}px`);

    for (const blk of layout.blocks) {
      ctx.font = lyricFont(layout.fontSize);
      ctx.fillStyle = '#171a24';
      for (const seg of blk.mainLines) {
        ctx.fillText(seg, textAnchorX, cursorY);
        lastContentBottom = cursorY + layout.fontSize * 1.08;
        cursorY += layout.lineStep;
      }
      if (blk.transLines.length > 0) {
        cursorY += layout.mainToTransGap;
        ctx.font = transFont(layout.transFontSize);
        ctx.fillStyle = 'rgba(25, 29, 39, 0.56)';
        for (const tSeg of blk.transLines) {
          ctx.fillText(tSeg, textAnchorX, cursorY);
          lastContentBottom = cursorY + layout.transFontSize * 1.1;
          cursorY += layout.transLineStep;
        }
      }
      cursorY += layout.itemGap;
    }
    ctx.textBaseline = 'alphabetic';
    setCanvasLetterSpacing(ctx, '0px');

    if (resolvedAlign === 'left') {
      const endBarY = Math.min(
        quoteRegionBottom,
        Math.max(startBarY + 48, Math.round(lastContentBottom))
      );
      ctx.fillStyle = primaryHex;
      roundedRectPath(ctx, 94, startBarY, 7, endBarY - startBarY, 4);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(23, 26, 36, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(88, footerLineY);
    ctx.lineTo(W - 88, footerLineY);
    ctx.stroke();

    const metaMaxW = platformBadge.visible ? W - 440 : W - 176;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#161a24';
    ctx.font = `${fontMeta.titleWeight} 32px ${fontMeta.family}`;
    const titleStr = wrapCanvasText(ctx, songTitle, metaMaxW, 1)[0] || songTitle;
    ctx.fillText(titleStr, 88, footerLineY + 56);

    ctx.fillStyle = 'rgba(25, 29, 39, 0.58)';
    ctx.font = `400 22px ${uiSans}`;
    const artistLine = albumName ? `${artistText} — ${albumName}` : artistText;
    ctx.fillText(
      wrapCanvasText(ctx, artistLine, metaMaxW, 1)[0] || '',
      88,
      footerLineY + 94
    );

    if (platformBadge.visible) {
      drawPlatformInlineRight(ctx, platformBadge, W - 88, footerLineY + 76, {
        font: `600 21px ${uiSans}`,
        textColor: '#191d27',
        dotRadius: 5.5,
        dotRing: 'rgba(25,29,39,0.12)',
        letterSpacing: '0.8px',
      });
    }
    return;
  }

  // =========================================================================
  // STYLE 5: 复古拍立得 (Vintage Polaroid Instant Film)
  // =========================================================================
  if (style === 'polaroid') {
    const darkBg = ctx.createLinearGradient(0, 0, W, H);
    darkBg.addColorStop(0, ensureRichDarkSurface(mixHex(deepHex, '#12151e', 0.55), 0.1));
    darkBg.addColorStop(0.55, '#13161f');
    darkBg.addColorStop(1, '#090b10');
    ctx.fillStyle = darkBg;
    ctx.fillRect(0, 0, W, H);

    // Moody analog film ambient light leak
    const leakA = ctx.createRadialGradient(
      W * 0.18,
      H * 0.16,
      10,
      W * 0.18,
      H * 0.16,
      Math.max(W, H) * 0.5
    );
    leakA.addColorStop(0, withHexAlpha(primaryHex, '3a'));
    leakA.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = leakA;
    ctx.fillRect(0, 0, W, H);

    const leakB = ctx.createRadialGradient(
      W * 0.85,
      H * 0.84,
      10,
      W * 0.85,
      H * 0.84,
      Math.max(W, H) * 0.48
    );
    leakB.addColorStop(0, withHexAlpha(secondaryHex, '30', '#7cb8f7'));
    leakB.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = leakB;
    ctx.fillRect(0, 0, W, H);

    drawSubtleTextureSpecks(ctx, W, H, 'rgba(255, 250, 240, 0.04)', 220, 991);

    // Floating Classic Polaroid Instant Photo Frame
    const cardX = isSquare ? 130 : isTall ? 84 : 88;
    const cardY = isSquare ? 60 : isTall ? 116 : 76;
    const cardW = W - cardX * 2;
    const cardH = H - cardY * 2;
    const inset = isSquare ? 38 : isTall ? 44 : 42;
    const photoX = cardX + inset;
    const photoY = cardY + inset;
    const photoW = cardW - inset * 2;
    const photoH = isSquare ? 454 : isTall ? 748 : 562;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.58)';
    ctx.shadowBlur = 74;
    ctx.shadowOffsetY = 28;
    roundedRectPath(ctx, cardX, cardY, cardW, cardH, 12);
    const filmPaper = ctx.createLinearGradient(
      cardX,
      cardY,
      cardX,
      cardY + cardH
    );
    filmPaper.addColorStop(0, '#fcfbf7');
    filmPaper.addColorStop(1, '#f1ede4');
    ctx.fillStyle = filmPaper;
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1.5;
    roundedRectPath(ctx, cardX, cardY, cardW, cardH, 12);
    ctx.stroke();

    // Recessed glossy instant photo window
    ctx.save();
    roundedRectPath(ctx, photoX, photoY, photoW, photoH, 4);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      params.cover.image,
      params.cover.width,
      params.cover.height,
      photoX,
      photoY,
      photoW,
      photoH
    );
    // Warm subtle analog film highlight sheen
    const sheen = ctx.createLinearGradient(
      photoX,
      photoY,
      photoX + photoW,
      photoY + photoH
    );
    sheen.addColorStop(0, 'rgba(255, 246, 232, 0.08)');
    sheen.addColorStop(0.45, 'rgba(255, 255, 255, 0)');
    sheen.addColorStop(1, 'rgba(18, 14, 24, 0.1)');
    ctx.fillStyle = sheen;
    ctx.fillRect(photoX, photoY, photoW, photoH);
    ctx.restore();

    ctx.strokeStyle = 'rgba(24, 22, 20, 0.12)';
    ctx.lineWidth = 1.5;
    roundedRectPath(ctx, photoX, photoY, photoW, photoH, 4);
    ctx.stroke();

    // Wide Polaroid Chin — Handwritten/Editorial Ink Lyrics
    const chinPadX = inset + 12;
    const chinMetaTop = cardY + cardH - (isSquare ? 132 : 144);
    const quoteRegionTop = photoY + photoH + (isSquare ? 30 : 38);
    const quoteRegionBottom = chinMetaTop - 24;
    const availableH = Math.max(170, quoteRegionBottom - quoteRegionTop);
    const maxTextW = cardW - chinPadX * 2;
    const textAnchorX =
      resolvedAlign === 'center' ? W / 2 : cardX + chinPadX;
    const idealFs = getIdealBaseFontSize(
      displayLines.length,
      isTall,
      isSquare,
      'polaroid'
    );

    const layout = solveAdaptivePosterLyricLayout({
      lines: displayLines,
      showTrans,
      availableHeight: availableH,
      baseFontSize: idealFs,
      minFontSize: 19,
      fontScale,
      wrapMain: (txt, fs, maxL) => {
        ctx.font = lyricFont(fs);
        return wrapCanvasText(ctx, txt, maxTextW, maxL);
      },
      wrapTrans: (txt, tfs, maxL) => {
        ctx.font = transFont(tfs);
        return wrapCanvasText(ctx, txt, maxTextW, maxL);
      },
    });

    let cursorY =
      quoteRegionTop + Math.max(0, (availableH - layout.totalHeight) * 0.45);
    ctx.textAlign = resolvedAlign;
    ctx.textBaseline = 'top';
    setCanvasLetterSpacing(ctx, `${fontMeta.letterSpacingPx}px`);

    for (const blk of layout.blocks) {
      ctx.font = lyricFont(layout.fontSize);
      ctx.fillStyle = '#1f222a';
      for (const seg of blk.mainLines) {
        ctx.fillText(seg, textAnchorX, cursorY);
        cursorY += layout.lineStep;
      }
      if (blk.transLines.length > 0) {
        cursorY += layout.mainToTransGap;
        ctx.font = transFont(layout.transFontSize);
        ctx.fillStyle = 'rgba(34, 38, 48, 0.56)';
        for (const tSeg of blk.transLines) {
          ctx.fillText(tSeg, textAnchorX, cursorY);
          cursorY += layout.transLineStep;
        }
      }
      cursorY += layout.itemGap;
    }
    ctx.textBaseline = 'alphabetic';
    setCanvasLetterSpacing(ctx, '0px');

    // Chin bottom metadata divider
    ctx.strokeStyle = 'rgba(32, 34, 42, 0.1)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cardX + chinPadX, chinMetaTop);
    ctx.lineTo(cardX + cardW - chinPadX, chinMetaTop);
    ctx.stroke();

    const metaLeftX = cardX + chinPadX;
    const metaRightX = cardX + cardW - chinPadX;
    const hasRightMeta = platformBadge.visible || showDate;
    const metaMaxW = hasRightMeta ? cardW - chinPadX * 2 - 250 : cardW - chinPadX * 2;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#1d2028';
    ctx.font = `${fontMeta.titleWeight} 28px ${fontMeta.family}`;
    ctx.fillText(
      wrapCanvasText(ctx, songTitle, metaMaxW, 1)[0] || songTitle,
      metaLeftX,
      chinMetaTop + 44
    );

    ctx.fillStyle = 'rgba(34, 38, 48, 0.6)';
    ctx.font = `400 20px ${uiSans}`;
    const subMeta = albumName ? `${artistText} · ${albumName}` : artistText;
    ctx.fillText(
      wrapCanvasText(ctx, subMeta, metaMaxW, 1)[0] || artistText,
      metaLeftX,
      chinMetaTop + 80
    );

    if (platformBadge.visible) {
      drawPlatformInlineRight(
        ctx,
        platformBadge,
        metaRightX,
        showDate ? chinMetaTop + 46 : chinMetaTop + 64,
        {
          font: `600 19px ${uiSans}`,
          textColor: '#252832',
          dotRadius: 4.8,
          dotRing: 'rgba(0,0,0,0.1)',
          letterSpacing: '0.4px',
        }
      );
    }

    if (showDate) {
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(138, 108, 76, 0.78)';
      ctx.font = '600 18px "JetBrains Mono", "Inter", monospace';
      ctx.fillText(
        dateStr,
        metaRightX,
        platformBadge.visible ? chinMetaTop + 80 : chinMetaTop + 64
      );
    }
    return;
  }

  // =========================================================================
  // STYLE 6: 东方诗笺 (Eastern Poetic Stationery)
  // =========================================================================
  const xuanGrad = ctx.createLinearGradient(0, 0, W, H);
  xuanGrad.addColorStop(0, '#f7f3ea');
  xuanGrad.addColorStop(0.55, '#f2ecdf');
  xuanGrad.addColorStop(1, '#eae2d2');
  ctx.fillStyle = xuanGrad;
  ctx.fillRect(0, 0, W, H);

  // Delicate diluted mineral watercolor wash
  const inkWash = ctx.createRadialGradient(
    W * 0.82,
    H * 0.16,
    20,
    W * 0.82,
    H * 0.16,
    Math.max(W, H) * 0.48
  );
  inkWash.addColorStop(0, withHexAlpha(primaryHex, '16'));
  inkWash.addColorStop(1, 'rgba(247, 243, 234, 0)');
  ctx.fillStyle = inkWash;
  ctx.fillRect(0, 0, W, H);

  drawSubtleTextureSpecks(ctx, W, H, 'rgba(66, 56, 44, 0.032)', 180, 733);

  // Scholar's fine double ink border
  ctx.strokeStyle = 'rgba(46, 41, 35, 0.22)';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(46, 46, W - 92, H - 92);

  ctx.strokeStyle = 'rgba(46, 41, 35, 0.09)';
  ctx.lineWidth = 1;
  ctx.strokeRect(58, 58, W - 116, H - 116);

  // Top Header: Right-side rounded cover + Left-side refined title/artist with vertical ink rule
  const topY = isSquare ? 102 : isTall ? 128 : 114;
  const thumbSize = isSquare ? 184 : isTall ? 236 : 210;
  const thumbX = W - 98 - thumbSize;
  const thumbY = topY;

  ctx.save();
  ctx.shadowColor = 'rgba(44, 38, 30, 0.16)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 14;
  roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 16);
  ctx.fillStyle = '#e5dccb';
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 16);
  ctx.clip();
  drawCoverCenterCrop(
    ctx,
    params.cover.image,
    params.cover.width,
    params.cover.height,
    thumbX,
    thumbY,
    thumbSize,
    thumbSize
  );
  ctx.restore();

  ctx.strokeStyle = 'rgba(46, 41, 35, 0.16)';
  ctx.lineWidth = 1.5;
  roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 16);
  ctx.stroke();

  // Elegant thin vertical ink rule separating left metadata & right artwork
  const vRuleX = thumbX - 36;
  ctx.strokeStyle = 'rgba(46, 41, 35, 0.15)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(vRuleX, thumbY + 8);
  ctx.lineTo(vRuleX, thumbY + thumbSize - 8);
  ctx.stroke();

  const metaLeftX = 100;
  const metaMaxW = Math.max(240, vRuleX - 32 - metaLeftX);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#201d19';
  ctx.font = `${fontMeta.titleWeight} ${isSquare ? 36 : 40}px ${fontMeta.family}`;
  const titleLines = wrapCanvasText(ctx, songTitle, metaMaxW, 2);
  const titleStep = isSquare ? 46 : 52;
  const totalMetaH = titleLines.length * titleStep + 34 + (albumName ? 32 : 0);
  let metaY =
    thumbY + Math.max(36, Math.round((thumbSize - totalMetaH) / 2) + 32);

  for (const tLine of titleLines) {
    ctx.fillText(tLine, metaLeftX, metaY);
    metaY += titleStep;
  }

  ctx.fillStyle = 'rgba(46, 41, 35, 0.68)';
  ctx.font = `500 24px ${fontMeta.family}`;
  ctx.fillText(wrapCanvasText(ctx, artistText, metaMaxW, 1)[0] || '', metaLeftX, metaY + 4);

  if (albumName) {
    ctx.fillStyle = 'rgba(46, 41, 35, 0.48)';
    ctx.font = `400 20px ${fontMeta.family}`;
    ctx.fillText(
      wrapCanvasText(ctx, `《${albumName}》`, metaMaxW, 1)[0] || '',
      metaLeftX,
      metaY + 38
    );
  }

  // Horizontal fine ink divider below header
  const divY = thumbY + thumbSize + (isSquare ? 36 : 44);
  const hRuleGrad = ctx.createLinearGradient(100, divY, W - 100, divY);
  hRuleGrad.addColorStop(0, 'rgba(46, 41, 35, 0.22)');
  hRuleGrad.addColorStop(0.7, 'rgba(46, 41, 35, 0.12)');
  hRuleGrad.addColorStop(1, 'rgba(46, 41, 35, 0.04)');
  ctx.strokeStyle = hRuleGrad;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(100, divY);
  ctx.lineTo(W - 100, divY);
  ctx.stroke();

  // Airy Poetic Whitespace Lyric Stanza
  const footerLineY = H - (isSquare ? 164 : 178);
  const quoteRegionTop = divY + (isSquare ? 42 : 52);
  const quoteRegionBottom = footerLineY - 36;
  const availableH = Math.max(190, quoteRegionBottom - quoteRegionTop);
  const quoteLeftX = 136;
  const maxTextW = resolvedAlign === 'center' ? W - 220 : W - 248;
  const textAnchorX = resolvedAlign === 'center' ? W / 2 : quoteLeftX;
  const idealFs = getIdealBaseFontSize(
    displayLines.length,
    isTall,
    isSquare,
    'poetic'
  );

  const layout = solveAdaptivePosterLyricLayout({
    lines: displayLines,
    showTrans,
    availableHeight: availableH,
    baseFontSize: idealFs,
    minFontSize: 20,
    fontScale,
    wrapMain: (txt, fs, maxL) => {
      ctx.font = lyricFont(fs);
      return wrapCanvasText(ctx, txt, maxTextW, maxL);
    },
    wrapTrans: (txt, tfs, maxL) => {
      ctx.font = transFont(tfs);
      return wrapCanvasText(ctx, txt, maxTextW, maxL);
    },
  });

  const topOffset = Math.max(0, (availableH - layout.totalHeight) * 0.44);
  const startLineY = quoteRegionTop + topOffset;
  let cursorY = startLineY;
  let lastLineBottom = startLineY + layout.fontSize;
  ctx.textAlign = resolvedAlign;
  ctx.textBaseline = 'top';
  setCanvasLetterSpacing(ctx, `${Math.max(0.8, fontMeta.letterSpacingPx)}px`);

  for (const blk of layout.blocks) {
    ctx.font = lyricFont(layout.fontSize);
    ctx.fillStyle = '#23201c';
    for (const seg of blk.mainLines) {
      ctx.fillText(seg, textAnchorX, cursorY);
      lastLineBottom = cursorY + layout.fontSize * 1.1;
      cursorY += layout.lineStep;
    }
    if (blk.transLines.length > 0) {
      cursorY += layout.mainToTransGap;
      ctx.font = transFont(layout.transFontSize);
      ctx.fillStyle = 'rgba(54, 48, 42, 0.54)';
      for (const tSeg of blk.transLines) {
        ctx.fillText(tSeg, textAnchorX, cursorY);
        lastLineBottom = cursorY + layout.transFontSize * 1.1;
        cursorY += layout.transLineStep;
      }
    }
    cursorY += layout.itemGap;
  }
  ctx.textBaseline = 'alphabetic';
  setCanvasLetterSpacing(ctx, '0px');

  // Subtle vertical ink line beside stanza when left-aligned
  if (resolvedAlign === 'left') {
    const barEnd = Math.min(
      quoteRegionBottom,
      Math.max(startLineY + 48, Math.round(lastLineBottom))
    );
    ctx.strokeStyle = 'rgba(184, 59, 50, 0.45)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(106, startLineY + 4);
    ctx.lineTo(106, barEnd);
    ctx.stroke();
  }

  // Bottom horizontal hairline
  ctx.strokeStyle = 'rgba(46, 41, 35, 0.14)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(100, footerLineY);
  ctx.lineTo(W - 100, footerLineY);
  ctx.stroke();

  const footCenterY = footerLineY + (isSquare ? 54 : 60);
  if (showDate) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(46, 41, 35, 0.52)';
    ctx.font = `500 20px ${fontMeta.family}`;
    setCanvasLetterSpacing(ctx, '2px');
    ctx.fillText(dateStr.replace(/\./g, ' · '), 100, footCenterY);
    setCanvasLetterSpacing(ctx, '0px');
    ctx.textBaseline = 'alphabetic';
  }

  if (platformBadge.visible) {
    drawPoeticPlatformSealRight(
      ctx,
      platformBadge,
      W - 100,
      footCenterY,
      fontMeta.family
    );
  }
}
