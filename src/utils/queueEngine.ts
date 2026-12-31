import {
  getSongUniqueKey,
  isLocalTrackMid,
  isSameTrack,
  resolvePlatform,
  type MusicPlatform,
  type PlayMode,
  type QueueRemoveUndoEntry,
  type Song,
} from '../types/music.ts';

/**
 * Clamp and move one item inside the playback queue while keeping `queueIndex`
 * anchored to the currently playing track.
 */
export function reorderQueueState(
  queue: Song[],
  queueIndex: number,
  fromIdx: number,
  toIdx: number
): { queue: Song[]; queueIndex: number; changed: boolean } {
  const len = queue.length;
  if (len <= 1) {
    return { queue, queueIndex, changed: false };
  }
  const from = Math.trunc(fromIdx);
  const to = Math.max(0, Math.min(len - 1, Math.trunc(toIdx)));
  if (from < 0 || from >= len || from === to) {
    return { queue, queueIndex, changed: false };
  }

  const next = queue.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);

  let nextQueueIndex = queueIndex;
  if (queueIndex === from) {
    nextQueueIndex = to;
  } else if (from < queueIndex && to >= queueIndex) {
    nextQueueIndex = queueIndex - 1;
  } else if (from > queueIndex && to <= queueIndex) {
    nextQueueIndex = queueIndex + 1;
  }

  return { queue: next, queueIndex: nextQueueIndex, changed: true };
}

/**
 * Atomic O(N + M) bulk append using a single `Set<string>` deduplication pass.
 * Preserves existing queue order and deduplicates incoming duplicates as well.
 */
export function mergeUniqueSongsToQueue(
  queue: Song[],
  incoming: readonly Song[]
): { queue: Song[]; addedCount: number } {
  if (!incoming || incoming.length === 0) {
    return { queue, addedCount: 0 };
  }

  const seen = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    seen.add(getSongUniqueKey(queue[i]));
  }

  const additions: Song[] = [];
  for (let i = 0; i < incoming.length; i++) {
    const song = incoming[i];
    if (!song) continue;
    const key = getSongUniqueKey(song);
    if (seen.has(key)) continue;
    seen.add(key);
    additions.push(song);
  }

  if (additions.length === 0) {
    return { queue, addedCount: 0 };
  }

  return {
    queue: [...queue, ...additions],
    addedCount: additions.length,
  };
}

/**
 * Push a song onto the front of the independent "Up Next" stack (deduplicating
 * any earlier occurrence so the most recently queued track plays immediately next).
 */
export function pushToUpNextStack(
  upNextStack: Song[],
  song: Song,
  maxSize = 50
): Song[] {
  const key = getSongUniqueKey(song);
  const filtered = upNextStack.filter((item) => getSongUniqueKey(item) !== key);
  return [song, ...filtered].slice(0, maxSize);
}

/**
 * Remove a song from the independent "Up Next" stack by track identity.
 */
export function removeFromUpNextStack(
  upNextStack: Song[],
  target: Pick<Song, 'id' | 'mid' | 'platform'>
): { upNextStack: Song[]; removedIndex: number } {
  const idx = upNextStack.findIndex((item) => isSameTrack(item, target));
  if (idx === -1) {
    return { upNextStack, removedIndex: -1 };
  }
  const next = upNextStack.filter((item) => !isSameTrack(item, target));
  return { upNextStack: next, removedIndex: idx };
}

/**
 * Remove all occurrences of a song from `shuffleForwardStack` so deleted queue tracks
 * can never resurrect back into playback when advancing after a shuffle step-back.
 */
export function removeFromShuffleForwardStack(
  shuffleForwardStack: Song[],
  target: Pick<Song, 'id' | 'mid' | 'platform'>
): { shuffleForwardStack: Song[]; removedIndex: number } {
  let lastIdx = -1;
  for (let i = shuffleForwardStack.length - 1; i >= 0; i--) {
    if (isSameTrack(shuffleForwardStack[i], target)) {
      lastIdx = i;
      break;
    }
  }
  if (lastIdx === -1) {
    return { shuffleForwardStack, removedIndex: -1 };
  }
  const next = shuffleForwardStack.filter((item) => !isSameTrack(item, target));
  return { shuffleForwardStack: next, removedIndex: lastIdx };
}

/**
 * Consume a transitioned target track against `shuffleForwardStack` consistently
 * across manual/automatic `nextTrack` and dual-deck `commitSeamlessTransition`:
 * - If `target` exists in `shuffleForwardStack` (scanning from top down), pop everything
 *   above and including that matched entry.
 * - Otherwise, preserve forward history ONLY if this transition came from `upNextStack`;
 *   for any fresh/planned shuffle pick or sequential advance, clear stale forward history.
 */
