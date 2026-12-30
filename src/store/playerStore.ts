import { create } from 'zustand';
import {
  MOCK_NETEASE_USER_PROFILE,
  MOCK_SONGS,
  MOCK_USER_PROFILE,
  catalogToggleLike,
  isTauriRuntime,
  playbackSaveState,
  windowSetCloseToTray,
  type PersistedPlaybackSession,
} from '../services/api';
import { isPredominantlyChineseLyrics } from '../utils/lyricMotion';
import type { LyricContentMode } from '../utils/lyricCensor';
export type { LyricContentMode };
import {
  DEFAULT_SIDEBAR_NAV_ORDER,
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type ActivePage,
  type ArtistTarget,
  type LyricFontMode,
  type LyricStyle,
  type LyricsLayout,
  type MusicPlatform,
  type ParsedLyrics,
  type PlayMode,
  type PlayQuality,
  type PlayerStyle,
  type SidebarNavId,
  type Song,
  type StageTab,
  type ThemeMode,
  type UserProfile,
} from '../types/music';

const SIDEBAR_ORDER_STORAGE_KEY = 'scaiom:sidebar-nav-order';
const SEARCH_HISTORY_STORAGE_KEY = 'scaiom:search-history';
const PLAYBACK_SESSION_STORAGE_KEY = 'scaiom:playback-session';
const LYRIC_CONTENT_MODE_STORAGE_KEY = 'scaiom:lyric-content-mode';
const DEFAULT_PLATFORM_STORAGE_KEY = 'scaiom:default-platform';
const DUAL_PLATFORM_UNIFIED_STORAGE_KEY = 'scaiom:dual-platform-unified';

function loadDefaultPlatform(): MusicPlatform {
  if (typeof window === 'undefined') return 'qq';
  try {
    const raw = window.localStorage.getItem(DEFAULT_PLATFORM_STORAGE_KEY);
    return raw === 'netease' ? 'netease' : 'qq';
  } catch {
    return 'qq';
  }
}

function saveDefaultPlatform(platform: MusicPlatform): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DEFAULT_PLATFORM_STORAGE_KEY, platform);
  } catch {
    // ignore storage quota errors
  }
}

function loadDualPlatformUnified(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(DUAL_PLATFORM_UNIFIED_STORAGE_KEY);
    return raw === 'true';
  } catch {
    return false;
  }
}

function saveDualPlatformUnified(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      DUAL_PLATFORM_UNIFIED_STORAGE_KEY,
      enabled ? 'true' : 'false'
    );
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Unified cross-platform heart checker:
 * - QQ songs strictly check `likedIds`
 * - NetEase songs strictly check `neteaseLikedIds`
 */
export function isSongLiked(
  song: Pick<Song, 'id' | 'platform'> | null | undefined,
  likedIds: number[],
  neteaseLikedIds: number[]
): boolean {
  if (!song) return false;
  return resolvePlatform(song.platform) === 'netease'
    ? neteaseLikedIds.includes(song.id)
    : likedIds.includes(song.id);
}

function loadLyricContentMode(): LyricContentMode {
  if (typeof window === 'undefined') return 'explicit';
  try {
    const raw = window.localStorage.getItem(LYRIC_CONTENT_MODE_STORAGE_KEY);
    return raw === 'clean' ? 'clean' : 'explicit';
  } catch {
    return 'explicit';
  }
}

function saveLyricContentMode(mode: LyricContentMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LYRIC_CONTENT_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage quota / privacy mode errors
  }
}
const MAX_SEARCH_HISTORY = 14;
const MAX_PERSISTED_QUEUE = 250;

const VALID_PLAY_MODES = new Set<PlayMode>(['loop', 'shuffle', 'single', 'sequence']);
const VALID_QUALITIES = new Set<PlayQuality>(['std', 'hq', 'sq']);

/**
 * Normalizes persisted or external quality strings.
 * Legacy unplayable `'hires'` values seamlessly migrate to `'sq'` lossless.
 */
export function normalizePlayQuality(raw: unknown): PlayQuality {
  if (typeof raw !== 'string') return 'sq';
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'hires' ||
    normalized === 'hi-res' ||
    normalized === 'hi_res' ||
    normalized === 'master' ||
    normalized === 'hr'
  ) {
    return 'sq';
  }
  if (VALID_QUALITIES.has(normalized as PlayQuality)) {
    return normalized as PlayQuality;
  }
  return 'sq';
}

function isValidPersistedSong(raw: unknown): raw is Song {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<Song>;
  return (
    typeof candidate.title === 'string' &&
    candidate.title.trim().length > 0 &&
    typeof candidate.mid === 'string' &&
    typeof candidate.id === 'number' &&
    typeof candidate.durationMs === 'number' &&
    Array.isArray(candidate.artists) &&
    typeof candidate.artistText === 'string' &&
    Boolean(candidate.album && typeof candidate.album === 'object')
  );
}

function clampPersistedQueue(
  queue: Song[],
  currentSong: Song | null,
  queueIndex: number
): { queue: Song[]; queueIndex: number } {
  let trimmed = queue.filter(isValidPersistedSong);
  let resolvedIndex = queueIndex;

  if (trimmed.length > MAX_PERSISTED_QUEUE) {
    const safeIdx = Math.max(0, Math.min(resolvedIndex, trimmed.length - 1));
    const half = Math.floor(MAX_PERSISTED_QUEUE / 2);
    const start = Math.min(
      Math.max(0, safeIdx - half),
      Math.max(0, trimmed.length - MAX_PERSISTED_QUEUE)
    );
    trimmed = trimmed.slice(start, start + MAX_PERSISTED_QUEUE);
    resolvedIndex = safeIdx - start;
  }

  if (currentSong && isValidPersistedSong(currentSong)) {
    const found = trimmed.findIndex((item) => isSameTrack(item, currentSong));
    if (found !== -1) {
      resolvedIndex = found;
    } else {
      trimmed = [currentSong, ...trimmed].slice(0, MAX_PERSISTED_QUEUE);
      resolvedIndex = 0;
    }
  } else {
    resolvedIndex = trimmed.length > 0 ? 0 : -1;
  }

  return { queue: trimmed, queueIndex: resolvedIndex };
}

function normalizePersistedPlayback(
  raw: Partial<PersistedPlaybackSession> | null | undefined
): {
  currentSong: Song | null;
  queue: Song[];
  queueIndex: number;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  isMuted: boolean;
  playMode: PlayMode;
  quality: PlayQuality;
  closeToTray: boolean;
  savedAt: number;
} | null {
  if (!raw || typeof raw !== 'object') return null;

  const currentSong = isValidPersistedSong(raw.currentSong)
    ? raw.currentSong
    : null;
  const rawQueue = Array.isArray(raw.queue) ? raw.queue : [];
  const { queue, queueIndex } = clampPersistedQueue(
    rawQueue,
    currentSong,
    typeof raw.queueIndex === 'number' ? raw.queueIndex : 0
  );

  const resolvedSong =
    currentSong ?? (queueIndex >= 0 && queue[queueIndex] ? queue[queueIndex] : null);
  const durationMs = resolvedSong ? Math.max(0, resolvedSong.durationMs) : 0;
  const rawTime =
    typeof raw.currentTimeMs === 'number' && Number.isFinite(raw.currentTimeMs)
      ? Math.max(0, Math.round(raw.currentTimeMs))
      : 0;
  const currentTimeMs =
    durationMs > 0 ? Math.min(rawTime, durationMs) : rawTime;

  const volume =
    typeof raw.volume === 'number' && Number.isFinite(raw.volume)
      ? Math.max(0, Math.min(1, raw.volume))
      : 0.78;
  const isMuted = typeof raw.isMuted === 'boolean' ? raw.isMuted : volume === 0;
  const playMode: PlayMode =
    typeof raw.playMode === 'string' && VALID_PLAY_MODES.has(raw.playMode as PlayMode)
      ? (raw.playMode as PlayMode)
      : 'loop';
  const quality: PlayQuality = normalizePlayQuality(raw.quality);
  const closeToTray =
    typeof raw.closeToTray === 'boolean' ? raw.closeToTray : true;
  const savedAt =
    typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt)
      ? raw.savedAt
      : 0;

  return {
    currentSong: resolvedSong,
    queue,
    queueIndex,
    currentTimeMs,
    durationMs,
    volume,
    isMuted,
    playMode,
    quality,
    closeToTray,
    savedAt,
  };
}

let lastLocalPlaybackSavedAt = 0;

export function getLocalPlaybackSavedAt(): number {
  return lastLocalPlaybackSavedAt;
}

function loadPlaybackSessionFromStorage() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PLAYBACK_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedPlaybackSession>;
    const normalized = normalizePersistedPlayback(parsed);
    if (normalized) {
      lastLocalPlaybackSavedAt = normalized.savedAt;
      // Persist automatic legacy migration (e.g. 'hires' -> 'sq') cleanly back to storage
      if (typeof parsed.quality === 'string' && parsed.quality !== normalized.quality) {
        try {
          window.localStorage.setItem(
            PLAYBACK_SESSION_STORAGE_KEY,
            JSON.stringify({ ...parsed, quality: normalized.quality })
          );
        } catch {
          // ignore storage quota errors
        }
      }
    }
    return normalized;
  } catch {
    return null;
  }
}

let diskSaveTimer: number | null = null;

function buildPlaybackSnapshotFromState(state: PlayerState): PersistedPlaybackSession {
  const { queue, queueIndex } = clampPersistedQueue(
    state.queue,
    state.currentSong,
    state.queueIndex
  );
  const rawTime = Math.max(
    0,
    Math.round(playbackClock.currentTimeMs || state.currentTimeMs || 0)
  );
  const maxDur = state.currentSong?.durationMs || state.durationMs || 0;
  const currentTimeMs = maxDur > 0 ? Math.min(rawTime, maxDur) : rawTime;
  const savedAt = Date.now();
  lastLocalPlaybackSavedAt = savedAt;

  return {
    currentSong: state.currentSong,
    queue,
    queueIndex,
    currentTimeMs,
    volume: Math.max(0, Math.min(1, state.volume)),
    isMuted: state.isMuted,
    playMode: state.playMode,
    quality: state.quality,
    closeToTray: state.closeToTray,
    savedAt,
  };
}

function writePlaybackSessionToLocalStorage(snapshot: PersistedPlaybackSession): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PLAYBACK_SESSION_STORAGE_KEY,
      JSON.stringify(snapshot)
    );
  } catch {
    // ignore quota errors
  }
}

/**
 * Persist current song, queue, playback progress, volume, mute, playMode, quality & closeToTray.
 * - Always writes `localStorage` synchronously for zero-flash startup.
 * - In Tauri desktop runtime, also writes atomic `%APPDATA%\ScaiomMusic\playback_state.json`.
 */
