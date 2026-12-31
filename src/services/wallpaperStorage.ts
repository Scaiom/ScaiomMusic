/**
 * Dedicated IndexedDB Blob storage, managed ObjectURL lifecycle, media classification
 * (static image / animated GIF & WebP / local MP4 & WebM video <= 30MB), and offscreen
 * Canvas blur+tone bitmap baking to eliminate full-screen runtime DOM `filter: blur()`.
 */

export type WallpaperMediaKind = 'image' | 'animated' | 'video' | 'preset';

export interface StoredWallpaperBlobRecord {
  id: string;
  mediaKind: WallpaperMediaKind;
  mimeType: string;
  blob: Blob;
  width?: number;
  height?: number;
  sizeBytes: number;
  updatedAt: number;
}

export interface AcquiredWallpaperMedia {
  url: string;
  mediaKind: WallpaperMediaKind;
  mimeType: string;
  release: () => void;
}

export interface BakedWallpaperResult {
  url: string;
  width: number;
  height: number;
  release: () => void;
}

export const MAX_IMAGE_WALLPAPER_BYTES = 25 * 1024 * 1024;
export const MAX_VIDEO_WALLPAPER_BYTES = 30 * 1024 * 1024;
export const FULL_WALLPAPER_MAX_EDGE = 1920;
export const THUMB_WALLPAPER_MAX_EDGE = 320;

const MEDIA_IDB_NAME = 'scaiom_wallpaper_media_db';
const MEDIA_IDB_VERSION = 1;
const MEDIA_IDB_STORE = 'media_blobs';

let mediaDbPromise: Promise<IDBDatabase | null> | null = null;
let cachedWebpSupport: boolean | null = null;

export function releaseTempCanvas(
  canvas: HTMLCanvasElement | null | undefined
): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export function supportsWebpCanvasExport(): boolean {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  if (typeof document === 'undefined') return false;
  let probe: HTMLCanvasElement | null = null;
  try {
    probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    cachedWebpSupport = probe
      .toDataURL('image/webp', 0.8)
      .startsWith('data:image/webp');
  } catch {
    cachedWebpSupport = false;
  } finally {
    releaseTempCanvas(probe);
  }
  return cachedWebpSupport;
}

function openWallpaperMediaDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (mediaDbPromise) return mediaDbPromise;

  mediaDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(MEDIA_IDB_NAME, MEDIA_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MEDIA_IDB_STORE)) {
          db.createObjectStore(MEDIA_IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          mediaDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        mediaDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        mediaDbPromise = null;
        resolve(null);
      };
    } catch {
      mediaDbPromise = null;
      resolve(null);
    }
  });

  return mediaDbPromise;
}

