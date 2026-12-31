import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './api';
import {
  DEFAULT_DARK_PALETTE,
  blendPalettes,
  buildMonochromePalette,
  buildPaletteFromAccent,
  colorDistSq,
  harmonizePalette,
  hexToRgb,
  hslToRgb,
  mixRgbPerceptual,
  oklabToRgb,
  rgbToHex,
  rgbToHsl,
  rgbToOklab,
  type Oklab,
  type Palette4,
  type RGB,
} from '../utils/backdropColorMath';

export {
  DEFAULT_DARK_PALETTE,
  blendPalettes,
  buildPaletteFromAccent,
  hexToRgb,
  hslToRgb,
  mixRgbPerceptual,
  oklabToRgb,
  rgbToHex,
  rgbToHsl,
  rgbToOklab,
  type Oklab,
  type Palette4,
  type RGB,
};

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

interface FetchArtworkResult {
  artwork: LoadedArtwork;
  isFallback: boolean;
}

const resolvedArtworkCache = new Map<string, LoadedArtwork>();
const inFlightArtworkLoads = new Map<string, Promise<FetchArtworkResult>>();

const LOCAL_HTTP_HOST_RE =
  /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|asset\.localhost)(?:[:/?#]|$)/i;
const QQ_ALBUM_COVER_SIZE_RE = /T002R(\d+)x(\d+)M000/i;
const NETEASE_CDN_HOST_RE = /^https?:\/\/[^/?#]*126\.net\//i;
const NETEASE_PARAM_SIZE_RE = /([?&])param=(\d+)y(\d+)(?=&|#|$)/i;

function isInlineOrLocalCoverUrl(url: string): boolean {
  return (
    url.startsWith('data:') ||
    url.startsWith('blob:') ||
    (url.startsWith('/') && !url.startsWith('//')) ||
    url.startsWith('asset:') ||
    url.startsWith('tauri:') ||
    LOCAL_HTTP_HOST_RE.test(url)
  );
}

/**
 * Normalize cover URL protocol:
 * - Resolves protocol-relative `//y.gtimg.cn/...` to `https://y.gtimg.cn/...`
 * - Upgrades remote `http://` (excluding `127.0.0.1` / `localhost` / `asset.localhost`) to `https://`
 *   so cache keys never split across HTTP/HTTPS and WebView2 mixed-content/custom-protocol never breaks.
 */
export function normalizeCoverUrl(coverUrl?: string | null): string {
  if (typeof coverUrl !== 'string') return '';
  const trimmed = coverUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`;
  }
  if (/^http:\/\//i.test(trimmed) && !LOCAL_HTTP_HOST_RE.test(trimmed)) {
    return `https://${trimmed.slice(7)}`;
  }
  return trimmed;
}

/**
 * Normalize cover protocol AND optionally upgrade tiny CDN thumbnails
 * (QQ `T002R{N}x{N}M000` and NetEase `126.net?...param={N}y{N}`) up to `targetSize`.
 */
export function normalizeAndUpgradeCoverUrl(
  coverUrl?: string | null,
  targetSize: 300 | 500 | 800 | number = 500
): string {
  const normalized = normalizeCoverUrl(coverUrl);
  if (!normalized || isInlineOrLocalCoverUrl(normalized)) {
    return normalized;
  }

  const cleanTarget =
    Number.isFinite(targetSize) && targetSize > 0
      ? Math.round(targetSize)
      : 500;

  const qqMatch = QQ_ALBUM_COVER_SIZE_RE.exec(normalized);
  if (qqMatch) {
    const currentW = parseInt(qqMatch[1], 10);
    const qqTier = cleanTarget >= 800 ? 800 : cleanTarget >= 500 ? 500 : 300;
    if (Number.isFinite(currentW) && currentW < qqTier) {
      return normalized.replace(
        QQ_ALBUM_COVER_SIZE_RE,
        `T002R${qqTier}x${qqTier}M000`
      );
    }
    return normalized;
  }

  if (NETEASE_CDN_HOST_RE.test(normalized)) {
    const paramMatch = NETEASE_PARAM_SIZE_RE.exec(normalized);
    if (paramMatch) {
      const currentW = parseInt(paramMatch[2], 10);
      const currentH = parseInt(paramMatch[3], 10);
      if (
        (Number.isFinite(currentW) && currentW < cleanTarget) ||
        (Number.isFinite(currentH) && currentH < cleanTarget)
      ) {
        return normalized.replace(
          NETEASE_PARAM_SIZE_RE,
          `$1param=${cleanTarget}y${cleanTarget}`
        );
      }
      return normalized;
    }
    const sep = normalized.includes('?') ? '&' : '?';
    return `${normalized}${sep}param=${cleanTarget}y${cleanTarget}`;
  }

  return normalized;
}

function stripNeteaseSizeParam(url: string): string {
  if (!NETEASE_CDN_HOST_RE.test(url)) return url;
  return url
    .replace(/\?param=\d+y\d+&/i, '?')
    .replace(/[?&]param=\d+y\d+(?=#|$)/i, '');
}

/**
 * Build a deduplicated high-to-low resolution fallback chain for resilient cover decoding:
 * - QQ Music CDN: `R800x800 -> R500x500 -> R300x300` (+ original if distinct, e.g. `R150x150`)
 *   so legacy albums without 800/500 assets on CDN seamlessly degrade instead of failing 404.
 * - NetEase CDN: `800y800 -> 500y500 -> 300y300 -> unparameterized raw origin`.
 */
export function buildCoverFallbackChain(coverUrl?: string | null): string[] {
  const normalized = normalizeCoverUrl(coverUrl);
  if (!normalized) return [];
  if (isInlineOrLocalCoverUrl(normalized)) return [normalized];

  const chain: string[] = [];
  const pushUnique = (candidate: string) => {
    if (candidate && !chain.includes(candidate)) {
      chain.push(candidate);
    }
  };

  if (QQ_ALBUM_COVER_SIZE_RE.test(normalized)) {
    for (const tier of [800, 500, 300] as const) {
      pushUnique(
        normalized.replace(QQ_ALBUM_COVER_SIZE_RE, `T002R${tier}x${tier}M000`)
      );
    }
    pushUnique(normalized);
    return chain;
  }

  if (NETEASE_CDN_HOST_RE.test(normalized)) {
    const rawOrigin = stripNeteaseSizeParam(normalized);
    for (const tier of [800, 500, 300] as const) {
      const sep = rawOrigin.includes('?') ? '&' : '?';
      pushUnique(`${rawOrigin}${sep}param=${tier}y${tier}`);
    }
    pushUnique(normalized);
    pushUnique(rawOrigin);
    return chain;
  }

  return [normalized];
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

export function extractPaletteFromCanvas(
  canvas: HTMLCanvasElement,
  fallbackAccent?: string
): Palette4 {
  try {
    const sampleSize = 48;
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = sampleSize;
    sampleCanvas.height = sampleSize;
    const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return buildPaletteFromAccent(fallbackAccent);

    ctx.drawImage(canvas, 0, 0, sampleSize, sampleSize);
    const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);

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

    let totalWeight = 0;
    let chromaticWeight = 0;
    let weightedSatSum = 0;
    let weightedLumaSum = 0;
    let weightedWarmBiasSum = 0;

    for (let y = 0; y < sampleSize; y++) {
      const dy = ((y + 0.5) / sampleSize) * 2 - 1;
      for (let x = 0; x < sampleSize; x++) {
        const idx = (y * sampleSize + x) * 4;
        if (data[idx + 3] < 180) continue;

        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const luma = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        const sat = max === 0 ? 0 : (max - min) / max;

        // Center-weighted Gaussian spatial prior so focal subject dominates over outer margins
        const dx = ((x + 0.5) / sampleSize) * 2 - 1;
        const radialSq = dx * dx + dy * dy;
        const centerWeight = 0.5 + 1.0 * Math.exp(-radialSq * 1.65);

        totalWeight += centerWeight;
        weightedSatSum += sat * centerWeight;
        weightedLumaSum += luma * centerWeight;
        weightedWarmBiasSum += (r - b) * centerWeight;
        if (sat > 0.15 && luma > 0.08 && luma < 0.94) {
          chromaticWeight += centerWeight;
        }

        if (luma < 0.05 || luma > 0.96) continue;

        // Quantize to 5-bit per channel for cleaner hue fidelity on subtle tones
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        const chromaBoost = sat > 0.12 ? sat * 2.4 : sat * 0.45;
        const lumaBalance = (1 - Math.abs(luma - 0.48)) * 0.85;
        const score = centerWeight * (1 + chromaBoost + lumaBalance);

        const bucket = buckets.get(key);
        if (bucket) {
          bucket.r += r * centerWeight;
          bucket.g += g * centerWeight;
          bucket.b += b * centerWeight;
          bucket.weightSum += centerWeight;
          bucket.score += score;
          bucket.satSum += sat * centerWeight;
        } else {
          buckets.set(key, {
            r: r * centerWeight,
            g: g * centerWeight,
            b: b * centerWeight,
            weightSum: centerWeight,
            score,
            satSum: sat * centerWeight,
          });
        }
      }
    }

    if (totalWeight <= 0) {
      return buildPaletteFromAccent(fallbackAccent);
    }

    const avgSat = weightedSatSum / totalWeight;
    const avgLuma = weightedLumaSum / totalWeight;
    const avgWarmBias = weightedWarmBiasSum / totalWeight;
    const chromaticRatio = chromaticWeight / totalWeight;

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
      return buildMonochromePalette(avgLuma, avgWarmBias);
    }

    const peakSat = candidates
      .slice(0, Math.min(8, candidates.length))
      .reduce((acc, item) => Math.max(acc, item.sat), 0);

    // True monochrome / silver / charcoal cover -> editorial neutral palette without yellow/green drift
    if (chromaticRatio < 0.08 && avgSat < 0.09 && peakSat < 0.14) {
      return buildMonochromePalette(avgLuma, avgWarmBias);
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

    return harmonizePalette(picked as Palette4, isLowChromaImage);
  } catch {
    return buildPaletteFromAccent(fallbackAccent);
  }
}

const SOURCE_PALETTE_CACHE_LIMIT = 32;
const extractedSourcePaletteCache = new Map<string, Palette4>();
const inFlightSourcePalettes = new Map<string, Promise<Palette4>>();

function readLruSourcePalette(key: string): Palette4 | null {
  const hit = extractedSourcePaletteCache.get(key);
  if (!hit) return null;
  extractedSourcePaletteCache.delete(key);
  extractedSourcePaletteCache.set(key, hit);
  return hit;
}

function writeLruSourcePalette(key: string, palette: Palette4): void {
  if (!key) return;
  if (extractedSourcePaletteCache.has(key)) {
    extractedSourcePaletteCache.delete(key);
  }
  extractedSourcePaletteCache.set(key, palette);
  while (extractedSourcePaletteCache.size > SOURCE_PALETTE_CACHE_LIMIT) {
    const oldest = extractedSourcePaletteCache.keys().next().value;
    if (oldest === undefined) break;
    extractedSourcePaletteCache.delete(oldest);
  }
}

/**
 * Extract a 4-color harmonious palette from any local/inline/remote image source
 * (e.g. wallpaper dataUrl / blobUrl / cover URL).
 * Deduplicates concurrent in-flight decodes and maintains a true LRU cache by `cacheKey` (or normalized `src`).
 */
export async function extractPaletteFromImageSource(
  src: string,
  cacheKey?: string,
  fallbackAccent?: string
): Promise<Palette4> {
  const rawTrimmed = typeof src === 'string' ? src.trim() : '';
  if (!rawTrimmed) return buildPaletteFromAccent(fallbackAccent);

  const normalizedSrc = isInlineOrLocalCoverUrl(rawTrimmed)
    ? rawTrimmed
    : normalizeCoverUrl(rawTrimmed);
  const key = (cacheKey?.trim() || normalizedSrc).trim();
  const hit = readLruSourcePalette(key);
  if (hit) return hit;

  const existingTask = inFlightSourcePalettes.get(key);
  if (existingTask) return existingTask;

  const task: Promise<Palette4> = Promise.resolve()
    .then(async () => {
      const isLocal = isInlineOrLocalCoverUrl(normalizedSrc);
      const canvas = await decodeImageToCanvas(
        normalizedSrc,
        isLocal ? undefined : 'anonymous'
      );
      const palette = extractPaletteFromCanvas(canvas, fallbackAccent);
      writeLruSourcePalette(key, palette);
      return palette;
    })
    .catch(() => buildPaletteFromAccent(fallbackAccent))
    .finally(() => {
      if (inFlightSourcePalettes.get(key) === task) {
        inFlightSourcePalettes.delete(key);
      }
    });

  inFlightSourcePalettes.set(key, task);
  return task;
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

function decodeImageToCanvas(
  src: string,
  crossOrigin?: string
): Promise<HTMLCanvasElement> {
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

async function decodeSingleCandidateCanvas(
  candidateUrl: string
): Promise<HTMLCanvasElement> {
  if (isInlineOrLocalCoverUrl(candidateUrl)) {
    return decodeImageToCanvas(candidateUrl);
  }
  if (isTauriRuntime()) {
    try {
      const dataUrl = await invoke<string>('artwork_fetch_data_url', {
        url: candidateUrl,
      });
      return await decodeImageToCanvas(dataUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      // When Rust confirmed an upstream HTTP 404/403 (e.g. missing 800x800 on legacy album),
      // skip redundant WebView2 re-request for the same dead size and step down the fallback chain immediately.
      if (/\bHTTP\s+40[34]\b/i.test(msg)) {
        throw err;
      }
      return decodeImageToCanvas(candidateUrl, 'anonymous');
    }
  }
  return decodeImageToCanvas(candidateUrl, 'anonymous');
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

  const candidates = buildCoverFallbackChain(trimmed);
  for (const candidateUrl of candidates) {
    try {
      const canvas = await decodeSingleCandidateCanvas(candidateUrl);
      const palette = extractPaletteFromCanvas(canvas, fallbackAccent);
      return {
        artwork: {
          url: candidateUrl,
          canvas,
          width: canvas.width,
          height: canvas.height,
          palette,
        },
        isFallback: false,
      };
    } catch {
      // Advance to the next resolution tier in the fallback chain (800 -> 500 -> 300 -> raw)
    }
  }

  return {
    artwork: buildFallbackArtwork(trimmed, fallbackAccent),
    isFallback: true,
  };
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
          if (result.artwork.url && result.artwork.url !== key) {
            writeLruArtwork(result.artwork.url, result.artwork);
          }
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