export function consumeShuffleForwardTarget(
  shuffleForwardStack: Song[],
  target: Pick<Song, 'id' | 'mid' | 'platform'>,
  wasFromUpNext: boolean
): { shuffleForwardStack: Song[]; matched: boolean } {
  if (shuffleForwardStack.length === 0) {
    return { shuffleForwardStack, matched: false };
  }
  for (let i = shuffleForwardStack.length - 1; i >= 0; i--) {
    const candidate = shuffleForwardStack[i];
    if (candidate && isSameTrack(candidate, target)) {
      return {
        shuffleForwardStack: shuffleForwardStack.slice(0, i),
        matched: true,
      };
    }
  }
  return {
    shuffleForwardStack: wasFromUpNext ? shuffleForwardStack : [],
    matched: false,
  };
}

/**
 * Pick a deterministic-friendly shuffle target avoiding current track and
 * recent play history when possible.
 */
export function pickShuffleNextIndex(
  queue: Song[],
  queueIndex: number,
  playHistory: Song[],
  rng: () => number = Math.random
): number {
  if (queue.length <= 1) return queueIndex;

  const recentWindow = Math.min(8, Math.max(0, queue.length - 2));
  const recentKeys = new Set(
    playHistory.slice(-recentWindow).map((s) => getSongUniqueKey(s))
  );
  const candidates: number[] = [];
  for (let i = 0; i < queue.length; i++) {
    if (i === queueIndex) continue;
    const key = getSongUniqueKey(queue[i]);
    if (!recentKeys.has(key)) candidates.push(i);
  }

  const clampRand = () => {
    const r = rng();
    if (!Number.isFinite(r)) return 0;
    return Math.max(0, Math.min(0.9999999, r));
  };

  if (candidates.length > 0) {
    return candidates[Math.floor(clampRand() * candidates.length)];
  }

  const fallbackPool: number[] = [];
  for (let i = 0; i < queue.length; i++) {
    if (i !== queueIndex) fallbackPool.push(i);
  }
  return fallbackPool[Math.floor(clampRand() * fallbackPool.length)];
}

export interface NextTrackResolution {
  song: Song | null;
  source: 'single-repeat' | 'up-next' | 'shuffle-forward' | 'shuffle-planned' | 'shuffle-fresh' | 'queue' | 'end';
  queueIndex: number;
}

/**
 * Single source of truth for resolving the next track across `nextTrack`,
 * dual-deck prebuffering, and lyric/artwork preheating.
 *
 * Priority order:
 * 1. `single` repeat (when automatic)
 * 2. Independent `upNextStack` (honored even in `shuffle` mode!)
 * 3. `shuffleForwardStack` (when stepping back forward in shuffle history)
 * 4. Previously planned shuffle target (so prebuffered Deck B matches actual next track 100%)
 * 5. Fresh shuffle pick or sequential/loop queue advance
 */
export function resolveNextTrackCandidate(params: {
  currentSong: Song | null;
  queue: Song[];
  queueIndex: number;
  playMode: PlayMode;
  upNextStack: Song[];
  shuffleForwardStack: Song[];
  playHistory: Song[];
  plannedShuffleNextKey: string | null;
  manual: boolean;
  rng?: () => number;
}): NextTrackResolution {
  const {
    currentSong,
    queue,
    queueIndex,
    playMode,
    upNextStack,
    shuffleForwardStack,
    playHistory,
    plannedShuffleNextKey,
    manual,
    rng = Math.random,
  } = params;

  if (queue.length === 0 && upNextStack.length === 0) {
    return { song: null, source: 'end', queueIndex: -1 };
  }

  if (playMode === 'single' && !manual && currentSong) {
    return { song: currentSong, source: 'single-repeat', queueIndex };
  }

  // Always honor independent upNextStack first, including in shuffle mode.
  // Skip self-referential entries matching `currentSong` whenever any other playable track exists.
  const hasOtherPlayableTrack =
    queue.some((item) => Boolean(item) && !isSameTrack(item, currentSong)) ||
    upNextStack.some((item) => Boolean(item) && !isSameTrack(item, currentSong));
  for (let i = 0; i < upNextStack.length; i++) {
    const candidate = upNextStack[i];
    if (!candidate) continue;
    if (isSameTrack(candidate, currentSong) && hasOtherPlayableTrack) continue;
    const idx = queue.findIndex((item) => isSameTrack(item, candidate));
    return {
      song: candidate,
      source: 'up-next',
      queueIndex: idx,
    };
  }

  if (queue.length === 0) {
    return { song: null, source: 'end', queueIndex: -1 };
  }

  if (playMode === 'shuffle') {
    for (let i = shuffleForwardStack.length - 1; i >= 0; i--) {
      const candidate = shuffleForwardStack[i];
      if (!candidate || isSameTrack(candidate, currentSong)) continue;
      const idx = queue.findIndex((item) => isSameTrack(item, candidate));
      return {
        song: candidate,
        source: 'shuffle-forward',
        queueIndex: idx,
      };
    }

    if (plannedShuffleNextKey) {
      const plannedIdx = queue.findIndex(
        (item) => getSongUniqueKey(item) === plannedShuffleNextKey
      );
      if (
        plannedIdx !== -1 &&
        (queue.length <= 1 || !isSameTrack(queue[plannedIdx], currentSong))
      ) {
        return {
          song: queue[plannedIdx],
          source: 'shuffle-planned',
          queueIndex: plannedIdx,
        };
      }
    }

    const freshIdx = pickShuffleNextIndex(queue, queueIndex, playHistory, rng);
    return {
      song: queue[freshIdx] ?? null,
      source: 'shuffle-fresh',
      queueIndex: freshIdx,
    };
  }

  let nextIdx = queueIndex + 1;
  if (nextIdx >= queue.length) {
    if (playMode === 'sequence' && !manual) {
      return { song: null, source: 'end', queueIndex };
    }
    nextIdx = 0;
  }

  return {
    song: queue[nextIdx] ?? null,
    source: 'queue',
    queueIndex: nextIdx,
  };
}