export async function putWallpaperMediaBlob(
  record: StoredWallpaperBlobRecord
): Promise<void> {
  if (record?.id) {
    invalidateWallpaperObjectUrl(record.id);
    clearBakedWallpaperCacheForId(record.id);
  }
  const db = await openWallpaperMediaDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_IDB_STORE, 'readwrite');
      tx.objectStore(MEDIA_IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getWallpaperMediaBlob(
  id: string
): Promise<StoredWallpaperBlobRecord | null> {
  const db = await openWallpaperMediaDb();
  if (!db) return null;
  return new Promise<StoredWallpaperBlobRecord | null>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_IDB_STORE, 'readonly');
      const req = tx.objectStore(MEDIA_IDB_STORE).get(id);
      req.onsuccess = () => {
        const row = req.result as StoredWallpaperBlobRecord | undefined;
        if (row && row.blob instanceof Blob) {
          resolve(row);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteWallpaperMediaBlob(id: string): Promise<void> {
  if (!id) return;
  invalidateWallpaperObjectUrl(id);
  clearBakedWallpaperCacheForId(id);

  const db = await openWallpaperMediaDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_IDB_STORE, 'readwrite');
      tx.objectStore(MEDIA_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function pruneWallpaperMediaBlobs(keepIds: string[]): Promise<void> {
  const keepSet = new Set(keepIds);

  for (const id of Array.from(activeObjectUrlPool.keys())) {
    if (!keepSet.has(id)) {
      invalidateWallpaperObjectUrl(id);
    }
  }
  for (const id of Array.from(pendingObjectUrlLoads.keys())) {
    if (!keepSet.has(id)) {
      invalidateWallpaperObjectUrl(id);
    }
  }
  for (const entry of Array.from(bakedCache.values())) {
    if (!keepSet.has(entry.wallpaperId)) {
      clearBakedWallpaperCacheForId(entry.wallpaperId);
    }
  }

  const db = await openWallpaperMediaDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_IDB_STORE, 'readwrite');
      const store = tx.objectStore(MEDIA_IDB_STORE);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const keys = Array.isArray(keysReq.result) ? keysReq.result : [];
        for (const key of keys) {
          if (typeof key === 'string' && !keepSet.has(key)) {
            invalidateWallpaperObjectUrl(key);
            clearBakedWallpaperCacheForId(key);
            store.delete(key);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearWallpaperMediaBlobs(): Promise<void> {
  invalidateAllWallpaperObjectUrls();
  clearAllBakedWallpaperCache();

  const db = await openWallpaperMediaDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_IDB_STORE, 'readwrite');
      tx.objectStore(MEDIA_IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---------------------------------------------------------------------------
// Reference-counted ObjectURL pool (revokes immediately when last consumer switches)
// ---------------------------------------------------------------------------

interface ActiveObjectUrlEntry {
  id: string;
  url: string;
  mediaKind: WallpaperMediaKind;
  mimeType: string;
  refCount: number;
  orphaned?: boolean;
}

const activeObjectUrlPool = new Map<string, ActiveObjectUrlEntry>();
const pendingObjectUrlLoads = new Map<
  string,
  Promise<StoredWallpaperBlobRecord | null>
>();
let globalInvalidationEpoch = 0;
const idInvalidationEpochs = new Map<string, number>();

function getInvalidationEpochKey(id: string): string {
  return `${globalInvalidationEpoch}:${idInvalidationEpochs.get(id) ?? 0}`;
}

function bumpIdInvalidationEpoch(id: string): void {
  if (!id) return;
  idInvalidationEpochs.set(id, (idInvalidationEpochs.get(id) ?? 0) + 1);
  if (idInvalidationEpochs.size > 256) {
    const oldest = idInvalidationEpochs.keys().next().value;
    if (oldest !== undefined && oldest !== id) {
      idInvalidationEpochs.delete(oldest);
    }
  }
}

function bumpGlobalInvalidationEpoch(): void {
  globalInvalidationEpoch += 1;
  idInvalidationEpochs.clear();
}

export async function acquireWallpaperObjectUrl(
  id: string,
  customLoader?: (id: string) => Promise<StoredWallpaperBlobRecord | null>
): Promise<AcquiredWallpaperMedia | null> {
  if (!id) return null;

  const existing = activeObjectUrlPool.get(id);
  if (existing && !existing.orphaned) {
    existing.refCount += 1;
    let released = false;
    return {
      url: existing.url,
      mediaKind: existing.mediaKind,
      mimeType: existing.mimeType,
      release: () => {
        if (released) return;
        released = true;
        releasePooledObjectUrlEntry(existing);
      },
    };
  }

  const epochAtStart = getInvalidationEpochKey(id);
  const loader = customLoader ?? getWallpaperMediaBlob;

  let load = !customLoader ? pendingObjectUrlLoads.get(id) : undefined;
  if (!load) {
    const createdLoad = loader(id).finally(() => {
      if (!customLoader && pendingObjectUrlLoads.get(id) === createdLoad) {
        pendingObjectUrlLoads.delete(id);
      }
    });
    load = createdLoad;
    if (!customLoader) {
      pendingObjectUrlLoads.set(id, createdLoad);
    }
  }

  const record = await load;
  if (!record || !(record.blob instanceof Blob)) return null;

  // Epoch concurrency guard: abort if invalidated/deleted while IDB read was in-flight
  if (getInvalidationEpochKey(id) !== epochAtStart) {
    return null;
  }

  let entry = activeObjectUrlPool.get(id);
  if (!entry || entry.orphaned) {
    const url = URL.createObjectURL(record.blob);
    entry = {
      id,
      url,
      mediaKind: record.mediaKind,
      mimeType: record.mimeType || record.blob.type || 'application/octet-stream',
      refCount: 0,
    };
    activeObjectUrlPool.set(id, entry);
  }
  entry.refCount += 1;

  const boundEntry = entry;
  let released = false;
  return {
    url: boundEntry.url,
    mediaKind: boundEntry.mediaKind,
    mimeType: boundEntry.mimeType,
    release: () => {
      if (released) return;
      released = true;
      releasePooledObjectUrlEntry(boundEntry);
    },
  };
}

function releasePooledObjectUrlEntry(entry: ActiveObjectUrlEntry): void {
  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount <= 0) {
    if (activeObjectUrlPool.get(entry.id) === entry) {
      activeObjectUrlPool.delete(entry.id);
    }
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      // ignore revoke error
    }
  }
}

/**
 * Force-invalidate any cached ObjectURL for a deleted or replaced wallpaper ID.
 */
export function invalidateWallpaperObjectUrl(id: string): void {
  if (!id) return;
  bumpIdInvalidationEpoch(id);
  pendingObjectUrlLoads.delete(id);

  const entry = activeObjectUrlPool.get(id);
  if (!entry) return;
  activeObjectUrlPool.delete(id);
  if (entry.refCount <= 0) {
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      // ignore
    }
  } else {
    entry.orphaned = true;
  }
}

export function invalidateAllWallpaperObjectUrls(): void {
  bumpGlobalInvalidationEpoch();
  pendingObjectUrlLoads.clear();
  for (const [id, entry] of activeObjectUrlPool) {
    activeObjectUrlPool.delete(id);
    if (entry.refCount <= 0) {
      try {
        URL.revokeObjectURL(entry.url);
      } catch {
        // ignore
      }
    } else {
      entry.orphaned = true;
    }
  }
}

// ---------------------------------------------------------------------------
// Media Detection & Canvas Helpers
// ---------------------------------------------------------------------------

const VIDEO_EXT_RE = /\.(mp4|webm)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|avif|gif|bmp)$/i;

export function isSupportedVideoFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  return (
    mime === 'video/mp4' ||
    mime === 'video/webm' ||
    VIDEO_EXT_RE.test(file.name)
  );
}

export function isSupportedImageFile(file: File): boolean {
  return (
    file.type.toLowerCase().startsWith('image/') || IMAGE_EXT_RE.test(file.name)
  );
}

/**
 * Detect whether a GIF or WebP file contains animation frames so we preserve its
 * original animated Blob instead of flattening to a static frame.
 */
export async function detectAnimatedImageFile(file: File): Promise<boolean> {
  const mime = file.type.toLowerCase();
  if (mime === 'image/gif' || /\.gif$/i.test(file.name)) {
    return true;
  }
  if (mime === 'image/webp' || /\.webp$/i.test(file.name)) {
    try {
      const slice = file.slice(0, Math.min(file.size, 65536));
      const buf = new Uint8Array(await slice.arrayBuffer());
      if (buf.length < 16) return false;
      // Check RIFF....WEBP header
      const isRiff =
        buf[0] === 0x52 &&
        buf[1] === 0x49 &&
        buf[2] === 0x46 &&
        buf[3] === 0x46;
      const isWebp =
        buf[8] === 0x57 &&
        buf[9] === 0x45 &&
        buf[10] === 0x42 &&
        buf[11] === 0x50;
      if (!isRiff || !isWebp) return false;

      // VP8X extended header bit 1 (0x02) indicates animation
      if (
        buf.length >= 21 &&
        buf[12] === 0x56 &&
        buf[13] === 0x50 &&
        buf[14] === 0x38 &&
        buf[15] === 0x58
      ) {
        if ((buf[20] & 0x02) !== 0) return true;
      }

      // Scan for ANIM chunk signature
      for (let i = 12; i + 4 <= buf.length; i++) {
        if (
          buf[i] === 0x41 &&
          buf[i + 1] === 0x4e &&
          buf[i + 2] === 0x49 &&
          buf[i + 3] === 0x4d
        ) {
          return true;
        }
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('画布导出位图失败'));
        }
      },
      mime,
      quality
    );
  });
}

