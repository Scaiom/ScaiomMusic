import type {
  AlbumSummary,
  ArtistDetail,
  HomeFeed,
  LibraryData,
  PlaylistDetail,
  PlaylistSummary,
  Song,
} from '../types/music';

/**
 * Platform namespace reserved for multi-platform isolation (e.g. QQ Music / NetEase Cloud Music).
 */
export type CachePlatform = 'qq' | 'netease' | 'all' | (string & {});

export const DEFAULT_CACHE_PLATFORM: CachePlatform = 'qq';

/**
 * Default TTL (in milliseconds) per catalog resource type.
 */
export const SWR_TTL = {
  home: 3 * 60 * 1000, // 3 minutes
  discover: 5 * 60 * 1000, // 5 minutes
  library: 2 * 60 * 1000, // 2 minutes
  playlist: 5 * 60 * 1000, // 5 minutes
  artist: 5 * 60 * 1000, // 5 minutes
} as const;

const MAX_CACHE_ENTRIES = 200;
const FALLBACK_SAFE_TTL_MS = 60 * 1000; // 1 minute defensive fallback when NaN/Infinity TTL is passed

interface CacheEntry<T> {
  data: T;
  updatedAt: number;
  expiresAt: number;
  stale: boolean;
}

interface InFlightRecord<T> {
  promise: Promise<T>;
  invalidated: boolean;
}

export interface CacheSnapshot<T> {
  data: T;
  updatedAt: number;
  expiresAt: number;
  isStale: boolean;
}

export interface PeekCacheOptions {
  /**
   * When true (default), returns expired/stale entries so pages can render in 0ms
   * while revalidating silently in the background (Stale-While-Revalidate).
   */
  allowStale?: boolean;
}

export interface SwrFetchOptions<T = unknown> {
  ttlMs: number;
  /**
   * Bypass fresh cache hit and trigger a network revalidation (still deduplicated in-flight).
   */
  force?: boolean;
  /**
   * Optional guard predicate to reject caching degraded/empty fallback payloads
   * so existing valid or `keepStale` snapshots are preserved under weak network conditions.
   */
  shouldCache?: (data: T) => boolean;
}

export interface InvalidateCacheOptions {
  /**
   * When true, marks matching cached entries as stale (keeps data readable via `peekCache`
   * for zero-skeleton SWR paint, while forcing the next `swrFetch` to hit the backend).
   * When false (default), deletes matching entries completely (required on login/logout).
   */
  keepStale?: boolean;
}

const cacheStore = new Map<string, CacheEntry<unknown>>();
const inFlightStore = new Map<string, InFlightRecord<unknown>>();

/**
 * Build a platform-prefixed cache key, e.g. `qq:home` or `qq:playlist:pl-liked`.
 */
export function buildCacheKey(
  resource: string,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  const cleanPlatform = platform.trim() || DEFAULT_CACHE_PLATFORM;
  const cleanResource = resource.replace(/^:+/, '');
  return `${cleanPlatform}:${cleanResource}`;
}

function touchEntry(key: string, entry: CacheEntry<unknown>): void {
  cacheStore.delete(key);
  cacheStore.set(key, entry);
}

function isEntryStale(entry: CacheEntry<unknown>, now = Date.now()): boolean {
  return entry.stale || !Number.isFinite(entry.expiresAt) || now >= entry.expiresAt;
}

function evictOverflow(): void {
  if (cacheStore.size <= MAX_CACHE_ENTRIES) return;
  const now = Date.now();

  // Tier 1: Evict stale / expired entries first so stale 0ms-paint entries never push out fresh data
  for (const [key, entry] of cacheStore.entries()) {
    if (cacheStore.size <= MAX_CACHE_ENTRIES) return;
    if (isEntryStale(entry, now)) {
      cacheStore.delete(key);
    }
  }

  // Tier 2: Evict oldest remaining fresh entries in LRU order
  while (cacheStore.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cacheStore.keys().next().value;
    if (oldestKey === undefined) break;
    cacheStore.delete(oldestKey);
  }
}

/**
 * Synchronously read cached data in O(1).
 * By default returns stale entries as well so pages can mount instantaneously without skeleton flashes.
 * Only promotes non-stale entries in LRU order so stale reads do not evict fresh entries.
 */
