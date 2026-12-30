import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './api';

export type RGB = [number, number, number];
export type Palette4 = [RGB, RGB, RGB, RGB];

export interface LoadedArtwork {
  url: string;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  palette: Palette4;
}

const MAX_ARTWORK_DIMENSION = 300;
const RESIZE_PIXEL_THRESHOLD = 100_000;
const ARTWORK_CACHE_LIMIT = 24;

export const DEFAULT_DARK_PALETTE: Palette4 = [
  [34, 28, 52],
  [184, 96, 134],
  [104, 146, 214],
  [234, 186, 206],
];

interface FetchArtworkResult {
  artwork: LoadedArtwork;
  isFallback: boolean;
}

const resolvedArtworkCache = new Map<string, LoadedArtwork>();
const inFlightArtworkLoads = new Map<string, Promise<FetchArtworkResult>>();

function normalizeCoverUrl(coverUrl?: string | null): string {
  return typeof coverUrl === 'string' ? coverUrl.trim() : '';
}

function readLruArtwork(key: string): LoadedArtwork | null {
  const hit = resolvedArtworkCache.get(key);
  if (!hit) return null;
  // True LRU: promote accessed entry to most-recently-used tail
  resolvedArtworkCache.delete(key);
  resolvedArtworkCache.set(key, hit);
  return hit;
}

function writeLruArtwork(key: string, value: LoadedArtwork): void {
  if (!key) return;
  if (resolvedArtworkCache.has(key)) {
    resolvedArtworkCache.delete(key);
  }
  resolvedArtworkCache.set(key, value);
  while (resolvedArtworkCache.size > ARTWORK_CACHE_LIMIT) {
    const oldestKey = resolvedArtworkCache.keys().next().value;
    if (oldestKey === undefined) break;
    resolvedArtworkCache.delete(oldestKey);
  }
}

/**
 * Synchronously read a decoded artwork canvas + extracted palette from the
 * module-level LRU cache (up to 24 entries). Returns null on cache miss.
 */
export function getCachedArtworkSync(
  coverUrl?: string | null
): LoadedArtwork | null {
  const key = normalizeCoverUrl(coverUrl);
  if (!key) return null;
  return readLruArtwork(key);
}

/**
 * Synchronously read the extracted 4-color palette for a cached cover URL.
 * Returns null on cache miss.
 */
export function getCachedPaletteSync(
  coverUrl?: string | null
): Palette4 | null {
  return getCachedArtworkSync(coverUrl)?.palette ?? null;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex([r, g, b]: RGB): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => clampByte(v).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function hexToRgb(hex: string): RGB | null {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return Number.isNaN(r) ? null : [r, g, b];
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return Number.isNaN(r) ? null : [r, g, b];
  }
  return null;
}

export function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb([h, s, l]: [number, number, number]): RGB {
  const hue = ((h % 1) + 1) % 1;
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    clampByte(hue2rgb(hue + 1 / 3) * 255),
    clampByte(hue2rgb(hue) * 255),
    clampByte(hue2rgb(hue - 1 / 3) * 255),
  ];
}

function colorDistSq(a: RGB, b: RGB): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

export function buildPaletteFromAccent(accentHex?: string): Palette4 {
  const baseRgb = (accentHex && hexToRgb(accentHex)) || DEFAULT_DARK_PALETTE[1];
  const [h, s, l] = rgbToHsl(baseRgb);
  const sat = Math.max(0.28, Math.min(0.76, s || 0.48));
  const deep = hslToRgb([
    (h - 0.06 + 1) % 1,
    sat * 0.82,
    Math.max(0.16, Math.min(0.28, l * 0.52)),
  ]);
  const primary = hslToRgb([
    h,
    Math.min(0.84, sat * 1.05),
    Math.max(0.44, Math.min(0.64, l || 0.54)),
  ]);
  const analog = hslToRgb([
    (h + 0.1) % 1,
    Math.min(0.78, sat * 0.94),
    Math.max(0.46, Math.min(0.66, l + 0.05)),
  ]);
  const highlight = hslToRgb([
    (h - 0.04 + 1) % 1,
    Math.min(0.82, sat * 0.86),
    0.72,
  ]);
  return [deep, primary, analog, highlight];
}