export interface RenderResizedCanvasOptions {
  /** Keep transparent alpha channel (defaults to true when WebP canvas export is available) */
  preserveAlpha?: boolean;
  /** Backing fill color used when preserveAlpha is false (video frames / JPEG fallback) */
  fillColor?: string;
}

export function renderResizedCanvas(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxEdge: number,
  options?: boolean | RenderResizedCanvasOptions
): HTMLCanvasElement {
  const longest = Math.max(srcW, srcH, 1);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const preserveAlpha =
    typeof options === 'boolean'
      ? options
      : options?.preserveAlpha ?? supportsWebpCanvasExport();
  const fillColor =
    (typeof options === 'object' && options?.fillColor) || '#0d1018';

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器画布初始化失败');
  }
  if (preserveAlpha) {
    ctx.clearRect(0, 0, targetW, targetH);
  } else {
    ctx.fillStyle = fillColor;
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, targetW, targetH);
  return canvas;
}

export async function extractVideoPosterThumb(
  file: File
): Promise<{ thumbUrl: string; width: number; height: number }> {
  const tempUrl = URL.createObjectURL(file);
  try {
    return await new Promise<{ thumbUrl: string; width: number; height: number }>(
      (resolve, reject) => {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.crossOrigin = 'anonymous';

        let settled = false;
        const timeout = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error(`无法解析视频「${file.name}」，请确认编码为标准 H.264/VP9`));
        }, 9000);

        const finishCapture = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          let thumbCanvas: HTMLCanvasElement | null = null;
          try {
            const w = video.videoWidth || 1280;
            const h = video.videoHeight || 720;
            thumbCanvas = renderResizedCanvas(
              video,
              w,
              h,
              THUMB_WALLPAPER_MAX_EDGE,
              { preserveAlpha: false }
            );
            const mime = supportsWebpCanvasExport() ? 'image/webp' : 'image/jpeg';
            const thumbUrl = thumbCanvas.toDataURL(mime, 0.8);
            resolve({ thumbUrl, width: w, height: h });
          } catch (err) {
            reject(
              err instanceof Error
                ? err
                : new Error(`视频首帧提取失败「${file.name}」`)
            );
          } finally {
            releaseTempCanvas(thumbCanvas);
            video.pause();
            video.removeAttribute('src');
            video.load();
          }
        };

        video.onloadedmetadata = () => {
          const targetSeek =
            Number.isFinite(video.duration) && video.duration > 0.3
              ? Math.min(0.25, video.duration * 0.1)
              : 0;
          if (targetSeek > 0) {
            video.onseeked = finishCapture;
            try {
              video.currentTime = targetSeek;
            } catch {
              // fallback to loadeddata
            }
          }
        };

        video.onloadeddata = () => {
          if (!video.onseeked) {
            finishCapture();
          }
        };

        video.onerror = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error(`无法解码视频「${file.name}」，请选择标准 MP4/WebM 视频`));
        };

        video.src = tempUrl;
        video.load();
      }
    );
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

