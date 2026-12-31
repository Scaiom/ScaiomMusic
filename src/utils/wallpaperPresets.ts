/**
 * Pure zero-DOM definitions for F10 Wallpaper Pro:
 * framing bounds/clamping, middle-layer blend modes, theme accent source modes,
 * and 6 built-in curated art gradient presets.
 */

import type { Palette4 } from './backdropColorMath.ts';

export type WallpaperBlendMode = 'normal' | 'screen' | 'soft-light' | 'overlay';
export type WallpaperAccentSource = 'album' | 'wallpaper' | 'blend';

export interface WallpaperFraming {
  /** Horizontal focal point percentage 0..100 (default 50) */
  focalX: number;
  /** Vertical focal point percentage 0..100 (default 50) */
  focalY: number;
  /** Framing zoom multiplier 1.0..2.4 (default 1.0) */
  zoom: number;
}

export interface CuratedWallpaperPreset {
  id: string;
  name: string;
  subtitle: string;
  baseColor: string;
  blobs: Array<{
    cx: number;
    cy: number;
    radius: number;
    color: string;
    alpha: number;
  }>;
  cssPreview: string;
  palette: Palette4;
  /** Precomputed perceptual relative luminance [0..1] preventing frame-0 vignette jumps */
  meanLuma: number;
}

export const DEFAULT_WALLPAPER_FRAMING: WallpaperFraming = {
  focalX: 50,
  focalY: 50,
  zoom: 1,
};

export const MIN_WALLPAPER_ZOOM = 1;
export const MAX_WALLPAPER_ZOOM = 2.4;

export const WALLPAPER_BLEND_MODE_OPTIONS: Array<{
  id: WallpaperBlendMode;
  label: string;
  hint: string;
}> = [
  { id: 'normal', label: '标准叠加', hint: '柔和平铺专辑流光' },
  { id: 'screen', label: '滤色提亮', hint: '通透发光，保留暗部细节' },
  { id: 'soft-light', label: '柔光融色', hint: '电影胶片式温柔染色' },
  { id: 'overlay', label: '叠加强化', hint: '明暗对比更富层次' },
];

export const WALLPAPER_ACCENT_SOURCE_OPTIONS: Array<{
  id: WallpaperAccentSource;
  label: string;
  hint: string;
}> = [
  { id: 'album', label: '专辑色', hint: '随播放歌曲封面律动' },
  { id: 'wallpaper', label: '壁纸色', hint: '由当前壁纸反哺全局主题色' },
  { id: 'blend', label: '双色融合', hint: 'OKLab 感知融合专辑与壁纸色彩' },
];

