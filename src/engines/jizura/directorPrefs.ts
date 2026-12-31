import { JIZURA_STYLE_MAP } from './stylesCatalog';

const DIRECTOR_PREFS_STORAGE_KEY = 'scaiom:jizura-director-prefs:v1';
const MAX_HISTORY_PER_SONG = 24;
const MAX_SONGS_TRACKED = 120;

export interface JizuraDirectorTake {
  styleId: string;
  seed: number;
  rerollNonce: number;
  savedAt: number;
}

export interface JizuraPinnedSeed {
  styleId: string;
  seed: number;
  pinnedAt: number;
}

export interface JizuraLockedLineOverride {
  lock: true;
  lockedCuts: unknown[];
  lockedSeed?: number;
  text: string;
  lockedAt: number;
}

export interface JizuraDirectorPrefsData {
  /** Per-song reroll undo stack (`Shift+R` pops previous take) */
  rerollHistory: Record<string, JizuraDirectorTake[]>;
  /** User-favorited JIZURA style IDs */
  favoriteStyleIds: string[];
  /** Per-song pinned style & seed (`L` key pins/unpins) */
  songPinnedSeeds: Record<string, JizuraPinnedSeed>;
  /** Per-song locked lyric line cuts passed into `project.overrides` */
  songLockedLines: Record<string, Record<number, JizuraLockedLineOverride>>;
}

type Listener = () => void;

const listeners = new Set<Listener>();

function createEmptyPrefs(): JizuraDirectorPrefsData {
  return {
    rerollHistory: {},
    favoriteStyleIds: [],
    songPinnedSeeds: {},
    songLockedLines: {},
  };
}

function sanitizePrefs(raw: unknown): JizuraDirectorPrefsData {
  const base = createEmptyPrefs();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<JizuraDirectorPrefsData>;

  if (Array.isArray(obj.favoriteStyleIds)) {
    const seen = new Set<string>();
    for (const id of obj.favoriteStyleIds) {
      if (typeof id === 'string' && JIZURA_STYLE_MAP[id] && !seen.has(id)) {
        seen.add(id);
        base.favoriteStyleIds.push(id);
      }
    }
  }

  if (obj.songPinnedSeeds && typeof obj.songPinnedSeeds === 'object') {
    for (const [k, v] of Object.entries(obj.songPinnedSeeds)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof v.styleId === 'string' &&
        JIZURA_STYLE_MAP[v.styleId] &&
        typeof v.seed === 'number' &&
        Number.isFinite(v.seed)
      ) {
        base.songPinnedSeeds[k] = {
          styleId: v.styleId,
          seed: v.seed >>> 0,
          pinnedAt: typeof v.pinnedAt === 'number' ? v.pinnedAt : Date.now(),
        };
      }
    }
  }

  if (obj.rerollHistory && typeof obj.rerollHistory === 'object') {
    for (const [k, arr] of Object.entries(obj.rerollHistory)) {
      if (!Array.isArray(arr)) continue;
      const clean = arr
        .filter(
          (item): item is JizuraDirectorTake =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof item.styleId === 'string' &&
            Boolean(JIZURA_STYLE_MAP[item.styleId]) &&
            typeof item.seed === 'number' &&
            Number.isFinite(item.seed)
        )
        .slice(-MAX_HISTORY_PER_SONG)
        .map((item) => ({
          styleId: item.styleId,
          seed: item.seed >>> 0,
          rerollNonce: typeof item.rerollNonce === 'number' ? item.rerollNonce : 0,
          savedAt: typeof item.savedAt === 'number' ? item.savedAt : Date.now(),
        }));
      if (clean.length) {
        base.rerollHistory[k] = clean;
      }
    }
  }

  if (obj.songLockedLines && typeof obj.songLockedLines === 'object') {
    for (const [songKey, lineMap] of Object.entries(obj.songLockedLines)) {
      if (!lineMap || typeof lineMap !== 'object') continue;
      const cleanMap: Record<number, JizuraLockedLineOverride> = {};
      for (const [liKey, entry] of Object.entries(lineMap)) {
        const li = Number(liKey);
        if (
          !Number.isInteger(li) ||
          li < 0 ||
          !entry ||
          typeof entry !== 'object' ||
          !Array.isArray((entry as JizuraLockedLineOverride).lockedCuts) ||
          !(entry as JizuraLockedLineOverride).lockedCuts.length
        ) {
          continue;
        }
        const typed = entry as JizuraLockedLineOverride;
        cleanMap[li] = {
          lock: true,
          lockedCuts: typed.lockedCuts,
          lockedSeed:
            typeof typed.lockedSeed === 'number' && Number.isFinite(typed.lockedSeed)
              ? typed.lockedSeed >>> 0
              : undefined,
          text: typeof typed.text === 'string' ? typed.text : '',
          lockedAt: typeof typed.lockedAt === 'number' ? typed.lockedAt : Date.now(),
        };
      }
      if (Object.keys(cleanMap).length > 0) {
        base.songLockedLines[songKey] = cleanMap;
      }
    }
  }

  return base;
}