// ---------------------------------------------------------------------------
// Offscreen Canvas Blur + Tone Baking Cache (Zero Runtime Fullscreen DOM Blur)
// ---------------------------------------------------------------------------

interface BakedCacheEntry {
  key: string;
  wallpaperId: string;
  url: string;
  width: number;
  height: number;
  refCount: number;
  orphaned?: boolean;
}

const MAX_BAKED_CACHE_ENTRIES = 6;
const bakedCache = new Map<string, BakedCacheEntry>();
const pendingBakes = new Map<string, Promise<BakedCacheEntry | null>>();
let globalBakeEpoch = 0;
const idBakeEpochs = new Map<string, number>();

function getBakeEpochKey(wallpaperId: string): string {
  return `${globalBakeEpoch}:${idBakeEpochs.get(wallpaperId) ?? 0}`;
}

function bumpIdBakeEpoch(wallpaperId: string): void {
  if (!wallpaperId) return;
  idBakeEpochs.set(wallpaperId, (idBakeEpochs.get(wallpaperId) ?? 0) + 1);
  if (idBakeEpochs.size > 256) {
    const oldest = idBakeEpochs.keys().next().value;
    if (oldest !== undefined && oldest !== wallpaperId) {
      idBakeEpochs.delete(oldest);
    }
  }
}