export function peekCache<T>(
  key: string,
  options?: PeekCacheOptions
): T | undefined {
  const entry = cacheStore.get(key) as CacheEntry<T> | undefined;
  if (!entry) return undefined;

  const allowStale = options?.allowStale ?? true;
  const isStale = isEntryStale(entry);
  if (!allowStale && isStale) {
    return undefined;
  }

  if (!isStale) {
    touchEntry(key, entry);
  }
  return entry.data;
}

/**
 * Synchronously inspect cached data alongside its freshness metadata.
 */
export function peekCacheEntry<T>(key: string): CacheSnapshot<T> | undefined {
  const entry = cacheStore.get(key) as CacheEntry<T> | undefined;
  if (!entry) return undefined;

  const isStale = isEntryStale(entry);
  if (!isStale) {
    touchEntry(key, entry);
  }
  return {
    data: entry.data,
    updatedAt: entry.updatedAt,
    expiresAt: entry.expiresAt,
    isStale,
  };
}

/**
 * Write or update a fresh entry in memory cache with two-tier LRU eviction.
 * Guards against `undefined` payloads and `NaN` / non-positive TTLs.
 */
export function setCache<T>(key: string, data: T, ttlMs: number): void {
  if (data === undefined) return;
  const now = Date.now();
  const normalizedTtl = Number.isFinite(ttlMs) ? ttlMs : FALLBACK_SAFE_TTL_MS;
  const isImmediatelyStale = normalizedTtl <= 0;
  const safeTtl = isImmediatelyStale ? 0 : normalizedTtl;
  touchEntry(key, {
    data,
    updatedAt: now,
    expiresAt: now + safeTtl,
    stale: isImmediatelyStale,
  });
  evictOverflow();
}

/**
 * Fetch data through the SWR memory cache with TTL checks and in-flight request deduplication.
 * - Fresh hit (within TTL & not marked stale & not forced): resolves immediately with cached data.
 * - Stale hit / miss / forced: deduplicates concurrent requests per key and refreshes cache on success.
 * - Protected against stale writes if `invalidateCache` is called while a request is in-flight,
 *   and skips overwriting existing `keepStale` snapshots when `shouldCache(result)` returns false.
 */
export function swrFetch<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: SwrFetchOptions<T>
): Promise<T> {
  const now = Date.now();
  const existing = cacheStore.get(key) as CacheEntry<T> | undefined;
  const isFresh = Boolean(existing && !isEntryStale(existing, now));

  if (!options.force && isFresh && existing) {
    touchEntry(key, existing);
    return Promise.resolve(existing.data);
  }

  const pending = inFlightStore.get(key) as InFlightRecord<T> | undefined;
  if (pending && !pending.invalidated) {
    return pending.promise;
  }

  const record: InFlightRecord<T> = {
    promise: undefined as unknown as Promise<T>,
    invalidated: false,
  };
  inFlightStore.set(key, record);

  let rawPromise: Promise<T>;
  try {
    rawPromise = Promise.resolve(fetcher());
  } catch (err) {
    if (inFlightStore.get(key) === record) {
      inFlightStore.delete(key);
    }
    return Promise.reject(err);
  }

  const promise = rawPromise
    .then((result) => {
      if (inFlightStore.get(key) === record) {
        inFlightStore.delete(key);
      }
      if (!record.invalidated && result !== undefined) {
        const allowWrite = options.shouldCache
          ? Boolean(options.shouldCache(result))
          : true;
        if (allowWrite) {
          setCache(key, result, options.ttlMs);
        }
      }
      return result;
    })
    .catch((err) => {
      if (inFlightStore.get(key) === record) {
        inFlightStore.delete(key);
      }
      throw err;
    });

  record.promise = promise;
  return promise;
}

/**
 * Invalidate all cache entries whose keys start with `prefix` (empty prefix matches all entries).
 * Also marks matching in-flight requests as invalidated so stale responses cannot pollute the cache.
 */
export function invalidateCache(
  prefix = '',
  options?: InvalidateCacheOptions
): void {
  const keepStale = options?.keepStale ?? false;

  for (const [key, entry] of cacheStore.entries()) {
    if (!prefix || key.startsWith(prefix)) {
      if (keepStale) {
        entry.stale = true;
        entry.expiresAt = 0;
      } else {
        cacheStore.delete(key);
      }
    }
  }

  for (const [key, record] of inFlightStore.entries()) {
    if (!prefix || key.startsWith(prefix)) {
      record.invalidated = true;
      inFlightStore.delete(key);
    }
  }
}

