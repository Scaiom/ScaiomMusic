import type { ParsedLyrics, Song } from '../types/music';

/** Per-song lyric timeline offset bounds (±30 seconds) */
export const MIN_LYRIC_OFFSET_MS = -30000;
export const MAX_LYRIC_OFFSET_MS = 30000;

/** LRU capacity & storage safety guards for remembered per-song lyric timeline offsets */
export const LYRIC_OFFSETS_LRU_LIMIT = 300;
export const MAX_OFFSET_KEY_LEN = 160;
export const MAX_OFFSETS_SERIALIZED_BYTES = 16384;
export const LYRIC_OFFSETS_STORAGE_KEY = 'scaiom:lyric-offsets-lru-v1';

export interface LyricOffsetStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function resolveDefaultStorage(): LyricOffsetStorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function clampLyricOffsetMs(offsetMs: number): number {
  if (!Number.isFinite(offsetMs)) return 0;
  return Math.round(
    Math.max(MIN_LYRIC_OFFSET_MS, Math.min(MAX_LYRIC_OFFSET_MS, offsetMs))
  );
}

/**
 * Stable per-song key matching `getSongUniqueKey` (`platform:mid` or `platform:id:<id>`).
 */
export function getSongLyricOffsetKey(
  song: Pick<Song, 'id' | 'mid' | 'platform'> | null | undefined
): string | null {
  if (!song) return null;
  const platform = song.platform === 'netease' ? 'netease' : 'qq';
  const cleanMid = (song.mid ?? '').trim();
  if (cleanMid) return `${platform}:${cleanMid}`;
  if (Number.isFinite(song.id) && song.id > 0) return `${platform}:id:${song.id}`;
  return null;
}

/**
 * Human-readable offset label (`0.0s`, `+1.2s`, `-0.5s`, `+2.35s`).
 */
export function formatLyricOffsetLabel(offsetMs: number): string {
  const safe = clampLyricOffsetMs(offsetMs);
  if (safe === 0) return '0.0s';
  const sign = safe > 0 ? '+' : '';
  const sec = safe / 1000;
  return Math.abs(safe) % 100 === 0
    ? `${sign}${sec.toFixed(1)}s`
    : `${sign}${sec.toFixed(2)}s`;
}

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function pruneOffsetsMapToBudget(map: Map<string, number>): string {
  while (map.size > LYRIC_OFFSETS_LRU_LIMIT) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
  let serialized = JSON.stringify(Array.from(map.entries()));
  while (
    map.size > 0 &&
    utf8ByteLength(serialized) > MAX_OFFSETS_SERIALIZED_BYTES
  ) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
    serialized = JSON.stringify(Array.from(map.entries()));
  }
  return serialized;
}

function readOffsetsLruFromStorage(
  storage: LyricOffsetStorageLike | null
): Map<string, number> {
  const map = new Map<string, number>();
  if (!storage) return map;
  try {
    const raw = storage.getItem(LYRIC_OFFSETS_STORAGE_KEY);
    if (!raw) return map;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return map;
    for (let i = 0; i < parsed.length; i++) {
      const entry = parsed[i];
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const key = typeof entry[0] === 'string' ? entry[0].trim() : '';
      if (!key || key.length > MAX_OFFSET_KEY_LEN) continue;
      const rawVal = Number(entry[1]);
      if (!Number.isFinite(rawVal)) continue;
      const val = clampLyricOffsetMs(rawVal);
      if (val === 0) continue;
      if (map.has(key)) map.delete(key);
      map.set(key, val);
    }
    pruneOffsetsMapToBudget(map);
  } catch {
    // Ignore corrupt or inaccessible storage
  }
  return map;
}

/** Hot in-memory mirror exclusively for default `window.localStorage` (avoids 60Hz JSON.parse churn) */
let defaultStorageMirror: Map<string, number> | null = null;
let defaultStorageMirrorTarget: LyricOffsetStorageLike | null = null;

function resolveWorkingOffsetsMap(
  storage: LyricOffsetStorageLike | null
): Map<string, number> {
  const defaultStorage = resolveDefaultStorage();
  if (
    storage !== null &&
    defaultStorage !== null &&
    storage === defaultStorage
  ) {
    if (
      defaultStorageMirror === null ||
      defaultStorageMirrorTarget !== defaultStorage
    ) {
      defaultStorageMirror = readOffsetsLruFromStorage(defaultStorage);
      defaultStorageMirrorTarget = defaultStorage;
    }
    return defaultStorageMirror;
  }
  return readOffsetsLruFromStorage(storage);
}