function bumpGlobalBakeEpoch(): void {
  globalBakeEpoch += 1;
  idBakeEpochs.clear();
}

function evictBakedCacheIfNeeded(): void {
  if (bakedCache.size <= MAX_BAKED_CACHE_ENTRIES) return;
  for (const [k, entry] of bakedCache) {
    if (bakedCache.size <= MAX_BAKED_CACHE_ENTRIES) break;
    if (entry.refCount <= 0) {
      bakedCache.delete(k);
      try {
        URL.revokeObjectURL(entry.url);
      } catch {
        // ignore
      }
    }
  }
}

function releaseBakedCacheEntry(entry: BakedCacheEntry): void {
  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount <= 0 && entry.orphaned) {
    if (bakedCache.get(entry.key) === entry) {
      bakedCache.delete(entry.key);
    }
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      // ignore
    }
    return;
  }
  evictBakedCacheIfNeeded();
}

/**
 * Internal test seam to register a synthetic baked entry for deterministic ref-count / orphan verification.
 */
export function registerBakedCacheEntryForTest(params: {
  wallpaperId: string;
  keySuffix?: string;
  url: string;
  width?: number;
  height?: number;
}): BakedWallpaperResult {
  const key = `${params.wallpaperId}|${params.keySuffix ?? 'test'}`;
  const entry: BakedCacheEntry = {
    key,
    wallpaperId: params.wallpaperId,
    url: params.url,
    width: params.width ?? 640,
    height: params.height ?? 360,
    refCount: 1,
  };
  bakedCache.set(key, entry);
  evictBakedCacheIfNeeded();
  let released = false;
  return {
    url: entry.url,
    width: entry.width,
    height: entry.height,
    release: () => {
      if (released) return;
      released = true;
      releaseBakedCacheEntry(entry);
    },
  };
}

export function clearBakedWallpaperCacheForId(wallpaperId: string): void {
  if (!wallpaperId) return;
  bumpIdBakeEpoch(wallpaperId);
  const prefix = `${wallpaperId}|`;
  for (const [key, entry] of bakedCache) {
    if (entry.wallpaperId === wallpaperId || key.startsWith(prefix)) {
      bakedCache.delete(key);
      if (entry.refCount <= 0) {
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // ignore
        }
      } else {
        entry.orphaned = true;
      }
    }
  }
}

export function clearAllBakedWallpaperCache(): void {
  bumpGlobalBakeEpoch();
  for (const [key, entry] of bakedCache) {
    bakedCache.delete(key);
    if (entry.refCount <= 0) {
      try {
        URL.revokeObjectURL(entry.url);
      } catch {
        // ignore
      }
    } else {
      entry.orphaned = true;
    }
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode wallpaper image'));
    img.src = src;
  });
}

/**
 * Compute the exact Gaussian blur radius (in baked-canvas pixels) required so that
 * once the baked bitmap is displayed via CSS `object-fit: cover` inside the target
 * viewport, its perceived screen-space blur matches live CSS `filter: blur(blurPx)` 1:1.
 */
export function computeBakedWallpaperBlurPx(params: {
  blurPx: number;
  targetWidth: number;
  targetHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}): number {
  const safeBlur =
    typeof params.blurPx === 'number' && Number.isFinite(params.blurPx)
      ? Math.max(0, Math.min(40, params.blurPx))
      : 0;
  if (safeBlur <= 0) return 0;

  const tw = Math.max(1, params.targetWidth);
  const th = Math.max(1, params.targetHeight);
  const vw = Math.max(320, params.viewportWidth);
  const vh = Math.max(240, params.viewportHeight);
  const coverScale = Math.max(vw / tw, vh / th);
  return Math.max(0, safeBlur / coverScale);
}

/**
 * Bake blur + brightness + saturate onto an offscreen canvas with strictly non-overlapping
 * 9-patch CLAMP_TO_EDGE padding and theme-aware baseColor so transparent PNGs and blurred
 * borders never darken/bleed, returning a reference-counted blob: ObjectURL.
 */
