import { isLikeableSong, type MusicPlatform, type Song } from '../types/music.ts';
import {
  consumeShuffleForwardTarget,
  isSongLikedFast,
  isTrackIdLikedFast,
  mergeUniqueSongsToQueue,
  pushToUpNextStack,
  removeFromShuffleForwardStack,
  removeFromUpNextStack,
  reorderQueueState,
  resolveNextTrackCandidate,
  restoreQueueUndoState,
} from './queueEngine.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

function makeSong(id: number, platform: MusicPlatform = 'qq'): Song {
  return {
    id,
    mid: `${platform}-mid-${id}`,
    platform,
    title: `Track ${id}`,
    artists: [{ id: id * 10, mid: `a-${id}`, name: `Artist ${id}`, platform }],
    artistText: `Artist ${id}`,
    album: { id: id * 100, mid: `alb-${id}`, name: `Album ${id}`, platform },
    coverUrl: `https://example.com/${id}.jpg`,
    durationMs: 210_000,
  };
}

export function runQueueEngineTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running queueEngine unit tests...');

  test('reorderQueueState moves items and tracks active queueIndex across all directions', () => {
    const q = [makeSong(1), makeSong(2), makeSong(3), makeSong(4)];

    // Move currently playing track (idx 1 -> idx 3)
    const r1 = reorderQueueState(q, 1, 1, 3);
    assert(r1.changed, 'should report changed');
    assert(r1.queueIndex === 3, 'active index follows moved track');
    assert(r1.queue[r1.queueIndex].id === 2, 'active song remains id 2');

    // Move item from before active to after active (idx 0 -> idx 2 when active is 1)
    const r2 = reorderQueueState(q, 1, 0, 2);
    assert(r2.queueIndex === 0, 'active index shifts left by 1');
    assert(r2.queue[r2.queueIndex].id === 2, 'active song still id 2');

    // Move item from after active to before active (idx 3 -> idx 0 when active is 1)
    const r3 = reorderQueueState(q, 1, 3, 0);
    assert(r3.queueIndex === 2, 'active index shifts right by 1');
    assert(r3.queue[r3.queueIndex].id === 2, 'active song still id 2');

    // No-op on identical or out-of-bounds
    const r4 = reorderQueueState(q, 1, 1, 1);
    assert(!r4.changed && r4.queue === q, 'same index is no-op');
    const r5 = reorderQueueState(q, 1, -1, 2);
    assert(!r5.changed, 'negative fromIdx is no-op');
  });

  test('mergeUniqueSongsToQueue deduplicates 2000 tracks in a single O(N+M) Set pass', () => {
    const base: Song[] = [];
    for (let i = 1; i <= 500; i++) base.push(makeSong(i, 'qq'));

    const incoming: Song[] = [];
    // 250 duplicates of base + 1500 new tracks + 100 internal duplicates + cross-platform same numeric id
    for (let i = 1; i <= 250; i++) incoming.push(makeSong(i, 'qq'));
    for (let i = 501; i <= 2000; i++) incoming.push(makeSong(i, 'qq'));
    for (let i = 501; i <= 600; i++) incoming.push(makeSong(i, 'qq'));
    incoming.push(makeSong(1, 'netease')); // same numeric id, different platform -> MUST be kept!

    const t0 = performance.now();
    const merged = mergeUniqueSongsToQueue(base, incoming);
    const elapsedMs = performance.now() - t0;

    assert(merged.addedCount === 1501, `expected 1501 added, got ${merged.addedCount}`);
    assert(merged.queue.length === 2001, `expected 2001 total, got ${merged.queue.length}`);
    assert(merged.queue[2000].platform === 'netease', 'cross-platform same ID preserved');
    assert(elapsedMs < 150, `bulk merge should be fast, took ${elapsedMs.toFixed(2)}ms`);
  });

  test('upNextStack overrides shuffle mode so Play Next ALWAYS plays immediately next', () => {
    const q = [makeSong(1), makeSong(2), makeSong(3), makeSong(4), makeSong(5)];
    let upNext: Song[] = [];
    upNext = pushToUpNextStack(upNext, q[3]);
    upNext = pushToUpNextStack(upNext, q[4]);
    assert(upNext[0].id === 5 && upNext[1].id === 4, 'LIFO upNext stack order');

    // Re-pushing q[3] promotes it to top without duplicating
    upNext = pushToUpNextStack(upNext, q[3]);
    assert(upNext.length === 2 && upNext[0].id === 4, 'dedup promotes to stack top');

    const res = resolveNextTrackCandidate({
      currentSong: q[0],
      queue: q,
      queueIndex: 0,
      playMode: 'shuffle',
      upNextStack: upNext,
      shuffleForwardStack: [q[2]],
      playHistory: [],
      plannedShuffleNextKey: 'qq:qq-mid-2',
      manual: false,
    });

    assert(res.source === 'up-next', `expected up-next source, got ${res.source}`);
    assert(res.song?.id === 4, 'upNextStack beats shuffle & shuffleForwardStack');
  });

  test('plannedShuffleNextKey guarantees prebuffer & nextTrack pick identical track in shuffle mode', () => {
    const q = [makeSong(1), makeSong(2), makeSong(3), makeSong(4)];
    const plannedKey = 'qq:qq-mid-3';

    const res = resolveNextTrackCandidate({
      currentSong: q[0],
      queue: q,
      queueIndex: 0,
      playMode: 'shuffle',
      upNextStack: [],
      shuffleForwardStack: [],
      playHistory: [q[1]],
      plannedShuffleNextKey: plannedKey,
      manual: false,
      rng: () => 0.99, // would otherwise pick q[3]
    });

    assert(res.source === 'shuffle-planned', 'uses pre-planned shuffle target');
    assert(res.song?.id === 3 && res.queueIndex === 2, 'matches planned track exactly');
  });

  test('sequence mode stops cleanly on automatic end but wraps on manual skip', () => {
    const q = [makeSong(1), makeSong(2)];
    const autoEnd = resolveNextTrackCandidate({
      currentSong: q[1],
      queue: q,
      queueIndex: 1,
      playMode: 'sequence',
      upNextStack: [],
      shuffleForwardStack: [],
      playHistory: [],
      plannedShuffleNextKey: null,
      manual: false,
    });
    assert(autoEnd.source === 'end' && autoEnd.song === null, 'auto sequence stops at tail');

    const manualWrap = resolveNextTrackCandidate({
      currentSong: q[1],
      queue: q,
      queueIndex: 1,
      playMode: 'sequence',
      upNextStack: [],
      shuffleForwardStack: [],
      playHistory: [],
      plannedShuffleNextKey: null,
      manual: true,
    });
    assert(manualWrap.song?.id === 1 && manualWrap.queueIndex === 0, 'manual skip wraps to head');
  });

  test('restoreQueueUndoState restores removed track index, queueIndex, and upNextStack membership', () => {
    const q = [makeSong(1), makeSong(2), makeSong(3)];
    const removed = q[0];
    const afterRemoveQueue = [q[1], q[2]];
    // Active was q[1] (shifted from index 1 -> index 0)
    const { upNextStack: afterUpNext, removedIndex } = removeFromUpNextStack(
      [removed, q[2]],
      removed
    );
    assert(removedIndex === 0 && afterUpNext.length === 1, 'removed from upNextStack');

    const restored = restoreQueueUndoState({
      queue: afterRemoveQueue,
      queueIndex: 0,
      currentSong: q[1],
      upNextStack: afterUpNext,
      undo: {
        song: removed,
        index: 0,
        wasInUpNext: true,
        upNextIndex: removedIndex,
        removedAt: Date.now(),
      },
    });

    assert(restored.queue.length === 3 && restored.queue[0].id === 1, 'restored to original index 0');
    assert(restored.queueIndex === 1 && restored.queue[restored.queueIndex].id === 2, 'active index shifted cleanly back to 1');
    assert(restored.upNextStack.length === 2 && restored.upNextStack[0].id === 1, 'upNextStack restored in original slot');
  });

  test('Set-backed isSongLikedFast & isTrackIdLikedFast isolate QQ vs NetEase in O(1)', () => {
    const qqLikes = Array.from({ length: 1500 }, (_, i) => i + 1);
    const neLikes = [42, 9999];
    const qqSong = makeSong(42, 'qq');
    const neSong = makeSong(42, 'netease');
    const neUnliked = makeSong(1, 'netease');

    assert(isSongLikedFast(qqSong, qqLikes, neLikes), 'QQ track liked');
    assert(isSongLikedFast(neSong, qqLikes, neLikes), 'NetEase track liked');
    assert(!isSongLikedFast(neUnliked, qqLikes, neLikes), 'QQ id 1 does not leak into NetEase');
    assert(isTrackIdLikedFast(9999, 'netease', qqLikes, neLikes), 'fast id check hits NetEase');
    assert(!isTrackIdLikedFast(9999, 'qq', qqLikes, neLikes), 'fast id check isolates QQ');
    assert(!isSongLikedFast(null, qqLikes, neLikes), 'null song returns false');

    // Local / zero-ID tracks must never appear liked even if 0 polluted an array
    const pollutedQq = [0, -1, 42];
    const localZero: Song = { ...makeSong(0, 'qq'), mid: 'local-file:abc' };
    const localPositive: Song = { ...makeSong(42, 'qq'), mid: 'local-file:xyz' };
    assert(!isLikeableSong(localZero), 'zero-id local track is not likeable');
    assert(!isLikeableSong(localPositive), 'local track is not likeable');
    assert(!isSongLikedFast(localZero, pollutedQq, neLikes), 'id <= 0 never matches liked set');
    assert(!isSongLikedFast(localPositive, pollutedQq, neLikes), 'local mid never matches liked set');
    assert(!isTrackIdLikedFast(0, 'qq', pollutedQq, neLikes), 'fast id check rejects id <= 0');
  });

  test('single-item self-referential upNextStack skips currentSong when alternate tracks exist', () => {
    const q = [makeSong(1), makeSong(2), makeSong(3)];
    const res = resolveNextTrackCandidate({
      currentSong: q[0],
      queue: q,
      queueIndex: 0,
      playMode: 'sequence',
      upNextStack: [q[0]], // sole entry equals currentSong
      shuffleForwardStack: [],
      playHistory: [],
      plannedShuffleNextKey: null,
      manual: false,
    });
    assert(res.source === 'queue', `expected queue advance instead of self-repeat, got ${res.source}`);
    assert(res.song?.id === 2, `expected track 2 next, got ${res.song?.id}`);
  });

  test('removeFromShuffleForwardStack & consumeShuffleForwardTarget keep shuffle history coherent', () => {
    const q = [makeSong(1), makeSong(2), makeSong(3), makeSong(4)];
    const forward = [q[1], q[2], q[3], q[2]];

    // Removing q[2] from queue strips every occurrence from shuffleForwardStack
    const cleaned = removeFromShuffleForwardStack(forward, q[2]);
    assert(cleaned.removedIndex === 3, 'reports last removed index');
    assert(
      cleaned.shuffleForwardStack.length === 2 &&
        cleaned.shuffleForwardStack[0].id === 2 &&
        cleaned.shuffleForwardStack[1].id === 4,
      'all occurrences of deleted track purged from forward stack'
    );

    // Seamless transition consuming a matched forward item pops everything above it
    const hit = consumeShuffleForwardTarget([q[1], q[2], q[3]], q[2], false);
    assert(hit.matched, 'matched target inside shuffleForwardStack');
    assert(
      hit.shuffleForwardStack.length === 1 && hit.shuffleForwardStack[0].id === 2,
      'popped target and newer entries above it'
    );

    // Seamless transition via upNextStack preserves forward stack when target wasn't in forward stack
    const viaUpNext = consumeShuffleForwardTarget([q[1], q[2]], q[3], true);
    assert(!viaUpNext.matched && viaUpNext.shuffleForwardStack.length === 2, 'upNext preserves forward stack');

    // Fresh shuffle transition (not upNext, not in forward stack) clears stale forward stack
    const freshShuffle = consumeShuffleForwardTarget([q[1], q[2]], q[3], false);
    assert(!freshShuffle.matched && freshShuffle.shuffleForwardStack.length === 0, 'fresh shuffle clears stale forward stack');
  });

  console.log(`All ${passed} queueEngine tests passed!`);
  return { passed };
}

runQueueEngineTests();