function loadPrefs(): JizuraDirectorPrefsData {
  if (typeof window === 'undefined') return createEmptyPrefs();
  try {
    const raw = window.localStorage.getItem(DIRECTOR_PREFS_STORAGE_KEY);
    if (!raw) return createEmptyPrefs();
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return createEmptyPrefs();
  }
}

let cachedPrefs: JizuraDirectorPrefsData | null = null;
let versionCounter = 0;

function ensureLoaded(): JizuraDirectorPrefsData {
  if (!cachedPrefs) {
    cachedPrefs = loadPrefs();
  }
  return cachedPrefs;
}

function trimMapKeys<T>(record: Record<string, T>, maxKeys: number): void {
  const keys = Object.keys(record);
  if (keys.length <= maxKeys) return;
  const excess = keys.length - maxKeys;
  for (let i = 0; i < excess; i++) {
    delete record[keys[i]];
  }
}

function persistAndNotify(): void {
  const prefs = ensureLoaded();
  trimMapKeys(prefs.rerollHistory, MAX_SONGS_TRACKED);
  trimMapKeys(prefs.songPinnedSeeds, MAX_SONGS_TRACKED);
  trimMapKeys(prefs.songLockedLines, MAX_SONGS_TRACKED);
  versionCounter += 1;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        DIRECTOR_PREFS_STORAGE_KEY,
        JSON.stringify(prefs)
      );
    } catch {
      // Ignore storage quota errors cleanly
    }
  }
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // isolate subscriber errors
    }
  }
}

export function getDirectorPrefsVersion(): number {
  return versionCounter;
}