export async function bakeStaticWallpaperBitmap(params: {
  wallpaperId: string;
  sourceUrl: string;
  blurPx: number;
  brightness: number;
  saturate: number;
  baseColor?: string;
  viewportWidth?: number;
  viewportHeight?: number;
}): Promise<BakedWallpaperResult | null> {
  const { wallpaperId, sourceUrl, blurPx, brightness, saturate } = params;
  if (!sourceUrl || typeof document === 'undefined') return null;

  const rawVw =
    typeof params.viewportWidth === 'number' && Number.isFinite(params.viewportWidth)
      ? params.viewportWidth
      : typeof window !== 'undefined'
        ? window.innerWidth || 1440
        : 1440;
  const rawVh =
    typeof params.viewportHeight === 'number' && Number.isFinite(params.viewportHeight)
      ? params.viewportHeight
      : typeof window !== 'undefined'
        ? window.innerHeight || 900
        : 900;
  const refViewportW = Math.round(Math.max(640, Math.min(2560, rawVw)) / 80) * 80;
  const refViewportH = Math.round(Math.max(400, Math.min(1600, rawVh)) / 80) * 80;

  const normalizedBaseColor = (params.baseColor || '#0b0e16').trim().toLowerCase();
  const cacheKey = `${wallpaperId}|${sourceUrl}|${blurPx}|${brightness}|${saturate}|${normalizedBaseColor}|${refViewportW}x${refViewportH}`;
  const cached = bakedCache.get(cacheKey);
  if (cached && !cached.orphaned) {
    // LRU promote
    bakedCache.delete(cacheKey);
    bakedCache.set(cacheKey, cached);
    cached.refCount += 1;
    let released = false;
    return {
      url: cached.url,
      width: cached.width,
      height: cached.height,
      release: () => {
        if (released) return;
        released = true;
        releaseBakedCacheEntry(cached);
      },
    };
  }

  const bakeEpochAtStart = getBakeEpochKey(wallpaperId);
  let task = pendingBakes.get(cacheKey);
  if (!task) {
    task = (async (): Promise<BakedCacheEntry | null> => {
      let padded: HTMLCanvasElement | null = null;
      let out: HTMLCanvasElement | null = null;
      try {
        const img = await loadHtmlImage(sourceUrl);
        if (getBakeEpochKey(wallpaperId) !== bakeEpochAtStart) return null;

        const natW = img.naturalWidth || img.width;
        const natH = img.naturalHeight || img.height;
        if (natW <= 0 || natH <= 0) return null;

        // Heavily blurred wallpapers carry no high-frequency detail; downscale smoothly for instant baking
        const maxEdge =
          blurPx >= 18 ? 1024 : blurPx >= 8 ? 1280 : 1600;
        const longest = Math.max(natW, natH, 1);
        const scale = longest > maxEdge ? maxEdge / longest : 1;
        const targetW = Math.max(64, Math.round(natW * scale));
        const targetH = Math.max(64, Math.round(natH * scale));

        // Match live CSS `filter: blur(blurPx)` 1:1 under `object-fit: cover`
        const effectiveBlur = computeBakedWallpaperBlurPx({
          blurPx,
          targetWidth: targetW,
          targetHeight: targetH,
          viewportWidth: refViewportW,
          viewportHeight: refViewportH,
        });
        const pad = effectiveBlur > 0.25 ? Math.ceil(effectiveBlur * 2.6) + 2 : 0;

        // Step 1: Strictly mutually-exclusive 9-patch CLAMP_TO_EDGE padded canvas
        // (zero overlapping draws -> zero double-alpha dark halo on translucent PNGs!)
        padded = document.createElement('canvas');
        padded.width = targetW + pad * 2;
        padded.height = targetH + pad * 2;
        const pCtx = padded.getContext('2d');
        if (!pCtx) return null;
        pCtx.clearRect(0, 0, padded.width, padded.height);
        pCtx.imageSmoothingEnabled = true;
        pCtx.imageSmoothingQuality = 'high';

        // Center region: [pad, pad, targetW, targetH]
        pCtx.drawImage(img, 0, 0, natW, natH, pad, pad, targetW, targetH);

        if (pad > 0) {
          // 4 mutually-exclusive 1px edge strips
          pCtx.drawImage(img, 0, 0, natW, 1, pad, 0, targetW, pad);
          pCtx.drawImage(
            img,
            0,
            natH - 1,
            natW,
            1,
            pad,
            pad + targetH,
            targetW,
            pad
          );
          pCtx.drawImage(img, 0, 0, 1, natH, 0, pad, pad, targetH);
          pCtx.drawImage(
            img,
            natW - 1,
            0,
            1,
            natH,
            pad + targetW,
            pad,
            pad,
            targetH
          );

          // 4 mutually-exclusive 1x1 corner pixel stretches
          pCtx.drawImage(img, 0, 0, 1, 1, 0, 0, pad, pad);
          pCtx.drawImage(img, natW - 1, 0, 1, 1, pad + targetW, 0, pad, pad);
          pCtx.drawImage(img, 0, natH - 1, 1, 1, 0, pad + targetH, pad, pad);
          pCtx.drawImage(
            img,
            natW - 1,
            natH - 1,
            1,
            1,
            pad + targetW,
            pad + targetH,
            pad,
            pad
          );
        }

        // Step 2: Fill theme-aware baseColor (#0b0e16 dark / #eef1f7 light), then composite filtered 9-patch
        out = document.createElement('canvas');
        out.width = targetW;
        out.height = targetH;
        const oCtx = out.getContext('2d');
        if (!oCtx) return null;
        oCtx.fillStyle = normalizedBaseColor;
        oCtx.fillRect(0, 0, targetW, targetH);
        oCtx.imageSmoothingEnabled = true;
        oCtx.imageSmoothingQuality = 'high';

        const filterParts: string[] = [];
        if (effectiveBlur > 0.1) {
          filterParts.push(`blur(${effectiveBlur.toFixed(2)}px)`);
        }
        if (brightness !== 100) {
          filterParts.push(`brightness(${brightness}%)`);
        }
        if (saturate !== 100) {
          filterParts.push(`saturate(${saturate}%)`);
        }
        oCtx.filter = filterParts.length > 0 ? filterParts.join(' ') : 'none';
        oCtx.drawImage(padded, -pad, -pad);
        oCtx.filter = 'none';

        // Release large padded backing store immediately before async Blob encode
        releaseTempCanvas(padded);
        padded = null;

        const mime = supportsWebpCanvasExport() ? 'image/webp' : 'image/jpeg';
        const quality = blurPx >= 10 ? 0.86 : 0.9;
        const blob = await canvasToBlobAsync(out, mime, quality);

        releaseTempCanvas(out);
        out = null;

        if (getBakeEpochKey(wallpaperId) !== bakeEpochAtStart) {
          return null;
        }

        const url = URL.createObjectURL(blob);
        const entry: BakedCacheEntry = {
          key: cacheKey,
          wallpaperId,
          url,
          width: targetW,
          height: targetH,
          refCount: 0,
        };
        bakedCache.set(cacheKey, entry);
        evictBakedCacheIfNeeded();
        return entry;
      } catch {
        return null;
      } finally {
        releaseTempCanvas(padded);
        releaseTempCanvas(out);
      }
    })().finally(() => {
      if (pendingBakes.get(cacheKey) === task) {
        pendingBakes.delete(cacheKey);
      }
    });
    pendingBakes.set(cacheKey, task);
  }

  const entry = await task;
  if (!entry || entry.orphaned || getBakeEpochKey(wallpaperId) !== bakeEpochAtStart) {
    if (entry && entry.refCount <= 0 && !bakedCache.has(entry.key)) {
      try {
        URL.revokeObjectURL(entry.url);
      } catch {
        // ignore
      }
    }
    return null;
  }
  entry.refCount += 1;
  let released = false;
  return {
    url: entry.url,
    width: entry.width,
    height: entry.height,
    release: () => {
      if (released) return;
      released = true;
      releaseBakedCacheEntry(entry);
    },
  };
}
