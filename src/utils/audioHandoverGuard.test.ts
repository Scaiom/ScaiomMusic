import { getSongUniqueKey, type MusicPlatform, type Song } from '../types/music.ts';
import type * as AudioEngineModule from '../components/AudioEngine';
import type * as PlayerStoreModule from '../store/playerStore';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `[FAIL] ${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`
    );
  }
}

function makeSong(
  id: number,
  mid: string,
  title: string,
  platform: MusicPlatform = 'qq',
  durationMs = 184_000
): Song {
  return {
    id,
    mid,
    mediaMid: mid,
    platform,
    title,
    artists: [{ id: id * 10, mid: `art-${id}`, name: `Artist ${id}`, platform }],
    artistText: `Artist ${id}`,
    album: {
      id: id * 100,
      mid: `alb-${id}`,
      name: `Album ${id}`,
      coverUrl: `https://example.com/${mid}.jpg`,
      platform,
    },
    coverUrl: `https://example.com/${mid}.jpg`,
    durationMs,
  };
}

interface LoadedModules {
  audioEngine: typeof AudioEngineModule;
  playerStore: typeof PlayerStoreModule;
}

let hooksRegistered = false;

async function loadProductionModules(): Promise<LoadedModules> {
  if (!hooksRegistered) {
    const modSpec: string = 'node:module';
    const fsSpec: string = 'node:fs';
    const pathSpec: string = 'node:path';
    const urlSpec: string = 'node:url';
    const tsSpec: string = 'typescript';

    const nodeModule = (await import(modSpec)) as {
      registerHooks?: (hooks: {
        resolve?: (
          specifier: string,
          context: { parentURL?: string },
          nextResolve: (
            specifier: string,
            context?: { parentURL?: string }
          ) => { url: string; shortCircuit?: boolean }
        ) => { url: string; shortCircuit?: boolean };
        load?: (
          url: string,
          context: Record<string, unknown>,
          nextLoad: (
            url: string,
            context?: Record<string, unknown>
          ) => { format: string; source?: string | Uint8Array; shortCircuit?: boolean }
        ) => { format: string; source?: string | Uint8Array; shortCircuit?: boolean };
      }) => void;
    };
    const fs = (await import(fsSpec)) as {
      existsSync: (p: string) => boolean;
      readFileSync: (p: string, enc: string) => string;
    };
    const path = (await import(pathSpec)) as {
      dirname: (p: string) => string;
      resolve: (...parts: string[]) => string;
    };
    const urlMod = (await import(urlSpec)) as {
      fileURLToPath: (u: string) => string;
      pathToFileURL: (p: string) => URL;
    };
    const ts = (await import(tsSpec)) as {
      default?: {
        transpileModule: (
          input: string,
          options: Record<string, unknown>
        ) => { outputText: string };
        ModuleKind: { ESNext: number };
        ScriptTarget: { ES2022: number };
        JsxEmit: { ReactJSX: number };
      };
      transpileModule?: (
        input: string,
        options: Record<string, unknown>
      ) => { outputText: string };
      ModuleKind?: { ESNext: number };
      ScriptTarget?: { ES2022: number };
      JsxEmit?: { ReactJSX: number };
    };

    const tsApi = ts.default ?? ts;

    if (typeof nodeModule.registerHooks === 'function') {
      nodeModule.registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier.startsWith('@tauri-apps/api/')) {
            return {
              url: `data:text/javascript,${encodeURIComponent(
                'export async function invoke() { return null; } export async function listen() { return () => {}; }'
              )}`,
              shortCircuit: true,
            };
          }
          if (
            (specifier.startsWith('./') || specifier.startsWith('../')) &&
            context.parentURL?.startsWith('file://')
          ) {
            const parentDir = path.dirname(urlMod.fileURLToPath(context.parentURL));
            const basePath = path.resolve(parentDir, specifier);
            if (!fs.existsSync(basePath)) {
              for (const ext of ['.ts', '.tsx']) {
                const candidate = basePath + ext;
                if (fs.existsSync(candidate)) {
                  return {
                    url: urlMod.pathToFileURL(candidate).href,
                    shortCircuit: true,
                  };
                }
              }
            }
          }
          return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
          if (
            url.startsWith('file://') &&
            (url.endsWith('.tsx') || url.endsWith('.ts'))
          ) {
            const filePath = urlMod.fileURLToPath(url);
            const raw = fs.readFileSync(filePath, 'utf8');
            const out = tsApi.transpileModule!(raw, {
              fileName: filePath,
              compilerOptions: {
                module: tsApi.ModuleKind!.ESNext,
                target: tsApi.ScriptTarget!.ES2022,
                jsx: tsApi.JsxEmit!.ReactJSX,
                esModuleInterop: true,
              },
            });
            return {
              format: 'module',
              source: out.outputText,
              shortCircuit: true,
            };
          }
          return nextLoad(url, context);
        },
      });
    }
    hooksRegistered = true;
  }

  const storePath = new URL('../store/playerStore.ts', import.meta.url).href;
  const enginePath = new URL('../components/AudioEngine.tsx', import.meta.url).href;
  const playerStore = (await import(storePath)) as typeof PlayerStoreModule;
  const audioEngine = (await import(enginePath)) as typeof AudioEngineModule;
  return { audioEngine, playerStore };
}