/**
 * Clear the entire in-memory SWR cache and invalidate all in-flight writes.
 */
export function clearCache(): void {
  invalidateCache('');
}

/**
 * Lightweight inspection helper for diagnostics/testing.
 */
export function getCacheStats(): { size: number; inFlight: number } {
  return {
    size: cacheStore.size,
    inFlight: inFlightStore.size,
  };
}

// ---------------------------------------------------------------------------
// Fast Structural Equality Comparators (avoid redundant re-renders on SWR sync)
// ---------------------------------------------------------------------------

export function areSongsEqual(a: Song[], b: Song[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id ||
      x.mid !== y.mid ||
      (x.platform ?? 'qq') !== (y.platform ?? 'qq') ||
      x.title !== y.title ||
      x.artistText !== y.artistText ||
      x.coverUrl !== y.coverUrl ||
      x.durationMs !== y.durationMs ||
      x.album?.mid !== y.album?.mid ||
      x.album?.name !== y.album?.name ||
      x.isVip !== y.isVip ||
      x.hasSq !== y.hasSq ||
      x.hasHiRes !== y.hasHiRes
    ) {
      return false;
    }
  }
  return true;
}

export function arePlaylistsEqual(
  a: PlaylistSummary[],
  b: PlaylistSummary[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id ||
      (x.platform ?? 'qq') !== (y.platform ?? 'qq') ||
      x.title !== y.title ||
      x.coverUrl !== y.coverUrl ||
      x.songCount !== y.songCount ||
      x.playCount !== y.playCount ||
      x.creator !== y.creator
    ) {
      return false;
    }
  }
  return true;
}

export function areAlbumsEqual(a: AlbumSummary[], b: AlbumSummary[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id ||
      x.mid !== y.mid ||
      (x.platform ?? 'qq') !== (y.platform ?? 'qq') ||
      x.title !== y.title ||
      x.artistName !== y.artistName ||
      x.coverUrl !== y.coverUrl ||
      x.releaseDate !== y.releaseDate ||
      x.songCount !== y.songCount ||
      x.albumType !== y.albumType
    ) {
      return false;
    }
  }
  return true;
}

export function isHomeFeedEqual(
  a: HomeFeed | null,
  b: HomeFeed | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.greeting === b.greeting &&
    areSongsEqual(a.dailySongs ?? [], b.dailySongs ?? []) &&
    areSongsEqual(a.fmSongs ?? [], b.fmSongs ?? []) &&
    arePlaylistsEqual(a.recommendPlaylists ?? [], b.recommendPlaylists ?? []) &&
    areAlbumsEqual(a.newAlbums ?? [], b.newAlbums ?? [])
  );
}

export function isLibraryDataEqual(
  a: LibraryData | null,
  b: LibraryData | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.likedPlaylistId === b.likedPlaylistId &&
    areSongsEqual(a.likedSongs ?? [], b.likedSongs ?? []) &&
    arePlaylistsEqual(a.createdPlaylists ?? [], b.createdPlaylists ?? []) &&
    arePlaylistsEqual(a.collectedPlaylists ?? [], b.collectedPlaylists ?? []) &&
    areAlbumsEqual(a.collectedAlbums ?? [], b.collectedAlbums ?? [])
  );
}

export function isPlaylistDetailEqual(
  a: PlaylistDetail | null,
  b: PlaylistDetail | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    (a.platform ?? 'qq') === (b.platform ?? 'qq') &&
    a.title === b.title &&
    a.coverUrl === b.coverUrl &&
    a.creator === b.creator &&
    a.description === b.description &&
    a.songCount === b.songCount &&
    a.updatedAt === b.updatedAt &&
    areSongsEqual(a.songs ?? [], b.songs ?? [])
  );
}

export function isArtistDetailEqual(
  a: ArtistDetail | null,
  b: ArtistDetail | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.mid === b.mid &&
    (a.platform ?? 'qq') === (b.platform ?? 'qq') &&
    a.name === b.name &&
    a.avatar === b.avatar &&
    a.description === b.description &&
    a.fansCount === b.fansCount &&
    a.songCount === b.songCount &&
    a.albumCount === b.albumCount &&
    areSongsEqual(a.hotSongs ?? [], b.hotSongs ?? []) &&
    areAlbumsEqual(a.albums ?? [], b.albums ?? [])
  );
}