export async function persistPlaybackSessionNow(
  flushDiskImmediately = false
): Promise<void> {
  const snapshot = buildPlaybackSnapshotFromState(usePlayerStore.getState());
  writePlaybackSessionToLocalStorage(snapshot);

  if (!isTauriRuntime()) return;

  if (flushDiskImmediately) {
    if (diskSaveTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(diskSaveTimer);
      diskSaveTimer = null;
    }
    await playbackSaveState(snapshot);
    return;
  }

  if (typeof window !== 'undefined') {
    if (diskSaveTimer !== null) {
      window.clearTimeout(diskSaveTimer);
    }
    diskSaveTimer = window.setTimeout(() => {
      diskSaveTimer = null;
      const latest = buildPlaybackSnapshotFromState(usePlayerStore.getState());
      writePlaybackSessionToLocalStorage(latest);
      void playbackSaveState(latest);
    }, 350);
  }
}

function loadSearchHistory(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = item.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= MAX_SEARCH_HISTORY) break;
    }
    return out;
  } catch {
    return [];
  }
}

function saveSearchHistory(history: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SEARCH_HISTORY_STORAGE_KEY,
      JSON.stringify(history)
    );
  } catch {
    // ignore storage errors
  }
}
const PLAYER_VISUAL_PREFS_STORAGE_KEY = 'scaiom:player-visual-prefs';

interface StoredPlayerVisualPrefs {
  playerStyle?: PlayerStyle;
  lyricStyle?: LyricStyle;
  lyricFontMode?: LyricFontMode;
  customLyricFont?: string;
  lyricFontScale?: number;
  depthBlurEnabled?: boolean;
}

const VALID_PLAYER_STYLES = new Set<PlayerStyle>(['editorial', 'apple', 'lyricify']);
const VALID_LYRIC_STYLES = new Set<LyricStyle>(['apple-glow', 'amll-duet', 'editorial-bold']);

function clampLyricFontScale(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.round(Math.max(0.75, Math.min(1.45, v)) * 100) / 100;
}

function loadPlayerVisualPrefs(): {
  playerStyle: PlayerStyle;
  lyricStyle: LyricStyle;
  lyricFontMode: LyricFontMode;
  customLyricFont: string;
  lyricFontScale: number;
  depthBlurEnabled: boolean;
} {
  const fallback = {
    playerStyle: 'editorial' as PlayerStyle,
    lyricStyle: 'editorial-bold' as LyricStyle,
    lyricFontMode: 'preset' as LyricFontMode,
    customLyricFont: '',
    lyricFontScale: 1,
    depthBlurEnabled: true,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(PLAYER_VISUAL_PREFS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as StoredPlayerVisualPrefs;
    return {
      playerStyle:
        parsed.playerStyle && VALID_PLAYER_STYLES.has(parsed.playerStyle)
          ? parsed.playerStyle
          : fallback.playerStyle,
      lyricStyle:
        parsed.lyricStyle && VALID_LYRIC_STYLES.has(parsed.lyricStyle)
          ? parsed.lyricStyle
          : fallback.lyricStyle,
      lyricFontMode:
        parsed.lyricFontMode === 'custom' || parsed.lyricFontMode === 'preset'
          ? parsed.lyricFontMode
          : fallback.lyricFontMode,
      customLyricFont:
        typeof parsed.customLyricFont === 'string' ? parsed.customLyricFont : '',
      lyricFontScale:
        typeof parsed.lyricFontScale === 'number'
          ? clampLyricFontScale(parsed.lyricFontScale)
          : fallback.lyricFontScale,
      depthBlurEnabled:
        typeof parsed.depthBlurEnabled === 'boolean'
          ? parsed.depthBlurEnabled
          : fallback.depthBlurEnabled,
    };
  } catch {
    return fallback;
  }
}

function savePlayerVisualPrefs(prefs: StoredPlayerVisualPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PLAYER_VISUAL_PREFS_STORAGE_KEY,
      JSON.stringify(prefs)
    );
  } catch {
    // ignore storage quota errors
  }
}

function normalizeSidebarNavOrder(raw: unknown): SidebarNavId[] {
  const validSet = new Set<SidebarNavId>(DEFAULT_SIDEBAR_NAV_ORDER);
  const seen = new Set<SidebarNavId>();
  const result: SidebarNavId[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        typeof item === 'string' &&
        validSet.has(item as SidebarNavId) &&
        !seen.has(item as SidebarNavId)
      ) {
        const navId = item as SidebarNavId;
        seen.add(navId);
        result.push(navId);
      }
    }
  }
  for (const fallback of DEFAULT_SIDEBAR_NAV_ORDER) {
    if (!seen.has(fallback)) {
      result.push(fallback);
    }
  }
  return result;
}

function loadSidebarNavOrder(): SidebarNavId[] {
  if (typeof window === 'undefined') return [...DEFAULT_SIDEBAR_NAV_ORDER];
  try {
    const raw = window.localStorage.getItem(SIDEBAR_ORDER_STORAGE_KEY);
    if (!raw) return [...DEFAULT_SIDEBAR_NAV_ORDER];
    return normalizeSidebarNavOrder(JSON.parse(raw));
  } catch {
    return [...DEFAULT_SIDEBAR_NAV_ORDER];
  }
}

function saveSidebarNavOrder(order: SidebarNavId[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SIDEBAR_ORDER_STORAGE_KEY,
      JSON.stringify(order)
    );
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export type CustomWallpaperScope = 'all' | 'main' | 'stage';

export interface WallpaperHistoryItem {
  id: string;
  name: string;
  dataUrl: string;
  thumbUrl: string;
  addedAt: number;
}

export interface CustomWallpaperConfig {
  enabled: boolean;
  scope: CustomWallpaperScope;
  activeId: string | null;
  history: WallpaperHistoryItem[];
  blurPx: number;
  brightness: number;
  saturate: number;
  gradientOpacity: number;
}

export const MAX_WALLPAPER_HISTORY = 12;

export const DEFAULT_CUSTOM_WALLPAPER_PARAMS = {
  blurPx: 10,
  brightness: 78,
  saturate: 110,
  gradientOpacity: 58,
} as const;

export const DEFAULT_CUSTOM_WALLPAPER: CustomWallpaperConfig = {
  enabled: false,
  scope: 'all',
  activeId: null,
  history: [],
  ...DEFAULT_CUSTOM_WALLPAPER_PARAMS,
};

const WALLPAPER_META_STORAGE_KEY = 'scaiom:custom-wallpaper-meta';
const WALLPAPER_IDB_NAME = 'scaiom_wallpapers_db';
const WALLPAPER_IDB_VERSION = 1;
const WALLPAPER_IDB_STORE = 'wallpapers';
const VALID_WALLPAPER_SCOPES = new Set<CustomWallpaperScope>(['all', 'main', 'stage']);

interface StoredWallpaperMetaEntry {
  id: string;
  name: string;
  addedAt: number;
  thumbUrl?: string;
}

interface StoredWallpaperMeta {
  enabled?: boolean;
  scope?: CustomWallpaperScope;
  activeId?: string | null;
  blurPx?: number;
  brightness?: number;
  saturate?: number;
  gradientOpacity?: number;
  historyMeta?: StoredWallpaperMetaEntry[];
}

function clampWallpaperNumber(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.round(Math.max(min, Math.min(max, v)));
}

function normalizeWallpaperScope(raw: unknown): CustomWallpaperScope {
  if (typeof raw === 'string' && VALID_WALLPAPER_SCOPES.has(raw as CustomWallpaperScope)) {
    return raw as CustomWallpaperScope;
  }
  return DEFAULT_CUSTOM_WALLPAPER.scope;
}

function loadCustomWallpaperMetaFromStorage(): CustomWallpaperConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_CUSTOM_WALLPAPER, history: [] };
  }
  try {
    const raw = window.localStorage.getItem(WALLPAPER_META_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CUSTOM_WALLPAPER, history: [] };
    const parsed = JSON.parse(raw) as StoredWallpaperMeta;
    const seen = new Set<string>();
    const history: WallpaperHistoryItem[] = [];
    if (Array.isArray(parsed.historyMeta)) {
      for (const entry of parsed.historyMeta) {
        if (!entry || typeof entry.id !== 'string' || !entry.id.trim() || seen.has(entry.id)) {
          continue;
        }
        seen.add(entry.id);
        history.push({
          id: entry.id,
          name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '自定义壁纸',
          dataUrl: '',
          thumbUrl: typeof entry.thumbUrl === 'string' ? entry.thumbUrl : '',
          addedAt:
            typeof entry.addedAt === 'number' && Number.isFinite(entry.addedAt)
              ? entry.addedAt
              : Date.now(),
        });
        if (history.length >= MAX_WALLPAPER_HISTORY) break;
      }
    }
    const activeId =
      typeof parsed.activeId === 'string' && parsed.activeId.trim().length > 0
        ? parsed.activeId
        : history[0]?.id ?? null;

    return {
      enabled: Boolean(parsed.enabled) && Boolean(activeId),
      scope: normalizeWallpaperScope(parsed.scope),
      activeId,
      history,
      blurPx: clampWallpaperNumber(parsed.blurPx, 0, 40, DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx),
      brightness: clampWallpaperNumber(
        parsed.brightness,
        25,
        130,
        DEFAULT_CUSTOM_WALLPAPER_PARAMS.brightness
      ),
      saturate: clampWallpaperNumber(
        parsed.saturate,
        0,
        160,
        DEFAULT_CUSTOM_WALLPAPER_PARAMS.saturate
      ),
      gradientOpacity: clampWallpaperNumber(
        parsed.gradientOpacity,
        0,
        100,
        DEFAULT_CUSTOM_WALLPAPER_PARAMS.gradientOpacity
      ),
    };
  } catch {
    return { ...DEFAULT_CUSTOM_WALLPAPER, history: [] };
  }
}

function saveCustomWallpaperMetaToStorage(config: CustomWallpaperConfig): void {
  if (typeof window === 'undefined') return;
  const baseMeta: StoredWallpaperMeta = {
    enabled: config.enabled,
    scope: config.scope,
    activeId: config.activeId,
    blurPx: config.blurPx,
    brightness: config.brightness,
    saturate: config.saturate,
    gradientOpacity: config.gradientOpacity,
    historyMeta: config.history.slice(0, MAX_WALLPAPER_HISTORY).map((item) => ({
      id: item.id,
      name: item.name,
      addedAt: item.addedAt,
      thumbUrl: item.thumbUrl,
    })),
  };
  try {
    window.localStorage.setItem(WALLPAPER_META_STORAGE_KEY, JSON.stringify(baseMeta));
  } catch {
    // Fallback without thumbnails if localStorage quota is tight; full images live in IndexedDB
    try {
      const compactMeta: StoredWallpaperMeta = {
        ...baseMeta,
        historyMeta: config.history.slice(0, MAX_WALLPAPER_HISTORY).map((item) => ({
          id: item.id,
          name: item.name,
          addedAt: item.addedAt,
        })),
      };
      window.localStorage.setItem(WALLPAPER_META_STORAGE_KEY, JSON.stringify(compactMeta));
    } catch {
      // ignore storage errors
    }
  }
}