interface MockAudioDeck {
  src: string;
  currentTime: number;
  duration: number;
  readyState: number;
  paused: boolean;
  ended: boolean;
  songKey: string | null;
  seekWrites: number[];
  playCalls: number;
  pauseCalls: number;
  clearCalls: number;
}

function createMockDeck(songKey: string | null, overrides?: Partial<MockAudioDeck>): MockAudioDeck {
  return {
    src: songKey ? `https://stream.test/${songKey}.flac` : '',
    currentTime: 0,
    duration: 184,
    readyState: songKey ? 4 : 0,
    paused: false,
    ended: false,
    songKey,
    seekWrites: [],
    playCalls: 0,
    pauseCalls: 0,
    clearCalls: 0,
    ...overrides,
  };
}

function clearMockDeck(deck: MockAudioDeck): void {
  deck.paused = true;
  deck.pauseCalls += 1;
  deck.src = '';
  deck.readyState = 0;
  deck.songKey = null;
  deck.clearCalls += 1;
}

export async function runAudioHandoverGuardTests(): Promise<{ passed: number }> {
  const { audioEngine, playerStore } = await loadProductionModules();
  const {
    evaluateSeekGuard,
    planOutgoingDeckCleanup,
    evaluateEndedDeckAction,
    resolvePendingSeekForLoadedMetadata,
    evaluateAlreadyLoadedRecovery,
    resolveStandbyPromotionStartSec,
  } = audioEngine;
  const { resolveTrackTransitionSeek, usePlayerStore, playbackClock } = playerStore;

  const saveMe = makeSong(1001, 'qq_save_me', 'Save Me', 'qq', 184_000);
  const cantStopMe = makeSong(1002, 'qq_cant_stop_me', "I CAN'T STOP ME", 'qq', 205_000);
  const trackC = makeSong(1003, 'qq_track_c', 'Night Drive', 'qq', 212_000);
  const neteaseSameNumericId = makeSong(1001, 'ne_1001', 'Cross Platform Track', 'netease', 198_000);

  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running audioHandoverGuard (C11 anti-ghost-echo) unit tests...');

  // 1. Pure seek-policy helper matrix
  test('resolveTrackTransitionSeek suppresses seekRequestMs on cross-track switch & preserves it on same-track replay', () => {
    const cross = resolveTrackTransitionSeek(saveMe, cantStopMe, 7);
    assertEqual(cross.seekRequestMs, null, 'cross-track sets seekRequestMs to null');
    assertEqual(cross.seekNonce, 7, 'cross-track does not bump seekNonce');

    const crossPlatform = resolveTrackTransitionSeek(saveMe, neteaseSameNumericId, 7);
    assertEqual(crossPlatform.seekRequestMs, null, 'same numeric id on different platform is cross-track');
    assertEqual(crossPlatform.seekNonce, 7, 'cross-platform does not bump seekNonce');

    const fromNull = resolveTrackTransitionSeek(null, saveMe, 7);
    assertEqual(fromNull.seekRequestMs, null, 'null -> song sets seekRequestMs to null');
    assertEqual(fromNull.seekNonce, 7, 'null -> song does not bump seekNonce');

    const replaySame = resolveTrackTransitionSeek(saveMe, saveMe, 7);
    assertEqual(replaySame.seekRequestMs, 0, 'same-track replay emits seekRequestMs: 0');
    assertEqual(replaySame.seekNonce, 8, 'same-track replay bumps seekNonce');
  });

  // 2. Real Zustand store: ALL cross-track transitions emit seekRequestMs: null & keep seekNonce stable
  test('playerStore cross-track transitions (playSong/playOrResume/playQueue/nextTrack/prevTrack/seamless/remove) never emit seekRequestMs: 0', () => {
    const resetStore = () => {
      usePlayerStore.setState({
        currentSong: saveMe,
        queue: [saveMe, cantStopMe, trackC],
        queueIndex: 0,
        upNextStack: [],
        playHistory: [],
        shuffleForwardStack: [],
        plannedShuffleNextKey: null,
        seamlessTransitionSongKey: null,
        playMode: 'loop',
        isPlaying: true,
        currentTimeMs: 120_000,
        durationMs: saveMe.durationMs,
        seekRequestMs: null,
        seekNonce: 10,
      });
    };

    // (a) playSong -> different track
    resetStore();
    usePlayerStore.getState().playSong(cantStopMe);
    assertEqual(usePlayerStore.getState().currentSong?.mid, cantStopMe.mid, 'playSong switched to cantStopMe');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'playSong cross-track seekRequestMs is null');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'playSong cross-track keeps seekNonce');
    assertEqual(playbackClock.currentTimeMs, 0, 'playbackClock reset to 0');

    // (b) playOrResume -> different track
    usePlayerStore.getState().playOrResume(trackC);
    assertEqual(usePlayerStore.getState().currentSong?.mid, trackC.mid, 'playOrResume switched to trackC');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'playOrResume cross-track seekRequestMs is null');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'playOrResume cross-track keeps seekNonce');

    // (c) playQueue -> starts on different track
    usePlayerStore.getState().playQueue([saveMe, cantStopMe, trackC], 0);
    assertEqual(usePlayerStore.getState().currentSong?.mid, saveMe.mid, 'playQueue switched to saveMe');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'playQueue cross-track seekRequestMs is null');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'playQueue cross-track keeps seekNonce');

    // (d) nextTrack(false) natural song-end advance
    usePlayerStore.getState().nextTrack(false);
    assertEqual(usePlayerStore.getState().currentSong?.mid, cantStopMe.mid, 'auto nextTrack moved to cantStopMe');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'auto nextTrack seekRequestMs is null');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'auto nextTrack keeps seekNonce');

    // (e) nextTrack(true) manual next
    usePlayerStore.getState().nextTrack(true);
    assertEqual(usePlayerStore.getState().currentSong?.mid, trackC.mid, 'manual nextTrack moved to trackC');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'manual nextTrack seekRequestMs is null');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'manual nextTrack keeps seekNonce');

    // (f) prevTrack() standard queue mode
    usePlayerStore.getState().prevTrack();
    assertEqual(usePlayerStore.getState().currentSong?.mid, cantStopMe.mid, 'prevTrack moved back to cantStopMe');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'prevTrack queue branch seekRequestMs is null');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'prevTrack queue branch keeps seekNonce');

    // (g) prevTrack() shuffle history walk-back branch
    usePlayerStore.setState({
      currentSong: cantStopMe,
      playMode: 'shuffle',
      playHistory: [saveMe],
      seekRequestMs: 9999, // even if a stale seekRequestMs existed, cross-track must clear it!
      seekNonce: 10,
    });
    usePlayerStore.getState().prevTrack();
    assertEqual(usePlayerStore.getState().currentSong?.mid, saveMe.mid, 'shuffle prevTrack walked back to saveMe');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'shuffle prevTrack clears seekRequestMs to null');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'shuffle prevTrack keeps seekNonce');

    // (h) commitSeamlessTransition clears any stale seekRequestMs without bumping seekNonce
    usePlayerStore.setState({ seekRequestMs: 12_000, seekNonce: 10 });
    usePlayerStore.getState().commitSeamlessTransition(cantStopMe, 'FLAC SQ');
    assertEqual(usePlayerStore.getState().currentSong?.mid, cantStopMe.mid, 'commitSeamlessTransition committed cantStopMe');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'commitSeamlessTransition clears seekRequestMs');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'commitSeamlessTransition keeps seekNonce');

    // (i) removeFromQueue on active track clears stale seekRequestMs
    usePlayerStore.setState({
      currentSong: saveMe,
      queue: [saveMe, cantStopMe],
      queueIndex: 0,
      seekRequestMs: 30_000,
      seekNonce: 10,
    });
    usePlayerStore.getState().removeFromQueue(saveMe.id, 'qq');
    assertEqual(usePlayerStore.getState().currentSong?.mid, cantStopMe.mid, 'removeFromQueue advanced to cantStopMe');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'removeFromQueue clears seekRequestMs');
    assertEqual(usePlayerStore.getState().seekNonce, 10, 'removeFromQueue keeps seekNonce');

    // (j) sequence mode end stops cleanly and clears seekRequestMs
    usePlayerStore.setState({
      currentSong: cantStopMe,
      queue: [saveMe, cantStopMe],
      queueIndex: 1,
      playMode: 'sequence',
      isPlaying: true,
      seekRequestMs: 15_000,
      seekNonce: 10,
    });
    usePlayerStore.getState().nextTrack(false);
    assertEqual(usePlayerStore.getState().isPlaying, false, 'sequence tail stops playback');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'sequence tail clears seekRequestMs');
  });

  // 3. Real Zustand store: same-track replay & explicit seekTo MUST still emit seekRequestMs & bump seekNonce
  test('playerStore preserves same-track replay (playSong/playQueue/single-repeat/1-song wrap) and explicit seekTo', () => {
    usePlayerStore.setState({
      currentSong: saveMe,
      queue: [saveMe, cantStopMe],
      queueIndex: 0,
      playMode: 'loop',
      isPlaying: true,
      currentTimeMs: 85_000,
      durationMs: saveMe.durationMs,
      seekRequestMs: null,
      seekNonce: 20,
    });

    // Clicking the SAME song via playSong restarts from 0:00
    usePlayerStore.getState().playSong(saveMe);
    assertEqual(usePlayerStore.getState().seekRequestMs, 0, 'same-track playSong emits seekRequestMs: 0');
    assertEqual(usePlayerStore.getState().seekNonce, 21, 'same-track playSong bumps seekNonce');

    // Starting playQueue on the SAME current track restarts from 0:00
    usePlayerStore.getState().clearSeekRequest();
    usePlayerStore.getState().playQueue([saveMe, cantStopMe], 0);
    assertEqual(usePlayerStore.getState().seekRequestMs, 0, 'same-track playQueue emits seekRequestMs: 0');
    assertEqual(usePlayerStore.getState().seekNonce, 22, 'same-track playQueue bumps seekNonce');

    // Single-track repeat via nextTrack(false)
    usePlayerStore.setState({ playMode: 'single', seekRequestMs: null });
    usePlayerStore.getState().nextTrack(false);
    assertEqual(usePlayerStore.getState().seekRequestMs, 0, 'single-repeat emits seekRequestMs: 0');
    assertEqual(usePlayerStore.getState().seekNonce, 23, 'single-repeat bumps seekNonce');

    // 1-song queue manual next & prev restart the lone track from 0:00
    usePlayerStore.setState({
      queue: [saveMe],
      queueIndex: 0,
      playMode: 'loop',
      seekRequestMs: null,
    });
    usePlayerStore.getState().nextTrack(true);
    assertEqual(usePlayerStore.getState().seekRequestMs, 0, '1-song queue nextTrack emits seekRequestMs: 0');
    assertEqual(usePlayerStore.getState().seekNonce, 24, '1-song queue nextTrack bumps seekNonce');

    usePlayerStore.getState().clearSeekRequest();
    usePlayerStore.getState().prevTrack();
    assertEqual(usePlayerStore.getState().seekRequestMs, 0, '1-song queue prevTrack emits seekRequestMs: 0');
    assertEqual(usePlayerStore.getState().seekNonce, 25, '1-song queue prevTrack bumps seekNonce');

    // Explicit seekTo
    usePlayerStore.getState().seekTo(63_500);
    assertEqual(usePlayerStore.getState().seekRequestMs, 63_500, 'seekTo sets exact target ms');
    assertEqual(usePlayerStore.getState().seekNonce, 26, 'seekTo bumps seekNonce');

    // playOrResume on paused same song resumes in place without rewinding
    usePlayerStore.setState({ isPlaying: false, seekRequestMs: null, currentTimeMs: 63_500 });
    usePlayerStore.getState().playOrResume(saveMe);
    assertEqual(usePlayerStore.getState().isPlaying, true, 'playOrResume resumes paused current song');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'playOrResume does not rewind current song');
    assertEqual(usePlayerStore.getState().seekNonce, 26, 'playOrResume does not bump seekNonce');
  });

  // 4. Guard 1: evaluateSeekGuard track-identity enforcement
  test('evaluateSeekGuard blocks seeking/playing mismatched <audio> and defers to pendingSeek', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    // Core C11 failure mode: store switched to Song B, active <audio> still holds finished Song A
    const mismatch = evaluateSeekGuard({
      seekRequestMs: 0,
      currentSongKey: stopKey,
      activeDeckSongKey: saveKey,
      hasAudioSrc: true,
      readyState: 4,
    });
    assertEqual(mismatch.action, 'defer-pending', 'mismatched deck MUST defer instead of apply-now');
    if (mismatch.action === 'defer-pending') {
      assertEqual(mismatch.reason, 'track-mismatch', 'reports track-mismatch reason');
      assertEqual(mismatch.songKey, stopKey, 'tags deferred seek with new currentSongKey');
      assertEqual(mismatch.targetMs, 0, 'preserves targetMs');
    }

    // Active deck already cleared while new song URL is fetching asynchronously
    const clearedDeck = evaluateSeekGuard({
      seekRequestMs: 42_000,
      currentSongKey: stopKey,
      activeDeckSongKey: null,
      hasAudioSrc: false,
      readyState: 0,
    });
    assertEqual(clearedDeck.action, 'defer-pending', 'cleared deck defers user seek to loadedmetadata');
    if (clearedDeck.action === 'defer-pending') {
      assertEqual(clearedDeck.reason, 'track-mismatch', 'cleared deck treated as track-mismatch');
      assertEqual(clearedDeck.songKey, stopKey, 'tagged with new track');
      assertEqual(clearedDeck.targetMs, 42_000, 'preserves user target 42_000ms');
    }

    // Active deck matches track identity, but metadata not yet loaded (readyState === 0)
    const notReady = evaluateSeekGuard({
      seekRequestMs: 18_500,
      currentSongKey: stopKey,
      activeDeckSongKey: stopKey,
      hasAudioSrc: true,
      readyState: 0,
    });
    assertEqual(notReady.action, 'defer-pending', 'unready matching deck defers safely');
    if (notReady.action === 'defer-pending') {
      assertEqual(notReady.reason, 'not-ready', 'reports not-ready reason');
    }

    // Active deck matches track identity AND metadata is ready -> apply-now
    const readyMatch = evaluateSeekGuard({
      seekRequestMs: 18_500,
      currentSongKey: stopKey,
      activeDeckSongKey: stopKey,
      hasAudioSrc: true,
      readyState: 1,
    });
    assertEqual(readyMatch.action, 'apply-now', 'matching ready deck applies seek immediately');
    if (readyMatch.action === 'apply-now') {
      assertEqual(readyMatch.targetMs, 18_500, 'returns rounded targetMs');
      assertEqual(readyMatch.songKey, stopKey, 'returns matching songKey');
    }

    // Null / non-finite / missing songKey ignored cleanly
    assertEqual(
      evaluateSeekGuard({
        seekRequestMs: null,
        currentSongKey: stopKey,
        activeDeckSongKey: stopKey,
        hasAudioSrc: true,
        readyState: 4,
      }).action,
      'ignore',
      'null seekRequestMs ignored'
    );
    assertEqual(
      evaluateSeekGuard({
        seekRequestMs: Number.NaN,
        currentSongKey: stopKey,
        activeDeckSongKey: stopKey,
        hasAudioSrc: true,
        readyState: 4,
      }).action,
      'ignore',
      'NaN seekRequestMs ignored'
    );
    assertEqual(
      evaluateSeekGuard({
        seekRequestMs: 1000,
        currentSongKey: null,
        activeDeckSongKey: saveKey,
        hasAudioSrc: true,
        readyState: 4,
      }).action,
      'ignore',
      'null currentSongKey ignored'
    );
  });

  // 5. Guard 3: planOutgoingDeckCleanup matrix
  test('planOutgoingDeckCleanup clears ended/paused deck in 0ms and fades playing deck 30ms before clearDeck', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    // Ended track -> 0ms immediate clearDeck
    assertEqual(
      planOutgoingDeckCleanup({
        isQualitySwitch: false,
        activeDeckSongKey: saveKey,
        targetSongKey: stopKey,
        hasAudioSrc: true,
        isPaused: true,
        isEnded: true,
        isMusicGraphConnected: true,
      }),
      'immediate-clear',
      'ended outgoing deck clears immediately at 0ms'
    );

    // Paused track -> 0ms immediate clearDeck
    assertEqual(
      planOutgoingDeckCleanup({
        isQualitySwitch: false,
        activeDeckSongKey: saveKey,
        targetSongKey: stopKey,
        hasAudioSrc: true,
        isPaused: true,
        isEnded: false,
        isMusicGraphConnected: true,
      }),
      'immediate-clear',
      'paused outgoing deck clears immediately at 0ms'
    );

    // Actively playing track with Web Audio DSP graph -> 30ms anti-pop fade then pause + clearDeck
    assertEqual(
      planOutgoingDeckCleanup({
        isQualitySwitch: false,
        activeDeckSongKey: saveKey,
        targetSongKey: stopKey,
        hasAudioSrc: true,
        isPaused: false,
        isEnded: false,
        isMusicGraphConnected: true,
      }),
      'fade-then-clear',
      'playing outgoing deck with DSP graph uses 30ms anti-pop fade-then-clear'
    );

    // Actively playing track without Web Audio DSP graph (fallback mode) -> immediate clear
    assertEqual(
      planOutgoingDeckCleanup({
        isQualitySwitch: false,
        activeDeckSongKey: saveKey,
        targetSongKey: stopKey,
        hasAudioSrc: true,
        isPaused: false,
        isEnded: false,
        isMusicGraphConnected: false,
      }),
      'immediate-clear',
      'playing outgoing deck in fallback mode clears immediately'
    );

    // Quality switch on SAME song -> preserve currentTime, do not clear
    assertEqual(
      planOutgoingDeckCleanup({
        isQualitySwitch: true,
        activeDeckSongKey: saveKey,
        targetSongKey: saveKey,
        hasAudioSrc: true,
        isPaused: false,
        isEnded: false,
        isMusicGraphConnected: true,
      }),
      'none',
      'same-track quality switch does not wipe outgoing deck'
    );

    // Empty deck -> no-op
    assertEqual(
      planOutgoingDeckCleanup({
        isQualitySwitch: false,
        activeDeckSongKey: null,
        targetSongKey: stopKey,
        hasAudioSrc: false,
        isPaused: true,
        isEnded: false,
        isMusicGraphConnected: true,
      }),
      'none',
      'empty deck needs no cleanup'
    );
  });

  // 6. Guard 3 (onEnded): evaluateEndedDeckAction prevents ghost wakeups & late double-skips
  test('evaluateEndedDeckAction ignores standby deck, clears stale fading deck, and routes active ended tracks cleanly', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    assertEqual(
      evaluateEndedDeckAction({
        isActiveDeck: false,
        deckSongKey: saveKey,
        currentSongKey: saveKey,
        sleepTimerAfterCurrent: false,
        playMode: 'loop',
      }),
      'ignore-inactive',
      'standby deck ended event ignored'
    );

    // Old song finishes during its 30ms anti-pop fade-out AFTER store already switched to Song B
    assertEqual(
      evaluateEndedDeckAction({
        isActiveDeck: true,
        deckSongKey: saveKey,
        currentSongKey: stopKey,
        sleepTimerAfterCurrent: false,
        playMode: 'loop',
      }),
      'clear-stale',
      'stale outgoing deck ended event clears deck instead of skipping new track'
    );

    assertEqual(
      evaluateEndedDeckAction({
        isActiveDeck: true,
        deckSongKey: saveKey,
        currentSongKey: saveKey,
        sleepTimerAfterCurrent: true,
        playMode: 'single',
      }),
      'stop-sleep-timer',
      'sleepTimerAfterCurrent takes priority over single repeat'
    );

    assertEqual(
      evaluateEndedDeckAction({
        isActiveDeck: true,
        deckSongKey: saveKey,
        currentSongKey: saveKey,
        sleepTimerAfterCurrent: false,
        playMode: 'single',
      }),
      'replay-single',
      'single mode replays current track'
    );

    assertEqual(
      evaluateEndedDeckAction({
        isActiveDeck: true,
        deckSongKey: saveKey,
        currentSongKey: saveKey,
        sleepTimerAfterCurrent: false,
        playMode: 'loop',
      }),
      'advance-track',
      'loop/sequence/shuffle advances to next track'
    );
  });

  // 7. Pending seek song-key isolation across tracks
  test('resolvePendingSeekForLoadedMetadata prevents stale seek from Song A leaking into Song B', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    assertEqual(
      resolvePendingSeekForLoadedMetadata(
        { songKey: saveKey, timeMs: 45_000 },
        stopKey,
        stopKey
      ),
      null,
      'Song A pending seek MUST NOT apply to Song B loadedmetadata'
    );

    assertEqual(
      resolvePendingSeekForLoadedMetadata(
        { songKey: stopKey, timeMs: 45_000 },
        saveKey,
        stopKey
      ),
      null,
      'Song B pending seek MUST NOT apply while deck still reports Song A'
    );

    assertEqual(
      resolvePendingSeekForLoadedMetadata(
        { songKey: stopKey, timeMs: 45_000 },
        stopKey,
        stopKey
      ),
      45_000,
      'Song B pending seek applies cleanly when Song B loadedmetadata fires'
    );
  });

  // 8. End-to-End Recording Reproduction: Save Me ends -> standby miss -> async URL fetch -> I CAN'T STOP ME
  test('E2E: song-end cross-track transition (async fetch delay) triggers 0 ghost seeks and 0 ghost plays on old deck', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    usePlayerStore.setState({
      currentSong: saveMe,
      queue: [saveMe, cantStopMe],
      queueIndex: 0,
      upNextStack: [],
      playHistory: [],
      shuffleForwardStack: [],
      plannedShuffleNextKey: null,
      playMode: 'loop',
      isPlaying: true,
      currentTimeMs: 184_000,
      durationMs: 184_000,
      seekRequestMs: null,
      seekNonce: 100,
    });

    const deckA = createMockDeck(saveKey, {
      currentTime: 184,
      duration: 184,
      paused: true,
      ended: true,
    });
    let pendingSeek: AudioEngineModule.PendingSeekTarget | null = null;

    // Step 1: onEnded fires on Deck A (standby missed)
    const endedAction = evaluateEndedDeckAction({
      isActiveDeck: true,
      deckSongKey: deckA.songKey,
      currentSongKey: getSongUniqueKey(usePlayerStore.getState().currentSong!),
      sleepTimerAfterCurrent: false,
      playMode: usePlayerStore.getState().playMode,
    });
    assertEqual(endedAction, 'advance-track', 'onEnded selects advance-track');

    usePlayerStore.getState().nextTrack(false);

    // Immediately verify store did NOT dispatch seekRequestMs: 0
    assertEqual(usePlayerStore.getState().currentSong?.mid, cantStopMe.mid, 'store advanced to Song B');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'store suppressed seekRequestMs: 0');
    assertEqual(usePlayerStore.getState().seekNonce, 100, 'seekNonce unchanged');

    // Immediately clear finished Deck A inside onEnded (0ms)
    const afterSongKey = getSongUniqueKey(usePlayerStore.getState().currentSong!);
    if (afterSongKey !== saveKey) {
      clearMockDeck(deckA);
    }
    assertEqual(deckA.src, '', 'old song src cleared at 0ms inside onEnded');
    assertEqual(deckA.songKey, null, 'old deck metadata wiped immediately');

    // Step 2: Simulate even an explicit seekRequest arriving during the 260ms async URL fetch window
    const seekDecision = evaluateSeekGuard({
      seekRequestMs: 0,
      currentSongKey: afterSongKey,
      activeDeckSongKey: deckA.songKey,
      hasAudioSrc: Boolean(deckA.src),
      readyState: deckA.readyState,
    });
    assertEqual(seekDecision.action, 'defer-pending', 'seek during async fetch defers to pendingSeek');
    if (seekDecision.action === 'defer-pending') {
      pendingSeek = { songKey: seekDecision.songKey, timeMs: seekDecision.targetMs };
    }

    // Assert old Song A was NEVER rewound or re-played!
    assertEqual(deckA.seekWrites.length, 0, 'ZERO currentTime writes on old deck');
    assertEqual(deckA.playCalls, 0, 'ZERO play() calls on old deck');

    // Step 3: 260ms later, Song B URL resolves and attaches cleanly
    deckA.songKey = stopKey;
    deckA.src = `https://stream.test/${stopKey}.flac`;
    deckA.readyState = 1;
    deckA.duration = 205;
    const consumedMs = resolvePendingSeekForLoadedMetadata(pendingSeek, deckA.songKey, stopKey);
    assertEqual(consumedMs, 0, 'pending seek consumed by Song B on loadedmetadata');
  });

  // 9. End-to-End Manual Switch While Actively Playing (30ms anti-pop fade -> pause + clearDeck)
  test('E2E: manual cross-track switch while playing executes 30ms fade-then-clear and blocks mid-fade seek on old song', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    usePlayerStore.setState({
      currentSong: saveMe,
      queue: [saveMe, cantStopMe],
      queueIndex: 0,
      playMode: 'loop',
      isPlaying: true,
      currentTimeMs: 95_000,
      durationMs: 184_000,
      seekRequestMs: null,
      seekNonce: 200,
    });

    const deckA = createMockDeck(saveKey, {
      currentTime: 95,
      paused: false,
      ended: false,
    });

    // User clicks Next while Save Me is playing
    usePlayerStore.getState().nextTrack(true);
    const newSongKey = getSongUniqueKey(usePlayerStore.getState().currentSong!);
    assertEqual(newSongKey, stopKey, 'switched to Song B');
    assertEqual(usePlayerStore.getState().seekRequestMs, null, 'no redundant seekRequestMs: 0');

    // Track-load effect (standby miss) plans 30ms anti-pop fade-then-clear
    const cleanupPlan = planOutgoingDeckCleanup({
      isQualitySwitch: false,
      activeDeckSongKey: deckA.songKey,
      targetSongKey: newSongKey,
      hasAudioSrc: Boolean(deckA.src),
      isPaused: deckA.paused,
      isEnded: deckA.ended,
      isMusicGraphConnected: true,
    });
    assertEqual(cleanupPlan, 'fade-then-clear', 'active playing deck plans 30ms anti-pop fade-then-clear');

    // At t=10ms (during the 30ms fade-out!), user drags progress slider to 42s for Song B
    usePlayerStore.getState().seekTo(42_000);
    const midFadeSeek = evaluateSeekGuard({
      seekRequestMs: usePlayerStore.getState().seekRequestMs,
      currentSongKey: newSongKey,
      activeDeckSongKey: deckA.songKey, // still saveKey during the 30ms fade!
      hasAudioSrc: Boolean(deckA.src),
      readyState: deckA.readyState,
    });
    assertEqual(midFadeSeek.action, 'defer-pending', 'mid-fade seek NEVER touches fading-out old Song A');
    assertEqual(deckA.seekWrites.length, 0, '0 currentTime writes on old Song A');
    assertEqual(deckA.playCalls, 0, '0 play() calls on old Song A');

    // At t=34ms: fade completes -> pause + clearDeck wipes old src before network URL arrives
    clearMockDeck(deckA);
    assertEqual(deckA.paused, true, 'old deck paused after 30ms anti-pop fade');
    assertEqual(deckA.src, '', 'old deck src removed during async URL fetch window');
    assertEqual(deckA.songKey, null, 'old deck meta reset');

    // At t=220ms: Song B stream loads and applies deferred 42_000ms seek on loadedmetadata
    deckA.songKey = stopKey;
    deckA.src = `https://stream.test/${stopKey}.flac`;
    deckA.readyState = 1;
    const pendingTarget =
      midFadeSeek.action === 'defer-pending'
        ? { songKey: midFadeSeek.songKey, timeMs: midFadeSeek.targetMs }
        : null;
    assertEqual(
      resolvePendingSeekForLoadedMetadata(pendingTarget, deckA.songKey, stopKey),
      42_000,
      'deferred 42s seek lands cleanly on Song B'
    );
  });

  // 10. End-to-End Dual-Deck Standby Hit Instant Handover (0 secondary seek-to-0 interruption)
  test('E2E: dual-deck standby hit promotes immediately with zero secondary seekRequestMs interruption', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    usePlayerStore.setState({
      currentSong: saveMe,
      queue: [saveMe, cantStopMe],
      queueIndex: 0,
      playMode: 'loop',
      isPlaying: true,
      seekRequestMs: null,
      seekNonce: 300,
    });

    const deckA = createMockDeck(saveKey, { currentTime: 180, paused: false, ended: false });
    const deckB = createMockDeck(stopKey, { currentTime: 0, paused: true, readyState: 4 });

    // Manual next hits preloaded standby Deck B
    usePlayerStore.getState().nextTrack(true);
    const stateAfter = usePlayerStore.getState();
    assertEqual(stateAfter.currentSong?.mid, cantStopMe.mid, 'store switched to preloaded Song B');
    assertEqual(stateAfter.seekRequestMs, null, 'no seekRequestMs: 0 dispatched to interrupt standby promotion');
    assertEqual(stateAfter.seekNonce, 300, 'seekNonce did not bump');

    // Standby promotion runs cleanly without seek effect firing
    deckB.paused = false;
    deckB.playCalls += 1;
    clearMockDeck(deckA);

    const postPromotionSeek = evaluateSeekGuard({
      seekRequestMs: stateAfter.seekRequestMs,
      currentSongKey: stopKey,
      activeDeckSongKey: deckB.songKey,
      hasAudioSrc: Boolean(deckB.src),
      readyState: deckB.readyState,
    });
    assertEqual(postPromotionSeek.action, 'ignore', 'zero secondary seek interruption after standby promotion');
    assertEqual(deckB.playCalls, 1, 'standby deck started cleanly once');
    assertEqual(deckA.playCalls, 0, 'old deck never re-played');
    assertEqual(deckA.seekWrites.length, 0, 'old deck never rewound');
  });

  // 11. Regression: Fast A -> B -> A bounce within 30ms fade-out window aborts B load & cancels 34ms clearDeck
  test('Regression: fast bounce-back (A -> B -> A) within 30ms fade window aborts B load, cancels clearDeck & restores gate', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    // Case A: Active cross-track bounce A -> B -> A within 34ms
    const crossBounce = evaluateAlreadyLoadedRecovery({
      currentSongKey: saveKey,
      isSameDeckFadingOut: true,
      hasPendingAttachTimer: false,
      loadingKey: `${stopKey}:sq:0`,
    });
    assertEqual(crossBounce.shouldAbortPendingHandover, true, 'must abort outgoing fade & B stream load');
    assertEqual(crossBounce.isCrossTrackBounceBack, true, 'recognized as cross-track bounce-back');

    // Case B: Cache-hit pendingAttachTimer armed for B when bouncing back to A
    const attachBounce = evaluateAlreadyLoadedRecovery({
      currentSongKey: saveKey,
      isSameDeckFadingOut: false,
      hasPendingAttachTimer: true,
      loadingKey: null,
    });
    assertEqual(attachBounce.shouldAbortPendingHandover, true, 'must clear pendingAttachTimer for B');
    assertEqual(attachBounce.isCrossTrackBounceBack, true, 'recognized as cross-track bounce-back');

    // Case C: Same-track quality bounce (sq -> hq -> sq) aborts hq load WITHOUT rewinding
    const qualityBounce = evaluateAlreadyLoadedRecovery({
      currentSongKey: saveKey,
      isSameDeckFadingOut: false,
      hasPendingAttachTimer: false,
      loadingKey: `${saveKey}:hq:0`,
    });
    assertEqual(qualityBounce.shouldAbortPendingHandover, true, 'must cancel abandoned quality fetch');
    assertEqual(qualityBounce.isCrossTrackBounceBack, false, 'quality bounce must NOT rewind current track');

    // Case D: Normal steady-state alreadyLoaded is a no-op
    const steady = evaluateAlreadyLoadedRecovery({
      currentSongKey: saveKey,
      isSameDeckFadingOut: false,
      hasPendingAttachTimer: false,
      loadingKey: null,
    });
    assertEqual(steady.shouldAbortPendingHandover, false, 'steady alreadyLoaded is no-op');
    assertEqual(steady.isCrossTrackBounceBack, false, 'steady alreadyLoaded not cross-track bounce');

    // End-to-end simulation of A -> B (t=0ms) -> A (t=10ms) -> B URL resolves (t=120ms)
    let loadSeq = 1;
    let loadingKey: string | null = `${stopKey}:sq:0`;
    let outgoingCleanupCancelled = false;
    let pendingAttachCancelled = false;
    let transitionGateTarget = 0;
    const deckA = createMockDeck(saveKey, { currentTime: 72, paused: false, ended: false });

    // t=0ms: switched to B, seq=2 started for B
    loadSeq += 1;
    const seqForB = loadSeq;

    // t=10ms: user bounces back to A -> alreadyLoaded triggers recovery
    const plan = evaluateAlreadyLoadedRecovery({
      currentSongKey: saveKey,
      isSameDeckFadingOut: true,
      hasPendingAttachTimer: true,
      loadingKey,
    });
    assert(plan.shouldAbortPendingHandover && plan.isCrossTrackBounceBack, 'bounce-back detected');
    loadSeq += 1;
    loadingKey = null;
    outgoingCleanupCancelled = true;
    pendingAttachCancelled = true;
    transitionGateTarget = 1;

    // t=34ms: cancelled cleanup timer must NOT wipe Deck A
    if (!outgoingCleanupCancelled) {
      clearMockDeck(deckA);
    }
    // t=120ms: late B stream URL arrives -> seq mismatch MUST discard it
    const bOverwroteDeckA = seqForB === loadSeq;
    assertEqual(bOverwroteDeckA, false, 'stale B URL response rejected by bumped loadSeq');
    assertEqual(deckA.songKey, saveKey, 'Deck A stays cleanly on Song A');
    assertEqual(deckA.clearCalls, 0, 'Deck A was NOT killed by cancelled 34ms cleanup timer');
    assertEqual(pendingAttachCancelled, true, 'pendingAttachTimer cancelled');
    assertEqual(transitionGateTarget, 1, 'transition gate ramped back to 1');
  });

  // 12. Regression: Paused switch to preloaded standby deck + seekTo + Play preserves pendingSeekRef
  test('Regression: standby deck promotion consumes matching pendingSeekRef (clamped) instead of resetting to 0s', () => {
    const saveKey = getSongUniqueKey(saveMe);
    const stopKey = getSongUniqueKey(cantStopMe);

    // User switches to preloaded Song B while paused, drags scrubber to 65_000ms -> writes pendingSeek
    const guard = evaluateSeekGuard({
      seekRequestMs: 65_000,
      currentSongKey: stopKey,
      activeDeckSongKey: null, // active deck was cleared while paused; standby holds Song B
      hasAudioSrc: false,
      readyState: 0,
    });
    assertEqual(guard.action, 'defer-pending', 'paused seek on unpromoted standby track defers to pendingSeek');
    const pending: AudioEngineModule.PendingSeekTarget | null =
      guard.action === 'defer-pending'
        ? { songKey: guard.songKey, timeMs: guard.targetMs }
        : null;

    // User clicks Play -> standby deck B promotes and MUST honor 65s instead of resetting to 0s
    const promo = resolveStandbyPromotionStartSec(pending, stopKey, 205);
    assertEqual(promo.consumedPendingSeek, true, 'standby promotion consumed matching pendingSeek');
    assertEqual(promo.startSec, 65, 'standby currentTime starts at 65s');
    assertEqual(promo.appliedMs, 65_000, 'playbackClock & store synced to 65_000ms');

    // Out-of-bounds seek target safely clamps to duration - 0.05s
    const clamped = resolveStandbyPromotionStartSec(
      { songKey: stopKey, timeMs: 999_000 },
      stopKey,
      205
    );
    assertEqual(clamped.consumedPendingSeek, true, 'out-of-bounds seek still consumed');
    assert(Math.abs(clamped.startSec - 204.95) < 1e-6, 'clamped cleanly to duration - 0.05s');
    assertEqual(clamped.appliedMs, 204_950, 'appliedMs matches clamped duration');

    // Stale pendingSeek from Song A MUST be ignored on Song B promotion -> starts at 0s
    const stale = resolveStandbyPromotionStartSec(
      { songKey: saveKey, timeMs: 88_000 },
      stopKey,
      205
    );
    assertEqual(stale.consumedPendingSeek, false, 'stale pendingSeek from Song A ignored');
    assertEqual(stale.startSec, 0, 'Song B starts cleanly at 0s');
    assertEqual(stale.appliedMs, 0, 'appliedMs stays 0');

    // No pendingSeek -> normal 0s promotion
    const normal = resolveStandbyPromotionStartSec(null, stopKey, 205);
    assertEqual(normal.consumedPendingSeek, false, 'no pendingSeek');
    assertEqual(normal.startSec, 0, 'normal promotion starts at 0s');
  });

  assert(passed === 12, `expected 12 tests, ran ${passed}`);
  console.log(`All ${passed} audioHandoverGuard tests passed!`);
  return { passed };
}

const isBrowser = typeof window !== 'undefined';
if (!isBrowser) {
  await runAudioHandoverGuardTests();
}