export function subscribeDirectorPrefs(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDirectorPrefsSnapshot(): JizuraDirectorPrefsData {
  return ensureLoaded();
}

// --- Reroll Undo History (Shift+R) ---

export function pushRerollHistory(
  songKey: string,
  take: Omit<JizuraDirectorTake, 'savedAt'>
): void {
  if (!songKey || !JIZURA_STYLE_MAP[take.styleId]) return;
  const prefs = ensureLoaded();
  const stack = prefs.rerollHistory[songKey] ?? [];
  const last = stack[stack.length - 1];
  if (last && last.styleId === take.styleId && last.seed === (take.seed >>> 0)) {
    return;
  }
  const next = [
    ...stack.slice(-(MAX_HISTORY_PER_SONG - 1)),
    {
      styleId: take.styleId,
      seed: take.seed >>> 0,
      rerollNonce: take.rerollNonce,
      savedAt: Date.now(),
    },
  ];
  prefs.rerollHistory[songKey] = next;
  persistAndNotify();
}

export function popRerollHistory(songKey: string): JizuraDirectorTake | null {
  if (!songKey) return null;
  const prefs = ensureLoaded();
  const stack = prefs.rerollHistory[songKey];
  if (!stack || !stack.length) return null;
  const popped = stack[stack.length - 1];
  const rest = stack.slice(0, -1);
  if (rest.length) {
    prefs.rerollHistory[songKey] = rest;
  } else {
    delete prefs.rerollHistory[songKey];
  }
  persistAndNotify();
  return popped;
}

export function getRerollHistoryCount(songKey: string): number {
  if (!songKey) return 0;
  return ensureLoaded().rerollHistory[songKey]?.length ?? 0;
}

// --- Favorite Style Pool ---

export function getFavoriteStyleIds(): string[] {
  return ensureLoaded().favoriteStyleIds.slice();
}

export function isFavoriteStyle(styleId: string): boolean {
  return ensureLoaded().favoriteStyleIds.includes(styleId);
}

export function toggleFavoriteStyle(styleId: string): boolean {
  if (!JIZURA_STYLE_MAP[styleId]) return false;
  const prefs = ensureLoaded();
  const idx = prefs.favoriteStyleIds.indexOf(styleId);
  let added = false;
  if (idx >= 0) {
    prefs.favoriteStyleIds.splice(idx, 1);
  } else {
    prefs.favoriteStyleIds.push(styleId);
    added = true;
  }
  persistAndNotify();
  return added;
}

// --- Per-Song Pinned Style & Seed (L key) ---

export function getSongPinnedSeed(songKey: string): JizuraPinnedSeed | null {
  if (!songKey) return null;
  return ensureLoaded().songPinnedSeeds[songKey] ?? null;
}

export function setSongPinnedSeed(
  songKey: string,
  styleId: string,
  seed: number
): void {
  if (!songKey || !JIZURA_STYLE_MAP[styleId]) return;
  const prefs = ensureLoaded();
  prefs.songPinnedSeeds[songKey] = {
    styleId,
    seed: seed >>> 0,
    pinnedAt: Date.now(),
  };
  persistAndNotify();
}

export function clearSongPinnedSeed(songKey: string): void {
  if (!songKey) return;
  const prefs = ensureLoaded();
  if (prefs.songPinnedSeeds[songKey]) {
    delete prefs.songPinnedSeeds[songKey];
    persistAndNotify();
  }
}

export function toggleSongPinnedSeed(
  songKey: string,
  styleId: string,
  seed: number
): boolean {
  const existing = getSongPinnedSeed(songKey);
  if (
    existing &&
    existing.styleId === styleId &&
    existing.seed === (seed >>> 0)
  ) {
    clearSongPinnedSeed(songKey);
    return false;
  }
  setSongPinnedSeed(songKey, styleId, seed);
  return true;
}

// --- Per-Line Storyboard Lock (`lineSnapshot` -> `project.overrides`) ---

const LOCK_REMAP_WINDOW = 8;

function normalizeLyricLockFingerprint(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\[\d+:\d+(?:\.\d+)?\]\s*/, '')
    .replace(/[\r\n|*/\s\p{P}\p{S}]+/gu, '');
}

function isOrderedSubsequence(shorter: string, longer: string): boolean {
  let si = 0;
  for (let li = 0; li < longer.length && si < shorter.length; li++) {
    if (longer[li] === shorter[si]) {
      si += 1;
    }
  }
  return si === shorter.length;
}

function isLockTextMatch(savedRaw: string, currentRaw: string): boolean {
  const a = normalizeLyricLockFingerprint(savedRaw);
  const b = normalizeLyricLockFingerprint(currentRaw);
  if (!a || !b) return false;
  if (a === b) return true;
  // Tolerate clean-mode censor masking (e.g. `***` replacing 1 word inside the same line)
  const hasCensorMask = /[*◦●×]/.test(savedRaw) || /[*◦●×]/.test(currentRaw);
  if (!hasCensorMask) return false;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length < 4 || shorter.length / longer.length < 0.62) {
    return false;
  }
  return isOrderedSubsequence(shorter, longer);
}