function writeOffsetsLru(
  map: Map<string, number>,
  storage: LyricOffsetStorageLike | null
): void {
  let serialized = pruneOffsetsMapToBudget(map);
  if (!storage) return;

  if (map.size === 0) {
    try {
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(LYRIC_OFFSETS_STORAGE_KEY);
      } else {
        storage.setItem(LYRIC_OFFSETS_STORAGE_KEY, '[]');
      }
    } catch {
      // Ignore storage access errors
    }
    return;
  }

  while (map.size > 0) {
    try {
      storage.setItem(LYRIC_OFFSETS_STORAGE_KEY, serialized);
      return;
    } catch {
      // QuotaExceededError self-healing: evict oldest 50% entries from LRU head and retry
      // so the newly calibrated MRU entry at the tail is never silently dropped.
      if (map.size <= 1) {
        break;
      }
      const evictCount = Math.max(1, Math.floor(map.size / 2));
      let removed = 0;
      for (const k of Array.from(map.keys())) {
        map.delete(k);
        removed += 1;
        if (removed >= evictCount) break;
      }
      serialized = JSON.stringify(Array.from(map.entries()));
    }
  }
}

/**
 * Lookup remembered offset (ms) for a song and promote it to MRU when found.
 */
export function getSongLyricOffsetMs(
  songKey: string | null | undefined,
  storage: LyricOffsetStorageLike | null = resolveDefaultStorage()
): number {
  const key = songKey?.trim();
  if (!key || key.length > MAX_OFFSET_KEY_LEN) return 0;
  const map = resolveWorkingOffsetsMap(storage);
  const found = map.get(key);
  if (found === undefined) return 0;

  // Skip redundant storage write if already sitting at MRU tail
  let lastKey: string | undefined;
  for (const k of map.keys()) {
    lastKey = k;
  }
  if (lastKey !== key) {
    map.delete(key);
    map.set(key, found);
    writeOffsetsLru(map, storage);
  }
  return found;
}

/**
 * Persist a song's lyric offset (ms) into the 300-track / 16KB LRU cache.
 * Setting `0` cleanly removes the entry so storage stays lean.
 */
export function setSongLyricOffsetMs(
  songKey: string | null | undefined,
  offsetMs: number,
  storage: LyricOffsetStorageLike | null = resolveDefaultStorage()
): number {
  const clamped = clampLyricOffsetMs(offsetMs);
  const key = songKey?.trim();
  if (!key || key.length > MAX_OFFSET_KEY_LEN) return clamped;

  const map = resolveWorkingOffsetsMap(storage);
  const existed = map.has(key);
  if (!existed && clamped === 0) {
    return 0;
  }
  map.delete(key);
  if (clamped !== 0) {
    map.set(key, clamped);
  }
  writeOffsetsLru(map, storage);
  return clamped;
}

export function clearSongLyricOffsetMs(
  songKey: string | null | undefined,
  storage: LyricOffsetStorageLike | null = resolveDefaultStorage()
): void {
  setSongLyricOffsetMs(songKey, 0, storage);
}

export function listStoredLyricOffsets(
  storage: LyricOffsetStorageLike | null = resolveDefaultStorage()
): Array<[string, number]> {
  return Array.from(resolveWorkingOffsetsMap(storage).entries());
}

const INSTRUMENTAL_PLACEHOLDER_LINE_RE =
  /^(?:[\[【(（]?\s*(?:纯音乐(?:[\s，,。！!·/|-]*请(?:您)?欣赏)?|此歌曲为没有填词的纯音乐(?:[\s，,。！!]*请(?:您)?欣赏)?|本歌曲为纯音乐(?:[\s，,。！!]*请(?:您)?欣赏)?|纯伴奏(?:[\s，,。！!]*请(?:您)?欣赏)?|无歌词|没有填词的纯音乐|instrumental(?:\s+music|\s+track)?)\s*[\]】)）]?)$/i;

const INSTRUMENTAL_CREDIT_PREFIX_RE =
  /^(?:作?词|作?曲|编曲|制作人?|演唱|歌手|混音|母带|录音|监制|出品|发行|词曲|词|曲)\s*[:：]/;

/**
 * Detect single/double-line pure instrumental placeholder payloads (e.g. `[00:00.00]纯音乐，请欣赏`).
 */
export function isInstrumentalPlaceholderLyrics(
  lyrics: ParsedLyrics | null | undefined
): boolean {
  if (!lyrics || !Array.isArray(lyrics.lines) || lyrics.lines.length === 0) {
    return false;
  }
  const nonEmpty = lyrics.lines
    .map((l) => l.text.trim())
    .filter((t) => t.length > 0);
  if (nonEmpty.length === 0 || nonEmpty.length > 2) return false;
  const hasPlaceholder = nonEmpty.some((t) =>
    INSTRUMENTAL_PLACEHOLDER_LINE_RE.test(t)
  );
  if (!hasPlaceholder) return false;
  return nonEmpty.every(
    (t) =>
      INSTRUMENTAL_PLACEHOLDER_LINE_RE.test(t) ||
      INSTRUMENTAL_CREDIT_PREFIX_RE.test(t)
  );
}