export const CURATED_WALLPAPER_PRESETS: CuratedWallpaperPreset[] = [
  {
    id: 'preset:velvet-aurora',
    name: '极光丝绒',
    subtitle: '午夜靛青 × 玫红星云',
    baseColor: '#0b1024',
    blobs: [
      { cx: 0.18, cy: 0.24, radius: 0.62, color: '#2b4cf2', alpha: 0.86 },
      { cx: 0.78, cy: 0.28, radius: 0.56, color: '#27d5c3', alpha: 0.68 },
      { cx: 0.56, cy: 0.78, radius: 0.64, color: '#d84b98', alpha: 0.72 },
      { cx: 0.86, cy: 0.82, radius: 0.45, color: '#45248c', alpha: 0.8 },
    ],
    cssPreview:
      'radial-gradient(66% 66% at 18% 24%, rgba(43,76,242,0.88) 0%, transparent 72%), radial-gradient(58% 60% at 78% 28%, rgba(39,213,195,0.72) 0%, transparent 70%), radial-gradient(64% 64% at 56% 78%, rgba(216,75,152,0.76) 0%, transparent 72%), #0b1024',
    palette: [
      [18, 26, 62],
      [78, 166, 245],
      [216, 102, 168],
      [148, 232, 224],
    ],
    meanLuma: 0.168,
  },
  {
    id: 'preset:amber-dusk',
    name: '暮光琥珀',
    subtitle: '落日鎏橘 × 绛紫山影',
    baseColor: '#1b0f1b',
    blobs: [
      { cx: 0.24, cy: 0.22, radius: 0.58, color: '#f58442', alpha: 0.88 },
      { cx: 0.74, cy: 0.34, radius: 0.62, color: '#d9486b', alpha: 0.8 },
      { cx: 0.45, cy: 0.82, radius: 0.65, color: '#612869', alpha: 0.85 },
      { cx: 0.85, cy: 0.16, radius: 0.42, color: '#ffca7a', alpha: 0.55 },
    ],
    cssPreview:
      'radial-gradient(62% 62% at 24% 22%, rgba(245,132,66,0.9) 0%, transparent 72%), radial-gradient(62% 62% at 74% 34%, rgba(217,72,107,0.82) 0%, transparent 72%), radial-gradient(65% 65% at 45% 82%, rgba(97,40,105,0.88) 0%, transparent 74%), #1b0f1b',
    palette: [
      [48, 22, 42],
      [242, 134, 82],
      [217, 88, 122],
      [252, 206, 142],
    ],
    meanLuma: 0.214,
  },
  {
    id: 'preset:sakura-mist',
    name: '樱雾浮光',
    subtitle: '柔樱霓粉 × 霜蓝月晕',
    baseColor: '#151226',
    blobs: [
      { cx: 0.22, cy: 0.32, radius: 0.6, color: '#f28bb2', alpha: 0.82 },
      { cx: 0.78, cy: 0.24, radius: 0.58, color: '#869bff', alpha: 0.82 },
      { cx: 0.62, cy: 0.78, radius: 0.58, color: '#c07ef2', alpha: 0.74 },
      { cx: 0.18, cy: 0.82, radius: 0.46, color: '#5064b8', alpha: 0.68 },
    ],
    cssPreview:
      'radial-gradient(62% 62% at 22% 32%, rgba(242,139,178,0.84) 0%, transparent 72%), radial-gradient(60% 60% at 78% 24%, rgba(134,155,255,0.84) 0%, transparent 72%), radial-gradient(60% 60% at 62% 78%, rgba(192,126,242,0.74) 0%, transparent 72%), #151226',
    palette: [
      [34, 28, 60],
      [240, 142, 180],
      [142, 162, 252],
      [224, 182, 250],
    ],
    meanLuma: 0.262,
  },
  {
    id: 'preset:deep-abyss',
    name: '深海幽蓝',
    subtitle: '深渊群青 × 荧光潮汐',
    baseColor: '#061121',
    blobs: [
      { cx: 0.26, cy: 0.72, radius: 0.64, color: '#0d47a1', alpha: 0.9 },
      { cx: 0.76, cy: 0.28, radius: 0.56, color: '#14b8d4', alpha: 0.76 },
      { cx: 0.5, cy: 0.48, radius: 0.52, color: '#1d6ce0', alpha: 0.7 },
      { cx: 0.84, cy: 0.8, radius: 0.48, color: '#0b2d64', alpha: 0.88 },
    ],
    cssPreview:
      'radial-gradient(66% 66% at 26% 72%, rgba(13,71,161,0.92) 0%, transparent 74%), radial-gradient(58% 58% at 76% 28%, rgba(20,184,212,0.78) 0%, transparent 70%), radial-gradient(54% 54% at 50% 48%, rgba(29,108,224,0.72) 0%, transparent 72%), #061121',
    palette: [
      [12, 30, 62],
      [56, 168, 232],
      [38, 206, 218],
      [148, 224, 248],
    ],
    meanLuma: 0.142,
  },
  {
    id: 'preset:jade-ink',
    name: '青黛墨韵',
    subtitle: '松烟黛墨 × 翡翠清光',
    baseColor: '#091718',
    blobs: [
      { cx: 0.2, cy: 0.28, radius: 0.6, color: '#198778', alpha: 0.84 },
      { cx: 0.78, cy: 0.68, radius: 0.62, color: '#2b5f7a', alpha: 0.82 },
      { cx: 0.54, cy: 0.22, radius: 0.5, color: '#69c9a8', alpha: 0.52 },
      { cx: 0.24, cy: 0.82, radius: 0.54, color: '#0e363c', alpha: 0.88 },
    ],
    cssPreview:
      'radial-gradient(62% 62% at 20% 28%, rgba(25,135,120,0.86) 0%, transparent 72%), radial-gradient(64% 64% at 78% 68%, rgba(43,95,122,0.84) 0%, transparent 72%), radial-gradient(52% 52% at 54% 22%, rgba(105,201,168,0.56) 0%, transparent 70%), #091718',
    palette: [
      [16, 40, 44],
      [62, 186, 162],
      [82, 152, 184],
      [164, 228, 206],
    ],
    meanLuma: 0.154,
  },
  {
    id: 'preset:obsidian-gold',
    name: '黑曜鎏金',
    subtitle: '黑曜绒底 × 香槟暖金',
    baseColor: '#121012',
    blobs: [
      { cx: 0.72, cy: 0.28, radius: 0.56, color: '#d49a47', alpha: 0.78 },
      { cx: 0.24, cy: 0.7, radius: 0.6, color: '#7a4d2c', alpha: 0.82 },
      { cx: 0.46, cy: 0.42, radius: 0.48, color: '#e8c47e', alpha: 0.42 },
      { cx: 0.84, cy: 0.82, radius: 0.54, color: '#2b2220', alpha: 0.9 },
    ],
    cssPreview:
      'radial-gradient(58% 58% at 72% 28%, rgba(212,154,71,0.8) 0%, transparent 70%), radial-gradient(62% 62% at 24% 70%, rgba(122,77,44,0.84) 0%, transparent 72%), radial-gradient(50% 50% at 46% 42%, rgba(232,196,126,0.44) 0%, transparent 70%), #121012',
    palette: [
      [34, 26, 22],
      [216, 164, 92],
      [172, 118, 72],
      [242, 212, 152],
    ],
    meanLuma: 0.162,
  },
];

export function getCuratedWallpaperPreset(
  id: string | null | undefined
): CuratedWallpaperPreset | null {
  if (!id) return null;
  return CURATED_WALLPAPER_PRESETS.find((preset) => preset.id === id) ?? null;
}

export function clampFraming(
  raw: Partial<WallpaperFraming> | undefined | null
): WallpaperFraming {
  const focalX =
    typeof raw?.focalX === 'number' && Number.isFinite(raw.focalX)
      ? Math.round(Math.max(0, Math.min(100, raw.focalX)) * 10) / 10
      : DEFAULT_WALLPAPER_FRAMING.focalX;
  const focalY =
    typeof raw?.focalY === 'number' && Number.isFinite(raw.focalY)
      ? Math.round(Math.max(0, Math.min(100, raw.focalY)) * 10) / 10
      : DEFAULT_WALLPAPER_FRAMING.focalY;
  const zoom =
    typeof raw?.zoom === 'number' && Number.isFinite(raw.zoom)
      ? Math.round(
          Math.max(MIN_WALLPAPER_ZOOM, Math.min(MAX_WALLPAPER_ZOOM, raw.zoom)) *
            100
        ) / 100
      : DEFAULT_WALLPAPER_FRAMING.zoom;
  return { focalX, focalY, zoom };
}