function harmonizePalette(raw: Palette4): Palette4 {
  const adjusted = raw.map((rgb, idx) => {
    const [h, s, l] = rgbToHsl(rgb);
    const minSat = idx === 0 ? 0.2 : 0.3;
    const maxSat = 0.82;
    const targetS = Math.max(
      minSat,
      Math.min(maxSat, s < 0.1 ? s + 0.14 : s * 1.08)
    );
    let targetL = l;
    if (idx === 0) targetL = Math.max(0.14, Math.min(0.32, l));
    else if (idx === 3) targetL = Math.max(0.54, Math.min(0.76, l));
    else targetL = Math.max(0.34, Math.min(0.64, l));
    return hslToRgb([h, targetS, targetL]);
  });
  return adjusted as Palette4;
}

function extractPaletteFromCanvas(
  canvas: HTMLCanvasElement,
  fallbackAccent?: string
): Palette4 {
  try {
    const sampleSize = 40;
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = sampleSize;
    sampleCanvas.height = sampleSize;
    const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return buildPaletteFromAccent(fallbackAccent);

    ctx.drawImage(canvas, 0, 0, sampleSize, sampleSize);
    const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);

    const buckets = new Map<
      number,
      { r: number; g: number; b: number; count: number; score: number }
    >();

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 180) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const luma = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const sat = max === 0 ? 0 : (max - min) / max;

      if (luma < 0.05 || luma > 0.96) continue;

      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const weight = 1 + sat * 2.5 + (1 - Math.abs(luma - 0.48)) * 0.85;
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.r += r;
        bucket.g += g;
        bucket.b += b;
        bucket.count += 1;
        bucket.score += weight;
      } else {
        buckets.set(key, { r, g, b, count: 1, score: weight });
      }
    }

    const candidates = Array.from(buckets.values())
      .map((b) => ({
        rgb: [
          Math.round(b.r / b.count),
          Math.round(b.g / b.count),
          Math.round(b.b / b.count),
        ] as RGB,
        score: b.score,
      }))
      .sort((a, b) => b.score - a.score);

    if (candidates.length === 0) {
      return buildPaletteFromAccent(fallbackAccent);
    }

    const picked: RGB[] = [candidates[0].rgb];
    const minSeparation = 3200;

    for (const c of candidates) {
      if (picked.length >= 4) break;
      if (picked.every((p) => colorDistSq(p, c.rgb) > minSeparation)) {
        picked.push(c.rgb);
      }
    }

    const derived = buildPaletteFromAccent(rgbToHex(picked[0]));
    while (picked.length < 4) {
      picked.push(derived[picked.length]);
    }

    picked.sort((a, b) => {
      const la = a[0] * 0.299 + a[1] * 0.587 + a[2] * 0.114;
      const lb = b[0] * 0.299 + b[1] * 0.587 + b[2] * 0.114;
      return la - lb;
    });

    return harmonizePalette(picked as Palette4);
  } catch {
    return buildPaletteFromAccent(fallbackAccent);
  }
}

/**
 * Create a clean synthetic fallback artwork canvas when no remote/local cover is readable.
 */
export function createFallbackArtworkCanvas(
  accentOrPalette?: string | Palette4
): HTMLCanvasElement {
  const palette = Array.isArray(accentOrPalette)
    ? accentOrPalette
    : buildPaletteFromAccent(accentOrPalette);
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const grad = ctx.createLinearGradient(0, 0, 128, 128);
  grad.addColorStop(0, rgbToHex(palette[0]));
  grad.addColorStop(0.5, rgbToHex(palette[1]));
  grad.addColorStop(1, rgbToHex(palette[2]));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  const glow = ctx.createRadialGradient(90, 38, 6, 90, 38, 80);
  glow.addColorStop(0, rgbToHex(palette[3]));
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 128, 128);

  return canvas;
}

function decodeImageToCanvas(src: string, crossOrigin?: string): Promise<HTMLCanvasElement> {
  return new Promise<HTMLCanvasElement>((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) {
      img.crossOrigin = crossOrigin;
    }

    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Artwork decode timed out'));
    }, 6000);

    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);

      const naturalW = img.naturalWidth || img.width;
      const naturalH = img.naturalHeight || img.height;
      if (naturalW <= 0 || naturalH <= 0) {
        reject(new Error('Empty artwork image'));
        return;
      }

      // Match Lyricify's ArtworkData downscale budget (max 300px on long edge)
      let width = naturalW;
      let height = naturalH;
      if (width * height > RESIZE_PIXEL_THRESHOLD) {
        const aspect = width / height;
        if (aspect < 1) {
          width = Math.max(1, Math.round(aspect * MAX_ARTWORK_DIMENSION));
          height = MAX_ARTWORK_DIMENSION;
        } else {
          width = MAX_ARTWORK_DIMENSION;
          height = Math.max(1, Math.round(MAX_ARTWORK_DIMENSION / aspect));
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas 2D context unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);

      // Verify the canvas is not CORS-tainted so WebGL texImage2D never throws
      try {
        ctx.getImageData(0, 0, 1, 1);
      } catch {
        reject(new Error('Artwork canvas tainted by CORS'));
        return;
      }

      resolve(canvas);
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error('Artwork image failed to load'));
    };

    img.src = src;
  });
}