/**
 * Restore a previously removed queue track back into its original index and
 * optional `upNextStack` position while keeping `queueIndex` accurate.
 */
export function restoreQueueUndoState(params: {
  queue: Song[];
  queueIndex: number;
  currentSong: Song | null;
  upNextStack: Song[];
  shuffleForwardStack?: Song[];
  undo: QueueRemoveUndoEntry;
}): {
  queue: Song[];
  queueIndex: number;
  currentSong: Song | null;
  upNextStack: Song[];
  shuffleForwardStack: Song[];
} {
  const {
    queue,
    queueIndex,
    currentSong,
    upNextStack,
    shuffleForwardStack = [],
    undo,
  } = params;
  const targetKey = getSongUniqueKey(undo.song);

  let nextQueue = queue.slice();
  let nextQueueIndex = queueIndex;
  let nextCurrentSong = currentSong;

  const existingIdx = nextQueue.findIndex(
    (item) => getSongUniqueKey(item) === targetKey
  );
  if (existingIdx === -1) {
    const insertIdx = Math.max(0, Math.min(undo.index, nextQueue.length));
    nextQueue.splice(insertIdx, 0, undo.song);
    if (!nextCurrentSong) {
      nextCurrentSong = undo.song;
      nextQueueIndex = insertIdx;
    } else if (insertIdx <= nextQueueIndex) {
      nextQueueIndex += 1;
    }
  }

  let nextUpNext = upNextStack;
  if (
    undo.wasInUpNext &&
    !upNextStack.some((item) => getSongUniqueKey(item) === targetKey)
  ) {
    nextUpNext = upNextStack.slice();
    const upIdx = Math.max(0, Math.min(undo.upNextIndex, nextUpNext.length));
    nextUpNext.splice(upIdx, 0, undo.song);
  }

  let nextShuffleForward = shuffleForwardStack;
  if (
    undo.wasInShuffleForward &&
    !shuffleForwardStack.some((item) => getSongUniqueKey(item) === targetKey)
  ) {
    nextShuffleForward = shuffleForwardStack.slice();
    const fwdIdx = Math.max(
      0,
      Math.min(undo.shuffleForwardIndex ?? nextShuffleForward.length, nextShuffleForward.length)
    );
    nextShuffleForward.splice(fwdIdx, 0, undo.song);
  }

  return {
    queue: nextQueue,
    queueIndex: nextQueueIndex,
    currentSong: nextCurrentSong,
    upNextStack: nextUpNext,
    shuffleForwardStack: nextShuffleForward,
  };
}

// WeakMap-backed O(1) Set cache keyed by Zustand likedIds array identity
const likedSetCache = new WeakMap<number[], Set<number>>();

export function getLikedIdSet(ids: number[]): Set<number> {
  let cached = likedSetCache.get(ids);
  if (!cached) {
    cached = new Set(ids);
    likedSetCache.set(ids, cached);
  }
  return cached;
}

export function isSongLikedFast(
  song: (Pick<Song, 'id' | 'platform'> & { mid?: string | null }) | null | undefined,
  likedIds: number[],
  neteaseLikedIds: number[]
): boolean {
  if (!song || !Number.isFinite(song.id) || song.id <= 0) return false;
  if (isLocalTrackMid(song.mid)) return false;
  return resolvePlatform(song.platform) === 'netease'
    ? getLikedIdSet(neteaseLikedIds).has(song.id)
    : getLikedIdSet(likedIds).has(song.id);
}

export function isTrackIdLikedFast(
  songId: number,
  platform: MusicPlatform | undefined,
  likedIds: number[],
  neteaseLikedIds: number[]
): boolean {
  if (!Number.isFinite(songId) || songId <= 0) return false;
  return resolvePlatform(platform) === 'netease'
    ? getLikedIdSet(neteaseLikedIds).has(songId)
    : getLikedIdSet(likedIds).has(songId);
}
