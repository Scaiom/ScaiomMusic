/**
 * Lightweight, zero-conflict reactive persistence layer for F10 Wallpaper Pro enhancements
 * (focal framing, zoom, fluid blend mode, theme accent source, media kind registry,
 * 6 curated art gradient presets, active wallpaper palette bus) + B1 shared window
 * visibility / focus power-guard bus (`document.hidden`, `window.blur/focus`,
 * `scaiom:window-focus`, and optional Tauri native window focus hook).
 */

import { useSyncExternalStore } from 'react';
import {
  buildMonochromePalette,
  buildPaletteFromAccent,
  colorDistSq,
  harmonizePalette,
  rgbToHex,
  type Palette4,
  type RGB,
} from './backdropColorMath.ts';
import {
  canvasToBlobAsync,
  putWallpaperMediaBlob,
  releaseTempCanvas,
  supportsWebpCanvasExport,
  type WallpaperMediaKind,
} from '../services/wallpaperStorage.ts';
import {
  CURATED_WALLPAPER_PRESETS,
  DEFAULT_WALLPAPER_FRAMING,
  MAX_WALLPAPER_ZOOM,
  MIN_WALLPAPER_ZOOM,
  WALLPAPER_ACCENT_SOURCE_OPTIONS,
  WALLPAPER_BLEND_MODE_OPTIONS,
  clampFraming,
  getCuratedWallpaperPreset,
  type CuratedWallpaperPreset,
  type WallpaperAccentSource,
  type WallpaperBlendMode,
  type WallpaperFraming,
} from './wallpaperPresets.ts';

export {
  CURATED_WALLPAPER_PRESETS,
  DEFAULT_WALLPAPER_FRAMING,
  MAX_WALLPAPER_ZOOM,
  MIN_WALLPAPER_ZOOM,
  WALLPAPER_ACCENT_SOURCE_OPTIONS,
  WALLPAPER_BLEND_MODE_OPTIONS,
  clampFraming,
  getCuratedWallpaperPreset,
  type CuratedWallpaperPreset,
  type WallpaperAccentSource,
  type WallpaperBlendMode,
  type WallpaperFraming,
};

export interface WallpaperEnhancementsState {
  blendMode: WallpaperBlendMode;
  accentSource: WallpaperAccentSource;
  framingById: Record<string, WallpaperFraming>;
  mediaKindById: Record<string, WallpaperMediaKind>;
}