function buildFallbackArtwork(
  url: string,
  fallbackAccent?: string
): LoadedArtwork {
  const fallbackCanvas = createFallbackArtworkCanvas(fallbackAccent);
  return {
    url,
    canvas: fallbackCanvas,
    width: fallbackCanvas.width,
    height: fallbackCanvas.height,
    palette: buildPaletteFromAccent(fallbackAccent),
  };
}

async function fetchArtworkCanvasUncached(
  coverUrl: string,
  fallbackAccent?: string
): Promise<FetchArtworkResult> {
  const trimmed = normalizeCoverUrl(coverUrl);
  if (!trimmed) {
    return {
      artwork: buildFallbackArtwork(trimmed, fallbackAccent),
      isFallback: true,
    };
  }

  const isInlineOrLocal =
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('/');

  try {
    let canvas: HTMLCanvasElement;
    if (isInlineOrLocal) {
      canvas = await decodeImageToCanvas(trimmed);
    } else if (isTauriRuntime()) {
      // Fetch through Tauri Rust backend first to guarantee zero CORS failures on QQ Music CDN
      try {
        const dataUrl = await invoke<string>('artwork_fetch_data_url', {
          url: trimmed,
        });
        canvas = await decodeImageToCanvas(dataUrl);
      } catch {
        canvas = await decodeImageToCanvas(trimmed, 'anonymous');
      }
    } else {
      canvas = await decodeImageToCanvas(trimmed, 'anonymous');
    }

    const palette = extractPaletteFromCanvas(canvas, fallbackAccent);
    return {
      artwork: {
        url: trimmed,
        canvas,
        width: canvas.width,
        height: canvas.height,
        palette,
      },
      isFallback: false,
    };
  } catch {
    return {
      artwork: buildFallbackArtwork(trimmed, fallbackAccent),
      isFallback: true,
    };
  }
}

/**
 * Load an album cover into a CORS-safe, <=300px offscreen canvas + extracted palette.
 * Successfully decoded covers are written into the module-level synchronous LRU cache
 * so AmbientBackground, preheating callers, and newly mounted LyricsStage instances
 * share one decode and render frame 0 without fallback flashes.
 */
export function loadArtworkTextureSource(
  coverUrl: string,
  fallbackAccent?: string
): Promise<LoadedArtwork> {
  const key = normalizeCoverUrl(coverUrl);
  if (!key) {
    return Promise.resolve(buildFallbackArtwork('', fallbackAccent));
  }

  const syncCached = readLruArtwork(key);
  if (syncCached) {
    return Promise.resolve(syncCached);
  }

  let inFlight = inFlightArtworkLoads.get(key);
  if (!inFlight) {
    const task = fetchArtworkCanvasUncached(key, fallbackAccent)
      .then((result) => {
        if (!result.isFallback) {
          writeLruArtwork(key, result.artwork);
        }
        return result;
      })
      .catch((): FetchArtworkResult => ({
        artwork: buildFallbackArtwork(key, fallbackAccent),
        isFallback: true,
      }))
      .finally(() => {
        if (inFlightArtworkLoads.get(key) === task) {
          inFlightArtworkLoads.delete(key);
        }
      });

    inFlightArtworkLoads.set(key, task);
    inFlight = task;
  }

  return inFlight.then((result) => {
    if (!result.isFallback || fallbackAccent === undefined) {
      return result.artwork;
    }
    return buildFallbackArtwork(key, fallbackAccent);
  });
}

/**
 * Preheat a cover URL into the synchronous LRU cache without throwing.
 */
export function preheatArtwork(
  coverUrl?: string | null,
  fallbackAccent?: string
): Promise<LoadedArtwork | null> {
  const key = normalizeCoverUrl(coverUrl);
  if (!key) return Promise.resolve(null);
  const cached = readLruArtwork(key);
  if (cached) return Promise.resolve(cached);
  return loadArtworkTextureSource(key, fallbackAccent);
}