let wallpaperDbPromise: Promise<IDBDatabase | null> | null = null;
let wallpaperHydratePromise: Promise<void> | null = null;
let wallpaperClearedBeforeHydrate = false;
const wallpaperDeletedIds = new Set<string>();

function openWallpaperDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (wallpaperDbPromise) return wallpaperDbPromise;

  wallpaperDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(WALLPAPER_IDB_NAME, WALLPAPER_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(WALLPAPER_IDB_STORE)) {
          db.createObjectStore(WALLPAPER_IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          wallpaperDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        wallpaperDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        wallpaperDbPromise = null;
        resolve(null);
      };
    } catch {
      wallpaperDbPromise = null;
      resolve(null);
    }
  });

  return wallpaperDbPromise;
}

async function idbGetAllWallpapers(): Promise<WallpaperHistoryItem[]> {
  const db = await openWallpaperDb();
  if (!db) return [];
  return new Promise<WallpaperHistoryItem[]>((resolve) => {
    try {
      const tx = db.transaction(WALLPAPER_IDB_STORE, 'readonly');
      const store = tx.objectStore(WALLPAPER_IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        const valid: WallpaperHistoryItem[] = [];
        for (const row of rows) {
          if (
            row &&
            typeof row.id === 'string' &&
            typeof row.dataUrl === 'string' &&
            row.dataUrl.length > 0
          ) {
            valid.push({
              id: row.id,
              name: typeof row.name === 'string' && row.name.trim() ? row.name : '自定义壁纸',
              dataUrl: row.dataUrl,
              thumbUrl: typeof row.thumbUrl === 'string' ? row.thumbUrl : row.dataUrl,
              addedAt:
                typeof row.addedAt === 'number' && Number.isFinite(row.addedAt)
                  ? row.addedAt
                  : 0,
            });
          }
        }
        resolve(valid);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbPutAndPruneWallpapers(
  item: WallpaperHistoryItem,
  evictedIds: string[]
): Promise<void> {
  const db = await openWallpaperDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(WALLPAPER_IDB_STORE, 'readwrite');
      const store = tx.objectStore(WALLPAPER_IDB_STORE);
      store.put(item);
      for (const id of evictedIds) {
        if (id && id !== item.id) {
          store.delete(id);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDeleteWallpaper(id: string): Promise<void> {
  const db = await openWallpaperDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(WALLPAPER_IDB_STORE, 'readwrite');
      tx.objectStore(WALLPAPER_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbClearWallpapers(): Promise<void> {
  const db = await openWallpaperDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(WALLPAPER_IDB_STORE, 'readwrite');
      tx.objectStore(WALLPAPER_IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * High-frequency non-reactive playback clock updated synchronously by AudioEngine rAF.
 * Components like LyricRenderer & AmbientBackground may read this inside their own rAF
 * loops for 60~120fps motion without triggering full React component tree re-renders.
 */
export const playbackClock = {
  currentTimeMs: 0,
  durationMs: MOCK_SONGS[0].durationMs,
  fftEnergy: 0,
  isPlaying: false,
};

export type NavDirection = 'push' | 'back' | 'forward' | 'replace';

export interface NavEntry {
  entryId: string;
  page: ActivePage;
  playlistId: string | null;
  playlistPlatform?: MusicPlatform;
  artistTarget?: ArtistTarget | null;
  searchKeyword?: string;
  scrollTop?: number;
  viewState?: Record<string, unknown>;
}

const MAX_NAV_HISTORY = 100;
let navEntrySeq = 1;

function createNavEntryId(): string {
  navEntrySeq += 1;
  return `nav-${navEntrySeq}`;
}

type MainScrollCaptureFn = (expectedEntryId: string) => number | null;
let mainScrollCaptureFn: MainScrollCaptureFn | null = null;

/**
 * Registered by `App.tsx` so every store navigation action synchronously captures
 * the departing entry's exact `<main>` scrollTop before `navIndex` changes,
 * guarded by `expectedEntryId` so rapid Back/Forward clicks never overwrite an
 * unsettled entry's saved scroll position.
 */
export function registerMainScrollCapture(fn: MainScrollCaptureFn | null): void {
  mainScrollCaptureFn = fn;
}

/**
 * Returns the currently active `NavEntry` snapshot synchronously (safe inside
 * page `useState` initializers on mount).
 */
export function getCurrentNavEntry(): NavEntry {
  const state = usePlayerStore.getState();
  return state.navHistory[state.navIndex] ?? state.navHistory[0];
}

function isSameArtistTarget(
  a: ArtistTarget | null | undefined,
  b: ArtistTarget | null | undefined
): boolean {
  if (!a || !b) return false;
  if (resolvePlatform(a.platform) !== resolvePlatform(b.platform)) return false;
  const midA = a.mid?.trim() || '';
  const midB = b.mid?.trim() || '';
  if (midA && midB) return midA === midB;
  if (a.id && a.id > 0 && b.id && b.id > 0) return a.id === b.id;
  const nameA = a.name.trim().toLowerCase();
  const nameB = b.name.trim().toLowerCase();
  return Boolean(nameA && nameB && nameA === nameB);
}

function snapshotCurrentEntryScroll(
  navHistory: NavEntry[],
  navIndex: number
): NavEntry[] {
  const current = navHistory[navIndex];
  if (!current || !mainScrollCaptureFn) return navHistory;
  const captured = mainScrollCaptureFn(current.entryId);
  if (captured === null || !Number.isFinite(captured)) return navHistory;
  const clamped = Math.max(0, Math.round(captured));
  if ((current.scrollTop ?? 0) === clamped) return navHistory;
  const next = navHistory.slice();
  next[navIndex] = { ...current, scrollTop: clamped };
  return next;
}

function appendNavEntry(
  navHistory: NavEntry[],
  navIndex: number,
  nextEntry: NavEntry
): { navHistory: NavEntry[]; navIndex: number } {
  const withScroll = snapshotCurrentEntryScroll(navHistory, navIndex);
  const sliced = withScroll.slice(0, navIndex + 1);
  const combined = [...sliced, nextEntry];
  if (combined.length > MAX_NAV_HISTORY) {
    const trimmed = combined.slice(combined.length - MAX_NAV_HISTORY);
    return { navHistory: trimmed, navIndex: trimmed.length - 1 };
  }
  return { navHistory: combined, navIndex: combined.length - 1 };
}

function mergeNavEntryPatch(
  entry: NavEntry,
  partial: {
    scrollTop?: number;
    viewState?: Record<string, unknown>;
    searchKeyword?: string;
  }
): NavEntry | null {
  let changed = false;
  let nextScrollTop = entry.scrollTop;
  let nextSearchKeyword = entry.searchKeyword;
  let nextViewState = entry.viewState;

  if (partial.scrollTop !== undefined && Number.isFinite(partial.scrollTop)) {
    const clamped = Math.max(0, Math.round(partial.scrollTop));
    if (entry.scrollTop !== clamped) {
      nextScrollTop = clamped;
      changed = true;
    }
  }

  if (partial.searchKeyword !== undefined && entry.searchKeyword !== partial.searchKeyword) {
    nextSearchKeyword = partial.searchKeyword;
    changed = true;
  }

  if (partial.viewState !== undefined) {
    const prevVs = entry.viewState ?? {};
    const keys = Object.keys(partial.viewState);
    let vsChanged = false;
    for (const k of keys) {
      if (!Object.is(prevVs[k], partial.viewState[k])) {
        vsChanged = true;
        break;
      }
    }
    if (vsChanged) {
      nextViewState = { ...prevVs, ...partial.viewState };
      changed = true;
    }
  }

  if (!changed) return null;
  return {
    ...entry,
    scrollTop: nextScrollTop,
    searchKeyword: nextSearchKeyword,
    viewState: nextViewState,
  };
}

export interface PlayerState {
  // Dual-Platform State
  activePlatform: MusicPlatform;
  defaultPlatform: MusicPlatform;
  dualPlatformUnified: boolean;

  // Track & Queue
  currentSong: Song | null;
  queue: Song[];
  queueIndex: number;
  playHistory: Song[];
  shuffleForwardStack: Song[];

  // Playback
  isPlaying: boolean;
  isLoadingAudio: boolean;
  audioError: string | null;
  currentTimeMs: number;
  durationMs: number;
  seekRequestMs: number | null;
  seekNonce: number;
  volume: number;
  isMuted: boolean;
  playMode: PlayMode;
  quality: PlayQuality;
  actualQuality: string;
  closeToTray: boolean;

  // Library & Auth (Dual Platform Isolated)
  likedIds: number[];
  neteaseLikedIds: number[];
  userProfile: UserProfile | null;
  neteaseUserProfile: UserProfile | null;
  loginModalOpen: boolean;
  loginModalPlatform: MusicPlatform;
  queueDrawerOpen: boolean;

  // Sleep Timer (Quick Hub)
  sleepTimerEndAt: number | null;
  sleepTimerAfterCurrent: boolean;

  // Navigation
  activePage: ActivePage;
  activePlaylistId: string | null;
  activePlaylistPlatform: MusicPlatform;
  activeArtist: ArtistTarget | null;
  searchKeyword: string;
  searchHistory: string[];
  navHistory: NavEntry[];
  navIndex: number;
  navDirection: NavDirection;
  sidebarNavOrder: SidebarNavId[];

  // Lyrics Stage & Visual Atmosphere
  lyricsOpen: boolean;
  lyricsLayout: LyricsLayout;
  playerStyle: PlayerStyle;
  lyricStyle: LyricStyle;
  lyricFontMode: LyricFontMode;
  customLyricFont: string;
  lyricFontScale: number;
  stageTab: StageTab;
  currentLyrics: ParsedLyrics | null;
  lyricsLoading: boolean;
  showTrans: boolean;
  songTransOverride: { songMid: string; show: boolean } | null;
  showRoma: boolean;
  lyricContentMode: LyricContentMode;
  stylePickerOpen: boolean;
  lyricOffsetMs: number;
  bgBlur: number;
  bgIntensity: number;
  depthBlurEnabled: boolean;
  themeMode: ThemeMode;
  fftEnergy: number;
  accentPalette: [string, string, string, string];
  customWallpaper: CustomWallpaperConfig;
  customWallpaperHydrated: boolean;

  // Actions — Playback
  playSong: (song: Song, newQueue?: Song[]) => void;
  playOrResume: (song: Song, newQueue?: Song[]) => void;
  playQueue: (songs: Song[], startIndex?: number) => void;
  togglePlay: () => void;
  setIsPlaying: (playing: boolean) => void;
  setIsLoadingAudio: (loading: boolean) => void;
  setAudioError: (error: string | null) => void;
  nextTrack: (manual?: boolean) => void;
  prevTrack: () => void;
  seekTo: (timeMs: number) => void;
  clearSeekRequest: () => void;
  setCurrentTimeMs: (ms: number) => void;
  setDurationMs: (ms: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  cyclePlayMode: () => void;
  setPlayMode: (mode: PlayMode) => void;
  setQuality: (quality: PlayQuality) => void;
  setActualQuality: (label: string) => void;
  setCloseToTray: (enabled: boolean) => void;
  hydratePersistedPlayback: (session: PersistedPlaybackSession) => void;
  addToQueue: (song: Song) => void;
  playNext: (song: Song) => void;
  removeFromQueue: (songId: number, platform?: MusicPlatform) => void;
  clearQueue: () => void;

  // Actions — Dual Platform
  setActivePlatform: (platform: MusicPlatform) => void;
  toggleActivePlatform: () => void;
  setDefaultPlatform: (platform: MusicPlatform) => void;
  setDualPlatformUnified: (enabled: boolean) => void;

  // Actions — Auth & Likes
  setUserProfile: (profile: UserProfile | null) => void;
  setNeteaseUserProfile: (profile: UserProfile | null) => void;
  setLoginModalOpen: (open: boolean, platform?: MusicPlatform) => void;
  setLoginModalPlatform: (platform: MusicPlatform) => void;
  openLoginModal: (platform?: MusicPlatform) => void;
  setQueueDrawerOpen: (open: boolean) => void;
  setLikedIds: (ids: number[]) => void;
  setNeteaseLikedIds: (ids: number[]) => void;
  toggleLike: (song: Song) => Promise<void>;
  isLiked: (songId: number, platform?: MusicPlatform) => boolean;

  // Actions — Navigation
  setActivePage: (page: ActivePage) => void;
  openPlaylist: (playlistId: string, platform?: MusicPlatform) => void;
  openArtist: (target: ArtistTarget) => void;
  setSearchKeyword: (keyword: string) => void;
  navigateSearch: (keyword: string) => void;
  addSearchHistory: (keyword: string) => void;
  removeSearchHistory: (keyword: string) => void;
  clearSearchHistory: () => void;
  goBack: () => void;
  goForward: () => void;
  patchCurrentNavEntry: (partial: {
    scrollTop?: number;
    viewState?: Record<string, unknown>;
    searchKeyword?: string;
  }) => void;
  patchNavEntryById: (
    entryId: string,
    partial: {
      scrollTop?: number;
      viewState?: Record<string, unknown>;
      searchKeyword?: string;
    }
  ) => void;
  setSidebarNavOrder: (order: SidebarNavId[]) => void;
  moveSidebarNavItem: (fromId: SidebarNavId, toIndex: number) => void;
  shiftSidebarNavItem: (id: SidebarNavId, direction: 'up' | 'down') => void;
  resetSidebarNavOrder: () => void;

  // Actions — Lyrics & Visuals
  setLyricsOpen: (open: boolean) => void;
  toggleLyricsOpen: () => void;
  setLyricsLayout: (layout: LyricsLayout) => void;
  toggleLyricsLayout: () => void;
  setPlayerStyle: (style: PlayerStyle) => void;
  setLyricStyle: (style: LyricStyle) => void;
  setLyricFontMode: (mode: LyricFontMode) => void;
  setCustomLyricFont: (font: string) => void;
  setLyricFontScale: (scale: number) => void;
  adjustLyricFontScale: (delta: number) => void;
  setStageTab: (tab: StageTab) => void;
  setCurrentLyrics: (lyrics: ParsedLyrics | null) => void;
  setLyricsLoading: (loading: boolean) => void;
  setShowTrans: (show: boolean) => void;
  toggleShowTrans: () => void;
  setShowRoma: (show: boolean) => void;
  toggleShowRoma: () => void;
  setLyricContentMode: (mode: LyricContentMode) => void;
  toggleLyricContentMode: () => void;
  setStylePickerOpen: (open: boolean) => void;
  setLyricOffsetMs: (offsetMs: number) => void;
  adjustLyricOffsetMs: (deltaMs: number) => void;
  setBgBlur: (blur: number) => void;
  setBgIntensity: (intensity: number) => void;
  setDepthBlurEnabled: (enabled: boolean) => void;
  toggleDepthBlur: () => void;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
  setFftEnergy: (energy: number) => void;
  setAccentPalette: (palette: [string, string, string, string]) => void;

  // Actions — Custom Wallpaper Backdrop
  hydrateCustomWallpaper: () => Promise<void>;
  setCustomWallpaperEnabled: (enabled: boolean) => void;
  setCustomWallpaperScope: (scope: CustomWallpaperScope) => void;
  updateCustomWallpaperParams: (
    params: Partial<
      Pick<
        CustomWallpaperConfig,
        'blurPx' | 'brightness' | 'saturate' | 'gradientOpacity'
      >
    >
  ) => void;
  resetCustomWallpaperParams: () => void;
  addCustomWallpaper: (item: WallpaperHistoryItem) => void;
  selectCustomWallpaper: (id: string) => void;
  removeCustomWallpaper: (id: string) => void;
  clearCustomWallpapers: () => void;

  // Actions — Sleep Timer
  setSleepTimerMinutes: (minutes: number | null) => void;
  setSleepTimerAfterCurrent: (enabled: boolean) => void;
  clearSleepTimer: () => void;
}

const PLAY_MODE_ORDER: PlayMode[] = ['loop', 'shuffle', 'single', 'sequence'];
const MAX_PLAY_HISTORY = 200;

function isSameSong(a: Song | null | undefined, b: Song | null | undefined): boolean {
  return isSameTrack(a, b);
}

function pushPlayHistory(history: Song[], song: Song | null): Song[] {
  if (!song) return history;
  const last = history[history.length - 1];
  if (isSameSong(last, song)) return history;
  const next = [...history, song];
  return next.length > MAX_PLAY_HISTORY
    ? next.slice(next.length - MAX_PLAY_HISTORY)
    : next;
}

const restoredPlayback = loadPlaybackSessionFromStorage();
const initialSong =
  restoredPlayback && (restoredPlayback.currentSong || restoredPlayback.queue.length > 0)
    ? restoredPlayback.currentSong
    : MOCK_SONGS[0];
const initialQueue =
  restoredPlayback && restoredPlayback.queue.length > 0
    ? restoredPlayback.queue
    : initialSong
      ? [initialSong, ...MOCK_SONGS.filter((s) => s.mid !== initialSong.mid)]
      : MOCK_SONGS;
const initialQueueIndex =
  restoredPlayback && restoredPlayback.queue.length > 0
    ? restoredPlayback.queueIndex
    : initialSong
      ? 0
      : -1;
const initialTimeMs = restoredPlayback?.currentTimeMs ?? 0;
const initialDurationMs = initialSong?.durationMs ?? 0;
const initialVisualPrefs = loadPlayerVisualPrefs();
const initialCustomWallpaper = loadCustomWallpaperMetaFromStorage();
const initialDefaultPlatform = loadDefaultPlatform();
const initialDualPlatformUnified = loadDualPlatformUnified();

playbackClock.currentTimeMs = initialTimeMs;
playbackClock.durationMs = initialDurationMs;
playbackClock.isPlaying = false;

export const usePlayerStore = create<PlayerState>((set, get) => ({
  activePlatform: initialDefaultPlatform,
  defaultPlatform: initialDefaultPlatform,
  dualPlatformUnified: initialDualPlatformUnified,

  currentSong: initialSong,
  queue: initialQueue,
  queueIndex: initialQueueIndex,
  playHistory: [],
  shuffleForwardStack: [],

  isPlaying: false,
  isLoadingAudio: false,
  audioError: null,
  currentTimeMs: initialTimeMs,
  durationMs: initialDurationMs,
  seekRequestMs: null,
  seekNonce: 0,
  volume: restoredPlayback?.volume ?? 0.78,
  isMuted: restoredPlayback?.isMuted ?? false,
  playMode: restoredPlayback?.playMode ?? 'loop',
  quality: restoredPlayback?.quality ?? 'sq',
  actualQuality: 'FLAC SQ',
  closeToTray: restoredPlayback?.closeToTray ?? true,

  likedIds: isTauriRuntime() ? [] : [1001, 1002, 1003, 1004, 1005, 1007, 1009, 1010],
  neteaseLikedIds: isTauriRuntime() ? [] : [5001, 5002, 5003, 5005, 5006],
  userProfile: isTauriRuntime() ? null : MOCK_USER_PROFILE,
  neteaseUserProfile: isTauriRuntime() ? null : MOCK_NETEASE_USER_PROFILE,
  loginModalOpen: false,
  loginModalPlatform: initialDefaultPlatform,
  queueDrawerOpen: false,

  sleepTimerEndAt: null,
  sleepTimerAfterCurrent: false,

  activePage: 'home',
  activePlaylistId: null,
  activePlaylistPlatform: initialDefaultPlatform,
  activeArtist: null,
  searchKeyword: '',
  searchHistory: loadSearchHistory(),
  navHistory: [
    {
      entryId: 'nav-1',
      page: 'home',
      playlistId: null,
      playlistPlatform: initialDefaultPlatform,
      artistTarget: null,
      scrollTop: 0,
    },
  ],
  navIndex: 0,
  navDirection: 'replace',
  sidebarNavOrder: loadSidebarNavOrder(),

  lyricsOpen: false,
  lyricsLayout: 'split',
  playerStyle: initialVisualPrefs.playerStyle,
  lyricStyle: initialVisualPrefs.lyricStyle,
  lyricFontMode: initialVisualPrefs.lyricFontMode,
  customLyricFont: initialVisualPrefs.customLyricFont,
  lyricFontScale: initialVisualPrefs.lyricFontScale,
  stageTab: 'playing',
  currentLyrics: null,
  lyricsLoading: false,
  showTrans: true,
  songTransOverride: null,
  showRoma: false,
  lyricContentMode: loadLyricContentMode(),
  stylePickerOpen: false,
  lyricOffsetMs: 0,
  bgBlur: 68,
  bgIntensity: 0.78,
  depthBlurEnabled: initialVisualPrefs.depthBlurEnabled,
  themeMode: 'dark',
  fftEnergy: 0,
  accentPalette: ['#2d1e48', '#e377a6', '#7cb8f7', '#ffd0e2'],
  customWallpaper: initialCustomWallpaper,
  customWallpaperHydrated: false,

  playSong: (song, newQueue) => {
    const state = get();
    let queue = newQueue && newQueue.length > 0 ? [...newQueue] : [...state.queue];
    let idx = queue.findIndex((item) => isSameSong(item, song));
    if (idx === -1) {
      queue = [song, ...queue];
      idx = 0;
    }
    const nextHistory = isSameSong(state.currentSong, song)
      ? state.playHistory
      : pushPlayHistory(state.playHistory, state.currentSong);
    playbackClock.currentTimeMs = 0;
    playbackClock.durationMs = song.durationMs;
    playbackClock.isPlaying = true;
    set({
      currentSong: song,
      queue,
      queueIndex: idx,
      playHistory: nextHistory,
      shuffleForwardStack: [],
      isPlaying: true,
      audioError: null,
      currentTimeMs: 0,
      durationMs: song.durationMs,
      seekRequestMs: 0,
      seekNonce: state.seekNonce + 1,
      lyricOffsetMs: 0,
    });
  },

  playOrResume: (song, newQueue) => {
    const state = get();
    if (isSameSong(state.currentSong, song)) {
      if (!state.isPlaying) {
        playbackClock.isPlaying = true;
        set({ isPlaying: true, audioError: null });
      }
      return;
    }
    state.playSong(song, newQueue);
  },

  playQueue: (songs, startIndex = 0) => {
    if (!songs.length) return;
    const state = get();
    const clampedIdx = Math.max(0, Math.min(startIndex, songs.length - 1));
    const song = songs[clampedIdx];
    const nextHistory = isSameSong(state.currentSong, song)
      ? state.playHistory
      : pushPlayHistory(state.playHistory, state.currentSong);
    playbackClock.currentTimeMs = 0;
    playbackClock.durationMs = song.durationMs;
    playbackClock.isPlaying = true;
    set((s) => ({
      currentSong: song,
      queue: [...songs],
      queueIndex: clampedIdx,
      playHistory: nextHistory,
      shuffleForwardStack: [],
      isPlaying: true,
      audioError: null,
      currentTimeMs: 0,
      durationMs: song.durationMs,
      seekRequestMs: 0,
      seekNonce: s.seekNonce + 1,
      lyricOffsetMs: 0,
    }));
  },

  togglePlay: () => {
    const { isPlaying, currentSong, queue } = get();
    if (!currentSong && queue.length > 0) {
      get().playSong(queue[0]);
      return;
    }
    playbackClock.isPlaying = !isPlaying;
    set({ isPlaying: !isPlaying, audioError: null });
  },

  setIsPlaying: (playing) => {
    playbackClock.isPlaying = playing;
    set({ isPlaying: playing });
  },

  setIsLoadingAudio: (loading) => set({ isLoadingAudio: loading }),

  setAudioError: (error) => set({ audioError: error }),

  nextTrack: (manual = false) => {
    const {
      currentSong,
      queue,
      queueIndex,
      playMode,
      playHistory,
      shuffleForwardStack,
      seekNonce,
    } = get();
    if (queue.length === 0) return;

    if (playMode === 'single' && !manual) {
      playbackClock.currentTimeMs = 0;
      set({
        currentTimeMs: 0,
        seekRequestMs: 0,
        seekNonce: seekNonce + 1,
        isPlaying: true,
      });
      return;
    }

    const nextHistory = pushPlayHistory(playHistory, currentSong);

    if (playMode === 'shuffle') {
      // If user stepped back via prevTrack in shuffle mode, step forward through saved tracks first
      const remainingForward = [...shuffleForwardStack];
      while (remainingForward.length > 0) {
        const candidate = remainingForward.pop()!;
        if (isSameSong(candidate, currentSong)) continue;
        const foundIdx = queue.findIndex((item) => isSameSong(item, candidate));
        const nextQueue = foundIdx === -1 ? [candidate, ...queue] : queue;
        const resolvedIdx = foundIdx === -1 ? 0 : foundIdx;
        playbackClock.currentTimeMs = 0;
        playbackClock.durationMs = candidate.durationMs;
        playbackClock.isPlaying = true;
        set({
          currentSong: candidate,
          queue: nextQueue,
          queueIndex: resolvedIdx,
          playHistory: nextHistory,
          shuffleForwardStack: remainingForward,
          currentTimeMs: 0,
          durationMs: candidate.durationMs,
          isPlaying: true,
          audioError: null,
          seekRequestMs: 0,
          seekNonce: seekNonce + 1,
          lyricOffsetMs: 0,
        });
        return;
      }

      // Pick a fresh random track, avoiding the current track and recent history when possible
      let nextIdx = queueIndex;
      if (queue.length > 1) {
        const recentWindow = Math.min(8, Math.max(0, queue.length - 2));
        const recentKeys = new Set(
          nextHistory
            .slice(-recentWindow)
            .map((s) => getSongUniqueKey(s))
        );
        const candidates: number[] = [];
        for (let i = 0; i < queue.length; i++) {
          if (i === queueIndex) continue;
          const key = getSongUniqueKey(queue[i]);
          if (!recentKeys.has(key)) candidates.push(i);
        }
        if (candidates.length > 0) {
          nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
        } else {
          do {
            nextIdx = Math.floor(Math.random() * queue.length);
          } while (nextIdx === queueIndex);
        }
      }

      const nextSong = queue[nextIdx];
      playbackClock.currentTimeMs = 0;
      playbackClock.durationMs = nextSong.durationMs;
      playbackClock.isPlaying = true;
      set({
        currentSong: nextSong,
        queueIndex: nextIdx,
        playHistory: nextHistory,
        shuffleForwardStack: [],
        currentTimeMs: 0,
        durationMs: nextSong.durationMs,
        isPlaying: true,
        audioError: null,
        seekRequestMs: 0,
        seekNonce: seekNonce + 1,
        lyricOffsetMs: 0,
      });
      return;
    }

    let nextIdx = queueIndex + 1;
    if (nextIdx >= queue.length) {
      if (playMode === 'sequence' && !manual) {
        playbackClock.isPlaying = false;
        set({ isPlaying: false });
        return;
      }
      nextIdx = 0;
    }

    const nextSong = queue[nextIdx];
    playbackClock.currentTimeMs = 0;
    playbackClock.durationMs = nextSong.durationMs;
    playbackClock.isPlaying = true;
    set({
      currentSong: nextSong,
      queueIndex: nextIdx,
      playHistory: nextHistory,
      shuffleForwardStack: [],
      currentTimeMs: 0,
      durationMs: nextSong.durationMs,
      isPlaying: true,
      audioError: null,
      seekRequestMs: 0,
      seekNonce: seekNonce + 1,
      lyricOffsetMs: 0,
    });
  },

  prevTrack: () => {
    const {
      currentSong,
      queue,
      queueIndex,
      playMode,
      playHistory,
      shuffleForwardStack,
      seekNonce,
    } = get();
    if (queue.length === 0) return;

    // In shuffle mode, walk deterministically backwards through actual play history
    // instead of picking an unrelated track!
    if (playMode === 'shuffle') {
      const remainingHistory = [...playHistory];
      let prevSong: Song | null = null;
      while (remainingHistory.length > 0) {
        const candidate = remainingHistory.pop()!;
        if (!isSameSong(candidate, currentSong)) {
          prevSong = candidate;
          break;
        }
      }

      if (prevSong) {
        const nextForward = currentSong
          ? [...shuffleForwardStack, currentSong].slice(-MAX_PLAY_HISTORY)
          : shuffleForwardStack;
        const foundIdx = queue.findIndex((item) => isSameSong(item, prevSong));
        const nextQueue = foundIdx === -1 ? [prevSong, ...queue] : queue;
        const resolvedIdx = foundIdx === -1 ? 0 : foundIdx;
        playbackClock.currentTimeMs = 0;
        playbackClock.durationMs = prevSong.durationMs;
        playbackClock.isPlaying = true;
        set({
          currentSong: prevSong,
          queue: nextQueue,
          queueIndex: resolvedIdx,
          playHistory: remainingHistory,
          shuffleForwardStack: nextForward,
          currentTimeMs: 0,
          durationMs: prevSong.durationMs,
          isPlaying: true,
          audioError: null,
          seekRequestMs: 0,
          seekNonce: seekNonce + 1,
          lyricOffsetMs: 0,
        });
        return;
      }
    }

    const prevIdx = (queueIndex - 1 + queue.length) % queue.length;
    const prevSong = queue[prevIdx];
    playbackClock.currentTimeMs = 0;
    playbackClock.durationMs = prevSong.durationMs;
    playbackClock.isPlaying = true;
    set({
      currentSong: prevSong,
      queueIndex: prevIdx,
      currentTimeMs: 0,
      durationMs: prevSong.durationMs,
      isPlaying: true,
      audioError: null,
      seekRequestMs: 0,
      seekNonce: seekNonce + 1,
      lyricOffsetMs: 0,
    });
  },

  seekTo: (timeMs) => {
    const { durationMs, seekNonce } = get();
    const clamped = Math.max(0, Math.min(timeMs, durationMs || timeMs));
    playbackClock.currentTimeMs = clamped;
    set({
      currentTimeMs: clamped,
      seekRequestMs: clamped,
      seekNonce: seekNonce + 1,
    });
  },

  clearSeekRequest: () => set({ seekRequestMs: null }),

  setCurrentTimeMs: (ms) => {
    playbackClock.currentTimeMs = ms;
    set({ currentTimeMs: ms });
  },

  setDurationMs: (ms) => {
    playbackClock.durationMs = ms;
    set({ durationMs: ms });
  },

  setVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    set({ volume: clamped, isMuted: clamped === 0 });
  },

  toggleMute: () => set((s) => ({ isMuted: !s.isMuted })),

  cyclePlayMode: () =>
    set((s) => {
      const idx = PLAY_MODE_ORDER.indexOf(s.playMode);
      const next = PLAY_MODE_ORDER[(idx + 1) % PLAY_MODE_ORDER.length];
      return { playMode: next };
    }),

  setPlayMode: (mode) => set({ playMode: mode }),

  setQuality: (quality) => {
    set({ quality: normalizePlayQuality(quality) });
    void persistPlaybackSessionNow(false);
  },

  setActualQuality: (label) => set({ actualQuality: label }),

  setCloseToTray: (enabled) => {
    set({ closeToTray: enabled });
    void windowSetCloseToTray(enabled);
    void persistPlaybackSessionNow(true);
  },

  hydratePersistedPlayback: (rawSession) => {
    const normalized = normalizePersistedPlayback(rawSession);
    if (!normalized) return;
    lastLocalPlaybackSavedAt = Math.max(
      lastLocalPlaybackSavedAt,
      normalized.savedAt
    );
    const nextSong = normalized.currentSong ?? get().currentSong;
    const nextQueue =
      normalized.queue.length > 0 ? normalized.queue : get().queue;
    const nextQueueIdx =
      normalized.queue.length > 0 ? normalized.queueIndex : get().queueIndex;
    const nextDur = nextSong?.durationMs ?? 0;
    const nextTime =
      nextDur > 0
        ? Math.min(normalized.currentTimeMs, nextDur)
        : normalized.currentTimeMs;

    playbackClock.currentTimeMs = nextTime;
    playbackClock.durationMs = nextDur;
    playbackClock.isPlaying = false;

    set({
      currentSong: nextSong,
      queue: nextQueue,
      queueIndex: nextQueueIdx,
      currentTimeMs: nextTime,
      durationMs: nextDur,
      volume: normalized.volume,
      isMuted: normalized.isMuted,
      playMode: normalized.playMode,
      quality: normalized.quality,
      closeToTray: normalized.closeToTray,
      isPlaying: false,
      audioError: null,
    });
    writePlaybackSessionToLocalStorage(
      buildPlaybackSnapshotFromState(get())
    );
    if (rawSession.quality !== normalized.quality) {
      void persistPlaybackSessionNow(false);
    }
  },

  addToQueue: (song) =>
    set((s) => {
      if (s.queue.some((item) => isSameSong(item, song))) {
        return s;
      }
      return { queue: [...s.queue, song] };
    }),

  playNext: (song) =>
    set((s) => {
      const filtered = s.queue.filter((item) => !isSameSong(item, song));
      const insertAt = Math.min(s.queueIndex + 1, filtered.length);
      filtered.splice(insertAt, 0, song);
      const newCurrentIdx = s.currentSong
        ? Math.max(
            0,
            filtered.findIndex((item) => isSameSong(item, s.currentSong))
          )
        : 0;
      return { queue: filtered, queueIndex: newCurrentIdx };
    }),

  removeFromQueue: (songId, platform) =>
    set((s) => {
      const matchesTarget = (item: Song) =>
        item.id === songId &&
        (platform === undefined || resolvePlatform(item.platform) === platform);
      const idx = s.queue.findIndex(matchesTarget);
      if (idx === -1) return s;
      const nextQueue = s.queue.filter((_, i) => i !== idx);
      if (nextQueue.length === 0) {
        playbackClock.isPlaying = false;
        return {
          queue: [],
          queueIndex: -1,
          currentSong: null,
          isPlaying: false,
        };
      }
      if (idx === s.queueIndex) {
        const nextIdx = Math.min(idx, nextQueue.length - 1);
        const nextSong = nextQueue[nextIdx];
        playbackClock.currentTimeMs = 0;
        playbackClock.durationMs = nextSong.durationMs;
        return {
          queue: nextQueue,
          queueIndex: nextIdx,
          currentSong: nextSong,
          currentTimeMs: 0,
          durationMs: nextSong.durationMs,
        };
      }
      return {
        queue: nextQueue,
        queueIndex: idx < s.queueIndex ? s.queueIndex - 1 : s.queueIndex,
      };
    }),

  clearQueue: () => {
    const { currentSong } = get();
    set({
      queue: currentSong ? [currentSong] : [],
      queueIndex: currentSong ? 0 : -1,
    });
  },

  setActivePlatform: (platform) => set({ activePlatform: resolvePlatform(platform) }),

  toggleActivePlatform: () =>
    set((s) => ({
      activePlatform: s.activePlatform === 'qq' ? 'netease' : 'qq',
    })),

  setDefaultPlatform: (platform) => {
    const resolved = resolvePlatform(platform);
    saveDefaultPlatform(resolved);
    set({ defaultPlatform: resolved, activePlatform: resolved });
  },

  setDualPlatformUnified: (enabled) => {
    saveDualPlatformUnified(enabled);
    set({ dualPlatformUnified: enabled });
  },

  setUserProfile: (profile) =>
    set({ userProfile: profile ? { ...profile, platform: 'qq' } : null }),

  setNeteaseUserProfile: (profile) =>
    set({
      neteaseUserProfile: profile ? { ...profile, platform: 'netease' } : null,
    }),

  setLoginModalOpen: (open, platform) =>
    set((s) => ({
      loginModalOpen: open,
      loginModalPlatform: platform ?? (open ? s.activePlatform : s.loginModalPlatform),
    })),

  setLoginModalPlatform: (platform) =>
    set({ loginModalPlatform: resolvePlatform(platform) }),

  openLoginModal: (platform) =>
    set((s) => ({
      loginModalOpen: true,
      loginModalPlatform: platform ? resolvePlatform(platform) : s.activePlatform,
    })),

  setQueueDrawerOpen: (open) => set({ queueDrawerOpen: open }),

  setLikedIds: (ids) => set({ likedIds: ids }),

  setNeteaseLikedIds: (ids) => set({ neteaseLikedIds: ids }),

  toggleLike: async (song) => {
    const platform = resolvePlatform(song.platform);
    if (platform === 'netease') {
      const { neteaseLikedIds } = get();
      const currentlyLiked = neteaseLikedIds.includes(song.id);
      const nextLiked = !currentlyLiked;
      set({
        neteaseLikedIds: nextLiked
          ? [...neteaseLikedIds, song.id]
          : neteaseLikedIds.filter((id) => id !== song.id),
      });
      try {
        await catalogToggleLike(song.id, song.mid, nextLiked, 'netease');
      } catch {
        set({ neteaseLikedIds });
      }
      return;
    }

    const { likedIds } = get();
    const currentlyLiked = likedIds.includes(song.id);
    const nextLiked = !currentlyLiked;
    // Optimistic update
    set({
      likedIds: nextLiked
        ? [...likedIds, song.id]
        : likedIds.filter((id) => id !== song.id),
    });
    try {
      await catalogToggleLike(song.id, song.mid, nextLiked, 'qq');
    } catch {
      // Revert on failure
      set({ likedIds });
    }
  },

  isLiked: (songId, platform = 'qq') =>
    resolvePlatform(platform) === 'netease'
      ? get().neteaseLikedIds.includes(songId)
      : get().likedIds.includes(songId),

  setActivePage: (page) =>
    set((s) => {
      if (s.activePage === page && page !== 'playlist' && page !== 'artist') {
        if (s.lyricsOpen || s.queueDrawerOpen) {
          return { lyricsOpen: false, queueDrawerOpen: false };
        }
        return s;
      }
      const nextEntry: NavEntry = {
        entryId: createNavEntryId(),
        page,
        playlistId: page === 'playlist' ? s.activePlaylistId : null,
        playlistPlatform: page === 'playlist' ? s.activePlaylistPlatform : undefined,
        artistTarget: page === 'artist' ? s.activeArtist : null,
        searchKeyword: page === 'search' ? s.searchKeyword : undefined,
        scrollTop: 0,
      };
      const { navHistory, navIndex } = appendNavEntry(
        s.navHistory,
        s.navIndex,
        nextEntry
      );
      return {
        activePage: page,
        lyricsOpen: false,
        queueDrawerOpen: false,
        navDirection: 'push',
        navHistory,
        navIndex,
      };
    }),

  openPlaylist: (playlistId, platform) =>
    set((s) => {
      const resolvedPlatform = resolvePlatform(platform ?? s.activePlatform);
      if (
        s.activePage === 'playlist' &&
        s.activePlaylistId === playlistId &&
        s.activePlaylistPlatform === resolvedPlatform
      ) {
        if (s.lyricsOpen || s.queueDrawerOpen) {
          return { lyricsOpen: false, queueDrawerOpen: false };
        }
        return s;
      }
      const nextEntry: NavEntry = {
        entryId: createNavEntryId(),
        page: 'playlist',
        playlistId,
        playlistPlatform: resolvedPlatform,
        artistTarget: null,
        scrollTop: 0,
      };
      const { navHistory, navIndex } = appendNavEntry(
        s.navHistory,
        s.navIndex,
        nextEntry
      );
      return {
        activePage: 'playlist',
        activePlaylistId: playlistId,
        activePlaylistPlatform: resolvedPlatform,
        lyricsOpen: false,
        queueDrawerOpen: false,
        navDirection: 'push',
        navHistory,
        navIndex,
      };
    }),

  openArtist: (target) =>
    set((s) => {
      const cleanName = target.name.trim();
      const cleanMid = target.mid?.trim() || '';
      if (!cleanName && !cleanMid) return s;
      const normalized: ArtistTarget = {
        id: target.id,
        mid: cleanMid || undefined,
        name: cleanName,
        avatar: target.avatar,
        platform: resolvePlatform(target.platform ?? s.activePlatform),
      };
      if (
        s.activePage === 'artist' &&
        isSameArtistTarget(s.activeArtist, normalized)
      ) {
        if (s.lyricsOpen || s.queueDrawerOpen) {
          return { lyricsOpen: false, queueDrawerOpen: false };
        }
        return s;
      }
      const nextEntry: NavEntry = {
        entryId: createNavEntryId(),
        page: 'artist',
        playlistId: null,
        artistTarget: normalized,
        scrollTop: 0,
      };
      const { navHistory, navIndex } = appendNavEntry(
        s.navHistory,
        s.navIndex,
        nextEntry
      );
      return {
        activePage: 'artist',
        activeArtist: normalized,
        lyricsOpen: false,
        queueDrawerOpen: false,
        navDirection: 'push',
        navHistory,
        navIndex,
      };
    }),

  setSearchKeyword: (keyword) =>
    set((s) => {
      const current = s.navHistory[s.navIndex];
      if (s.activePage === 'search' && current?.page === 'search') {
        const updated = mergeNavEntryPatch(current, { searchKeyword: keyword });
        if (updated) {
          const nextHistory = s.navHistory.slice();
          nextHistory[s.navIndex] = updated;
          return { searchKeyword: keyword, navHistory: nextHistory };
        }
      }
      return { searchKeyword: keyword };
    }),

  navigateSearch: (keyword) =>
    set((s) => {
      const clean = keyword.trim();
      let nextSearchHistory = s.searchHistory;
      if (clean) {
        const lower = clean.toLowerCase();
        nextSearchHistory = [
          clean,
          ...s.searchHistory.filter((item) => item.toLowerCase() !== lower),
        ].slice(0, MAX_SEARCH_HISTORY);
        saveSearchHistory(nextSearchHistory);
      }
      const currentEntry = s.navHistory[s.navIndex];
      const alreadyOnSearch =
        s.activePage === 'search' && currentEntry?.page === 'search';
      const prevClean = (currentEntry?.searchKeyword ?? '').trim();

      // Identical search query while already on search page: deduplicate!
      if (alreadyOnSearch && prevClean.toLowerCase() === clean.toLowerCase()) {
        return {
          searchKeyword: keyword,
          searchHistory: nextSearchHistory,
          lyricsOpen: false,
          queueDrawerOpen: false,
        };
      }

      // First query typed on an empty search landing entry: update in-place
      // so clicking Back returns directly to the page before entering Search.
      if (alreadyOnSearch && prevClean === '') {
        const nextNav = s.navHistory.slice();
        nextNav[s.navIndex] = {
          ...currentEntry,
          searchKeyword: keyword,
          scrollTop: 0,
        };
        return {
          searchKeyword: keyword,
          searchHistory: nextSearchHistory,
          activePage: 'search',
          lyricsOpen: false,
          queueDrawerOpen: false,
          navDirection: 'replace',
          navHistory: nextNav,
        };
      }

      // Coming from another page, or searching a distinct new keyword from an
      // existing search result: push a new history entry (preserving selected
      // searchPlatform when chaining searches on SearchPage).
      const inheritedPlatform = alreadyOnSearch
        ? currentEntry?.viewState?.searchPlatform
        : undefined;
      const nextEntry: NavEntry = {
        entryId: createNavEntryId(),
        page: 'search',
        playlistId: null,
        artistTarget: null,
        searchKeyword: keyword,
        scrollTop: 0,
        viewState:
          inheritedPlatform !== undefined
            ? { searchPlatform: inheritedPlatform }
            : undefined,
      };
      const { navHistory, navIndex } = appendNavEntry(
        s.navHistory,
        s.navIndex,
        nextEntry
      );
      return {
        searchKeyword: keyword,
        searchHistory: nextSearchHistory,
        activePage: 'search',
        lyricsOpen: false,
        queueDrawerOpen: false,
        navDirection: 'push',
        navHistory,
        navIndex,
      };
    }),

  addSearchHistory: (keyword) =>
    set((s) => {
      const clean = keyword.trim();
      if (!clean) return s;
      const lower = clean.toLowerCase();
      const next = [
        clean,
        ...s.searchHistory.filter((item) => item.toLowerCase() !== lower),
      ].slice(0, MAX_SEARCH_HISTORY);
      saveSearchHistory(next);
      return { searchHistory: next };
    }),

  removeSearchHistory: (keyword) =>
    set((s) => {
      const lower = keyword.trim().toLowerCase();
      const next = s.searchHistory.filter(
        (item) => item.toLowerCase() !== lower
      );
      saveSearchHistory(next);
      return { searchHistory: next };
    }),

  clearSearchHistory: () => {
    saveSearchHistory([]);
    set({ searchHistory: [] });
  },

  goBack: () =>
    set((s) => {
      if (s.navIndex <= 0) return s;
      const updatedHistory = snapshotCurrentEntryScroll(
        s.navHistory,
        s.navIndex
      );
      const prevIdx = s.navIndex - 1;
      const entry = updatedHistory[prevIdx];
      return {
        navHistory: updatedHistory,
        navIndex: prevIdx,
        navDirection: 'back',
        activePage: entry.page,
        activePlaylistId: entry.playlistId,
        activePlaylistPlatform:
          entry.playlistPlatform ?? s.activePlaylistPlatform,
        activeArtist: entry.artistTarget ?? null,
        searchKeyword:
          entry.page === 'search'
            ? (entry.searchKeyword ?? '')
            : s.searchKeyword,
        lyricsOpen: false,
        queueDrawerOpen: false,
      };
    }),

  goForward: () =>
    set((s) => {
      if (s.navIndex >= s.navHistory.length - 1) return s;
      const updatedHistory = snapshotCurrentEntryScroll(
        s.navHistory,
        s.navIndex
      );
      const nextIdx = s.navIndex + 1;
      const entry = updatedHistory[nextIdx];
      return {
        navHistory: updatedHistory,
        navIndex: nextIdx,
        navDirection: 'forward',
        activePage: entry.page,
        activePlaylistId: entry.playlistId,
        activePlaylistPlatform:
          entry.playlistPlatform ?? s.activePlaylistPlatform,
        activeArtist: entry.artistTarget ?? null,
        searchKeyword:
          entry.page === 'search'
            ? (entry.searchKeyword ?? '')
            : s.searchKeyword,
        lyricsOpen: false,
        queueDrawerOpen: false,
      };
    }),

  patchCurrentNavEntry: (partial) =>
    set((s) => {
      const current = s.navHistory[s.navIndex];
      if (!current) return s;
      const updated = mergeNavEntryPatch(current, partial);
      if (!updated) return s;
      const nextHistory = s.navHistory.slice();
      nextHistory[s.navIndex] = updated;
      return { navHistory: nextHistory };
    }),

  patchNavEntryById: (entryId, partial) =>
    set((s) => {
      const idx = s.navHistory.findIndex((item) => item.entryId === entryId);
      if (idx === -1) return s;
      const updated = mergeNavEntryPatch(s.navHistory[idx], partial);
      if (!updated) return s;
      const nextHistory = s.navHistory.slice();
      nextHistory[idx] = updated;
      return { navHistory: nextHistory };
    }),

  setSidebarNavOrder: (order) => {
    const normalized = normalizeSidebarNavOrder(order);
    saveSidebarNavOrder(normalized);
    set({ sidebarNavOrder: normalized });
  },

  moveSidebarNavItem: (fromId, toIndex) => {
    const current = [...get().sidebarNavOrder];
    const fromIdx = current.indexOf(fromId);
    if (fromIdx === -1) return;
    const clampedTarget = Math.max(0, Math.min(current.length - 1, toIndex));
    if (fromIdx === clampedTarget) return;
    const [moved] = current.splice(fromIdx, 1);
    current.splice(clampedTarget, 0, moved);
    saveSidebarNavOrder(current);
    set({ sidebarNavOrder: current });
  },

  shiftSidebarNavItem: (id, direction) => {
    const current = [...get().sidebarNavOrder];
    const idx = current.indexOf(id);
    if (idx === -1) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= current.length) return;
    const [moved] = current.splice(idx, 1);
    current.splice(targetIdx, 0, moved);
    saveSidebarNavOrder(current);
    set({ sidebarNavOrder: current });
  },

  resetSidebarNavOrder: () => {
    const next = [...DEFAULT_SIDEBAR_NAV_ORDER];
    saveSidebarNavOrder(next);
    set({ sidebarNavOrder: next });
  },

  setLyricsOpen: (open) => set({ lyricsOpen: open }),

  toggleLyricsOpen: () => set((s) => ({ lyricsOpen: !s.lyricsOpen })),

  setLyricsLayout: (layout) => set({ lyricsLayout: layout }),

  toggleLyricsLayout: () =>
    set((s) => ({
      lyricsLayout: s.lyricsLayout === 'centered' ? 'split' : 'centered',
    })),

  setPlayerStyle: (playerStyle) =>
    set((s) => {
      const next: StoredPlayerVisualPrefs = {
        playerStyle,
        lyricStyle: s.lyricStyle,
        lyricFontMode: s.lyricFontMode,
        customLyricFont: s.customLyricFont,
        lyricFontScale: s.lyricFontScale,
        depthBlurEnabled: s.depthBlurEnabled,
      };
      savePlayerVisualPrefs(next);
      return {
        playerStyle,
        // Keep legacy layout flag coherent for editorial / lyricify
        lyricsLayout: playerStyle === 'lyricify' ? 'centered' : 'split',
      };
    }),

  setLyricStyle: (lyricStyle) =>
    set((s) => {
      const next: StoredPlayerVisualPrefs = {
        playerStyle: s.playerStyle,
        lyricStyle,
        lyricFontMode: s.lyricFontMode,
        customLyricFont: s.customLyricFont,
        lyricFontScale: s.lyricFontScale,
        depthBlurEnabled: s.depthBlurEnabled,
      };
      savePlayerVisualPrefs(next);
      return {
        lyricStyle,
      };
    }),

  setLyricFontMode: (lyricFontMode) =>
    set((s) => {
      const next: StoredPlayerVisualPrefs = {
        playerStyle: s.playerStyle,
        lyricStyle: s.lyricStyle,
        lyricFontMode,
        customLyricFont: s.customLyricFont,
        lyricFontScale: s.lyricFontScale,
        depthBlurEnabled: s.depthBlurEnabled,
      };
      savePlayerVisualPrefs(next);
      return { lyricFontMode };
    }),

  setCustomLyricFont: (customLyricFont) =>
    set((s) => {
      const nextMode: LyricFontMode = customLyricFont.trim() ? 'custom' : 'preset';
      const next: StoredPlayerVisualPrefs = {
        playerStyle: s.playerStyle,
        lyricStyle: s.lyricStyle,
        lyricFontMode: nextMode,
        customLyricFont,
        lyricFontScale: s.lyricFontScale,
        depthBlurEnabled: s.depthBlurEnabled,
      };
      savePlayerVisualPrefs(next);
      return { customLyricFont, lyricFontMode: nextMode };
    }),

  setLyricFontScale: (scale) =>
    set((s) => {
      const lyricFontScale = clampLyricFontScale(scale);
      const next: StoredPlayerVisualPrefs = {
        playerStyle: s.playerStyle,
        lyricStyle: s.lyricStyle,
        lyricFontMode: s.lyricFontMode,
        customLyricFont: s.customLyricFont,
        lyricFontScale,
        depthBlurEnabled: s.depthBlurEnabled,
      };
      savePlayerVisualPrefs(next);
      return { lyricFontScale };
    }),

  adjustLyricFontScale: (delta) => {
    const cur = get().lyricFontScale;
    get().setLyricFontScale(cur + delta);
  },

  setStageTab: (tab) => set({ stageTab: tab }),

  setCurrentLyrics: (lyrics) => set({ currentLyrics: lyrics }),

  setLyricsLoading: (loading) => set({ lyricsLoading: loading }),

  setShowTrans: (show) => set({ showTrans: show, songTransOverride: null }),

  toggleShowTrans: () =>
    set((s) => {
      const songMid = s.currentSong?.mid ?? '';
      const isChinese = isPredominantlyChineseLyrics(s.currentLyrics);
      if (isChinese && songMid) {
        const currentlyShown =
          s.songTransOverride && s.songTransOverride.songMid === songMid
            ? s.songTransOverride.show
            : false;
        return {
          songTransOverride: { songMid, show: !currentlyShown },
        };
      }
      return {
        showTrans: !s.showTrans,
        songTransOverride: null,
      };
    }),

  setShowRoma: (show) => set({ showRoma: show }),

  toggleShowRoma: () => set((s) => ({ showRoma: !s.showRoma })),

  setLyricContentMode: (mode) => {
    const normalized: LyricContentMode = mode === 'clean' ? 'clean' : 'explicit';
    saveLyricContentMode(normalized);
    set({ lyricContentMode: normalized });
  },

  toggleLyricContentMode: () => {
    const next: LyricContentMode =
      get().lyricContentMode === 'clean' ? 'explicit' : 'clean';
    get().setLyricContentMode(next);
  },

  setStylePickerOpen: (open) => set({ stylePickerOpen: open }),

  setLyricOffsetMs: (offsetMs) =>
    set({ lyricOffsetMs: Math.max(-5000, Math.min(5000, offsetMs)) }),

  adjustLyricOffsetMs: (deltaMs) =>
    set((s) => ({
      lyricOffsetMs: Math.max(-5000, Math.min(5000, s.lyricOffsetMs + deltaMs)),
    })),

  setBgBlur: (blur) => set({ bgBlur: Math.max(16, Math.min(120, blur)) }),

  setBgIntensity: (intensity) =>
    set({ bgIntensity: Math.max(0.1, Math.min(1, intensity)) }),

  setDepthBlurEnabled: (depthBlurEnabled) =>
    set((s) => {
      savePlayerVisualPrefs({
        playerStyle: s.playerStyle,
        lyricStyle: s.lyricStyle,
        lyricFontMode: s.lyricFontMode,
        customLyricFont: s.customLyricFont,
        lyricFontScale: s.lyricFontScale,
        depthBlurEnabled,
      });
      return { depthBlurEnabled };
    }),

  toggleDepthBlur: () => {
    const next = !get().depthBlurEnabled;
    get().setDepthBlurEnabled(next);
  },

  setThemeMode: (mode) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', mode);
    }
    set({ themeMode: mode });
  },

  toggleThemeMode: () => {
    const next: ThemeMode = get().themeMode === 'dark' ? 'light' : 'dark';
    get().setThemeMode(next);
  },

  setFftEnergy: (energy) => {
    const clamped = Math.max(0, Math.min(1, energy));
    playbackClock.fftEnergy = clamped;
    set({ fftEnergy: clamped });
  },

  setAccentPalette: (palette) => set({ accentPalette: palette }),

  hydrateCustomWallpaper: async () => {
    if (typeof window === 'undefined') return;
    if (get().customWallpaperHydrated) return;
    if (wallpaperHydratePromise) return wallpaperHydratePromise;

    wallpaperHydratePromise = (async () => {
      try {
        const dbItems = await idbGetAllWallpapers();
        if (wallpaperClearedBeforeHydrate) {
          set({ customWallpaperHydrated: true });
          return;
        }

        const current = get().customWallpaper;
        const dbMap = new Map<string, WallpaperHistoryItem>();
        for (const row of dbItems) {
          if (!wallpaperDeletedIds.has(row.id)) {
            dbMap.set(row.id, row);
          }
        }

        const merged: WallpaperHistoryItem[] = [];
        const seen = new Set<string>();

        // Preserve current in-memory ordering (fresh uploads + localStorage metadata order)
        for (const memItem of current.history) {
          if (wallpaperDeletedIds.has(memItem.id) || seen.has(memItem.id)) {
            continue;
          }
          const dbMatch = dbMap.get(memItem.id);
          const resolvedDataUrl = memItem.dataUrl || dbMatch?.dataUrl || '';
          const resolvedThumbUrl =
            memItem.thumbUrl || dbMatch?.thumbUrl || resolvedDataUrl;
          // Only keep entries that have a real image source after IDB hydration
          if (!resolvedDataUrl && !resolvedThumbUrl) continue;
          seen.add(memItem.id);
          merged.push({
            id: memItem.id,
            name: memItem.name || dbMatch?.name || '自定义壁纸',
            dataUrl: resolvedDataUrl || resolvedThumbUrl,
            thumbUrl: resolvedThumbUrl,
            addedAt: memItem.addedAt || dbMatch?.addedAt || Date.now(),
          });
        }

        // Recover any IDB wallpapers missing from localStorage metadata (sorted newest first)
        const extras = Array.from(dbMap.values())
          .filter((row) => !seen.has(row.id))
          .sort((a, b) => b.addedAt - a.addedAt);
        for (const extra of extras) {
          seen.add(extra.id);
          merged.push(extra);
        }

        const finalHistory = merged.slice(0, MAX_WALLPAPER_HISTORY);
        const activeStillValid = Boolean(
          current.activeId && finalHistory.some((item) => item.id === current.activeId)
        );
        const resolvedActiveId = activeStillValid
          ? current.activeId
          : finalHistory[0]?.id ?? null;
        const resolvedEnabled = Boolean(current.enabled && resolvedActiveId);

        const nextConfig: CustomWallpaperConfig = {
          ...current,
          enabled: resolvedEnabled,
          activeId: resolvedActiveId,
          history: finalHistory,
        };

        saveCustomWallpaperMetaToStorage(nextConfig);
        set({
          customWallpaper: nextConfig,
          customWallpaperHydrated: true,
        });
      } catch {
        set({ customWallpaperHydrated: true });
      } finally {
        wallpaperHydratePromise = null;
      }
    })();

    return wallpaperHydratePromise;
  },

  setCustomWallpaperEnabled: (enabled) =>
    set((s) => {
      const cur = s.customWallpaper;
      let nextActiveId = cur.activeId;
      if (enabled && (!nextActiveId || !cur.history.some((h) => h.id === nextActiveId))) {
        nextActiveId = cur.history[0]?.id ?? null;
      }
      const next: CustomWallpaperConfig = {
        ...cur,
        enabled: enabled && Boolean(nextActiveId),
        activeId: nextActiveId,
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    }),

  setCustomWallpaperScope: (scope) =>
    set((s) => {
      const next: CustomWallpaperConfig = {
        ...s.customWallpaper,
        scope: normalizeWallpaperScope(scope),
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    }),

  updateCustomWallpaperParams: (params) =>
    set((s) => {
      const cur = s.customWallpaper;
      const next: CustomWallpaperConfig = {
        ...cur,
        blurPx:
          params.blurPx !== undefined
            ? clampWallpaperNumber(params.blurPx, 0, 40, cur.blurPx)
            : cur.blurPx,
        brightness:
          params.brightness !== undefined
            ? clampWallpaperNumber(params.brightness, 25, 130, cur.brightness)
            : cur.brightness,
        saturate:
          params.saturate !== undefined
            ? clampWallpaperNumber(params.saturate, 0, 160, cur.saturate)
            : cur.saturate,
        gradientOpacity:
          params.gradientOpacity !== undefined
            ? clampWallpaperNumber(params.gradientOpacity, 0, 100, cur.gradientOpacity)
            : cur.gradientOpacity,
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    }),

  resetCustomWallpaperParams: () =>
    set((s) => {
      const next: CustomWallpaperConfig = {
        ...s.customWallpaper,
        ...DEFAULT_CUSTOM_WALLPAPER_PARAMS,
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    }),

  addCustomWallpaper: (item) => {
    const cleanItem: WallpaperHistoryItem = {
      id: item.id,
      name: item.name.trim() || '自定义壁纸',
      dataUrl: item.dataUrl,
      thumbUrl: item.thumbUrl || item.dataUrl,
      addedAt:
        typeof item.addedAt === 'number' && Number.isFinite(item.addedAt)
          ? item.addedAt
          : Date.now(),
    };
    wallpaperDeletedIds.delete(cleanItem.id);
    let evictedIds: string[] = [];

    set((s) => {
      const cur = s.customWallpaper;
      const deduped = [
        cleanItem,
        ...cur.history.filter((existing) => existing.id !== cleanItem.id),
      ];
      const nextHistory = deduped.slice(0, MAX_WALLPAPER_HISTORY);
      evictedIds = deduped.slice(MAX_WALLPAPER_HISTORY).map((x) => x.id);
      for (const id of evictedIds) {
        wallpaperDeletedIds.add(id);
      }
      const next: CustomWallpaperConfig = {
        ...cur,
        enabled: true,
        activeId: cleanItem.id,
        history: nextHistory,
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    });

    void idbPutAndPruneWallpapers(cleanItem, evictedIds);
  },

  selectCustomWallpaper: (id) =>
    set((s) => {
      const cur = s.customWallpaper;
      const target = cur.history.find((item) => item.id === id);
      if (!target) return s;
      const next: CustomWallpaperConfig = {
        ...cur,
        enabled: true,
        activeId: target.id,
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    }),

  removeCustomWallpaper: (id) => {
    wallpaperDeletedIds.add(id);
    set((s) => {
      const cur = s.customWallpaper;
      const nextHistory = cur.history.filter((item) => item.id !== id);
      const removedActive = cur.activeId === id;
      const nextActiveId = removedActive
        ? nextHistory[0]?.id ?? null
        : cur.activeId;
      const nextEnabled =
        nextHistory.length > 0 && Boolean(nextActiveId) ? cur.enabled : false;
      const next: CustomWallpaperConfig = {
        ...cur,
        enabled: nextEnabled,
        activeId: nextActiveId,
        history: nextHistory,
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    });

    void idbDeleteWallpaper(id);
  },

  clearCustomWallpapers: () => {
    wallpaperClearedBeforeHydrate = true;
    const prevIds = get().customWallpaper.history.map((item) => item.id);
    for (const id of prevIds) {
      wallpaperDeletedIds.add(id);
    }
    set((s) => {
      const next: CustomWallpaperConfig = {
        ...s.customWallpaper,
        enabled: false,
        activeId: null,
        history: [],
      };
      saveCustomWallpaperMetaToStorage(next);
      return { customWallpaper: next };
    });

    void idbClearWallpapers();
  },

  setSleepTimerMinutes: (minutes) => {
    if (minutes === null || minutes <= 0) {
      set({ sleepTimerEndAt: null, sleepTimerAfterCurrent: false });
      return;
    }
    set({
      sleepTimerEndAt: Date.now() + Math.round(minutes * 60 * 1000),
      sleepTimerAfterCurrent: false,
    });
  },

  setSleepTimerAfterCurrent: (enabled) =>
    set({
      sleepTimerAfterCurrent: enabled,
      sleepTimerEndAt: enabled ? null : get().sleepTimerEndAt,
    }),

  clearSleepTimer: () =>
    set({ sleepTimerEndAt: null, sleepTimerAfterCurrent: false }),
}));

// Automatically persist playback song, queue, seek position, volume, mute, playMode, quality & closeToTray
// on every meaningful state change and immediately flush to disk when pausing.
if (typeof window !== 'undefined') {
  usePlayerStore.subscribe((state, prev) => {
    const pausedJustNow = prev.isPlaying && !state.isPlaying;
    const coreChanged =
      state.currentSong !== prev.currentSong ||
      state.queue !== prev.queue ||
      state.queueIndex !== prev.queueIndex ||
      state.volume !== prev.volume ||
      state.isMuted !== prev.isMuted ||
      state.playMode !== prev.playMode ||
      state.quality !== prev.quality ||
      state.closeToTray !== prev.closeToTray ||
      state.seekNonce !== prev.seekNonce;

    if (pausedJustNow) {
      void persistPlaybackSessionNow(true);
    } else if (coreChanged) {
      void persistPlaybackSessionNow(false);
    }
  });

  // Hydrate full-resolution custom wallpapers from IndexedDB automatically on startup
  void usePlayerStore.getState().hydrateCustomWallpaper();
}

/**
 * Effective translation visibility for the active song:
 * - Chinese lyrics default to translation OFF (eliminating duplicate Traditional/Simplified lines)
 * - User can still click `译` on a Chinese song to override for that song without changing global preference
 * - Foreign lyrics (English / Japanese / Korean / etc.) follow the user's global `showTrans` toggle
 */
export function resolveEffectiveShowTrans(
  state: Pick<
    PlayerState,
    'showTrans' | 'songTransOverride' | 'currentSong' | 'currentLyrics'
  >
): boolean {
  const songMid = state.currentSong?.mid ?? '';
  if (
    state.songTransOverride &&
    songMid &&
    state.songTransOverride.songMid === songMid
  ) {
    return state.songTransOverride.show;
  }
  if (isPredominantlyChineseLyrics(state.currentLyrics)) {
    return false;
  }
  return state.showTrans;
}