interface PlanLineSlot {
  raw: string;
  isInterlude: boolean;
}

function buildPlanLineSlots(
  mainLines?: readonly { text: string }[],
  lrcText?: string
): PlanLineSlot[] | null {
  if (typeof lrcText === 'string' && lrcText.trim().length > 0) {
    return lrcText
      .split(/\r?\n/)
      .map((row) => row.trim())
      .filter(Boolean)
      .map((row) => {
        const body = row.replace(/^\[\d+:\d+(?:\.\d+)?\]\s*/, '').trim();
        const isInterlude = /^\[(?:间奏|間奏)\b/i.test(body);
        return { raw: isInterlude ? '' : body, isInterlude };
      });
  }
  if (Array.isArray(mainLines) && mainLines.length > 0) {
    return mainLines.map((ln) => ({
      raw: ln?.text ?? '',
      isInterlude: false,
    }));
  }
  return null;
}

function findMatchingStoredLockIndex(
  map: Record<number, JizuraLockedLineOverride>,
  lineIndex: number,
  lineText?: string
): number | null {
  const direct = map[lineIndex];
  if (direct) {
    if (!lineText || !direct.text.trim() || isLockTextMatch(direct.text, lineText)) {
      return lineIndex;
    }
  }
  if (!lineText || !lineText.trim()) {
    return direct ? lineIndex : null;
  }
  for (let delta = 1; delta <= LOCK_REMAP_WINDOW; delta++) {
    const left = lineIndex - delta;
    if (left >= 0 && map[left] && isLockTextMatch(map[left].text, lineText)) {
      return left;
    }
    const right = lineIndex + delta;
    if (map[right] && isLockTextMatch(map[right].text, lineText)) {
      return right;
    }
  }
  return null;
}

export function getSongLockedLines(
  songKey: string
): Record<number, JizuraLockedLineOverride> {
  if (!songKey) return {};
  return ensureLoaded().songLockedLines[songKey] ?? {};
}

export function isLineLocked(
  songKey: string,
  lineIndex: number,
  lineText?: string
): boolean {
  if (!songKey || lineIndex < 0) return false;
  const map = ensureLoaded().songLockedLines[songKey];
  if (!map) return false;
  return findMatchingStoredLockIndex(map, lineIndex, lineText) !== null;
}

export function lockSongLineCut(
  songKey: string,
  lineIndex: number,
  lockedCuts: unknown[],
  text: string,
  lockedSeed?: number
): void {
  if (!songKey || lineIndex < 0 || !Array.isArray(lockedCuts) || !lockedCuts.length) {
    return;
  }
  const prefs = ensureLoaded();
  if (!prefs.songLockedLines[songKey]) {
    prefs.songLockedLines[songKey] = {};
  }
  // Remove stale shifted duplicate for the same line text if re-locking at a new offset
  const existingKey = findMatchingStoredLockIndex(
    prefs.songLockedLines[songKey],
    lineIndex,
    text
  );
  if (existingKey !== null && existingKey !== lineIndex) {
    delete prefs.songLockedLines[songKey][existingKey];
  }
  prefs.songLockedLines[songKey][lineIndex] = {
    lock: true,
    lockedCuts,
    lockedSeed:
      typeof lockedSeed === 'number' && Number.isFinite(lockedSeed)
        ? lockedSeed >>> 0
        : undefined,
    text,
    lockedAt: Date.now(),
  };
  persistAndNotify();
}

export function unlockSongLineCut(
  songKey: string,
  lineIndex: number,
  lineText?: string
): void {
  if (!songKey || lineIndex < 0) return;
  const prefs = ensureLoaded();
  const map = prefs.songLockedLines[songKey];
  if (!map) return;
  const targetIdx = findMatchingStoredLockIndex(map, lineIndex, lineText);
  if (targetIdx === null || !map[targetIdx]) return;
  delete map[targetIdx];
  if (Object.keys(map).length === 0) {
    delete prefs.songLockedLines[songKey];
  }
  persistAndNotify();
}

export function clearSongLockedLines(songKey: string): void {
  if (!songKey) return;
  const prefs = ensureLoaded();
  if (prefs.songLockedLines[songKey]) {
    delete prefs.songLockedLines[songKey];
    persistAndNotify();
  }
}

/**
 * Convert persisted per-line locks into the exact `project.overrides` shape expected by `jizuraCore.js`.
 * Validates normalized text fingerprints against current lyrics (and `[间奏]`-aware LRC plan rows),
 * automatically remapping within a nearby ±8-line window when line indices shift or skipping mismatches.
 */
export function buildJizuraOverridesForSong(
  songKey: string,
  mainLines?: readonly { text: string }[],
  lrcText?: string
): Record<string, unknown> {
  const locked = getSongLockedLines(songKey);
  const overrides: Record<string, unknown> = {};
  const entries = Object.entries(locked);
  if (!entries.length) return overrides;

  const planSlots = buildPlanLineSlots(mainLines, lrcText);
  if (!planSlots) {
    for (const [liKey, item] of entries) {
      overrides[liKey] = {
        lock: true,
        lockedCuts: item.lockedCuts,
        ...(item.lockedSeed != null ? { lockedSeed: item.lockedSeed } : {}),
      };
    }
    return overrides;
  }

  const usedIndices = new Set<number>();
  const sortedEntries = entries
    .map(([liKey, item]) => ({ origIdx: Number(liKey), item }))
    .filter((e) => Number.isInteger(e.origIdx) && e.origIdx >= 0)
    .sort((a, b) => a.origIdx - b.origIdx);

  // Pass 1: exact index matches
  const pendingRemap: Array<{ origIdx: number; item: JizuraLockedLineOverride }> = [];
  for (const entry of sortedEntries) {
    const { origIdx, item } = entry;
    const slot = planSlots[origIdx];
    if (!item.text.trim()) {
      if (slot && !slot.isInterlude) {
        usedIndices.add(origIdx);
        overrides[String(origIdx)] = {
          lock: true,
          lockedCuts: item.lockedCuts,
          ...(item.lockedSeed != null ? { lockedSeed: item.lockedSeed } : {}),
        };
      }
      continue;
    }
    if (slot && !slot.isInterlude && isLockTextMatch(item.text, slot.raw)) {
      usedIndices.add(origIdx);
      overrides[String(origIdx)] = {
        lock: true,
        lockedCuts: item.lockedCuts,
        ...(item.lockedSeed != null ? { lockedSeed: item.lockedSeed } : {}),
      };
    } else {
      pendingRemap.push(entry);
    }
  }

  // Pass 2: local ±8-line neighborhood search for shifted lines
  for (const { origIdx, item } of pendingRemap) {
    let matchedIdx = -1;
    for (let delta = 1; delta <= LOCK_REMAP_WINDOW; delta++) {
      const left = origIdx - delta;
      if (
        left >= 0 &&
        left < planSlots.length &&
        !usedIndices.has(left) &&
        !planSlots[left].isInterlude &&
        isLockTextMatch(item.text, planSlots[left].raw)
      ) {
        matchedIdx = left;
        break;
      }
      const right = origIdx + delta;
      if (
        right >= 0 &&
        right < planSlots.length &&
        !usedIndices.has(right) &&
        !planSlots[right].isInterlude &&
        isLockTextMatch(item.text, planSlots[right].raw)
      ) {
        matchedIdx = right;
        break;
      }
    }
    if (matchedIdx >= 0) {
      usedIndices.add(matchedIdx);
      overrides[String(matchedIdx)] = {
        lock: true,
        lockedCuts: item.lockedCuts,
        ...(item.lockedSeed != null ? { lockedSeed: item.lockedSeed } : {}),
      };
    }
  }

  return overrides;
}