/**
 * Whether `lyrics` contains real searchable lyric text (excludes empty lines & instrumental placeholders).
 */
export function hasSearchableLyricLines(
  lyrics: ParsedLyrics | null | undefined
): boolean {
  if (!lyrics || !Array.isArray(lyrics.lines) || lyrics.lines.length === 0) {
    return false;
  }
  const hasText = lyrics.lines.some((l) => l.text.trim().length > 0);
  if (!hasText) return false;
  return !isInstrumentalPlaceholderLyrics(lyrics);
}

/**
 * Whether `lyrics` contains genuine timeline-synced lines eligible for ±30s offset calibration
 * (excludes empty payloads, single-line instrumental placeholders, and unsynced plain-text lyrics).
 */
export function hasTimedLyricLines(
  lyrics: ParsedLyrics | null | undefined
): boolean {
  if (!hasSearchableLyricLines(lyrics) || !lyrics) return false;
  const lines = lyrics.lines;
  const nonEmpty = lines.filter((l) => l.text.trim().length > 0);
  if (nonEmpty.length === 0) return false;

  if (!lyrics.isWordByWord) {
    // Multi-line all-0ms plain text without word timings
    if (
      nonEmpty.length >= 2 &&
      nonEmpty.every((l) => l.startMs <= 0 && l.words.length === 0)
    ) {
      return false;
    }
    // Synthetic embedded plain-text signature (`startMs === idx * 3500 && durationMs === 3500`)
    if (
      !lyrics.hasTrans &&
      !lyrics.hasRoma &&
      lines.length >= 4 &&
      lines.every(
        (l, idx) =>
          l.words.length === 0 &&
          l.startMs === idx * 3500 &&
          l.durationMs === 3500
      )
    ) {
      return false;
    }
  }

  return true;
}

// ============================================================================
// Lightweight Cross-Layout Lyric Pro-Tools UI State (Align Mode & Search Overlay)
// ============================================================================

export interface LyricToolUiSnapshot {
  alignMode: boolean;
  searchOpen: boolean;
  searchFocusNonce: number;
}

let toolUiSnapshot: LyricToolUiSnapshot = {
  alignMode: false,
  searchOpen: false,
  searchFocusNonce: 0,
};

const toolUiListeners = new Set<() => void>();

function emitToolUiChange(next: LyricToolUiSnapshot): void {
  toolUiSnapshot = next;
  for (const listener of toolUiListeners) {
    listener();
  }
}

export function subscribeLyricToolUi(listener: () => void): () => void {
  toolUiListeners.add(listener);
  return () => {
    toolUiListeners.delete(listener);
  };
}

export function getLyricToolUiSnapshot(): LyricToolUiSnapshot {
  return toolUiSnapshot;
}

export function setLyricAlignMode(alignMode: boolean): void {
  if (toolUiSnapshot.alignMode === alignMode) return;
  emitToolUiChange({
    ...toolUiSnapshot,
    alignMode,
    searchOpen: alignMode ? false : toolUiSnapshot.searchOpen,
  });
}

export function toggleLyricAlignMode(): void {
  setLyricAlignMode(!toolUiSnapshot.alignMode);
}

export function setLyricSearchOpen(searchOpen: boolean): void {
  if (toolUiSnapshot.searchOpen === searchOpen) return;
  emitToolUiChange({
    ...toolUiSnapshot,
    searchOpen,
    alignMode: searchOpen ? false : toolUiSnapshot.alignMode,
    searchFocusNonce: searchOpen
      ? toolUiSnapshot.searchFocusNonce + 1
      : toolUiSnapshot.searchFocusNonce,
  });
}

export function openLyricSearch(): void {
  emitToolUiChange({
    ...toolUiSnapshot,
    alignMode: false,
    searchOpen: true,
    searchFocusNonce: toolUiSnapshot.searchFocusNonce + 1,
  });
}

export function toggleLyricSearchOpen(): void {
  setLyricSearchOpen(!toolUiSnapshot.searchOpen);
}

/**
 * Atomically close both `alignMode` and `searchOpen` in a single external-store notification
 * (short-circuits with zero broadcasts when already closed).
 */
export function resetLyricToolUi(): void {
  if (!toolUiSnapshot.alignMode && !toolUiSnapshot.searchOpen) return;
  emitToolUiChange({
    ...toolUiSnapshot,
    alignMode: false,
    searchOpen: false,
  });
}