export function renderCuratedPresetCanvas(
  preset: CuratedWallpaperPreset,
  width: number,
  height: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = preset.baseColor;
  ctx.fillRect(0, 0, width, height);

  const diag = Math.hypot(width, height);
  for (const blob of preset.blobs) {
    const cx = blob.cx * width;
    const cy = blob.cy * height;
    const r = blob.radius * diag * 0.58;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, hexWithAlpha(blob.color, blob.alpha));
    grad.addColorStop(0.52, hexWithAlpha(blob.color, blob.alpha * 0.42));
    grad.addColorStop(1, hexWithAlpha(blob.color, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  // Subtle diagonal velvet sheen to elevate depth without banding
  const sheen = ctx.createLinearGradient(0, 0, width, height);
  sheen.addColorStop(0, 'rgba(255,255,255,0.06)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, width, height);

  // Inject deterministic integer-hash TPDF micro-grain on full-res exports to eliminate 8-bit Mach banding
  if (width >= 640 && height > 0) {
    try {
      const imageData = ctx.getImageData(0, 0, width, height);
      const data = imageData.data;
      const totalPixels = width * height;
      for (let i = 0; i < totalPixels; i++) {
        let h1 = (i * 0x27d4eb2d + 0x165667b1) | 0;
        h1 = Math.imul(h1 ^ (h1 >>> 15), 0x85ebca6b);
        h1 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35);
        h1 = (h1 ^ (h1 >>> 16)) >>> 0;

        let h2 = (i * 0x9e3779b1 + 0x7f4a7c15) | 0;
        h2 = Math.imul(h2 ^ (h2 >>> 15), 0x85ebca6b);
        h2 = Math.imul(h2 ^ (h2 >>> 13), 0xc2b2ae35);
        h2 = (h2 ^ (h2 >>> 16)) >>> 0;

        const r1 = (h1 & 0xffff) / 65535;
        const r2 = (h2 & 0xffff) / 65535;
        const grain = (r1 - r2) * 1.35;

        const r3 = ((h1 >>> 16) & 0xffff) / 65535;
        const r4 = ((h2 >>> 16) & 0xffff) / 65535;
        const chromaShift = (r3 - r4) * 0.25;

        const offset = i * 4;
        data[offset] = Math.max(
          0,
          Math.min(255, Math.round(data[offset] + grain + chromaShift))
        );
        data[offset + 1] = Math.max(
          0,
          Math.min(255, Math.round(data[offset + 1] + grain))
        );
        data[offset + 2] = Math.max(
          0,
          Math.min(255, Math.round(data[offset + 2] + grain - chromaShift))
        );
      }
      ctx.putImageData(imageData, 0, 0);
    } catch {
      // Ignore if mocked 2D context lacks pixel readback
    }
  }

  return canvas;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export async function generateAndStoreCuratedPreset(
  preset: CuratedWallpaperPreset
): Promise<{ thumbUrl: string }> {
  let fullCanvas: HTMLCanvasElement | null = null;
  let thumbCanvas: HTMLCanvasElement | null = null;
  try {
    fullCanvas = renderCuratedPresetCanvas(preset, 1600, 900);
    thumbCanvas = renderCuratedPresetCanvas(preset, 320, 180);
    const mime = supportsWebpCanvasExport() ? 'image/webp' : 'image/jpeg';
    const thumbUrl = thumbCanvas.toDataURL(mime, 0.84);
    releaseTempCanvas(thumbCanvas);
    thumbCanvas = null;

    const blob = await canvasToBlobAsync(fullCanvas, mime, 0.94);
    releaseTempCanvas(fullCanvas);
    fullCanvas = null;

    await putWallpaperMediaBlob({
      id: preset.id,
      mediaKind: 'preset',
      mimeType: mime,
      blob,
      width: 1600,
      height: 900,
      sizeBytes: blob.size,
      updatedAt: Date.now(),
    });
    setWallpaperMediaKind(preset.id, 'preset');
    return { thumbUrl };
  } finally {
    releaseTempCanvas(thumbCanvas);
    releaseTempCanvas(fullCanvas);
  }
}

// ---------------------------------------------------------------------------
// Persisted Wallpaper Enhancements Store (localStorage + useSyncExternalStore)
// ---------------------------------------------------------------------------

const ENHANCEMENTS_STORAGE_KEY = 'scaiom:wallpaper-enhancements-v1';
const VALID_BLEND_MODES = new Set<WallpaperBlendMode>([
  'normal',
  'screen',
  'soft-light',
  'overlay',
]);
const VALID_ACCENT_SOURCES = new Set<WallpaperAccentSource>([
  'album',
  'wallpaper',
  'blend',
]);
const VALID_MEDIA_KINDS = new Set<WallpaperMediaKind>([
  'image',
  'animated',
  'video',
  'preset',
]);

function loadEnhancementsFromStorage(): WallpaperEnhancementsState {
  const fallback: WallpaperEnhancementsState = {
    blendMode: 'normal',
    accentSource: 'album',
    framingById: {},
    mediaKindById: {},
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(ENHANCEMENTS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<WallpaperEnhancementsState>;
    const blendMode =
      typeof parsed.blendMode === 'string' &&
      VALID_BLEND_MODES.has(parsed.blendMode as WallpaperBlendMode)
        ? (parsed.blendMode as WallpaperBlendMode)
        : 'normal';
    const accentSource =
      typeof parsed.accentSource === 'string' &&
      VALID_ACCENT_SOURCES.has(parsed.accentSource as WallpaperAccentSource)
        ? (parsed.accentSource as WallpaperAccentSource)
        : 'album';

    const framingById: Record<string, WallpaperFraming> = {};
    if (parsed.framingById && typeof parsed.framingById === 'object') {
      for (const [id, value] of Object.entries(parsed.framingById)) {
        if (id && value && typeof value === 'object') {
          framingById[id] = clampFraming(value);
        }
      }
    }

    const mediaKindById: Record<string, WallpaperMediaKind> = {};
    if (parsed.mediaKindById && typeof parsed.mediaKindById === 'object') {
      for (const [id, kind] of Object.entries(parsed.mediaKindById)) {
        if (
          id &&
          typeof kind === 'string' &&
          VALID_MEDIA_KINDS.has(kind as WallpaperMediaKind)
        ) {
          mediaKindById[id] = kind as WallpaperMediaKind;
        }
      }
    }

    return { blendMode, accentSource, framingById, mediaKindById };
  } catch {
    return fallback;
  }
}

let enhancementsState: WallpaperEnhancementsState = loadEnhancementsFromStorage();
const enhancementListeners = new Set<() => void>();

function saveEnhancementsToStorage(next: WallpaperEnhancementsState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ENHANCEMENTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

function commitEnhancements(next: WallpaperEnhancementsState): void {
  enhancementsState = next;
  saveEnhancementsToStorage(next);
  for (const listener of enhancementListeners) {
    listener();
  }
}

export function getWallpaperEnhancements(): WallpaperEnhancementsState {
  return enhancementsState;
}

export function subscribeWallpaperEnhancements(listener: () => void): () => void {
  enhancementListeners.add(listener);
  return () => {
    enhancementListeners.delete(listener);
  };
}

export function useWallpaperEnhancements(): WallpaperEnhancementsState {
  return useSyncExternalStore(
    subscribeWallpaperEnhancements,
    getWallpaperEnhancements,
    getWallpaperEnhancements
  );
}

export function getWallpaperFraming(id: string | null | undefined): WallpaperFraming {
  if (!id) return DEFAULT_WALLPAPER_FRAMING;
  return enhancementsState.framingById[id] ?? DEFAULT_WALLPAPER_FRAMING;
}

export function getWallpaperMediaKind(
  id: string | null | undefined
): WallpaperMediaKind {
  if (!id) return 'image';
  if (id.startsWith('preset:')) return 'preset';
  return enhancementsState.mediaKindById[id] ?? 'image';
}

export function setWallpaperBlendMode(blendMode: WallpaperBlendMode): void {
  if (!VALID_BLEND_MODES.has(blendMode) || enhancementsState.blendMode === blendMode) {
    return;
  }
  commitEnhancements({ ...enhancementsState, blendMode });
}

export function setWallpaperAccentSource(
  accentSource: WallpaperAccentSource
): void {
  if (
    !VALID_ACCENT_SOURCES.has(accentSource) ||
    enhancementsState.accentSource === accentSource
  ) {
    return;
  }
  commitEnhancements({ ...enhancementsState, accentSource });
}

export function setWallpaperFraming(
  id: string,
  patch: Partial<WallpaperFraming>
): void {
  if (!id) return;
  const current = enhancementsState.framingById[id] ?? DEFAULT_WALLPAPER_FRAMING;
  const nextFraming = clampFraming({ ...current, ...patch });
  if (
    current.focalX === nextFraming.focalX &&
    current.focalY === nextFraming.focalY &&
    current.zoom === nextFraming.zoom
  ) {
    return;
  }
  commitEnhancements({
    ...enhancementsState,
    framingById: {
      ...enhancementsState.framingById,
      [id]: nextFraming,
    },
  });
}

export function resetWallpaperFraming(id: string): void {
  if (!id || !(id in enhancementsState.framingById)) return;
  const nextFramingMap = { ...enhancementsState.framingById };
  delete nextFramingMap[id];
  commitEnhancements({
    ...enhancementsState,
    framingById: nextFramingMap,
  });
}

export function setWallpaperMediaKind(
  id: string,
  mediaKind: WallpaperMediaKind
): void {
  if (!id || !VALID_MEDIA_KINDS.has(mediaKind)) return;
  if (enhancementsState.mediaKindById[id] === mediaKind) return;
  commitEnhancements({
    ...enhancementsState,
    mediaKindById: {
      ...enhancementsState.mediaKindById,
      [id]: mediaKind,
    },
  });
}

export function removeWallpaperEnhancementEntry(id: string): void {
  if (!id) return;
  for (const key of Array.from(extractedWallpaperMetricsCache.keys())) {
    if (key === `wp:${id}` || key.startsWith(`wp:${id}|`)) {
      extractedWallpaperMetricsCache.delete(key);
    }
  }
  if (
    activeWallpaperPaletteState.wallpaperId === id ||
    inFlightPaletteWallpaperId === id
  ) {
    paletteExtractionSeq += 1;
    if (inFlightPaletteWallpaperId === id) {
      inFlightPaletteWallpaperId = null;
    }
    if (activeWallpaperPaletteState.wallpaperId === id) {
      setActiveWallpaperPalette(EMPTY_WALLPAPER_PALETTE_STATE);
    }
  }

  const hasFraming = id in enhancementsState.framingById;
  const hasKind = id in enhancementsState.mediaKindById;
  if (!hasFraming && !hasKind) return;
  const nextFraming = { ...enhancementsState.framingById };
  const nextKinds = { ...enhancementsState.mediaKindById };
  delete nextFraming[id];
  delete nextKinds[id];
  commitEnhancements({
    ...enhancementsState,
    framingById: nextFraming,
    mediaKindById: nextKinds,
  });
}

export function clearWallpaperEnhancementEntries(): void {
  paletteExtractionSeq += 1;
  inFlightPaletteWallpaperId = null;
  extractedWallpaperMetricsCache.clear();
  setActiveWallpaperPalette(EMPTY_WALLPAPER_PALETTE_STATE);
  commitEnhancements({
    ...enhancementsState,
    framingById: {},
    mediaKindById: {},
  });
}

export function resetWallpaperEnhancementControls(activeId?: string | null): void {
  const nextFraming = { ...enhancementsState.framingById };
  if (activeId) {
    delete nextFraming[activeId];
  }
  commitEnhancements({
    ...enhancementsState,
    blendMode: 'normal',
    accentSource: 'album',
    framingById: nextFraming,
  });
}

// ---------------------------------------------------------------------------
// Unified Wallpaper Optics Math & Pure-Fluid Normalized Calibration
// ---------------------------------------------------------------------------

export const WALLPAPER_TUNING_DEFAULTS = {
  blurPx: 10,
  brightness: 78,
  saturate: 110,
  gradientOpacity: 58,
  blendMode: 'normal' as WallpaperBlendMode,
  accentSource: 'album' as WallpaperAccentSource,
} as const;

export interface WallpaperTuningSnapshot {
  blurPx: number;
  brightness: number;
  saturate: number;
  gradientOpacity: number;
  blendMode: WallpaperBlendMode;
  accentSource: WallpaperAccentSource;
}

export interface CustomWallpaperTuningPreset extends WallpaperTuningSnapshot {
  id: string;
  name: string;
  createdAt: number;
}

export interface PureFluidTuningStyle {
  opacity: number;
  filter: string;
  brightnessRatio: number;
  saturateRatio: number;
  contrastRatio: number;
  isNeutral: boolean;
}

export const MAX_CUSTOM_WALLPAPER_TUNING_PRESETS = 12;
export const MAX_CUSTOM_WALLPAPER_TUNING_PRESET_NAME_LEN = 20;
export const CUSTOM_TUNING_PRESETS_STORAGE_KEY =
  'scaiom:wallpaper-tuning-presets-v1';

/**
 * Continuous, jump-free overscan multiplier applied identically to live CSS-filtered
 * wallpapers, offscreen-baked bitmaps, and the 16:9 studio preview so blur edge bleed
 * stays hidden while swapping from live preview to baked bitmap causes 0.000% zoom jump.
 *
 * 0px -> 1.000, 10px -> 1.030, 20px -> 1.060, 40px -> 1.120
 */
export function computeWallpaperBlurEdgeMargin(blurPx: number): number {
  const safeBlur =
    typeof blurPx === 'number' && Number.isFinite(blurPx)
      ? Math.max(0, Math.min(40, blurPx))
      : 0;
  if (safeBlur <= 0) return 1;
  return Math.round((1 + safeBlur * 0.003) * 1000) / 1000;
}

/**
 * Normalized real-time calibration for pure album-fluid mode (when no custom wallpaper
 * image is active). At defaults (brightness=78, saturate=110, gradientOpacity=58) this
 * resolves strictly to `opacity: 1` and `filter: 'none'` (zero overhead / identical look).
 * Adjusting sliders or ambience presets smoothly modulates luminance, chroma & density.
 */
export function computePureFluidTuningStyle(params: {
  brightness: number;
  saturate: number;
  gradientOpacity: number;
}): PureFluidTuningStyle {
  const safeBright =
    typeof params.brightness === 'number' && Number.isFinite(params.brightness)
      ? Math.max(25, Math.min(130, params.brightness))
      : WALLPAPER_TUNING_DEFAULTS.brightness;
  const safeSat =
    typeof params.saturate === 'number' && Number.isFinite(params.saturate)
      ? Math.max(0, Math.min(160, params.saturate))
      : WALLPAPER_TUNING_DEFAULTS.saturate;
  const safeGrad =
    typeof params.gradientOpacity === 'number' &&
    Number.isFinite(params.gradientOpacity)
      ? Math.max(0, Math.min(100, params.gradientOpacity))
      : WALLPAPER_TUNING_DEFAULTS.gradientOpacity;

  const defBright = WALLPAPER_TUNING_DEFAULTS.brightness; // 78
  const defSat = WALLPAPER_TUNING_DEFAULTS.saturate; // 110
  const defGrad = WALLPAPER_TUNING_DEFAULTS.gradientOpacity; // 58

  const opacity =
    safeGrad <= defGrad
      ? Math.round((safeGrad / defGrad) * 1000) / 1000
      : 1;
  const aboveGrad = safeGrad > defGrad ? (safeGrad - defGrad) / (100 - defGrad) : 0;

  let brightnessRatio = 1;
  if (safeBright < defBright) {
    const t = (safeBright - 25) / (defBright - 25);
    brightnessRatio = 0.42 + t * 0.58;
  } else if (safeBright > defBright) {
    const t = (safeBright - defBright) / (130 - defBright);
    brightnessRatio = 1 + t * 0.42;
  }

  let baseSatRatio = 1;
  if (safeSat < defSat) {
    baseSatRatio = safeSat / defSat;
  } else if (safeSat > defSat) {
    const t = (safeSat - defSat) / (160 - defSat);
    baseSatRatio = 1 + t * 0.5;
  }

  const saturateRatio = Math.min(1.85, baseSatRatio * (1 + aboveGrad * 0.28));
  const contrastRatio = 1 + aboveGrad * 0.14;

  const roundedBright = Math.round(brightnessRatio * 1000) / 1000;
  const roundedSat = Math.round(saturateRatio * 1000) / 1000;
  const roundedContrast = Math.round(contrastRatio * 1000) / 1000;

  const filterParts: string[] = [];
  if (Math.abs(roundedBright - 1) > 0.005) {
    filterParts.push(`brightness(${roundedBright.toFixed(3)})`);
  }
  if (Math.abs(roundedSat - 1) > 0.005) {
    filterParts.push(`saturate(${roundedSat.toFixed(3)})`);
  }
  if (Math.abs(roundedContrast - 1) > 0.005) {
    filterParts.push(`contrast(${roundedContrast.toFixed(3)})`);
  }

  const filter = filterParts.length > 0 ? filterParts.join(' ') : 'none';
  const isNeutral = filter === 'none' && Math.abs(opacity - 1) <= 0.001;

  return {
    opacity,
    filter,
    brightnessRatio: roundedBright,
    saturateRatio: roundedSat,
    contrastRatio: roundedContrast,
    isNeutral,
  };
}

// ---------------------------------------------------------------------------
// Persisted Custom Wallpaper Tuning Presets Store
// ---------------------------------------------------------------------------

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function normalizeWallpaperTuningPresetName(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, MAX_CUSTOM_WALLPAPER_TUNING_PRESET_NAME_LEN);
}

export function clampWallpaperTuningValues(
  raw: Partial<WallpaperTuningSnapshot> | null | undefined
): WallpaperTuningSnapshot {
  const blurPx = clampInt(raw?.blurPx, 0, 40, WALLPAPER_TUNING_DEFAULTS.blurPx);
  const brightness = clampInt(
    raw?.brightness,
    25,
    130,
    WALLPAPER_TUNING_DEFAULTS.brightness
  );
  const saturate = clampInt(
    raw?.saturate,
    0,
    160,
    WALLPAPER_TUNING_DEFAULTS.saturate
  );
  const gradientOpacity = clampInt(
    raw?.gradientOpacity,
    0,
    100,
    WALLPAPER_TUNING_DEFAULTS.gradientOpacity
  );
  const blendMode =
    typeof raw?.blendMode === 'string' &&
    VALID_BLEND_MODES.has(raw.blendMode as WallpaperBlendMode)
      ? (raw.blendMode as WallpaperBlendMode)
      : WALLPAPER_TUNING_DEFAULTS.blendMode;
  const accentSource =
    typeof raw?.accentSource === 'string' &&
    VALID_ACCENT_SOURCES.has(raw.accentSource as WallpaperAccentSource)
      ? (raw.accentSource as WallpaperAccentSource)
      : WALLPAPER_TUNING_DEFAULTS.accentSource;

  return {
    blurPx,
    brightness,
    saturate,
    gradientOpacity,
    blendMode,
    accentSource,
  };
}

export function isWallpaperTuningMatchingPreset(
  current: WallpaperTuningSnapshot,
  preset: CustomWallpaperTuningPreset
): boolean {
  return (
    current.blurPx === preset.blurPx &&
    current.brightness === preset.brightness &&
    current.saturate === preset.saturate &&
    current.gradientOpacity === preset.gradientOpacity &&
    current.blendMode === preset.blendMode &&
    current.accentSource === preset.accentSource
  );
}

export function isWallpaperTuningSectionModified(
  current: Pick<
    WallpaperTuningSnapshot,
    'blurPx' | 'brightness' | 'saturate' | 'gradientOpacity' | 'blendMode'
  >
): boolean {
  return (
    current.blurPx !== WALLPAPER_TUNING_DEFAULTS.blurPx ||
    current.brightness !== WALLPAPER_TUNING_DEFAULTS.brightness ||
    current.saturate !== WALLPAPER_TUNING_DEFAULTS.saturate ||
    current.gradientOpacity !== WALLPAPER_TUNING_DEFAULTS.gradientOpacity ||
    current.blendMode !== WALLPAPER_TUNING_DEFAULTS.blendMode
  );
}

let customTuningPresetsStorageOverride: Storage | null = null;

function getSafeLocalStorage(): Storage | null {
  if (customTuningPresetsStorageOverride) {
    return customTuningPresetsStorageOverride;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

/**
 * Internal test seam to inject an in-memory Storage backend in Node unit tests
 * without touching Node's unconfigured `globalThis.localStorage` getter.
 */
export function setCustomWallpaperTuningPresetsStorageForTest(
  storage: Storage | null
): void {
  customTuningPresetsStorageOverride = storage;
  customTuningPresetsState = loadCustomTuningPresetsFromStorage();
  for (const listener of customTuningPresetListeners) {
    listener();
  }
}

export function parseCustomWallpaperTuningPresets(
  raw: string | null | undefined
): CustomWallpaperTuningPreset[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const result: CustomWallpaperTuningPreset[] = [];

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Partial<CustomWallpaperTuningPreset>;
      const cleanName = normalizeWallpaperTuningPresetName(
        typeof obj.name === 'string' ? obj.name : ''
      );
      if (!cleanName) continue;
      const nameKey = cleanName.toLowerCase();
      if (seenNames.has(nameKey)) continue;

      const rawId =
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim()
          : `wtp_${result.length}_${Date.now()}`;
      const id = seenIds.has(rawId) ? `${rawId}_${result.length}` : rawId;

      seenIds.add(id);
      seenNames.add(nameKey);

      const clamped = clampWallpaperTuningValues(obj);
      const createdAt =
        typeof obj.createdAt === 'number' &&
        Number.isFinite(obj.createdAt) &&
        obj.createdAt > 0
          ? Math.round(obj.createdAt)
          : Date.now();

      result.push({
        id,
        name: cleanName,
        ...clamped,
        createdAt,
      });

      if (result.length >= MAX_CUSTOM_WALLPAPER_TUNING_PRESETS) break;
    }

    return result;
  } catch {
    return [];
  }
}

function loadCustomTuningPresetsFromStorage(): CustomWallpaperTuningPreset[] {
  const storage = getSafeLocalStorage();
  if (!storage) return [];
  try {
    return parseCustomWallpaperTuningPresets(
      storage.getItem(CUSTOM_TUNING_PRESETS_STORAGE_KEY)
    );
  } catch {
    return [];
  }
}

function saveCustomTuningPresetsToStorage(
  presets: CustomWallpaperTuningPreset[]
): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(CUSTOM_TUNING_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // ignore storage quota errors
  }
}

let customTuningPresetsState: CustomWallpaperTuningPreset[] =
  loadCustomTuningPresetsFromStorage();
const customTuningPresetListeners = new Set<() => void>();

function commitCustomTuningPresets(next: CustomWallpaperTuningPreset[]): void {
  customTuningPresetsState = next;
  saveCustomTuningPresetsToStorage(next);
  for (const listener of customTuningPresetListeners) {
    listener();
  }
}

export function getCustomWallpaperTuningPresets(): CustomWallpaperTuningPreset[] {
  return customTuningPresetsState;
}

export function subscribeCustomWallpaperTuningPresets(
  listener: () => void
): () => void {
  customTuningPresetListeners.add(listener);
  return () => {
    customTuningPresetListeners.delete(listener);
  };
}

export function useCustomWallpaperTuningPresets(): CustomWallpaperTuningPreset[] {
  return useSyncExternalStore(
    subscribeCustomWallpaperTuningPresets,
    getCustomWallpaperTuningPresets,
    getCustomWallpaperTuningPresets
  );
}

export function reloadCustomWallpaperTuningPresetsFromStorage(): CustomWallpaperTuningPreset[] {
  customTuningPresetsState = loadCustomTuningPresetsFromStorage();
  for (const listener of customTuningPresetListeners) {
    listener();
  }
  return customTuningPresetsState;
}

export function saveCustomWallpaperTuningPreset(
  input: { name: string } & Partial<WallpaperTuningSnapshot>
): { preset: CustomWallpaperTuningPreset; updatedExisting: boolean } | null {
  const cleanName = normalizeWallpaperTuningPresetName(input.name);
  if (!cleanName) return null;

  const clamped = clampWallpaperTuningValues(input);
  const now = Date.now();
  const nameKey = cleanName.toLowerCase();
  const existingIdx = customTuningPresetsState.findIndex(
    (item) => item.name.toLowerCase() === nameKey
  );

  if (existingIdx >= 0) {
    const existing = customTuningPresetsState[existingIdx];
    const updated: CustomWallpaperTuningPreset = {
      ...existing,
      name: cleanName,
      ...clamped,
      createdAt: now,
    };
    const next = customTuningPresetsState.slice();
    next[existingIdx] = updated;
    commitCustomTuningPresets(next);
    return { preset: updated, updatedExisting: true };
  }

  const created: CustomWallpaperTuningPreset = {
    id: `wtp_${now}_${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName,
    ...clamped,
    createdAt: now,
  };

  let next = [...customTuningPresetsState, created];
  if (next.length > MAX_CUSTOM_WALLPAPER_TUNING_PRESETS) {
    // Evict the oldest preset(s) by createdAt so the newest saved presets always fit
    let oldestIdx = 0;
    for (let i = 1; i < next.length - 1; i++) {
      if (next[i].createdAt < next[oldestIdx].createdAt) {
        oldestIdx = i;
      }
    }
    next = next.filter((_, idx) => idx !== oldestIdx);
  }

  commitCustomTuningPresets(next);
  return { preset: created, updatedExisting: false };
}

export function deleteCustomWallpaperTuningPreset(id: string): boolean {
  if (!id) return false;
  const next = customTuningPresetsState.filter((item) => item.id !== id);
  if (next.length === customTuningPresetsState.length) return false;
  commitCustomTuningPresets(next);
  return true;
}

export function clearCustomWallpaperTuningPresets(): void {
  if (customTuningPresetsState.length === 0) {
    saveCustomTuningPresetsToStorage([]);
    return;
  }
  commitCustomTuningPresets([]);
}

// ---------------------------------------------------------------------------
// Verified Alpha-Weighted Wallpaper Palette & Composite Luminance Extraction
// ---------------------------------------------------------------------------

const DARK_SURFACE_BASE_RGB: RGB = [11, 14, 22]; // #0b0e16
const LIGHT_SURFACE_BASE_RGB: RGB = [238, 241, 247]; // #eef1f7

function srgbByteToLinear(channel: number): number {
  const n = Math.max(0, Math.min(1, channel / 255));
  return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
}

function srgbRelativeLuminance([r, g, b]: RGB): number {
  return (
    0.2126 * srgbByteToLinear(r) +
    0.7152 * srgbByteToLinear(g) +
    0.0722 * srgbByteToLinear(b)
  );
}

export interface ExtractedWallpaperVisualMetrics {
  /** Extracted 4-color palette, or null if transparent (<1% opaque) so caller falls back to album palette */
  palette: Palette4 | null;
  /** Composite relative luminance [0..1] over dark surface (#0b0e16) */
  darkMeanLuma: number;
  /** Composite relative luminance [0..1] over light surface (#eef1f7) */
  lightMeanLuma: number;
  /** Default composite luminance (dark surface) */
  meanLuma: number;
  /** Spatial-weighted average alpha coverage [0..1] */
  opaqueRatio: number;
}

/**
 * Pure RGBA pixel analyzer with continuous alpha weighting and dual-theme screen-composite
 * relative luminance calculation. Returns `palette: null` when opaque coverage < 1%.
 */
export function analyzeWallpaperRgbaSamples(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  darkBaseRgb: RGB = DARK_SURFACE_BASE_RGB,
  lightBaseRgb: RGB = LIGHT_SURFACE_BASE_RGB
): ExtractedWallpaperVisualMetrics {
  const fallbackDarkLuma = srgbRelativeLuminance(darkBaseRgb);
  const fallbackLightLuma = srgbRelativeLuminance(lightBaseRgb);
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return {
      palette: null,
      darkMeanLuma: fallbackDarkLuma,
      lightMeanLuma: fallbackLightLuma,
      meanLuma: fallbackDarkLuma,
      opaqueRatio: 0,
    };
  }

  const buckets = new Map<
    number,
    {
      r: number;
      g: number;
      b: number;
      weightSum: number;
      score: number;
      satSum: number;
    }
  >();

  let spatialWeightSum = 0;
  let opaqueWeightSum = 0;
  let darkCompositeLumaSum = 0;
  let lightCompositeLumaSum = 0;

  let colorWeightSum = 0;
  let chromaticWeight = 0;
  let weightedSatSum = 0;
  let weightedLumaSum = 0;
  let weightedWarmBiasSum = 0;

  for (let y = 0; y < height; y++) {
    const dy = ((y + 0.5) / height) * 2 - 1;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const alpha = Math.max(0, Math.min(1, data[idx + 3] / 255));

      const dx = ((x + 0.5) / width) * 2 - 1;
      const radialSq = dx * dx + dy * dy;
      const spatialW = 0.5 + 1.0 * Math.exp(-radialSq * 1.65);

      spatialWeightSum += spatialW;
      opaqueWeightSum += spatialW * alpha;

      const invAlpha = 1 - alpha;
      const darkComp: RGB = [
        r * alpha + darkBaseRgb[0] * invAlpha,
        g * alpha + darkBaseRgb[1] * invAlpha,
        b * alpha + darkBaseRgb[2] * invAlpha,
      ];
      const lightComp: RGB = [
        r * alpha + lightBaseRgb[0] * invAlpha,
        g * alpha + lightBaseRgb[1] * invAlpha,
        b * alpha + lightBaseRgb[2] * invAlpha,
      ];
      darkCompositeLumaSum += srgbRelativeLuminance(darkComp) * spatialW;
      lightCompositeLumaSum += srgbRelativeLuminance(lightComp) * spatialW;

      if (alpha < 0.02) continue;

      const w = spatialW * alpha;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const luma = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const sat = max === 0 ? 0 : (max - min) / max;

      colorWeightSum += w;
      weightedSatSum += sat * w;
      weightedLumaSum += luma * w;
      weightedWarmBiasSum += (r - b) * w;

      if (sat > 0.15 && luma > 0.08 && luma < 0.94) {
        chromaticWeight += w;
      }

      if (luma < 0.05 || luma > 0.96) continue;

      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const chromaBoost = sat > 0.12 ? sat * 2.4 : sat * 0.45;
      const lumaBalance = (1 - Math.abs(luma - 0.48)) * 0.85;
      const score = w * (1 + chromaBoost + lumaBalance);

      const bucket = buckets.get(key);
      if (bucket) {
        bucket.r += r * w;
        bucket.g += g * w;
        bucket.b += b * w;
        bucket.weightSum += w;
        bucket.score += score;
        bucket.satSum += sat * w;
      } else {
        buckets.set(key, {
          r: r * w,
          g: g * w,
          b: b * w,
          weightSum: w,
          score,
          satSum: sat * w,
        });
      }
    }
  }

  const opaqueRatio =
    spatialWeightSum > 0 ? opaqueWeightSum / spatialWeightSum : 0;
  const darkMeanLuma =
    spatialWeightSum > 0
      ? darkCompositeLumaSum / spatialWeightSum
      : fallbackDarkLuma;
  const lightMeanLuma =
    spatialWeightSum > 0
      ? lightCompositeLumaSum / spatialWeightSum
      : fallbackLightLuma;

  // Fully or near-fully transparent PNG (<1% opaque coverage) -> null palette falls back to album color
  if (opaqueRatio < 0.01 || colorWeightSum <= 0) {
    return {
      palette: null,
      darkMeanLuma,
      lightMeanLuma,
      meanLuma: darkMeanLuma,
      opaqueRatio,
    };
  }

  const avgSat = weightedSatSum / colorWeightSum;
  const avgLuma = weightedLumaSum / colorWeightSum;
  const avgWarmBias = weightedWarmBiasSum / colorWeightSum;
  const chromaticRatio = chromaticWeight / colorWeightSum;

  const candidates = Array.from(buckets.values())
    .map((b) => ({
      rgb: [
        Math.round(b.r / b.weightSum),
        Math.round(b.g / b.weightSum),
        Math.round(b.b / b.weightSum),
      ] as RGB,
      score: b.score,
      sat: b.satSum / b.weightSum,
    }))
    .sort((a, b) => b.score - a.score);

  if (candidates.length === 0) {
    return {
      palette: buildMonochromePalette(avgLuma, avgWarmBias),
      darkMeanLuma,
      lightMeanLuma,
      meanLuma: darkMeanLuma,
      opaqueRatio,
    };
  }

  const peakSat = candidates
    .slice(0, Math.min(8, candidates.length))
    .reduce((acc, item) => Math.max(acc, item.sat), 0);

  if (chromaticRatio < 0.08 && avgSat < 0.09 && peakSat < 0.14) {
    return {
      palette: buildMonochromePalette(avgLuma, avgWarmBias),
      darkMeanLuma,
      lightMeanLuma,
      meanLuma: darkMeanLuma,
      opaqueRatio,
    };
  }

  const isLowChromaImage = chromaticRatio < 0.16 && avgSat < 0.14;
  const picked: RGB[] = [candidates[0].rgb];
  const minSeparation = isLowChromaImage ? 1800 : 3200;

  for (const c of candidates) {
    if (picked.length >= 4) break;
    if (picked.every((p) => colorDistSq(p, c.rgb) > minSeparation)) {
      picked.push(c.rgb);
    }
  }

  const derived = isLowChromaImage
    ? buildMonochromePalette(avgLuma, avgWarmBias)
    : buildPaletteFromAccent(rgbToHex(picked[0]));
  while (picked.length < 4) {
    picked.push(derived[picked.length]);
  }

  picked.sort((a, b) => {
    const la = a[0] * 0.299 + a[1] * 0.587 + a[2] * 0.114;
    const lb = b[0] * 0.299 + b[1] * 0.587 + b[2] * 0.114;
    return la - lb;
  });

  return {
    palette: harmonizePalette(picked as Palette4, isLowChromaImage),
    darkMeanLuma,
    lightMeanLuma,
    meanLuma: darkMeanLuma,
    opaqueRatio,
  };
}

const extractedWallpaperMetricsCache = new Map<
  string,
  ExtractedWallpaperVisualMetrics
>();

async function decodeWallpaperSamplePixels(
  src: string,
  sampleSize = 48
): Promise<{ data: Uint8ClampedArray; width: number; height: number } | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }

  const isLocal =
    src.startsWith('data:') || src.startsWith('blob:') || src.startsWith('/');

  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const el = new Image();
    if (!isLocal) {
      el.crossOrigin = 'anonymous';
    }
    el.decoding = 'async';

    let settled = false;
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve(null);
          }, 6000)
        : 0;

    el.onload = () => {
      if (settled) return;
      settled = true;
      if (timer && typeof window !== 'undefined') window.clearTimeout(timer);
      const nw = el.naturalWidth || el.width;
      const nh = el.naturalHeight || el.height;
      resolve(nw > 0 && nh > 0 ? el : null);
    };

    el.onerror = () => {
      if (settled) return;
      settled = true;
      if (timer && typeof window !== 'undefined') window.clearTimeout(timer);
      resolve(null);
    };

    el.src = src;
  });

  if (!img) return null;

  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = document.createElement('canvas');
    canvas.width = sampleSize;
    canvas.height = sampleSize;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, sampleSize, sampleSize);
    ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
    const imageData = ctx.getImageData(0, 0, sampleSize, sampleSize);
    return {
      data: imageData.data,
      width: sampleSize,
      height: sampleSize,
    };
  } catch {
    return null;
  } finally {
    releaseTempCanvas(canvas);
  }
}

export async function extractWallpaperVisualMetrics(
  sourceUrl: string,
  cacheKey?: string,
  customPixelDecoder?: (
    src: string
  ) => Promise<{ data: Uint8ClampedArray | Uint8Array; width: number; height: number } | null>
): Promise<ExtractedWallpaperVisualMetrics | null> {
  const trimmed = sourceUrl.trim();
  if (!trimmed) return null;

  const key = (cacheKey || trimmed).trim();
  if (!customPixelDecoder) {
    const hit = extractedWallpaperMetricsCache.get(key);
    if (hit) return hit;
  }

  const decoder = customPixelDecoder ?? decodeWallpaperSamplePixels;
  const decoded = await decoder(trimmed);
  if (!decoded) {
    // Verified decode failed -> return null (NEVER cache or return DEFAULT_DARK_PALETTE)
    return null;
  }

  const metrics = analyzeWallpaperRgbaSamples(
    decoded.data,
    decoded.width,
    decoded.height
  );

  if (!customPixelDecoder) {
    extractedWallpaperMetricsCache.set(key, metrics);
    while (extractedWallpaperMetricsCache.size > 32) {
      const oldest = extractedWallpaperMetricsCache.keys().next().value;
      if (oldest === undefined) break;
      extractedWallpaperMetricsCache.delete(oldest);
    }
  }

  return metrics;
}

// ---------------------------------------------------------------------------
// Active Wallpaper Palette Bus (feeds LyricifyBackground root accent sync)
// ---------------------------------------------------------------------------

export interface ActiveWallpaperPaletteState {
  wallpaperId: string | null;
  palette: Palette4 | null;
  meanLuma: number | null;
  darkMeanLuma: number | null;
  lightMeanLuma: number | null;
  opaqueRatio: number | null;
}

const EMPTY_WALLPAPER_PALETTE_STATE: ActiveWallpaperPaletteState = {
  wallpaperId: null,
  palette: null,
  meanLuma: null,
  darkMeanLuma: null,
  lightMeanLuma: null,
  opaqueRatio: null,
};

let activeWallpaperPaletteState: ActiveWallpaperPaletteState =
  EMPTY_WALLPAPER_PALETTE_STATE;
const wallpaperPaletteListeners = new Set<() => void>();
let paletteExtractionSeq = 0;
let inFlightPaletteWallpaperId: string | null = null;

export function getActiveWallpaperPaletteSnapshot(): ActiveWallpaperPaletteState {
  return activeWallpaperPaletteState;
}

export function subscribeActiveWallpaperPalette(listener: () => void): () => void {
  wallpaperPaletteListeners.add(listener);
  return () => {
    wallpaperPaletteListeners.delete(listener);
  };
}

export function useActiveWallpaperPalette(): ActiveWallpaperPaletteState {
  return useSyncExternalStore(
    subscribeActiveWallpaperPalette,
    getActiveWallpaperPaletteSnapshot,
    getActiveWallpaperPaletteSnapshot
  );
}

function setActiveWallpaperPalette(next: ActiveWallpaperPaletteState): void {
  if (
    activeWallpaperPaletteState.wallpaperId === next.wallpaperId &&
    activeWallpaperPaletteState.palette === next.palette &&
    activeWallpaperPaletteState.meanLuma === next.meanLuma &&
    activeWallpaperPaletteState.darkMeanLuma === next.darkMeanLuma &&
    activeWallpaperPaletteState.lightMeanLuma === next.lightMeanLuma &&
    activeWallpaperPaletteState.opaqueRatio === next.opaqueRatio
  ) {
    return;
  }
  activeWallpaperPaletteState = next;
  for (const listener of wallpaperPaletteListeners) {
    listener();
  }
}

export async function syncWallpaperAccentPalette(
  wallpaperId: string | null,
  sourceUrl: string,
  customPixelDecoder?: (
    src: string
  ) => Promise<{ data: Uint8ClampedArray | Uint8Array; width: number; height: number } | null>
): Promise<void> {
  // Always increment sequence at entry so disabling wallpaper or selecting a preset
  // immediately invalidates any in-flight async custom wallpaper extraction!
  const seq = ++paletteExtractionSeq;
  inFlightPaletteWallpaperId = null;

  if (!wallpaperId) {
    setActiveWallpaperPalette(EMPTY_WALLPAPER_PALETTE_STATE);
    return;
  }

  const preset = getCuratedWallpaperPreset(wallpaperId);
  if (preset) {
    setActiveWallpaperPalette({
      wallpaperId,
      palette: preset.palette,
      meanLuma: preset.meanLuma,
      darkMeanLuma: preset.meanLuma,
      lightMeanLuma: preset.meanLuma,
      opaqueRatio: 1,
    });
    return;
  }

  if (!sourceUrl.trim()) {
    setActiveWallpaperPalette({
      ...EMPTY_WALLPAPER_PALETTE_STATE,
      wallpaperId,
    });
    return;
  }

  inFlightPaletteWallpaperId = wallpaperId;
  const metrics = await extractWallpaperVisualMetrics(
    sourceUrl,
    `wp:${wallpaperId}|${sourceUrl}`,
    customPixelDecoder
  );
  if (seq !== paletteExtractionSeq) return;
  inFlightPaletteWallpaperId = null;

  if (!metrics) {
    setActiveWallpaperPalette({
      ...EMPTY_WALLPAPER_PALETTE_STATE,
      wallpaperId,
    });
    return;
  }

  setActiveWallpaperPalette({
    wallpaperId,
    palette: metrics.palette,
    meanLuma: metrics.meanLuma,
    darkMeanLuma: metrics.darkMeanLuma,
    lightMeanLuma: metrics.lightMeanLuma,
    opaqueRatio: metrics.opaqueRatio,
  });
}

// ---------------------------------------------------------------------------
// Shared Window Visibility & Focus Power-Guard Bus (B1 + Video Wallpaper Pause)
// ---------------------------------------------------------------------------

export interface WindowActivitySnapshot {
  hidden: boolean;
  focused: boolean;
}

let windowActivity: WindowActivitySnapshot = {
  hidden: typeof document !== 'undefined' ? Boolean(document.hidden) : false,
  focused:
    typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? document.hasFocus()
      : true,
};

const windowActivityListeners = new Set<() => void>();
let windowActivityBound = false;

function updateWindowActivity(patch: Partial<WindowActivitySnapshot>): void {
  const nextHidden =
    patch.hidden !== undefined ? patch.hidden : windowActivity.hidden;
  const nextFocused =
    patch.focused !== undefined ? patch.focused : windowActivity.focused;
  if (
    nextHidden === windowActivity.hidden &&
    nextFocused === windowActivity.focused
  ) {
    return;
  }
  windowActivity = { hidden: nextHidden, focused: nextFocused };
  for (const listener of windowActivityListeners) {
    listener();
  }
}

function hasTauriDesktopBridge(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

function ensureWindowActivityListeners(): void {
  if (windowActivityBound || typeof window === 'undefined') return;
  windowActivityBound = true;

  const onVisibilityChange = () => {
    const hidden = Boolean(document.hidden);
    updateWindowActivity({
      hidden,
      focused: hidden ? false : document.hasFocus(),
    });
  };
  const onFocus = () => {
    updateWindowActivity({ hidden: Boolean(document.hidden), focused: true });
  };
  const onBlur = () => {
    updateWindowActivity({ focused: false });
  };
  const onCustomWindowFocus = (event: Event) => {
    const custom = event as CustomEvent<
      boolean | { focused?: boolean; hidden?: boolean }
    >;
    const detail = custom.detail;
    if (typeof detail === 'boolean') {
      updateWindowActivity({ focused: detail });
    } else if (detail && typeof detail === 'object') {
      updateWindowActivity({
        focused:
          typeof detail.focused === 'boolean'
            ? detail.focused
            : windowActivity.focused,
        hidden:
          typeof detail.hidden === 'boolean'
            ? detail.hidden
            : windowActivity.hidden,
      });
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  window.addEventListener('scaiom:window-focus', onCustomWindowFocus);

  // Also subscribe to Tauri v2 native window focus events when running in desktop shell
  if (hasTauriDesktopBridge()) {
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onFocusChanged(({ payload }) => {
          updateWindowActivity({ focused: Boolean(payload) });
        })
      )
      .catch(() => {
        // Ignore if running in browser or window API unavailable
      });
  }
}

export function getWindowActivitySnapshot(): WindowActivitySnapshot {
  ensureWindowActivityListeners();
  return windowActivity;
}

export function subscribeWindowActivity(listener: () => void): () => void {
  ensureWindowActivityListeners();
  windowActivityListeners.add(listener);
  return () => {
    windowActivityListeners.delete(listener);
  };
}

export function useWindowActivity(): WindowActivitySnapshot {
  return useSyncExternalStore(
    subscribeWindowActivity,
    getWindowActivitySnapshot,
    getWindowActivitySnapshot
  );
}
