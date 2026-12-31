import React, { useEffect, useRef } from 'react';
import {
  appExitNow,
  authGetStatus,
  catalogGetLibrary,
  getCachedLyrics,
  isTauriRuntime,
  lyricGet,
  lyricPrefetch,
  neteaseAuthGetStatus,
  neteaseScrobblePlay,
  playbackLoadState,
  streamGetPlayUrl,
  trayUpdateState,
  windowSetCloseToTray,
} from '../services/api';
import { preheatArtwork } from '../services/artwork';
import { audioStudio, type DeckId } from '../services/audioStudio';
import { cloudSync } from '../services/cloudSync';
import { listeningStats } from '../services/listeningStats';
import {
  getLocalPlaybackSavedAt,
  isSongLiked,
  persistPlaybackSessionNow,
  playbackClock,
  usePlayerStore,
} from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type MusicPlatform,
  type PlayMode,
  type PlayQuality,
  type Song,
} from '../types/music';
import {
  computePerceptualVolume,
  computeRetryBackoffMs,
  computeSleepFadeFactor,
  getNextLowerQuality,
} from '../utils/audioDspMath';
import {
  resetAudioSpectrumClock,
  updateAudioSpectrumFromBins,
} from '../utils/audioSpectrumClock';

const STORE_TIME_THROTTLE_MS = 250; // B2: 4Hz reactive sync instead of 60Hz storm
const LOUDNESS_POLL_MS = 125;
const PRELOAD_CHECK_MS = 250;
const STALL_WATCHDOG_MS = 8000;
const SLEEP_FADE_WINDOW_MS = 15_000;
const SLEEP_AFTER_CURRENT_FADE_WINDOW_MS = 12_000;
const SLEEP_AFTER_CURRENT_MIN_DURATION_SEC = 25;
const SLEEP_GAIN_RESTORE_DELAY_MS = 120;
const STANDBY_PRELOAD_MAX_AGE_MS = 12 * 60 * 1000;
const UNFOCUSED_FFT_INTERVAL_MS = 50;
const BACKGROUND_GUARD_INTERVAL_MS = 250;
const MAX_CONSECUTIVE_BAD_TRACK_SKIPS = 3;
const ANTI_POP_FADE_SEC = 0.03;
const ANTI_POP_CLEAR_DELAY_MS = 34;
const GAPLESS_TRIGGER_SEC = 0.075;
const HOTKEY_VOLUME_STEP = 0.05;

export interface PendingSeekTarget {
  songKey: string;
  timeMs: number;
}

export interface SeekGuardInput {
  seekRequestMs: number | null;
  currentSongKey: string | null;
  activeDeckSongKey: string | null;
  hasAudioSrc: boolean;
  readyState: number;
}

export type SeekGuardDecision =
  | { action: 'ignore' }
  | {
      action: 'defer-pending';
      targetMs: number;
      songKey: string;
      reason: 'track-mismatch' | 'not-ready';
    }
  | { action: 'apply-now'; targetMs: number; songKey: string };

/**
 * Pure track-identity guard for `seekRequestMs` handling:
 * Never mutates `currentTime` or calls `play()` on an `<audio>` deck whose
 * loaded `songKey` does not match the store's `currentSong`.
 */
export function evaluateSeekGuard(input: SeekGuardInput): SeekGuardDecision {
  if (
    input.seekRequestMs === null ||
    !Number.isFinite(input.seekRequestMs) ||
    !input.currentSongKey
  ) {
    return { action: 'ignore' };
  }
  const targetMs = Math.max(0, Math.round(input.seekRequestMs));
  if (input.activeDeckSongKey !== input.currentSongKey) {
    return {
      action: 'defer-pending',
      targetMs,
      songKey: input.currentSongKey,
      reason: 'track-mismatch',
    };
  }
  if (!input.hasAudioSrc || input.readyState < 1) {
    return {
      action: 'defer-pending',
      targetMs,
      songKey: input.currentSongKey,
      reason: 'not-ready',
    };
  }
  return {
    action: 'apply-now',
    targetMs,
    songKey: input.currentSongKey,
  };
}

export interface OutgoingDeckCleanupInput {
  isQualitySwitch: boolean;
  activeDeckSongKey: string | null;
  targetSongKey: string;
  hasAudioSrc: boolean;
  isPaused: boolean;
  isEnded: boolean;
  isMusicGraphConnected: boolean;
}

export type OutgoingDeckCleanupPlan =
  | 'none'
  | 'immediate-clear'
  | 'fade-then-clear';

/**
 * Decide how to silence & clear the outgoing `<audio>` deck on a cross-track switch
 * when standby preload misses:
 * - Quality switch on the same track -> `'none'` (preserves `currentTime`).
 * - Outgoing deck is already `ended`, `paused`, or empty -> `'immediate-clear'` (0ms).
 * - Outgoing deck is actively playing -> `'fade-then-clear'` (30ms anti-pop fade then pause + clearDeck)
 *   when Web Audio graph is connected, or `'immediate-clear'` in fallback volume mode.
 */
export function planOutgoingDeckCleanup(
  input: OutgoingDeckCleanupInput
): OutgoingDeckCleanupPlan {
  if (input.isQualitySwitch) {
    return 'none';
  }
  const hasStaleTrack =
    input.hasAudioSrc ||
    (input.activeDeckSongKey !== null &&
      input.activeDeckSongKey !== input.targetSongKey);
  if (!hasStaleTrack) {
    return 'none';
  }
  if (input.isEnded || input.isPaused || !input.hasAudioSrc) {
    return 'immediate-clear';
  }
  return input.isMusicGraphConnected ? 'fade-then-clear' : 'immediate-clear';
}

export interface EndedDeckActionInput {
  isActiveDeck: boolean;
  deckSongKey: string | null;
  currentSongKey: string | null;
  sleepTimerAfterCurrent: boolean;
  playMode: PlayMode;
}

export type EndedDeckAction =
  | 'ignore-inactive'
  | 'clear-stale'
  | 'stop-sleep-timer'
  | 'replay-single'
  | 'advance-track';

/**
 * Guard native `<audio>` `ended` events against stale/fading-out decks so an
 * outgoing track can never double-advance or wake itself up after switching away.
 */
export function evaluateEndedDeckAction(
  input: EndedDeckActionInput
): EndedDeckAction {
  if (!input.isActiveDeck) {
    return 'ignore-inactive';
  }
  if (
    !input.deckSongKey ||
    !input.currentSongKey ||
    input.deckSongKey !== input.currentSongKey
  ) {
    return 'clear-stale';
  }
  if (input.sleepTimerAfterCurrent) {
    return 'stop-sleep-timer';
  }
  if (input.playMode === 'single') {
    return 'replay-single';
  }
  return 'advance-track';
}

/**
 * Consume a deferred pending seek only when the active deck's loaded metadata
 * matches both the store's `currentSong` and the song key that originated the seek.
 */
export function resolvePendingSeekForLoadedMetadata(
  pending: PendingSeekTarget | null,
  deckSongKey: string | null,
  currentSongKey: string | null
): number | null {
  if (!pending || !deckSongKey || !currentSongKey) {
    return null;
  }
  if (deckSongKey !== currentSongKey || pending.songKey !== currentSongKey) {
    return null;
  }
  return Math.max(0, Math.round(pending.timeMs));
}

export interface AlreadyLoadedRecoveryInput {
  currentSongKey: string;
  isSameDeckFadingOut: boolean;
  hasPendingAttachTimer: boolean;
  loadingKey: string | null;
}

export interface AlreadyLoadedRecoveryPlan {
  shouldAbortPendingHandover: boolean;
  isCrossTrackBounceBack: boolean;
}

/**
 * Detect when the user bounces back to an already-loaded active deck before
 * a pending cross-track fade/load (or same-track quality fetch) completes:
 * - Always abort the obsolete in-flight fetch & timers so the old deck is neither
 *   wiped at 34ms nor overwritten later by the abandoned track's URL response.
 * - Distinguish cross-track bounce-back (A -> B -> A) from same-track quality
 *   bounce-back (sq -> hq -> sq) so quality switches never rewind playback.
 */
export function evaluateAlreadyLoadedRecovery(
  input: AlreadyLoadedRecoveryInput
): AlreadyLoadedRecoveryPlan {
  const hasInFlightLoad = input.loadingKey !== null;
  const isOtherTrackLoading =
    hasInFlightLoad &&
    !input.loadingKey!.startsWith(`${input.currentSongKey}:`);
  const isCrossTrackBounceBack =
    input.isSameDeckFadingOut ||
    input.hasPendingAttachTimer ||
    isOtherTrackLoading;
  return {
    shouldAbortPendingHandover: isCrossTrackBounceBack || hasInFlightLoad,
    isCrossTrackBounceBack,
  };
}

export interface StandbyPromotionStart {
  startSec: number;
  appliedMs: number;
  consumedPendingSeek: boolean;
}

/**
 * Resolve the starting playback position when promoting a preloaded standby deck.
 * Consumes a matching `pendingSeekRef` (e.g. user paused on a preloaded track,
 * dragged the progress bar, then hit Play) instead of blindly resetting to 0s.
 */
export function resolveStandbyPromotionStartSec(
  pending: PendingSeekTarget | null,
  songKey: string,
  durationSec: number
): StandbyPromotionStart {
  if (pending && pending.songKey === songKey) {
    const rawSec = Math.max(0, pending.timeMs / 1000);
    const clampedSec =
      Number.isFinite(durationSec) && durationSec > 0
        ? Math.min(rawSec, Math.max(0, durationSec - 0.05))
        : rawSec;
    return {
      startSec: clampedSec,
      appliedMs: Math.round(clampedSec * 1000),
      consumedPendingSeek: true,
    };
  }
  return {
    startSec: 0,
    appliedMs: 0,
    consumedPendingSeek: false,
  };
}

type TauriInvokeFn = <T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
) => Promise<T>;

let cachedTauriInvoke: TauriInvokeFn | null = null;
async function invokeTauriSafe<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T | null> {
  if (!isTauriRuntime()) return null;
  try {
    if (!cachedTauriInvoke) {
      const mod = await import('@tauri-apps/api/core');
      cachedTauriInvoke = mod.invoke as TauriInvokeFn;
    }
    return await cachedTauriInvoke<T>(cmd, args);
  } catch {
    return null;
  }
}

function formatQualityLabel(
  quality: PlayQuality | string,
  format?: string
): string {
  const rawFmt = (format ?? '').trim();
  const fmtLower = rawFmt.toLowerCase();
  const tier = String(quality).trim().toLowerCase();

  if (
    rawFmt.length > 0 &&
    !['flac', 'mp3', 'ogg', 'm4a', 'aac', 'wav', 'opus'].includes(fmtLower)
  ) {
    return rawFmt;
  }

  if (fmtLower === 'flac') return 'FLAC SQ';
  if (fmtLower === 'wav') return 'WAV';
  if (fmtLower === 'opus') return 'OPUS';
  if (fmtLower === 'ogg') {
    if (tier === 'sq') return 'OGG SQ';
    if (tier === 'hq') return 'OGG 320k';
    return 'OGG 128k';
  }
  if (fmtLower === 'm4a' || fmtLower === 'aac') {
    if (tier === 'hq') return 'M4A HQ';
    return 'M4A STD';
  }
  if (fmtLower === 'mp3') {
    if (tier === 'hq') return 'MP3 320k';
    return 'MP3 128k';
  }

  switch (tier) {
    case 'sq':
      return 'FLAC SQ';
    case 'hq':
      return 'MP3 320k';
    default:
      return rawFmt ? rawFmt.toUpperCase() : 'MP3 128k';
  }
}

function describePlaybackFailure(
  audio: HTMLAudioElement | null,
  playError: unknown,
  actualQuality: string
): string {
  const mediaErr = audio?.error;
  const qualSuffix = actualQuality ? `（${actualQuality}）` : '';

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return '当前处于离线状态，网络恢复后将自动原位续播';
  }

  if (mediaErr) {
    switch (mediaErr.code) {
      case 2:
        return '音频流网络连接中断，自动重试仍未恢复，请检查网络后点击播放重试';
      case 3:
        return `音频流解码异常${qualSuffix}，已自动降级重试仍失败，请切换音质或切歌`;
      case 4:
        return `音源节点返回不可播流或当前格式不受支持${qualSuffix}，请点击播放重试或切换音质`;
      default:
        break;
    }
  }

  if (playError instanceof Error) {
    if (playError.name === 'NotSupportedError') {
      return `音频流格式不可播或节点已失效${qualSuffix}，请点击播放重试或切换音质`;
    }
    const msg = playError.message.trim();
    if (msg) {
      return `音频流启动失败（${msg}），请点击播放重试或切换音质`;
    }
  }

  return `音频流启动受阻${qualSuffix}，请点击播放重试或切换音质`;
}

function applyPlaybackRateToElement(
  el: HTMLAudioElement | null,
  rate: number,
  preservesPitch: boolean
): void {
  if (!el) return;
  const safeRate = Math.max(0.5, Math.min(2.0, Number.isFinite(rate) ? rate : 1));
  try {
    el.defaultPlaybackRate = safeRate;
    el.playbackRate = safeRate;
    const extended = el as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ('preservesPitch' in extended) {
      extended.preservesPitch = preservesPitch;
    }
    if ('webkitPreservesPitch' in extended) {
      extended.webkitPreservesPitch = preservesPitch;
    }
    if ('mozPreservesPitch' in extended) {
      extended.mozPreservesPitch = preservesPitch;
    }
  } catch {
    // ignore browser rate errors
  }
}

interface DeckMeta {
  songKey: string | null;
  song: Song | null;
  requestedQuality: PlayQuality | null;
  resolvedQuality: PlayQuality | null;
  actualQualityLabel: string;
  ready: boolean;
  preloadingSeq: number;
  preloadedAtMs: number;
}

function createEmptyDeckMeta(): DeckMeta {
  return {
    songKey: null,
    song: null,
    requestedQuality: null,
    resolvedQuality: null,
    actualQualityLabel: '',
    ready: false,
    preloadingSeq: 0,
    preloadedAtMs: 0,
  };
}

function isStandbyPreloadFresh(meta: DeckMeta): boolean {
  if (meta.preloadedAtMs <= 0) return true;
  return Date.now() - meta.preloadedAtMs <= STANDBY_PRELOAD_MAX_AGE_MS;
}

/**
 * Headless Dual-Deck AudioEngine:
 * - Mounts Deck A & Deck B <audio> elements wired through `audioStudio.connectDualMusicChain`
 * - Feeds 60fps 256-bin FFT directly into `audioSpectrumClock` (`updateAudioSpectrumFromBins`)
 *   while throttling reactive Zustand `currentTimeMs` updates to 250ms (4Hz) & dropping store `fftEnergy`
 * - Supports 0s true Gapless & 1~12s equal-power cosine/sine Crossfade with intelligent prebuffering
 *   and artwork/lyric preheating (`preheatArtwork` + `lyricPrefetch`)
 * - Implements full `sq -> hq -> std` fallback with exponential backoff, 8s stall watchdog,
 *   `window 'online'` auto-resume, 3-track bad-song circuit breaker, 30ms anti-pop fades,
 *   and independent 15s exponential sleep fade with optional ambient retention
 */
export const AudioEngine: React.FC = () => {
  const deckARef = useRef<HTMLAudioElement | null>(null);
  const deckBRef = useRef<HTMLAudioElement | null>(null);
  const activeDeckRef = useRef<DeckId>('A');
  const deckMetaRef = useRef<Record<DeckId, DeckMeta>>({
    A: createEmptyDeckMeta(),
    B: createEmptyDeckMeta(),
  });

  // Web Audio graph refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceARef = useRef<MediaElementAudioSourceNode | null>(null);
  const sourceBRef = useRef<MediaElementAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const freqDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const webAudioDisabledRef = useRef<boolean>(false);

  // Lifecycle & anti-race refs
  const loadSeqRef = useRef<number>(0);
  const preloadSeqRef = useRef<number>(0);
  const lyricSeqRef = useRef<number>(0);
  const loadingKeyRef = useRef<string | null>(null);
  const pendingSeekRef = useRef<PendingSeekTarget | null>(null);
  const smoothedEnergyRef = useRef<number>(0);
  const userInteractedPlaybackRef = useRef<boolean>(false);

  // Timers & state machines
  const pauseFadeTimerRef = useRef<number | null>(null);
  const seekFadeTimerRef = useRef<number | null>(null);
  const inFlightSeekTargetRef = useRef<{
    deckId: DeckId;
    songKey: string;
    targetSec: number;
    targetMs: number;
  } | null>(null);
  const outgoingCleanupTimerRef = useRef<number | null>(null);
  const outgoingCleanupSeqRef = useRef<number>(0);
  const outgoingFadeDeckRef = useRef<DeckId | null>(null);
  const outgoingFadeSongKeyRef = useRef<string | null>(null);
  const outgoingFadeUntilPerfRef = useRef<number>(0);
  const pendingAttachTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const badTrackSkipTimerRef = useRef<number | null>(null);
  const stallWatchdogTimerRef = useRef<number | null>(null);
  const stallStartAudioTimeRef = useRef<number>(-1);
  const crossfadeCleanupTimerRef = useRef<number | null>(null);
  const crossfadeAbortTimerRef = useRef<number | null>(null);
  const crossfadeAbortSeqRef = useRef<number>(0);
  const crossfadeAbortDeckRef = useRef<DeckId | null>(null);
  const crossfadeActiveRef = useRef<boolean>(false);
  const currentSleepFadeRef = useRef<number>(1);
  const sleepRestoreTimerRef = useRef<number | null>(null);
  const windowHiddenRef = useRef<boolean>(
    typeof document !== 'undefined' && document.visibilityState === 'hidden'
  );
  const windowFocusedRef = useRef<boolean>(
    typeof document !== 'undefined' ? document.hasFocus() : true
  );
  const networkInterruptedRef = useRef<boolean>(false);
  const consecutiveBadSkipsRef = useRef<number>(0);
  const lastStablePlayPerfRef = useRef<number>(0);

  const streamRecoveryRef = useRef<{
    songKey: string;
    attempts: number;
    effectiveQuality: PlayQuality;
    inFlight: boolean;
    failedUrl: string;
  }>({
    songKey: '',
    attempts: 0,
    effectiveQuality: 'sq',
    inFlight: false,
    failedUrl: '',
  });

  const startStreamLoadRef = useRef<
    (
      song: Song,
      targetQuality: PlayQuality,
      resumeMs: number,
      isRecovery: boolean,
      targetDeck?: DeckId
    ) => void
  >(() => {});

  // Listening stats telemetry refs
  const statsLastPerfRef = useRef<number>(0);
  const statsPendingMsRef = useRef<number>(0);
  const statsPendingSongRef = useRef<Song | null>(null);
  const statsSessionKeyRef = useRef<string | null>(null);
  const statsSessionListenedMsRef = useRef<number>(0);
  const statsSessionCountedRef = useRef<boolean>(false);
  const statsSessionScrobbledRef = useRef<boolean>(false);

  const getDeckAudio = (deck: DeckId): HTMLAudioElement | null =>
    deck === 'A' ? deckARef.current : deckBRef.current;

  const getActiveAudio = (): HTMLAudioElement | null =>
    getDeckAudio(activeDeckRef.current);

  const getStandbyDeckId = (deck: DeckId = activeDeckRef.current): DeckId =>
    deck === 'A' ? 'B' : 'A';

  const clearOutgoingCleanupTimer = () => {
    outgoingCleanupSeqRef.current += 1;
    if (outgoingCleanupTimerRef.current !== null) {
      window.clearTimeout(outgoingCleanupTimerRef.current);
      outgoingCleanupTimerRef.current = null;
    }
    outgoingFadeDeckRef.current = null;
    outgoingFadeSongKeyRef.current = null;
    outgoingFadeUntilPerfRef.current = 0;
  };

  const clearPendingAttachTimer = () => {
    if (pendingAttachTimerRef.current !== null) {
      window.clearTimeout(pendingAttachTimerRef.current);
      pendingAttachTimerRef.current = null;
    }
  };

  const clearCrossfadeAbortTimer = () => {
    crossfadeAbortSeqRef.current += 1;
    if (crossfadeAbortTimerRef.current !== null) {
      window.clearTimeout(crossfadeAbortTimerRef.current);
      crossfadeAbortTimerRef.current = null;
    }
    crossfadeAbortDeckRef.current = null;
  };

  const clearTransientFadeTimers = () => {
    if (pauseFadeTimerRef.current !== null) {
      window.clearTimeout(pauseFadeTimerRef.current);
      pauseFadeTimerRef.current = null;
    }
    if (seekFadeTimerRef.current !== null) {
      window.clearTimeout(seekFadeTimerRef.current);
      seekFadeTimerRef.current = null;
    }
    inFlightSeekTargetRef.current = null;
  };

  const clearDeck = (deck: DeckId) => {
    if (outgoingFadeDeckRef.current === deck) {
      clearOutgoingCleanupTimer();
    }
    if (crossfadeAbortDeckRef.current === deck) {
      clearCrossfadeAbortTimer();
    }
    const el = getDeckAudio(deck);
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    deckMetaRef.current[deck] = createEmptyDeckMeta();
  };

  const clearStallWatchdog = () => {
    if (stallWatchdogTimerRef.current !== null) {
      window.clearTimeout(stallWatchdogTimerRef.current);
      stallWatchdogTimerRef.current = null;
    }
    stallStartAudioTimeRef.current = -1;
  };

  const clearRetryTimers = () => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (badTrackSkipTimerRef.current !== null) {
      window.clearTimeout(badTrackSkipTimerRef.current);
      badTrackSkipTimerRef.current = null;
    }
  };

  const syncFallbackAudioVolumes = (
    sleepFactor = currentSleepFadeRef.current
  ) => {
    if (audioStudio.isMusicGraphConnected()) return;
    const state = usePlayerStore.getState();
    const mapped = state.isMuted
      ? 0
      : computePerceptualVolume(state.volume) * Math.max(0, Math.min(1, sleepFactor));
    const activeEl = getActiveAudio();
    const standbyEl = getDeckAudio(getStandbyDeckId());
    if (activeEl) {
      activeEl.muted = state.isMuted;
      activeEl.volume = mapped;
    }
    if (standbyEl && !crossfadeActiveRef.current) {
      standbyEl.muted = true;
      standbyEl.volume = 0;
    }
  };

  const cancelOngoingCrossfade = (preserveActive = true) => {
    if (crossfadeCleanupTimerRef.current !== null) {
      window.clearTimeout(crossfadeCleanupTimerRef.current);
      crossfadeCleanupTimerRef.current = null;
    }
    if (!preserveActive && crossfadeAbortDeckRef.current !== null) {
      const pendingStandby = crossfadeAbortDeckRef.current;
      clearCrossfadeAbortTimer();
      if (activeDeckRef.current !== pendingStandby) {
        clearDeck(pendingStandby);
      }
    }
    if (crossfadeActiveRef.current) {
      crossfadeActiveRef.current = false;
      const active = activeDeckRef.current;
      const standby = getStandbyDeckId(active);
      if (preserveActive && audioStudio.isMusicGraphConnected()) {
        // Ramp outgoing standby gain down to 0 and active deck back to 1 over 30ms BEFORE clearDeck
        audioStudio.cancelCrossfade(active, ANTI_POP_FADE_SEC);
        clearCrossfadeAbortTimer();
        const abortSeq = crossfadeAbortSeqRef.current;
        const expectedPreloadSeq = deckMetaRef.current[standby].preloadingSeq;
        const expectedSongKey = deckMetaRef.current[standby].songKey;
        crossfadeAbortDeckRef.current = standby;
        crossfadeAbortTimerRef.current = window.setTimeout(() => {
          crossfadeAbortTimerRef.current = null;
          if (abortSeq !== crossfadeAbortSeqRef.current) return;
          crossfadeAbortDeckRef.current = null;
          if (activeDeckRef.current === standby) return;
          const currentMeta = deckMetaRef.current[standby];
          if (
            currentMeta.preloadingSeq !== expectedPreloadSeq ||
            currentMeta.songKey !== expectedSongKey
          ) {
            return;
          }
          clearDeck(standby);
        }, ANTI_POP_CLEAR_DELAY_MS);
      } else {
        clearCrossfadeAbortTimer();
        clearDeck(standby);
        if (preserveActive) {
          syncFallbackAudioVolumes(currentSleepFadeRef.current);
        }
      }
    }
  };

  const tryScrobbleNetease = (
    song: Song | null,
    listenedMs: number,
    isEnded: boolean
  ) => {
    if (!song || statsSessionScrobbledRef.current) return;
    if (resolvePlatform(song.platform) !== 'netease') return;
    if (!Number.isFinite(song.id) || song.id <= 0) return;

    const state = usePlayerStore.getState();
    if (!state.neteaseScrobbleEnabled || !state.neteaseUserProfile) return;

    const thresholdMs = Math.min(
      60_000,
      Math.max(15_000, (song.durationMs > 0 ? song.durationMs : 0) * 0.5)
    );
    const qualified = isEnded ? listenedMs >= 10_000 : listenedMs >= thresholdMs;
    if (!qualified) return;

    statsSessionScrobbledRef.current = true;
    const playedSecs = Math.max(1, Math.round(listenedMs / 1000));
    void neteaseScrobblePlay(song.id, undefined, playedSecs).catch(() => {});
  };

  const flushListeningStatsPending = () => {
    if (statsPendingMsRef.current > 0 && statsPendingSongRef.current) {
      listeningStats.recordListeningTime(
        statsPendingSongRef.current,
        statsPendingMsRef.current
      );
      statsPendingMsRef.current = 0;
    }
  };

  // Subscribed reactive slices
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const sleepTimerAfterCurrent = usePlayerStore((s) => s.sleepTimerAfterCurrent);
  const sleepTimerKeepAmbient = usePlayerStore((s) => s.sleepTimerKeepAmbient);
  const quality = usePlayerStore((s) => s.quality);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const preservesPitch = usePlayerStore((s) => s.preservesPitch);
  const playMode = usePlayerStore((s) => s.playMode);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const upNextStack = usePlayerStore((s) => s.upNextStack);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekRequestMs = usePlayerStore((s) => s.seekRequestMs);
  const currentSongLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);

  const getPreciseTrackTimeMs = (): number => {
    const st = usePlayerStore.getState();
    const activeId = activeDeckRef.current;
    const activeEl = getDeckAudio(activeId);
    const activeMeta = deckMetaRef.current[activeId];
    const currentKey = st.currentSong ? getSongUniqueKey(st.currentSong) : null;
    if (
      activeEl &&
      currentKey &&
      activeMeta.songKey === currentKey &&
      Number.isFinite(activeEl.currentTime) &&
      activeEl.src
    ) {
      return Math.max(0, Math.round(activeEl.currentTime * 1000));
    }
    return Math.max(
      0,
      Math.round(playbackClock.currentTimeMs || st.currentTimeMs || 0)
    );
  };

  // F2: 零 60fps IPC 离散锚点同步（仅在切歌、播停、seek、歌词加载、倍速/偏移变更或窗口就绪时下发）
  const pushDesktopLyricAnchor = (includeLyrics: boolean) => {
    if (!isTauriRuntime()) return;
    const st = usePlayerStore.getState();
    const song = st.currentSong;
    const liked = isSongLiked(song, st.likedIds, st.neteaseLikedIds);
    const activeEl = getActiveAudio();
    const resolvedDurationMs =
      activeEl && Number.isFinite(activeEl.duration) && activeEl.duration > 0
        ? Math.round(activeEl.duration * 1000)
        : st.durationMs || song?.durationMs || 0;

    const payload: Record<string, unknown> = {
      songKey: song ? getSongUniqueKey(song) : null,
      title: song?.title ?? '',
      artist: song?.artistText ?? '',
      isPlaying: st.isPlaying,
      isLiked: liked,
      playbackRate: st.playbackRate,
      durationMs: resolvedDurationMs,
      trackTimeMs: getPreciseTrackTimeMs(),
      sentAtEpochMs: Date.now(),
      lyricOffsetMs: st.lyricOffsetMs,
      hasLyricsPayload: includeLyrics,
    };
    if (includeLyrics) {
      payload.lyrics = st.currentLyrics;
    }
    void invokeTauriSafe('desktop_lyric_sync', { payload });
  };

  // F1: 同步原生 Windows SMTC 与扩展托盘态（仅离散变更时调用）
  const syncNativeMediaControls = () => {
    if (!isTauriRuntime()) return;
    const st = usePlayerStore.getState();
    const song = st.currentSong;
    const liked = isSongLiked(song, st.likedIds, st.neteaseLikedIds);
    const activeEl = getActiveAudio();
    const resolvedDurationMs =
      activeEl && Number.isFinite(activeEl.duration) && activeEl.duration > 0
        ? Math.round(activeEl.duration * 1000)
        : st.durationMs || song?.durationMs || 0;

    void invokeTauriSafe('media_controls_sync', {
      payload: {
        title: song?.title ?? null,
        artist: song?.artistText ?? null,
        album: song?.album?.name ?? null,
        coverUrl: song?.coverUrl || song?.album?.coverUrl || null,
        durationMs: resolvedDurationMs > 0 ? resolvedDurationMs : null,
        positionMs: getPreciseTrackTimeMs(),
        isPlaying: st.isPlaying,
        isLiked: liked,
        playMode: st.playMode,
      },
    });
  };

  // F1: 同步前端 MediaSession 时间进度状态
  const syncBrowserMediaSessionPosition = () => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    if (typeof ms.setPositionState !== 'function') return;
    const st = usePlayerStore.getState();
    const activeEl = getActiveAudio();
    const durSec =
      activeEl && Number.isFinite(activeEl.duration) && activeEl.duration > 0
        ? activeEl.duration
        : (st.durationMs || st.currentSong?.durationMs || 0) / 1000;
    if (!Number.isFinite(durSec) || durSec <= 0) return;
    const posSec = Math.max(0, Math.min(durSec, getPreciseTrackTimeMs() / 1000));
    const rate =
      Number.isFinite(st.playbackRate) && st.playbackRate > 0
        ? st.playbackRate
        : 1;
    try {
      ms.setPositionState({
        duration: durSec,
        playbackRate: rate,
        position: posSec,
      });
    } catch {
      // ignore unsupported MediaSession position state
    }
  };

  const pushDesktopLyricAnchorRef = useRef(pushDesktopLyricAnchor);
  pushDesktopLyricAnchorRef.current = pushDesktopLyricAnchor;
  const syncNativeMediaControlsRef = useRef(syncNativeMediaControls);
  syncNativeMediaControlsRef.current = syncNativeMediaControls;
  const syncBrowserMediaSessionPositionRef = useRef(
    syncBrowserMediaSessionPosition
  );
  syncBrowserMediaSessionPositionRef.current = syncBrowserMediaSessionPosition;

  // Lazily mount Dual-Deck Web Audio DSP graph once on first playback gesture
  const ensureAudioGraph = () => {
    const elA = deckARef.current;
    const elB = deckBRef.current;
    if (!elA || !elB || webAudioDisabledRef.current) return;

    if (!audioCtxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) {
        webAudioDisabledRef.current = true;
        return;
      }
      try {
        const ctx = new AudioCtx();
        const sourceA = ctx.createMediaElementSource(elA);
        const sourceB = ctx.createMediaElementSource(elB);
        const analyser = audioStudio.connectDualMusicChain(ctx, sourceA, sourceB);

        // Once connected to Web Audio, keep HTMLAudioElement unity gain & unmuted;
        // volume, mute, crossfade, anti-pop & sleep fade all live clicklessly inside DSP graph
        elA.muted = false;
        elA.volume = 1;
        elB.muted = false;
        elB.volume = 1;

        const st = usePlayerStore.getState();
        audioStudio.setMusicVolume(st.volume, st.isMuted);
        audioStudio.setActiveDeck(activeDeckRef.current, 0);

        audioCtxRef.current = ctx;
        sourceARef.current = sourceA;
        sourceBRef.current = sourceB;
        analyserRef.current = analyser;
        freqDataRef.current = new Uint8Array(
          new ArrayBuffer(analyser.frequencyBinCount)
        );
      } catch {
        webAudioDisabledRef.current = true;
        syncFallbackAudioVolumes(1);
      }
    }

    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume().catch(() => {});
    }
  };

  // Resolve a URL with automatic quality tier fallback (sq -> hq -> std) for background prebuffering
  const resolvePreloadUrlWithFallback = async (
    song: Song,
    preferredQuality: PlayQuality
  ): Promise<{
    url: string;
    resolvedQuality: PlayQuality;
    label: string;
  } | null> => {
    const platform = resolvePlatform(song.platform);
    let tier: PlayQuality | null = preferredQuality;
    while (tier !== null) {
      try {
        const res = await streamGetPlayUrl(song.mid, song.mediaMid, tier, platform);
        if (res && res.url) {
          const base = formatQualityLabel(res.quality, res.format);
          return {
            url: res.url,
            resolvedQuality: tier,
            label: res.isPreview ? `${base} · 试听` : base,
          };
        }
      } catch {
        // try next lower tier
      }
      tier = getNextLowerQuality(tier);
    }
    return null;
  };

  // Prebuffer the exact upcoming track into the standby <audio> deck
  const startStandbyPreload = (nextSong: Song, requestedQuality: PlayQuality) => {
    const standbyId = getStandbyDeckId();
    const standbyEl = getDeckAudio(standbyId);
    if (!standbyEl || crossfadeActiveRef.current) return;

    const nextKey = getSongUniqueKey(nextSong);
    const meta = deckMetaRef.current[standbyId];
    if (
      meta.songKey === nextKey &&
      meta.requestedQuality === requestedQuality &&
      (meta.ready || meta.preloadingSeq > 0) &&
      isStandbyPreloadFresh(meta)
    ) {
      return;
    }

    if (crossfadeAbortDeckRef.current === standbyId) {
      clearCrossfadeAbortTimer();
    }

    const seq = ++preloadSeqRef.current;
    deckMetaRef.current[standbyId] = {
      songKey: nextKey,
      song: nextSong,
      requestedQuality,
      resolvedQuality: null,
      actualQualityLabel: '',
      ready: false,
      preloadingSeq: seq,
      preloadedAtMs: Date.now(),
    };

    // Preheat artwork & lyrics simultaneously so track handover has 0ms visual lag
    void preheatArtwork(
      nextSong.coverUrl || nextSong.album?.coverUrl,
      nextSong.accentColor
    );
    void lyricPrefetch(
      nextSong.id,
      nextSong.mid,
      resolvePlatform(nextSong.platform)
    );

    void resolvePreloadUrlWithFallback(nextSong, requestedQuality).then(
      (resolved) => {
        if (seq !== preloadSeqRef.current) return;
        const currentStandby = getStandbyDeckId();
        if (currentStandby !== standbyId) return;
        const el = getDeckAudio(standbyId);
        if (!el) return;

        if (!resolved) {
          deckMetaRef.current[standbyId] = createEmptyDeckMeta();
          return;
        }

        const st = usePlayerStore.getState();
        deckMetaRef.current[standbyId] = {
          songKey: nextKey,
          song: nextSong,
          requestedQuality,
          resolvedQuality: resolved.resolvedQuality,
          actualQualityLabel: resolved.label,
          ready: false,
          preloadingSeq: seq,
          preloadedAtMs: Date.now(),
        };

        el.pause();
        el.crossOrigin = 'anonymous';
        applyPlaybackRateToElement(el, st.playbackRate, st.preservesPitch);
        if (!audioStudio.isMusicGraphConnected()) {
          el.muted = true;
          el.volume = 0;
        }
        el.src = resolved.url;
        el.load();
      }
    );
  };

  // Trigger dual-deck seamless handover (0s Gapless or 1~12s Equal-Power Crossfade)
  const triggerSeamlessHandover = (fadeSec: number): boolean => {
    const activeId = activeDeckRef.current;
    const standbyId = getStandbyDeckId(activeId);
    const activeEl = getDeckAudio(activeId);
    const standbyEl = getDeckAudio(standbyId);
    const standbyMeta = deckMetaRef.current[standbyId];

    if (!activeEl || !standbyEl || !standbyMeta.song || !standbyMeta.songKey) {
      return false;
    }
    if (!standbyEl.src || standbyEl.readyState < 2) {
      return false;
    }
    if (!isStandbyPreloadFresh(standbyMeta)) {
      preloadSeqRef.current += 1;
      clearDeck(standbyId);
      return false;
    }

    const st = usePlayerStore.getState();
    const expectedNext = st.peekNextTrackForPreload();
    if (!expectedNext || getSongUniqueKey(expectedNext) !== standbyMeta.songKey) {
      clearDeck(standbyId);
      return false;
    }

    // Flush stats & NetEase scrobble for the finishing track before handing over
    flushListeningStatsPending();
    if (
      st.currentSong &&
      statsSessionKeyRef.current === getSongUniqueKey(st.currentSong)
    ) {
      tryScrobbleNetease(st.currentSong, statsSessionListenedMsRef.current, true);
    }
    statsSessionListenedMsRef.current = 0;
    statsSessionCountedRef.current = false;
    statsSessionScrobbledRef.current = false;

    ensureAudioGraph();
    applyPlaybackRateToElement(standbyEl, st.playbackRate, st.preservesPitch);
    try {
      standbyEl.currentTime = 0;
    } catch {
      // ignore
    }

    const effectiveFade = Math.max(0, Math.min(12, fadeSec));
    if (audioStudio.isMusicGraphConnected()) {
      audioStudio.rampTransitionGate(1, 0.015);
      if (effectiveFade >= 0.5) {
        audioStudio.scheduleCrossfade(activeId, standbyId, effectiveFade);
      } else {
        // True Gapless: 15ms micro-ramp prevents any DC step pop without audible gap
        audioStudio.setActiveDeck(standbyId, 0.015);
      }
    } else {
      const targetVol = st.isMuted ? 0 : computePerceptualVolume(st.volume);
      standbyEl.muted = st.isMuted;
      standbyEl.volume = targetVol;
      activeEl.pause();
    }

    crossfadeActiveRef.current = effectiveFade >= 0.5;
    clearCrossfadeAbortTimer();
    activeDeckRef.current = standbyId;
    loadSeqRef.current += 1;
    clearStallWatchdog();
    clearRetryTimers();
    clearTransientFadeTimers();
    clearOutgoingCleanupTimer();
    clearPendingAttachTimer();
    pendingSeekRef.current = null;
    loadingKeyRef.current = null;
    streamRecoveryRef.current = {
      songKey: standbyMeta.songKey,
      attempts: 0,
      effectiveQuality: standbyMeta.resolvedQuality ?? st.quality,
      inFlight: false,
      failedUrl: '',
    };

    const nextSong = standbyMeta.song;
    const nextLabel = standbyMeta.actualQualityLabel || undefined;

    void standbyEl.play().catch((err: unknown) => {
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError' || name === 'NotAllowedError') return;
      // Fallback cleanly to full stream recovery on the new active deck
      attemptAutomaticRecovery(loadSeqRef.current, err);
    });

    st.commitSeamlessTransition(nextSong, nextLabel);
    if (Number.isFinite(standbyEl.duration) && standbyEl.duration > 0) {
      st.setDurationMs(Math.round(standbyEl.duration * 1000));
    }

    if (crossfadeCleanupTimerRef.current !== null) {
      window.clearTimeout(crossfadeCleanupTimerRef.current);
    }
    const cleanupDelayMs =
      effectiveFade >= 0.5 ? Math.round(effectiveFade * 1000) + 180 : 60;
    crossfadeCleanupTimerRef.current = window.setTimeout(() => {
      crossfadeCleanupTimerRef.current = null;
      crossfadeActiveRef.current = false;
      if (activeDeckRef.current !== activeId) {
        clearDeck(activeId);
        if (audioStudio.isMusicGraphConnected()) {
          audioStudio.setActiveDeck(activeDeckRef.current, 0.01);
        }
      }
    }, cleanupDelayMs);

    return true;
  };

  // Bootstrap persisted desktop login status, liked IDs, and disk playback memory once on mount
  useEffect(() => {
    let active = true;
    cloudSync.startupAutoSync();

    (async () => {
      if (isTauriRuntime()) {
        try {
          const diskSession = await playbackLoadState();
          if (active && diskSession && !userInteractedPlaybackRef.current) {
            const localSavedAt = getLocalPlaybackSavedAt();
            if (
              localSavedAt === 0 ||
              (diskSession.savedAt > 0 && diskSession.savedAt > localSavedAt)
            ) {
              usePlayerStore.getState().hydratePersistedPlayback(diskSession);
            }
          }
          if (active) {
            void windowSetCloseToTray(usePlayerStore.getState().closeToTray);
          }
        } catch {
          // keep localStorage state
        }
      }

      const [qqRes, neteaseRes] = await Promise.allSettled([
        authGetStatus(),
        neteaseAuthGetStatus(),
      ]);

      if (!active) return;

      const store = usePlayerStore.getState();
      const syncTasks: Promise<void>[] = [];

      if (qqRes.status === 'fulfilled' && qqRes.value) {
        store.setUserProfile(qqRes.value);
        syncTasks.push(
          catalogGetLibrary({ platform: 'qq' })
            .then((lib) => {
              if (active && lib.likedSongs?.length > 0) {
                usePlayerStore
                  .getState()
                  .setLikedIds(lib.likedSongs.map((s) => s.id));
              }
            })
            .catch(() => {})
        );
      }

      if (neteaseRes.status === 'fulfilled' && neteaseRes.value) {
        store.setNeteaseUserProfile(neteaseRes.value);
        syncTasks.push(
          catalogGetLibrary({ platform: 'netease' })
            .then((lib) => {
              if (active && lib.likedSongs?.length > 0) {
                usePlayerStore
                  .getState()
                  .setNeteaseLikedIds(lib.likedSongs.map((s) => s.id));
              }
            })
            .catch(() => {})
        );
      }

      if (syncTasks.length > 0) {
        await Promise.allSettled(syncTasks);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  // Listen for external transient preview duck requests (e.g. SearchPage 15s live preview)
  useEffect(() => {
    const onPreviewDuck = (evt: Event) => {
      const detail = (evt as CustomEvent<{ active?: boolean; level?: number }>)
        .detail;
      audioStudio.setExternalDuck(Boolean(detail?.active), detail?.level ?? 0.22);
    };
    window.addEventListener('scaiom:preview-duck', onPreviewDuck);
    return () => {
      window.removeEventListener('scaiom:preview-duck', onPreviewDuck);
    };
  }, []);

  // Auto-resume playback seamlessly when network comes back online after an outage
  useEffect(() => {
    const onOnline = () => {
      const state = usePlayerStore.getState();
      const song = state.currentSong;
      if (!song) return;
      const shouldResume =
        networkInterruptedRef.current ||
        (Boolean(state.audioError) &&
          (state.audioError?.includes('网络') ||
            state.audioError?.includes('离线')));
      if (!shouldResume) return;

      networkInterruptedRef.current = false;
      consecutiveBadSkipsRef.current = 0;
      const resumeMs = Math.max(
        0,
        Math.round(playbackClock.currentTimeMs || state.currentTimeMs || 0)
      );
      window.setTimeout(() => {
        const latest = usePlayerStore.getState();
        if (!latest.currentSong || !isSameTrack(latest.currentSong, song)) return;
        latest.setAudioError(null);
        latest.setIsPlaying(true);
        startStreamLoadRef.current(song, latest.quality, resumeMs, false);
      }, 420);
    };

    const onOffline = () => {
      if (usePlayerStore.getState().isPlaying) {
        networkInterruptedRef.current = true;
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Sync live track title, play/pause, liked & playMode to Windows system tray & native SMTC
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invokeTauriSafe('tray_update_state', {
      songTitle: currentSong?.title ?? null,
      artistText: currentSong?.artistText ?? null,
      isPlaying,
      isLiked: currentSongLiked,
      playMode,
    }).then((res) => {
      if (res === null) {
        void trayUpdateState(
          currentSong?.title ?? null,
          currentSong?.artistText ?? null,
          isPlaying
        );
      }
    });
    syncNativeMediaControlsRef.current();
  }, [
    currentSong?.id,
    currentSong?.mid,
    currentSong?.platform,
    currentSong?.title,
    currentSong?.artistText,
    currentSong?.album?.name,
    currentSong?.coverUrl,
    durationMs,
    isPlaying,
    currentSongLiked,
    playMode,
  ]);

  // F1: 前端 Web/WebView2 navigator.mediaSession 完整元信息、播放态与进度同步
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    try {
      if (!currentSong) {
        ms.metadata = null;
        ms.playbackState = 'none';
      } else {
        const cover = currentSong.coverUrl || currentSong.album?.coverUrl || '';
        const artwork: MediaImage[] = cover
          ? [{ src: cover, sizes: '512x512', type: 'image/jpeg' }]
          : [];
        if (typeof MediaMetadata !== 'undefined') {
          ms.metadata = new MediaMetadata({
            title: currentSong.title,
            artist: currentSong.artistText,
            album: currentSong.album?.name ?? '',
            artwork,
          });
        }
        ms.playbackState = isPlaying ? 'playing' : 'paused';
        syncBrowserMediaSessionPositionRef.current();
      }
    } catch {
      // ignore MediaSession runtime limitations
    }
  }, [
    currentSong?.id,
    currentSong?.mid,
    currentSong?.platform,
    currentSong?.title,
    currentSong?.artistText,
    currentSong?.album?.name,
    currentSong?.coverUrl,
    durationMs,
    isPlaying,
    playbackRate,
  ]);

  // F1: 注册 navigator.mediaSession 系统媒体键与进度跳转回调
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    const setHandlerSafe = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // unsupported action in current WebView
      }
    };

    setHandlerSafe('play', () => {
      const st = usePlayerStore.getState();
      if (st.currentSong && !st.isPlaying) {
        st.setIsPlaying(true);
      }
    });
    setHandlerSafe('pause', () => {
      const st = usePlayerStore.getState();
      if (st.isPlaying) {
        st.setIsPlaying(false);
      }
    });
    setHandlerSafe('stop', () => {
      usePlayerStore.getState().setIsPlaying(false);
    });
    setHandlerSafe('previoustrack', () => {
      usePlayerStore.getState().prevTrack();
      window.dispatchEvent(
        new CustomEvent('scaiom:track-impulse', { detail: 'prev' })
      );
    });
    setHandlerSafe('nexttrack', () => {
      usePlayerStore.getState().nextTrack(true);
      window.dispatchEvent(
        new CustomEvent('scaiom:track-impulse', { detail: 'next' })
      );
    });
    setHandlerSafe('seekto', (details) => {
      if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        usePlayerStore
          .getState()
          .seekTo(Math.max(0, Math.round(details.seekTime * 1000)));
      }
    });
    setHandlerSafe('seekbackward', (details) => {
      const st = usePlayerStore.getState();
      if (!st.currentSong) return;
      const offsetMs = Math.round((details.seekOffset ?? 10) * 1000);
      const curMs = playbackClock.currentTimeMs || st.currentTimeMs;
      st.seekTo(Math.max(0, curMs - offsetMs));
    });
    setHandlerSafe('seekforward', (details) => {
      const st = usePlayerStore.getState();
      if (!st.currentSong) return;
      const offsetMs = Math.round((details.seekOffset ?? 10) * 1000);
      const curMs = playbackClock.currentTimeMs || st.currentTimeMs;
      const dur = st.durationMs || st.currentSong.durationMs || 0;
      const target = dur > 0 ? Math.min(dur, curMs + offsetMs) : curMs + offsetMs;
      st.seekTo(target);
    });

    return () => {
      const actions: MediaSessionAction[] = [
        'play',
        'pause',
        'stop',
        'previoustrack',
        'nexttrack',
        'seekto',
        'seekbackward',
        'seekforward',
      ];
      for (const act of actions) {
        setHandlerSafe(act, null);
      }
    };
  }, []);

  // F2: 切歌或歌词加载完成时下发完整歌词行与时间锚点到桌面悬浮歌词窗口
  useEffect(() => {
    pushDesktopLyricAnchorRef.current(true);
  }, [currentSong?.id, currentSong?.mid, currentSong?.platform, currentLyrics]);

  // F2: 播停、倍速、歌词偏移、时长或喜欢状态变化时仅推轻量锚点（不含歌词数组）
  useEffect(() => {
    pushDesktopLyricAnchorRef.current(false);
  }, [isPlaying, playbackRate, lyricOffsetMs, durationMs, currentSongLiked]);

  // Listen to native Tauri tray / SMTC / global-shortcut / B1 focus & desktop-lyric sync requests
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisteners: Array<() => void> = [];
    let mounted = true;

    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const results = await Promise.allSettled([
          listen<string>('tray-action', async (event) => {
            const action = event.payload;
            const store = usePlayerStore.getState();
            if (action === 'toggle-play') {
              store.togglePlay();
            } else if (action === 'play') {
              if (store.currentSong && !store.isPlaying) {
                store.setIsPlaying(true);
              }
            } else if (action === 'pause') {
              if (store.isPlaying) {
                store.setIsPlaying(false);
              }
            } else if (action === 'prev') {
              store.prevTrack();
              window.dispatchEvent(
                new CustomEvent('scaiom:track-impulse', { detail: 'prev' })
              );
            } else if (action === 'next') {
              store.nextTrack(true);
              window.dispatchEvent(
                new CustomEvent('scaiom:track-impulse', { detail: 'next' })
              );
            } else if (action === 'toggle-like') {
              if (store.currentSong) {
                const wasLiked = isSongLiked(
                  store.currentSong,
                  store.likedIds,
                  store.neteaseLikedIds
                );
                void store.toggleLike(store.currentSong);
                if (!wasLiked) {
                  window.dispatchEvent(new CustomEvent('scaiom:heart-burst'));
                }
              }
            } else if (action === 'volume-up') {
              const base = store.isMuted ? 0 : store.volume;
              store.setVolume(
                Math.min(1, Math.round((base + HOTKEY_VOLUME_STEP) * 100) / 100)
              );
              window.dispatchEvent(new CustomEvent('scaiom:volume-hud'));
            } else if (action === 'volume-down') {
              const base = store.isMuted ? 0 : store.volume;
              store.setVolume(
                Math.max(0, Math.round((base - HOTKEY_VOLUME_STEP) * 100) / 100)
              );
              window.dispatchEvent(new CustomEvent('scaiom:volume-hud'));
            } else if (action === 'toggle-mute') {
              store.toggleMute();
              window.dispatchEvent(new CustomEvent('scaiom:volume-hud'));
            } else if (action.startsWith('mode:')) {
              const nextMode = action.slice(5) as PlayMode;
              if (
                nextMode === 'loop' ||
                nextMode === 'shuffle' ||
                nextMode === 'single' ||
                nextMode === 'sequence'
              ) {
                store.setPlayMode(nextMode);
              }
            } else if (action.startsWith('seek:')) {
              const ms = Number(action.slice(5));
              if (Number.isFinite(ms) && ms >= 0) {
                store.seekTo(Math.round(ms));
              }
            } else if (action.startsWith('seek-by:')) {
              const deltaMs = Number(action.slice(8));
              if (Number.isFinite(deltaMs) && store.currentSong) {
                const curMs =
                  playbackClock.currentTimeMs || store.currentTimeMs || 0;
                const dur = store.durationMs || store.currentSong.durationMs || 0;
                const target =
                  dur > 0
                    ? Math.max(0, Math.min(dur, Math.round(curMs + deltaMs)))
                    : Math.max(0, Math.round(curMs + deltaMs));
                store.seekTo(target);
              }
            } else if (action === 'window-hidden') {
              windowHiddenRef.current = true;
              windowFocusedRef.current = false;
              await persistPlaybackSessionNow(true);
            } else if (action === 'prepare-quit') {
              await persistPlaybackSessionNow(true);
              await appExitNow();
            }
          }),
          // B1: 将 Rust WindowEvent::Focused 派发的原生失焦/隐藏事件桥接到 DOM 自定义事件，
          // 确保 LyricifyBackground (wallpaperEnhancements) 与 useTheaterPowerGuard 100% 同步降帧休眠
          listen<{ focused?: boolean; hidden?: boolean }>(
            'scaiom:window-focus',
            (event) => {
              window.dispatchEvent(
                new CustomEvent('scaiom:window-focus', {
                  detail: event.payload,
                })
              );
            }
          ),
          // F2: 桌面悬浮歌词窗口刚打开时主动补推一次完整歌词 + 精确时间锚点
          listen('desktop-lyric-request-sync', () => {
            pushDesktopLyricAnchorRef.current(true);
          }),
        ]);

        for (const res of results) {
          if (res.status === 'fulfilled') {
            if (mounted) {
              unlisteners.push(res.value);
            } else {
              res.value();
            }
          }
        }
      } catch {
        // ignore if event bridge unavailable
      }
    })();

    return () => {
      mounted = false;
      for (const off of unlisteners) {
        try {
          off();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  // Periodic playback progress save (every 2s while playing) + page unload/hide flush
  useEffect(() => {
    const flushSync = () => {
      flushListeningStatsPending();
      listeningStats.flush();
      void persistPlaybackSessionNow(true);
    };
    const onVisibilityChange = () => {
      windowHiddenRef.current = document.visibilityState === 'hidden';
      if (windowHiddenRef.current) {
        flushListeningStatsPending();
        listeningStats.flush();
        void persistPlaybackSessionNow(true);
      }
    };
    const onWindowFocus = () => {
      windowFocusedRef.current = true;
      windowHiddenRef.current = document.visibilityState === 'hidden';
    };
    const onWindowBlur = () => {
      windowFocusedRef.current = false;
    };
    const onScaiomWindowFocus = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{ focused?: boolean; hidden?: boolean }>
      ).detail;
      if (typeof detail?.hidden === 'boolean') {
        windowHiddenRef.current =
          detail.hidden || document.visibilityState === 'hidden';
      } else {
        windowHiddenRef.current = document.visibilityState === 'hidden';
      }
      if (typeof detail?.focused === 'boolean') {
        windowFocusedRef.current = detail.focused;
      }
    };

    window.addEventListener('pagehide', flushSync);
    window.addEventListener('beforeunload', flushSync);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('scaiom:window-focus', onScaiomWindowFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('pagehide', flushSync);
      window.removeEventListener('beforeunload', flushSync);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('scaiom:window-focus', onScaiomWindowFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      void persistPlaybackSessionNow(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  // Invalidate standby deck prebuffer immediately whenever queue / upNext / playMode / quality shifts
  useEffect(() => {
    if (crossfadeActiveRef.current) return;
    const standbyId = getStandbyDeckId();
    const meta = deckMetaRef.current[standbyId];
    if (!meta.songKey) return;

    // Keep standby deck intact when it already holds the newly selected `currentSong`
    // awaiting immediate promotion (either now or once the user presses Play).
    const currentKey = currentSong ? getSongUniqueKey(currentSong) : null;
    if (
      currentKey &&
      meta.songKey === currentKey &&
      meta.requestedQuality === quality
    ) {
      return;
    }

    const expectedNext = usePlayerStore.getState().peekNextTrackForPreload();
    const expectedKey = expectedNext ? getSongUniqueKey(expectedNext) : null;
    if (!expectedKey || meta.songKey !== expectedKey || meta.requestedQuality !== quality) {
      preloadSeqRef.current += 1;
      clearDeck(standbyId);
    }
  }, [queue, queueIndex, upNextStack, playMode, quality, currentSong?.id, currentSong?.mid, currentSong?.platform]);

  // Automatically fetch lyrics whenever currentSong changes
  useEffect(() => {
    if (!currentSong) {
      usePlayerStore.getState().setCurrentLyrics(null);
      usePlayerStore.getState().setLyricsLoading(false);
      return;
    }

    const seq = ++lyricSeqRef.current;
    const songPlatform = resolvePlatform(currentSong.platform);
    const store = usePlayerStore.getState();
    const hasWarmCache =
      getCachedLyrics(currentSong.id, currentSong.mid, songPlatform) !== null;
    if (!hasWarmCache) {
      store.setLyricsLoading(true);
    }

    lyricGet(currentSong.id, currentSong.mid, {
      allowBackendUpgrade: true,
      platform: songPlatform,
    })
      .then((parsed) => {
        if (seq !== lyricSeqRef.current) return;
        usePlayerStore.getState().setCurrentLyrics(parsed);
        usePlayerStore.getState().setLyricsLoading(false);
      })
      .catch(() => {
        if (seq !== lyricSeqRef.current) return;
        usePlayerStore.getState().setCurrentLyrics(null);
        usePlayerStore.getState().setLyricsLoading(false);
      });
  }, [currentSong?.id, currentSong?.mid, currentSong?.platform]);

  // Low-priority background prefetch of next & previous lyrics + artwork preheat (Wave 1 integration)
  useEffect(() => {
    if (!currentSong || !isPlaying) return;

    let cancelled = false;
    let secondaryTimer: number | null = null;
    let idleHandle: number | null = null;

    const scheduleIdle = (fn: () => void) => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleHandle = win.requestIdleCallback(fn, { timeout: 1200 });
      } else {
        secondaryTimer = window.setTimeout(fn, 0);
      }
    };

    const startTimer = window.setTimeout(() => {
      if (cancelled) return;
      scheduleIdle(() => {
        if (cancelled) return;
        const state = usePlayerStore.getState();
        const activeSong = state.currentSong;
        if (!activeSong) return;

        // Strictly align next target with upNextStack / planned shuffle / queue order
        const nextSong = state.peekNextTrackForPreload();
        const { queue: q, queueIndex: qIdx, playMode: mode, playHistory: hist } = state;

        let idx = qIdx;
        if (idx < 0 || idx >= q.length || !isSameTrack(q[idx], activeSong)) {
          idx = q.findIndex((item) => isSameTrack(item, activeSong));
        }
        const prevSong =
          mode === 'shuffle' && hist.length > 0
            ? hist[hist.length - 1]
            : idx >= 0 && q.length > 1
              ? mode === 'sequence'
                ? idx > 0
                  ? q[idx - 1]
                  : null
                : q[(idx - 1 + q.length) % q.length]
              : null;

        const targets: Song[] = [];
        for (const candidate of [nextSong, prevSong]) {
          if (!candidate || isSameTrack(candidate, activeSong)) continue;
          if (targets.some((t) => isSameTrack(t, candidate))) continue;
          targets.push(candidate);
        }

        if (targets.length === 0) return;

        // Preheat both lyrics and decoded album cover texture synchronously into LRU cache
        const first = targets[0];
        void lyricPrefetch(first.id, first.mid, resolvePlatform(first.platform));
        void preheatArtwork(
          first.coverUrl || first.album?.coverUrl,
          first.accentColor
        );

        if (targets.length > 1) {
          const second = targets[1];
          secondaryTimer = window.setTimeout(() => {
            if (!cancelled) {
              void lyricPrefetch(
                second.id,
                second.mid,
                resolvePlatform(second.platform)
              );
              void preheatArtwork(
                second.coverUrl || second.album?.coverUrl,
                second.accentColor
              );
            }
          }, 180);
        }
      });
    }, 1500);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      if (secondaryTimer !== null) {
        window.clearTimeout(secondaryTimer);
      }
      if (idleHandle !== null) {
        const win = window as Window & {
          cancelIdleCallback?: (id: number) => void;
        };
        win.cancelIdleCallback?.(idleHandle);
      }
    };
  }, [currentSong?.id, currentSong?.mid, currentSong?.platform, isPlaying]);

  // Clear stale source immediately if currentSong becomes null or changes while paused
  useEffect(() => {
    if (!currentSong) {
      loadSeqRef.current++;
      preloadSeqRef.current++;
      loadingKeyRef.current = null;
      pendingSeekRef.current = null;
      clearRetryTimers();
      clearStallWatchdog();
      clearTransientFadeTimers();
      clearOutgoingCleanupTimer();
      clearPendingAttachTimer();
      cancelOngoingCrossfade(false);
      clearDeck('A');
      clearDeck('B');
      streamRecoveryRef.current = {
        songKey: '',
        attempts: 0,
        effectiveQuality: usePlayerStore.getState().quality,
        inFlight: false,
        failedUrl: '',
      };
      playbackClock.currentTimeMs = 0;
      playbackClock.fftEnergy = 0;
      playbackClock.isPlaying = false;
      resetAudioSpectrumClock();
      return;
    }

    const currentSongKey = getSongUniqueKey(currentSong);
    if (
      pendingSeekRef.current &&
      pendingSeekRef.current.songKey !== currentSongKey
    ) {
      pendingSeekRef.current = null;
    }
    const activeMeta = deckMetaRef.current[activeDeckRef.current];
    if (streamRecoveryRef.current.songKey !== currentSongKey) {
      streamRecoveryRef.current = {
        songKey: currentSongKey,
        attempts: 0,
        effectiveQuality: usePlayerStore.getState().quality,
        inFlight: false,
        failedUrl: '',
      };
    }

    if (
      activeMeta.songKey !== null &&
      activeMeta.songKey !== currentSongKey &&
      !usePlayerStore.getState().isPlaying
    ) {
      loadSeqRef.current++;
      loadingKeyRef.current = null;
      clearRetryTimers();
      clearStallWatchdog();
      clearTransientFadeTimers();
      clearOutgoingCleanupTimer();
      clearPendingAttachTimer();
      cancelOngoingCrossfade(false);
      clearDeck(activeDeckRef.current);
    }
  }, [currentSong?.id, currentSong?.mid, currentSong?.platform]);

  // Complete quality fallback state machine (sq -> hq -> std) + exponential backoff + 3-skip breaker
  const attemptAutomaticRecovery = (
    expectedSeq: number,
    playError: unknown
  ): boolean => {
    const activeEl = getActiveAudio();
    const state = usePlayerStore.getState();
    const song = state.currentSong;
    if (!activeEl || !song || !state.isPlaying) return false;
    if (expectedSeq !== loadSeqRef.current) return false;

    const songKey = getSongUniqueKey(song);
    const rec = streamRecoveryRef.current;
    if (rec.songKey !== songKey) {
      rec.songKey = songKey;
      rec.attempts = 0;
      rec.effectiveQuality = state.quality;
      rec.inFlight = false;
      rec.failedUrl = '';
    }
    if (rec.inFlight) {
      return true;
    }

    const currentFailedSrc =
      activeEl.currentSrc || activeEl.getAttribute('src') || activeEl.src || '';
    if (currentFailedSrc) {
      rec.failedUrl = currentFailedSrc;
    }

    // Offline guard: pause cleanly and wait for `window 'online'` event instead of burning skip count
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      networkInterruptedRef.current = true;
      rec.inFlight = false;
      clearStallWatchdog();
      state.setIsLoadingAudio(false);
      state.setIsPlaying(false);
      state.setAudioError(
        describePlaybackFailure(activeEl, playError, state.actualQuality)
      );
      return false;
    }

    const pendingForSongMs =
      pendingSeekRef.current &&
      pendingSeekRef.current.songKey === songKey &&
      pendingSeekRef.current.timeMs > 0
        ? pendingSeekRef.current.timeMs
        : 0;
    const liveAudioMs =
      Number.isFinite(activeEl.currentTime) && activeEl.currentTime > 0
        ? Math.round(activeEl.currentTime * 1000)
        : 0;
    const resumeMs = Math.max(
      0,
      pendingForSongMs > 0
        ? pendingForSongMs
        : Math.round(
            liveAudioMs ||
              playbackClock.currentTimeMs ||
              state.currentTimeMs ||
              0
          )
    );

    // State machine:
    // Attempt 0 -> fresh URL at same quality (transient vkey/CDN recovery)
    // Attempt 1+ -> step down quality tier (sq -> hq -> std) until null
    let nextQuality: PlayQuality | null = null;
    if (rec.attempts === 0) {
      nextQuality = rec.effectiveQuality;
    } else {
      nextQuality = getNextLowerQuality(rec.effectiveQuality);
    }

    if (nextQuality !== null) {
      const backoffMs = computeRetryBackoffMs(rec.attempts);
      rec.attempts += 1;
      rec.effectiveQuality = nextQuality;
      rec.inFlight = true;
      deckMetaRef.current[activeDeckRef.current] = createEmptyDeckMeta();
      loadingKeyRef.current = null;
      clearStallWatchdog();

      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        if (expectedSeq !== loadSeqRef.current) return;
        const latest = usePlayerStore.getState();
        if (!latest.isPlaying || !isSameTrack(latest.currentSong, song)) {
          rec.inFlight = false;
          return;
        }
        startStreamLoadRef.current(song, nextQuality!, resumeMs, true);
      }, backoffMs);
      return true;
    }

    // All quality tiers (sq -> hq -> std) exhausted
    rec.inFlight = false;
    clearStallWatchdog();
    clearPendingAttachTimer();
    const errorDetail = describePlaybackFailure(
      activeEl,
      playError,
      state.actualQuality
    );
    const wasNetworkErr = activeEl.error?.code === 2;
    clearDeck(activeDeckRef.current);
    loadingKeyRef.current = null;

    if (wasNetworkErr) {
      networkInterruptedRef.current = true;
    }

    // Bad-track auto-skip circuit breaker (max 3 consecutive skips to prevent infinite loops)
    const canAutoSkip =
      state.queue.length > 1 &&
      state.playMode !== 'single' &&
      !networkInterruptedRef.current;

    if (
      canAutoSkip &&
      consecutiveBadSkipsRef.current < MAX_CONSECUTIVE_BAD_TRACK_SKIPS
    ) {
      consecutiveBadSkipsRef.current += 1;
      const skipNum = consecutiveBadSkipsRef.current;
      state.setIsLoadingAudio(false);
      state.setAudioError(
        `《${song.title}》暂无可用音源，已自动切下一首（${skipNum}/${MAX_CONSECUTIVE_BAD_TRACK_SKIPS}）`
      );
      if (badTrackSkipTimerRef.current !== null) {
        window.clearTimeout(badTrackSkipTimerRef.current);
      }
      badTrackSkipTimerRef.current = window.setTimeout(() => {
        badTrackSkipTimerRef.current = null;
        const latest = usePlayerStore.getState();
        if (latest.isPlaying && isSameTrack(latest.currentSong, song)) {
          latest.nextTrack(false);
        }
      }, 450);
      return true;
    }

    state.setIsLoadingAudio(false);
    state.setIsPlaying(false);
    if (
      canAutoSkip &&
      consecutiveBadSkipsRef.current >= MAX_CONSECUTIVE_BAD_TRACK_SKIPS
    ) {
      state.setAudioError(
        `连续 ${MAX_CONSECUTIVE_BAD_TRACK_SKIPS} 首曲目均不可播，已停止自动跳过以防死循环，请检查网络或账号登录`
      );
    } else {
      state.setAudioError(errorDetail);
    }
    return false;
  };

  startStreamLoadRef.current = (
    song: Song,
    targetQuality: PlayQuality,
    resumePositionMs: number,
    isRecovery: boolean,
    explicitDeck?: DeckId
  ) => {
    const deckId = explicitDeck ?? activeDeckRef.current;
    const audio = getDeckAudio(deckId);
    if (!audio) return;

    const songPlatform = resolvePlatform(song.platform);
    const currentSongKey = getSongUniqueKey(song);
    const requestKey = `${currentSongKey}:${targetQuality}:${isRecovery ? streamRecoveryRef.current.attempts : 0}`;
    loadingKeyRef.current = requestKey;

    const store = usePlayerStore.getState();
    const seq = ++loadSeqRef.current;
    clearStallWatchdog();
    clearPendingAttachTimer();
    store.setIsLoadingAudio(true);

    if (!isRecovery) {
      clearRetryTimers();
      cancelOngoingCrossfade(true);
      store.setAudioError(null);
      streamRecoveryRef.current = {
        songKey: currentSongKey,
        attempts: 0,
        effectiveQuality: targetQuality,
        inFlight: false,
        failedUrl: '',
      };
    }

    streamGetPlayUrl(song.mid, song.mediaMid, targetQuality, songPlatform)
      .then((result) => {
        if (seq !== loadSeqRef.current) return;
        loadingKeyRef.current = null;
        streamRecoveryRef.current.inFlight = false;
        const el = getDeckAudio(deckId);
        if (!el) return;

        if (!result.url) {
          // Empty URL now feeds directly into the sq -> hq -> std fallback state machine
          if (attemptAutomaticRecovery(seq, new Error('Empty stream URL'))) {
            return;
          }
          clearDeck(deckId);
          usePlayerStore.getState().setIsLoadingAudio(false);
          usePlayerStore.getState().setIsPlaying(false);
          usePlayerStore
            .getState()
            .setAudioError(
              '当前曲目暂无可用音源，请确认已登录有效账号或切换音质'
            );
          return;
        }

        // Dead-link cache guard: if recovery returned the exact same expired/403 URL, immediately step down tier
        if (
          isRecovery &&
          streamRecoveryRef.current.failedUrl &&
          result.url === streamRecoveryRef.current.failedUrl
        ) {
          if (
            attemptAutomaticRecovery(
              seq,
              new Error('恢复流地址与失效死链相同，立即切换下一音质重试')
            )
          ) {
            return;
          }
          clearDeck(deckId);
          usePlayerStore.getState().setIsLoadingAudio(false);
          usePlayerStore.getState().setIsPlaying(false);
          usePlayerStore
            .getState()
            .setAudioError('音频流鉴权已失效且无可用备选音质，请点击播放重试');
          return;
        }

        const label = formatQualityLabel(result.quality, result.format);
        const fullLabel = result.isPreview ? `${label} · 试听` : label;

        const attachAndPlay = () => {
          if (seq !== loadSeqRef.current) return;
          const targetEl = getDeckAudio(deckId);
          if (!targetEl) return;

          if (outgoingFadeDeckRef.current === deckId) {
            clearOutgoingCleanupTimer();
          }
          if (!targetEl.paused) {
            targetEl.pause();
          }

          deckMetaRef.current[deckId] = {
            songKey: currentSongKey,
            song,
            requestedQuality: usePlayerStore.getState().quality,
            resolvedQuality: targetQuality,
            actualQualityLabel: fullLabel,
            ready: false,
            preloadingSeq: 0,
            preloadedAtMs: Date.now(),
          };
          usePlayerStore.getState().setActualQuality(fullLabel);

          const existingPending = pendingSeekRef.current;
          if (!existingPending || existingPending.songKey !== currentSongKey) {
            pendingSeekRef.current =
              resumePositionMs > 0
                ? { songKey: currentSongKey, timeMs: resumePositionMs }
                : null;
          }

          const latest = usePlayerStore.getState();
          applyPlaybackRateToElement(
            targetEl,
            latest.playbackRate,
            latest.preservesPitch
          );
          targetEl.crossOrigin = 'anonymous';
          targetEl.src = result.url;
          targetEl.load();

          if (latest.isPlaying) {
            ensureAudioGraph();
            if (audioStudio.isMusicGraphConnected()) {
              audioStudio.setActiveDeck(deckId, 0.015);
              audioStudio.rampTransitionGate(0, 0);
            } else {
              syncFallbackAudioVolumes(1);
            }
            void targetEl
              .play()
              .then(() => {
                if (seq !== loadSeqRef.current) return;
                if (audioStudio.isMusicGraphConnected()) {
                  audioStudio.rampTransitionGate(1, ANTI_POP_FADE_SEC);
                }
                usePlayerStore.getState().setIsLoadingAudio(false);
              })
              .catch((err: unknown) => {
                if (seq !== loadSeqRef.current) return;
                const name = err instanceof Error ? err.name : '';
                if (name === 'AbortError') return;
                if (name === 'NotAllowedError') {
                  if (audioStudio.isMusicGraphConnected()) {
                    audioStudio.rampTransitionGate(1, 0.01);
                  }
                  usePlayerStore.getState().setIsLoadingAudio(false);
                  usePlayerStore.getState().setIsPlaying(false);
                  return;
                }
                attemptAutomaticRecovery(seq, err);
              });
          } else {
            usePlayerStore.getState().setIsLoadingAudio(false);
          }
        };

        const remainingFadeMs =
          outgoingFadeDeckRef.current === deckId
            ? Math.ceil(outgoingFadeUntilPerfRef.current - performance.now())
            : 0;
        if (remainingFadeMs > 2) {
          clearPendingAttachTimer();
          pendingAttachTimerRef.current = window.setTimeout(() => {
            pendingAttachTimerRef.current = null;
            attachAndPlay();
          }, remainingFadeMs);
        } else {
          attachAndPlay();
        }
      })
      .catch((err: unknown) => {
        if (seq !== loadSeqRef.current) return;
        loadingKeyRef.current = null;
        streamRecoveryRef.current.inFlight = false;
        // Fetch failure also runs through sq -> hq -> std exponential-backoff fallback!
        if (attemptAutomaticRecovery(seq, err)) {
          return;
        }
        clearDeck(deckId);
        usePlayerStore.getState().setIsLoadingAudio(false);
        usePlayerStore.getState().setIsPlaying(false);
        const detail =
          err instanceof Error && err.message ? `（${err.message}）` : '';
        const platformLabel =
          songPlatform === 'netease' ? '网易云音乐' : 'QQ 音乐';
        usePlayerStore
          .getState()
          .setAudioError(
            isTauriRuntime()
              ? `获取播放地址失败${detail}，可能需要登录${platformLabel}或该曲目受版权限制`
              : '演示音源加载异常，请重试'
          );
      });
  };

  // Resolve fresh stream URL lazily when playback starts, track changes, or quality switches
  useEffect(() => {
    const activeId = activeDeckRef.current;
    const audio = getDeckAudio(activeId);
    if (!audio || !currentSong) return;

    const currentSongKey = getSongUniqueKey(currentSong);
    const activeMeta = deckMetaRef.current[activeId];

    // If standby deck already preloaded this exact song & quality, promote it instantly with 30ms crossfade!
    const standbyId = getStandbyDeckId(activeId);
    const standbyEl = getDeckAudio(standbyId);
    const standbyMeta = deckMetaRef.current[standbyId];
    // Invalidate stale standby preload (>12min CDN vkey TTL) before promotion
    if (
      standbyMeta.songKey === currentSongKey &&
      !isStandbyPreloadFresh(standbyMeta)
    ) {
      preloadSeqRef.current += 1;
      clearDeck(standbyId);
    }

    if (
      isPlaying &&
      activeMeta.songKey !== currentSongKey &&
      standbyEl &&
      deckMetaRef.current[standbyId].songKey === currentSongKey &&
      standbyMeta.requestedQuality === quality &&
      isStandbyPreloadFresh(standbyMeta) &&
      standbyEl.src &&
      standbyEl.readyState >= 2
    ) {
      userInteractedPlaybackRef.current = true;
      ensureAudioGraph();
      const oldEl = audio;
      const oldAlreadySilent = oldEl.ended || oldEl.paused || !oldEl.src;
      if (crossfadeCleanupTimerRef.current !== null) {
        window.clearTimeout(crossfadeCleanupTimerRef.current);
        crossfadeCleanupTimerRef.current = null;
      }
      clearCrossfadeAbortTimer();
      crossfadeActiveRef.current = false;
      activeDeckRef.current = standbyId;
      loadSeqRef.current += 1;
      loadingKeyRef.current = null;
      clearStallWatchdog();
      clearRetryTimers();
      clearTransientFadeTimers();
      clearOutgoingCleanupTimer();
      clearPendingAttachTimer();
      streamRecoveryRef.current = {
        songKey: currentSongKey,
        attempts: 0,
        effectiveQuality: standbyMeta.resolvedQuality ?? quality,
        inFlight: false,
        failedUrl: '',
      };
      const promoStart = resolveStandbyPromotionStartSec(
        pendingSeekRef.current,
        currentSongKey,
        standbyEl.duration
      );
      pendingSeekRef.current = null;
      applyPlaybackRateToElement(standbyEl, playbackRate, preservesPitch);
      try {
        standbyEl.currentTime = promoStart.startSec;
      } catch {
        // ignore
      }
      if (promoStart.consumedPendingSeek) {
        playbackClock.currentTimeMs = promoStart.appliedMs;
        usePlayerStore.setState({ currentTimeMs: promoStart.appliedMs });
        syncBrowserMediaSessionPositionRef.current();
        syncNativeMediaControlsRef.current();
        pushDesktopLyricAnchorRef.current(false);
      }
      if (audioStudio.isMusicGraphConnected()) {
        audioStudio.setActiveDeck(standbyId, ANTI_POP_FADE_SEC);
        audioStudio.rampTransitionGate(1, ANTI_POP_FADE_SEC);
      } else {
        syncFallbackAudioVolumes(1);
      }
      if (standbyMeta.actualQualityLabel) {
        usePlayerStore.getState().setActualQuality(standbyMeta.actualQualityLabel);
      }
      if (Number.isFinite(standbyEl.duration) && standbyEl.duration > 0) {
        usePlayerStore
          .getState()
          .setDurationMs(Math.round(standbyEl.duration * 1000));
      }
      usePlayerStore.getState().setIsLoadingAudio(false);
      usePlayerStore.getState().setAudioError(null);
      void standbyEl.play().catch((err: unknown) => {
        const name = err instanceof Error ? err.name : '';
        if (name !== 'AbortError' && name !== 'NotAllowedError') {
          attemptAutomaticRecovery(loadSeqRef.current, err);
        }
      });
      if (oldAlreadySilent) {
        clearDeck(activeId);
      } else {
        window.setTimeout(() => {
          if (activeDeckRef.current !== activeId) {
            oldEl.pause();
            clearDeck(activeId);
          }
        }, 45);
      }
      return;
    }

    const isQualitySwitch =
      activeMeta.songKey === currentSongKey &&
      activeMeta.requestedQuality !== null &&
      activeMeta.requestedQuality !== quality;

    const alreadyLoaded =
      activeMeta.songKey === currentSongKey &&
      activeMeta.requestedQuality === quality &&
      Boolean(audio.src);

    if (alreadyLoaded) {
      const recovery = evaluateAlreadyLoadedRecovery({
        currentSongKey,
        isSameDeckFadingOut: outgoingFadeDeckRef.current === activeId,
        hasPendingAttachTimer: pendingAttachTimerRef.current !== null,
        loadingKey: loadingKeyRef.current,
      });

      if (recovery.shouldAbortPendingHandover) {
        loadSeqRef.current += 1;
        loadingKeyRef.current = null;
        clearRetryTimers();
        clearOutgoingCleanupTimer();
        clearPendingAttachTimer();
        usePlayerStore.getState().setIsLoadingAudio(false);

        if (recovery.isCrossTrackBounceBack && isPlaying) {
          const bounceStart = resolveStandbyPromotionStartSec(
            pendingSeekRef.current,
            currentSongKey,
            audio.duration
          );
          pendingSeekRef.current = null;
          try {
            audio.currentTime = bounceStart.startSec;
          } catch {
            // ignore
          }
          playbackClock.currentTimeMs = bounceStart.appliedMs;
          usePlayerStore.setState({ currentTimeMs: bounceStart.appliedMs });
          syncBrowserMediaSessionPositionRef.current();
          syncNativeMediaControlsRef.current();
          pushDesktopLyricAnchorRef.current(false);
        }

        if (isPlaying && audioStudio.isMusicGraphConnected()) {
          audioStudio.rampTransitionGate(1, ANTI_POP_FADE_SEC);
        }
      }
      return;
    }

    // On cold launch (isPlaying === false), stay idle until user hits Play so restored time is preserved
    if (!isPlaying && !isQualitySwitch) {
      return;
    }

    if (
      streamRecoveryRef.current.inFlight &&
      streamRecoveryRef.current.songKey === currentSongKey &&
      !isQualitySwitch
    ) {
      return;
    }

    const requestKey = `${currentSongKey}:${quality}:0`;
    if (loadingKeyRef.current === requestKey) {
      return;
    }

    userInteractedPlaybackRef.current = true;
    const store = usePlayerStore.getState();

    // Cross-track switch (standby miss): ensure the outgoing <audio> is never left armed
    // during the async stream URL fetch window!
    const cleanupPlan = planOutgoingDeckCleanup({
      isQualitySwitch,
      activeDeckSongKey: activeMeta.songKey,
      targetSongKey: currentSongKey,
      hasAudioSrc: Boolean(audio.src),
      isPaused: audio.paused,
      isEnded: audio.ended,
      isMusicGraphConnected: audioStudio.isMusicGraphConnected(),
    });

    if (cleanupPlan !== 'none') {
      clearTransientFadeTimers();
    }

    if (cleanupPlan === 'immediate-clear') {
      clearOutgoingCleanupTimer();
      cancelOngoingCrossfade(false);
      clearDeck(activeId);
    } else if (cleanupPlan === 'fade-then-clear') {
      const alreadyFadingSameOutgoing =
        outgoingCleanupTimerRef.current !== null &&
        outgoingFadeDeckRef.current === activeId &&
        outgoingFadeSongKeyRef.current === activeMeta.songKey;

      if (!alreadyFadingSameOutgoing) {
        clearOutgoingCleanupTimer();
        cancelOngoingCrossfade(true);
        const outgoingDeckId = activeId;
        const outgoingSongKey = activeMeta.songKey;
        const cleanupSeq = ++outgoingCleanupSeqRef.current;
        outgoingFadeDeckRef.current = outgoingDeckId;
        outgoingFadeSongKeyRef.current = outgoingSongKey;
        outgoingFadeUntilPerfRef.current =
          performance.now() + ANTI_POP_CLEAR_DELAY_MS;
        audioStudio.rampTransitionGate(0, ANTI_POP_FADE_SEC);
        outgoingCleanupTimerRef.current = window.setTimeout(() => {
          outgoingCleanupTimerRef.current = null;
          if (cleanupSeq !== outgoingCleanupSeqRef.current) return;
          if (deckMetaRef.current[outgoingDeckId].songKey === outgoingSongKey) {
            clearDeck(outgoingDeckId);
          } else if (outgoingFadeDeckRef.current === outgoingDeckId) {
            outgoingFadeDeckRef.current = null;
            outgoingFadeSongKeyRef.current = null;
            outgoingFadeUntilPerfRef.current = 0;
          }
        }, ANTI_POP_CLEAR_DELAY_MS);
      }
    }

    const isCrossTrackSwitch =
      !isQualitySwitch &&
      activeMeta.songKey !== null &&
      activeMeta.songKey !== currentSongKey;

    const resumePositionMs = isQualitySwitch
      ? Math.max(0, Math.round(audio.currentTime * 1000))
      : isCrossTrackSwitch
        ? 0
        : Math.max(
            0,
            Math.round(playbackClock.currentTimeMs || store.currentTimeMs || 0)
          );

    startStreamLoadRef.current(currentSong, quality, resumePositionMs, false);
  }, [
    currentSong?.id,
    currentSong?.mid,
    currentSong?.mediaMid,
    currentSong?.platform,
    quality,
    isPlaying,
  ]);

  // React to play / pause toggles with 30ms anti-pop micro-fade + ambient ducking sync
  useEffect(() => {
    const audio = getActiveAudio();
    if (!audio || !currentSong) {
      audioStudio.setMusicPlayingState(false);
      return;
    }

    playbackClock.isPlaying = isPlaying;
    audioStudio.setMusicPlayingState(isPlaying);
    const currentSongKey = getSongUniqueKey(currentSong);
    const activeMeta = deckMetaRef.current[activeDeckRef.current];

    if (pauseFadeTimerRef.current !== null) {
      window.clearTimeout(pauseFadeTimerRef.current);
      pauseFadeTimerRef.current = null;
    }

    if (isPlaying) {
      userInteractedPlaybackRef.current = true;
      ensureAudioGraph();
      // If user manually resumes right after a sleep shutdown, restore sleep gain immediately
      if (
        sleepRestoreTimerRef.current !== null &&
        !usePlayerStore.getState().sleepTimerEndAt &&
        !usePlayerStore.getState().sleepTimerAfterCurrent
      ) {
        window.clearTimeout(sleepRestoreTimerRef.current);
        sleepRestoreTimerRef.current = null;
        currentSleepFadeRef.current = 1;
        audioStudio.setMusicSleepFadeFactor(1);
        audioStudio.setAmbientSleepFadeFactor(1);
        syncFallbackAudioVolumes(1);
      }
      // Refresh stale (>12 min) standby prebuffer after long pause so next seamless handover won't hit expired vkey
      if (!crossfadeActiveRef.current) {
        const standbyId = getStandbyDeckId();
        const sMeta = deckMetaRef.current[standbyId];
        if (sMeta.songKey && !isStandbyPreloadFresh(sMeta)) {
          preloadSeqRef.current += 1;
          clearDeck(standbyId);
        }
      }
      if (activeMeta.songKey === currentSongKey && audio.src) {
        if (audio.paused) {
          const seq = loadSeqRef.current;
          if (audioStudio.isMusicGraphConnected()) {
            audioStudio.rampTransitionGate(0, 0);
          }
          void audio
            .play()
            .then(() => {
              if (seq !== loadSeqRef.current) return;
              if (audioStudio.isMusicGraphConnected()) {
                audioStudio.rampTransitionGate(1, ANTI_POP_FADE_SEC);
              }
            })
            .catch((err: unknown) => {
              if (seq !== loadSeqRef.current) return;
              const name = err instanceof Error ? err.name : '';
              if (name === 'AbortError') return;
              if (name === 'NotAllowedError') {
                if (audioStudio.isMusicGraphConnected()) {
                  audioStudio.rampTransitionGate(1, 0.01);
                }
                usePlayerStore.getState().setIsPlaying(false);
                return;
              }
              attemptAutomaticRecovery(seq, err);
            });
        } else if (audioStudio.isMusicGraphConnected()) {
          audioStudio.rampTransitionGate(1, ANTI_POP_FADE_SEC);
        }
      }
    } else {
      // Flush any in-flight 16ms seek target before cancelling seekFadeTimerRef so pause neither drops seek nor fights gate
      const pendingInFlightSeek = inFlightSeekTargetRef.current;
      clearTransientFadeTimers();
      clearStallWatchdog();
      if (loadingKeyRef.current === null) {
        usePlayerStore.getState().setIsLoadingAudio(false);
      }
      cancelOngoingCrossfade(true);
      const deckMatchesSong =
        activeMeta.songKey === currentSongKey && Boolean(audio.src);
      if (
        deckMatchesSong &&
        pendingInFlightSeek &&
        pendingInFlightSeek.deckId === activeDeckRef.current &&
        pendingInFlightSeek.songKey === currentSongKey
      ) {
        try {
          audio.currentTime = pendingInFlightSeek.targetSec;
        } catch {
          pendingSeekRef.current = {
            songKey: currentSongKey,
            timeMs: pendingInFlightSeek.targetMs,
          };
        }
      }
      if (deckMatchesSong) {
        const ms = Math.round((audio.currentTime || 0) * 1000);
        if (Number.isFinite(ms) && ms >= 0) {
          playbackClock.currentTimeMs = ms;
          usePlayerStore.setState({ currentTimeMs: ms });
        }
      }
      if (!audio.paused) {
        const deckIdToPause = activeDeckRef.current;
        if (audioStudio.isMusicGraphConnected()) {
          audioStudio.rampTransitionGate(0, ANTI_POP_FADE_SEC);
          pauseFadeTimerRef.current = window.setTimeout(() => {
            pauseFadeTimerRef.current = null;
            const latest = usePlayerStore.getState();
            if (!latest.isPlaying) {
              const latestKey = latest.currentSong
                ? getSongUniqueKey(latest.currentSong)
                : null;
              if (deckMetaRef.current[deckIdToPause].songKey !== latestKey) {
                clearDeck(deckIdToPause);
              } else {
                audio.pause();
              }
              audioStudio.rampTransitionGate(1, 0.005);
            }
          }, ANTI_POP_CLEAR_DELAY_MS);
        } else if (!deckMatchesSong) {
          clearDeck(deckIdToPause);
        } else {
          audio.pause();
        }
      }
    }
  }, [isPlaying, currentSong?.id, currentSong?.mid, currentSong?.platform]);

  // Sync perceptual logarithmic volume & mute state
  useEffect(() => {
    audioStudio.setMusicVolume(volume, isMuted);
    syncFallbackAudioVolumes(currentSleepFadeRef.current);
  }, [volume, isMuted]);

  // Sync playback speed & preservesPitch across both decks
  useEffect(() => {
    applyPlaybackRateToElement(deckARef.current, playbackRate, preservesPitch);
    applyPlaybackRateToElement(deckBRef.current, playbackRate, preservesPitch);
  }, [playbackRate, preservesPitch]);

  // Sleep timer with clickless 0-gain soft shutdown, 80ms fine-grained 15s exponential fade-out,
  // and 12s tail exponential fade-out when "stop after current track" (`sleepTimerAfterCurrent`) is enabled
  useEffect(() => {
    if (!sleepTimerEndAt && !sleepTimerAfterCurrent) {
      if (sleepRestoreTimerRef.current === null) {
        currentSleepFadeRef.current = 1;
        audioStudio.setMusicSleepFadeFactor(1);
        audioStudio.setAmbientSleepFadeFactor(1);
        syncFallbackAudioVolumes(1);
      }
      return;
    }

    if (sleepRestoreTimerRef.current !== null) {
      window.clearTimeout(sleepRestoreTimerRef.current);
      sleepRestoreTimerRef.current = null;
    }

    let cancelled = false;
    let pollTimer: number | null = null;

    const runSleepTick = () => {
      if (cancelled) return;
      const state = usePlayerStore.getState();
      const endAt = state.sleepTimerEndAt;
      const afterCurrent = state.sleepTimerAfterCurrent;
      const keepAmbient = state.sleepTimerKeepAmbient;

      if (!endAt && !afterCurrent) {
        if (sleepRestoreTimerRef.current === null) {
          currentSleepFadeRef.current = 1;
          audioStudio.setMusicSleepFadeFactor(1);
          audioStudio.setAmbientSleepFadeFactor(1);
          syncFallbackAudioVolumes(1);
        }
        return;
      }

      let countdownFactor = 1;
      let nearCountdownFade = false;

      if (endAt !== null) {
        const remaining = endAt - Date.now();
        if (remaining <= 0) {
          // Clickless soft shutdown: lock sleep gain at 0 & pause BEFORE scheduling 120ms silent gain reset
          currentSleepFadeRef.current = 0;
          audioStudio.setMusicSleepFadeFactor(0);
          if (!keepAmbient) {
            audioStudio.setAmbientSleepFadeFactor(0);
          }
          syncFallbackAudioVolumes(0);

          const activeEl = getActiveAudio();
          if (activeEl && !activeEl.paused) {
            activeEl.pause();
          }
          if (!keepAmbient) {
            audioStudio.stopAllAmbient(false);
          }

          if (sleepRestoreTimerRef.current !== null) {
            window.clearTimeout(sleepRestoreTimerRef.current);
          }
          sleepRestoreTimerRef.current = window.setTimeout(() => {
            sleepRestoreTimerRef.current = null;
            const latest = usePlayerStore.getState();
            if (!latest.sleepTimerEndAt && !latest.sleepTimerAfterCurrent) {
              currentSleepFadeRef.current = 1;
              audioStudio.setMusicSleepFadeFactor(1);
              audioStudio.setAmbientSleepFadeFactor(1);
              syncFallbackAudioVolumes(1);
            }
          }, SLEEP_GAIN_RESTORE_DELAY_MS);

          state.setIsPlaying(false);
          state.clearSleepTimer();
          return;
        }

        if (remaining <= SLEEP_FADE_WINDOW_MS) {
          countdownFactor = computeSleepFadeFactor(
            remaining,
            SLEEP_FADE_WINDOW_MS
          );
          nearCountdownFade = true;
        } else if (remaining <= SLEEP_FADE_WINDOW_MS + 600) {
          nearCountdownFade = true;
        }
      }

      let afterCurrentFactor = 1;
      let nearTrackTailFade = false;
      if (afterCurrent && state.currentSong) {
        const activeId = activeDeckRef.current;
        const activeEl = getDeckAudio(activeId);
        const activeMeta = deckMetaRef.current[activeId];
        const currentKey = getSongUniqueKey(state.currentSong);
        if (
          activeEl &&
          activeMeta.songKey === currentKey &&
          Number.isFinite(activeEl.duration) &&
          activeEl.duration > SLEEP_AFTER_CURRENT_MIN_DURATION_SEC
        ) {
          const rate = Math.max(
            0.5,
            activeEl.playbackRate || state.playbackRate || 1
          );
          const curSec = Math.max(0, activeEl.currentTime || 0);
          const remainingTrackMs = Math.max(
            0,
            ((activeEl.duration - curSec) / rate) * 1000
          );
          if (remainingTrackMs <= SLEEP_AFTER_CURRENT_FADE_WINDOW_MS) {
            afterCurrentFactor = computeSleepFadeFactor(
              remainingTrackMs,
              SLEEP_AFTER_CURRENT_FADE_WINDOW_MS
            );
            nearTrackTailFade = true;
          } else if (
            remainingTrackMs <=
            SLEEP_AFTER_CURRENT_FADE_WINDOW_MS + 1500
          ) {
            nearTrackTailFade = true;
          }
        }
      }

      const combinedFactor = Math.min(countdownFactor, afterCurrentFactor);
      currentSleepFadeRef.current = combinedFactor;
      audioStudio.setMusicSleepFadeFactor(combinedFactor);
      audioStudio.setAmbientSleepFadeFactor(keepAmbient ? 1 : combinedFactor);
      syncFallbackAudioVolumes(combinedFactor);

      const nextIntervalMs =
        nearCountdownFade || nearTrackTailFade || combinedFactor < 1 ? 80 : 200;
      pollTimer = window.setTimeout(runSleepTick, nextIntervalMs);
    };

    runSleepTick();

    return () => {
      cancelled = true;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
    };
  }, [
    sleepTimerEndAt,
    sleepTimerAfterCurrent,
    sleepTimerKeepAmbient,
    isPlaying,
    currentSong?.id,
    currentSong?.mid,
    currentSong?.platform,
  ]);

  // Handle explicit seek requests with strict track-identity guard & 30ms clickless anti-pop micro-fade
  useEffect(() => {
    if (seekRequestMs === null) return;
    const activeId = activeDeckRef.current;
    const audio = getDeckAudio(activeId);
    if (!audio) return;

    const latestStore = usePlayerStore.getState();
    const expectedSong = latestStore.currentSong ?? currentSong;
    const expectedSongKey = expectedSong ? getSongUniqueKey(expectedSong) : null;
    const activeMeta = deckMetaRef.current[activeId];

    const decision = evaluateSeekGuard({
      seekRequestMs,
      currentSongKey: expectedSongKey,
      activeDeckSongKey: activeMeta.songKey,
      hasAudioSrc: Boolean(audio.src),
      readyState: audio.readyState,
    });

    if (decision.action === 'ignore') {
      latestStore.clearSeekRequest();
      return;
    }

    if (seekFadeTimerRef.current !== null) {
      window.clearTimeout(seekFadeTimerRef.current);
      seekFadeTimerRef.current = null;
    }
    inFlightSeekTargetRef.current = null;

    if (decision.action === 'defer-pending') {
      // Track-identity / readiness guard: NEVER touch old <audio>.currentTime or play()!
      pendingSeekRef.current = {
        songKey: decision.songKey,
        timeMs: decision.targetMs,
      };
      playbackClock.currentTimeMs = decision.targetMs;
      usePlayerStore.setState({ currentTimeMs: decision.targetMs });
      syncBrowserMediaSessionPositionRef.current();
      syncNativeMediaControlsRef.current();
      pushDesktopLyricAnchorRef.current(false);
      latestStore.clearSeekRequest();
      return;
    }

    cancelOngoingCrossfade(true);
    clearStallWatchdog();

    const targetSec = Math.max(0, decision.targetMs / 1000);
    const clampedSec =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.min(targetSec, Math.max(0, audio.duration - 0.05))
        : targetSec;
    const appliedMs = Math.round(clampedSec * 1000);
    playbackClock.currentTimeMs = appliedMs;
    usePlayerStore.setState({ currentTimeMs: appliedMs });

    const targetDeckId = activeId;
    const targetSongKey = decision.songKey;

    const applySeek = () => {
      inFlightSeekTargetRef.current = null;
      const latestState = usePlayerStore.getState();
      const latestSongKey = latestState.currentSong
        ? getSongUniqueKey(latestState.currentSong)
        : null;
      if (
        activeDeckRef.current !== targetDeckId ||
        latestSongKey !== targetSongKey ||
        deckMetaRef.current[targetDeckId].songKey !== targetSongKey ||
        !audio.src
      ) {
        return;
      }
      try {
        audio.currentTime = clampedSec;
      } catch {
        pendingSeekRef.current = {
          songKey: targetSongKey,
          timeMs: decision.targetMs,
        };
      }
      if (
        audioStudio.isMusicGraphConnected() &&
        (latestState.isPlaying || pauseFadeTimerRef.current === null)
      ) {
        audioStudio.rampTransitionGate(1, 0.015);
      }
      if (latestState.isPlaying && audio.paused) {
        ensureAudioGraph();
        void audio.play().catch(() => {});
      }
      syncBrowserMediaSessionPositionRef.current();
      syncNativeMediaControlsRef.current();
      pushDesktopLyricAnchorRef.current(false);
    };

    if (!audio.paused && audioStudio.isMusicGraphConnected()) {
      inFlightSeekTargetRef.current = {
        deckId: targetDeckId,
        songKey: targetSongKey,
        targetSec: clampedSec,
        targetMs: decision.targetMs,
      };
      audioStudio.rampTransitionGate(0, 0.015);
      seekFadeTimerRef.current = window.setTimeout(() => {
        seekFadeTimerRef.current = null;
        applySeek();
      }, 16);
    } else {
      applySeek();
    }

    latestStore.clearSeekRequest();
  }, [seekNonce, seekRequestMs]);

  // Bind native <audio> lifecycle events across both Deck A & Deck B
  useEffect(() => {
    const bindDeck = (deckId: DeckId) => {
      const audio = getDeckAudio(deckId);
      if (!audio) return () => {};

      const isActiveDeck = () => activeDeckRef.current === deckId;

      const isActiveTrackMatch = (): boolean => {
        if (!isActiveDeck()) return false;
        const st = usePlayerStore.getState();
        const currentKey = st.currentSong ? getSongUniqueKey(st.currentSong) : null;
        const deckKey = deckMetaRef.current[deckId].songKey;
        return Boolean(currentKey && deckKey && deckKey === currentKey);
      };

      const armStallWatchdog = () => {
        if (!isActiveTrackMatch()) return;
        const st = usePlayerStore.getState();
        if (!st.isPlaying || !audio.src) return;
        st.setIsLoadingAudio(true);

        if (stallWatchdogTimerRef.current !== null) return;
        stallStartAudioTimeRef.current = audio.currentTime || 0;
        const armedSeq = loadSeqRef.current;

        stallWatchdogTimerRef.current = window.setTimeout(() => {
          stallWatchdogTimerRef.current = null;
          if (!isActiveTrackMatch() || armedSeq !== loadSeqRef.current) return;
          const latest = usePlayerStore.getState();
          if (!latest.isPlaying || audio.paused || audio.ended) return;

          const progressed =
            Math.abs((audio.currentTime || 0) - stallStartAudioTimeRef.current) >
            0.15;
          if (progressed) {
            latest.setIsLoadingAudio(false);
            return;
          }
          // 8s stall/waiting without progress -> automatic in-place URL refresh & resume
          attemptAutomaticRecovery(
            armedSeq,
            new Error('缓冲超时（8秒未推进），正在自动重连')
          );
        }, STALL_WATCHDOG_MS);
      };

      const onLoadedMetadata = () => {
        if (!isActiveTrackMatch()) return;
        const latestState = usePlayerStore.getState();
        const currentKey = latestState.currentSong
          ? getSongUniqueKey(latestState.currentSong)
          : null;
        const deckSongKey = deckMetaRef.current[deckId].songKey;

        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          const ms = Math.round(audio.duration * 1000);
          latestState.setDurationMs(ms);
        }

        const pendingMs = resolvePendingSeekForLoadedMetadata(
          pendingSeekRef.current,
          deckSongKey,
          currentKey
        );
        if (pendingMs !== null) {
          const seekSec = Math.max(0, pendingMs / 1000);
          const clampedSec =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? Math.min(seekSec, Math.max(0, audio.duration - 0.05))
              : seekSec;
          try {
            audio.currentTime = clampedSec;
            const appliedMs = Math.round(clampedSec * 1000);
            playbackClock.currentTimeMs = appliedMs;
            usePlayerStore.setState({ currentTimeMs: appliedMs });
          } catch {
            // ignore
          }
          pendingSeekRef.current = null;
          syncBrowserMediaSessionPositionRef.current();
          syncNativeMediaControlsRef.current();
          pushDesktopLyricAnchorRef.current(false);
        } else if (
          pendingSeekRef.current &&
          pendingSeekRef.current.songKey !== currentKey
        ) {
          pendingSeekRef.current = null;
        }
      };

      const onCanPlay = () => {
        deckMetaRef.current[deckId].ready = true;
        if (isActiveTrackMatch()) {
          usePlayerStore.getState().setIsLoadingAudio(false);
        }
      };

      const onWaiting = () => {
        armStallWatchdog();
      };

      const onStalled = () => {
        armStallWatchdog();
      };

      const onPlaying = () => {
        if (!isActiveTrackMatch()) return;
        clearStallWatchdog();
        const latestQuality = usePlayerStore.getState().quality;
        streamRecoveryRef.current.attempts = 0;
        streamRecoveryRef.current.effectiveQuality = latestQuality;
        streamRecoveryRef.current.inFlight = false;
        streamRecoveryRef.current.failedUrl = '';
        networkInterruptedRef.current = false;
        lastStablePlayPerfRef.current = performance.now();
        usePlayerStore.getState().setIsLoadingAudio(false);
        usePlayerStore.getState().setAudioError(null);
        syncBrowserMediaSessionPositionRef.current();
        syncNativeMediaControlsRef.current();
        pushDesktopLyricAnchorRef.current(false);
      };

      const onEnded = () => {
        const state = usePlayerStore.getState();
        const endedSong = state.currentSong;
        const currentStoreSongKey = endedSong ? getSongUniqueKey(endedSong) : null;
        const deckSongKey = deckMetaRef.current[deckId].songKey;

        const endedAction = evaluateEndedDeckAction({
          isActiveDeck: isActiveDeck(),
          deckSongKey,
          currentSongKey: currentStoreSongKey,
          sleepTimerAfterCurrent: state.sleepTimerAfterCurrent,
          playMode: state.playMode,
        });

        if (endedAction === 'ignore-inactive') {
          return;
        }

        if (endedAction === 'clear-stale') {
          clearDeck(deckId);
          return;
        }

        clearStallWatchdog();
        flushListeningStatsPending();
        if (endedSong && statsSessionKeyRef.current === currentStoreSongKey) {
          tryScrobbleNetease(endedSong, statsSessionListenedMsRef.current, true);
        }
        statsSessionListenedMsRef.current = 0;
        statsSessionCountedRef.current = false;
        statsSessionScrobbledRef.current = false;

        if (endedAction === 'stop-sleep-timer') {
          currentSleepFadeRef.current = 0;
          audioStudio.setMusicSleepFadeFactor(0);
          if (!state.sleepTimerKeepAmbient) {
            audioStudio.setAmbientSleepFadeFactor(0);
            audioStudio.stopAllAmbient(false);
          }
          syncFallbackAudioVolumes(0);
          if (sleepRestoreTimerRef.current !== null) {
            window.clearTimeout(sleepRestoreTimerRef.current);
          }
          sleepRestoreTimerRef.current = window.setTimeout(() => {
            sleepRestoreTimerRef.current = null;
            const latest = usePlayerStore.getState();
            if (!latest.sleepTimerEndAt && !latest.sleepTimerAfterCurrent) {
              currentSleepFadeRef.current = 1;
              audioStudio.setMusicSleepFadeFactor(1);
              audioStudio.setAmbientSleepFadeFactor(1);
              syncFallbackAudioVolumes(1);
            }
          }, SLEEP_GAIN_RESTORE_DELAY_MS);
          state.clearSleepTimer();
          state.setIsPlaying(false);
          return;
        }

        if (endedAction === 'replay-single') {
          audio.currentTime = 0;
          playbackClock.currentTimeMs = 0;
          state.setCurrentTimeMs(0);
          syncBrowserMediaSessionPositionRef.current();
          syncNativeMediaControlsRef.current();
          pushDesktopLyricAnchorRef.current(false);
          void audio.play().catch(() => {
            state.setIsPlaying(false);
          });
          return;
        }

        // If standby deck is already buffered & ready, perform zero-gap handover immediately
        if (triggerSeamlessHandover(0)) {
          return;
        }

        state.nextTrack(false);

        // If nextTrack switched to a different track (or cleared currentSong), immediately
        // disarm & clear this finished deck at 0ms so no downstream effect can ever wake it!
        const afterSong = usePlayerStore.getState().currentSong;
        const afterSongKey = afterSong ? getSongUniqueKey(afterSong) : null;
        if (afterSongKey !== deckSongKey) {
          clearTransientFadeTimers();
          clearDeck(deckId);
        }
      };

      const onError = () => {
        if (!audio.src && deckMetaRef.current[deckId].songKey === null) {
          return;
        }
        if (!isActiveDeck()) {
          // Standby preload error: silently discard so active playback is never affected
          clearDeck(deckId);
          return;
        }
        if (!isActiveTrackMatch()) {
          clearDeck(deckId);
          return;
        }
        const state = usePlayerStore.getState();
        if (!audio.src || loadingKeyRef.current !== null) return;
        if (attemptAutomaticRecovery(loadSeqRef.current, null)) {
          return;
        }
        const errorMessage = describePlaybackFailure(
          audio,
          null,
          state.actualQuality
        );
        clearDeck(deckId);
        state.setIsLoadingAudio(false);
        state.setIsPlaying(false);
        state.setAudioError(errorMessage);
      };

      audio.addEventListener('loadedmetadata', onLoadedMetadata);
      audio.addEventListener('canplay', onCanPlay);
      audio.addEventListener('waiting', onWaiting);
      audio.addEventListener('stalled', onStalled);
      audio.addEventListener('playing', onPlaying);
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);

      return () => {
        audio.removeEventListener('loadedmetadata', onLoadedMetadata);
        audio.removeEventListener('canplay', onCanPlay);
        audio.removeEventListener('waiting', onWaiting);
        audio.removeEventListener('stalled', onStalled);
        audio.removeEventListener('playing', onPlaying);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
      };
    };

    const unbindA = bindDeck('A');
    const unbindB = bindDeck('B');
    return () => {
      unbindA();
      unbindB();
    };
  }, []);

  // 60fps requestAnimationFrame loop + 250ms background tray guardian:
  // - Tiered FFT power policy: 60fps focused, 20fps (50ms) unfocused visible, 0% FFT when hidden/tray
  // - Non-reactive `playbackClock` & `audioSpectrumClock` (`updateAudioSpectrumFromBins`)
  // - B2: Throttles Zustand `currentTimeMs` to 250ms (4Hz) and NEVER writes `fftEnergy` to store
  // - Drives slow RMS/LUFS loudness meter, dual-deck prebuffer window & Gapless/Crossfade triggers
  useEffect(() => {
    let rafId = 0;
    let lastRafTickPerf = 0;
    let lastFftSamplePerf = 0;
    let lastStoreSyncPerf = 0;
    let lastPushedTimeMs = -1;
    let lastLoudnessPerf = 0;
    let lastPreloadCheckPerf = 0;

    const stepPlaybackRuntime = (nowPerf: number, allowFftSample: boolean) => {
      const activeId = activeDeckRef.current;
      const audio = getDeckAudio(activeId);
      const state = usePlayerStore.getState();
      const activeSong = state.currentSong;
      const activeDeckMatchesSong = Boolean(
        activeSong &&
          deckMetaRef.current[activeId].songKey === getSongUniqueKey(activeSong)
      );
      const playing = Boolean(
        audio && !audio.paused && !audio.ended && activeDeckMatchesSong
      );
      playbackClock.isPlaying = playing;

      if (audio && playing) {
        const curSec = audio.currentTime || 0;
        const ms = Math.round(curSec * 1000);
        playbackClock.currentTimeMs = ms;

        // Reset bad-track skip breaker once a track plays stably for >1.2s
        if (
          consecutiveBadSkipsRef.current > 0 &&
          lastStablePlayPerfRef.current > 0 &&
          nowPerf - lastStablePlayPerfRef.current > 1200
        ) {
          consecutiveBadSkipsRef.current = 0;
        }

        // Clear stall watchdog automatically if playback head advances
        if (
          stallWatchdogTimerRef.current !== null &&
          stallStartAudioTimeRef.current >= 0 &&
          Math.abs(curSec - stallStartAudioTimeRef.current) > 0.15
        ) {
          clearStallWatchdog();
          usePlayerStore.getState().setIsLoadingAudio(false);
        }

        // Real listening stats accumulation
        if (activeSong) {
          const songKey = getSongUniqueKey(activeSong);
          if (statsSessionKeyRef.current !== songKey) {
            flushListeningStatsPending();
            statsSessionKeyRef.current = songKey;
            statsSessionListenedMsRef.current = 0;
            statsSessionCountedRef.current = false;
            statsSessionScrobbledRef.current = false;
            statsPendingSongRef.current = activeSong;
            statsLastPerfRef.current = nowPerf;
          } else if (statsLastPerfRef.current > 0) {
            const delta = Math.max(
              0,
              Math.min(1500, nowPerf - statsLastPerfRef.current)
            );
            statsLastPerfRef.current = nowPerf;
            statsPendingSongRef.current = activeSong;
            statsPendingMsRef.current += delta;
            statsSessionListenedMsRef.current += delta;

            const playThresholdMs =
              activeSong.durationMs > 0 && activeSong.durationMs < 6000
                ? Math.max(1200, activeSong.durationMs * 0.5)
                : 3000;
            if (
              !statsSessionCountedRef.current &&
              statsSessionListenedMsRef.current >= playThresholdMs
            ) {
              statsSessionCountedRef.current = true;
              listeningStats.recordSongPlay(activeSong);
              cloudSync.scheduleAutoPush();
            }

            tryScrobbleNetease(
              activeSong,
              statsSessionListenedMsRef.current,
              false
            );

            if (statsPendingMsRef.current >= 1000) {
              flushListeningStatsPending();
            }
          } else {
            statsPendingSongRef.current = activeSong;
            statsLastPerfRef.current = nowPerf;
          }
        }

        // Tiered FFT capture:
        // - Hidden / minimized to tray -> 0% FFT overhead
        // - Unfocused but visible -> throttled to 20fps (50ms)
        // - Focused & visible -> full 60fps
        const isHidden =
          windowHiddenRef.current ||
          (typeof document !== 'undefined' &&
            document.visibilityState === 'hidden');
        if (allowFftSample && !isHidden) {
          const isFocused = windowFocusedRef.current;
          const fftDue =
            isFocused || nowPerf - lastFftSamplePerf >= UNFOCUSED_FFT_INTERVAL_MS;
          if (fftDue) {
            lastFftSamplePerf = nowPerf;
            let rawEnergy = 0;
            const analyser = analyserRef.current;
            const bins = freqDataRef.current;
            if (analyser && bins) {
              analyser.getByteFrequencyData(bins);
              updateAudioSpectrumFromBins(bins, nowPerf);
              let sum = 0;
              const scale = Math.max(1, Math.round(bins.length / 128));
              const startBin = scale;
              const endBin = Math.min(16 * scale, bins.length);
              for (let i = startBin; i < endBin; i++) {
                sum += bins[i];
              }
              const avg = sum / Math.max(1, endBin - startBin) / 255;
              rawEnergy = Math.min(1, Math.pow(avg * 1.35, 1.15));
            } else {
              rawEnergy = 0.22 + 0.14 * Math.sin(ms * 0.0024);
            }

            smoothedEnergyRef.current +=
              (rawEnergy - smoothedEnergyRef.current) * 0.18;
            playbackClock.fftEnergy =
              Math.round(smoothedEnergyRef.current * 1000) / 1000;
          }
        }

        // Slow RMS/LUFS loudness normalization probe (~8Hz foreground / 4Hz background)
        if (nowPerf - lastLoudnessPerf >= LOUDNESS_POLL_MS) {
          lastLoudnessPerf = nowPerf;
          audioStudio.updateLoudnessMeter();
        }

        // Dual-Deck prebuffering & Gapless/Crossfade trigger check
        const dur = audio.duration;
        if (
          Number.isFinite(dur) &&
          dur > 8 &&
          !state.sleepTimerAfterCurrent &&
          state.playMode !== 'single' &&
          !crossfadeActiveRef.current
        ) {
          const rate = Math.max(0.5, audio.playbackRate || 1);
          const remainingRealSec = Math.max(0, (dur - curSec) / rate);
          const xfadeSec = state.crossfadeSec;

          // Trigger seamless handover (Gapless 0s or Crossfade 1~12s)
          const triggerThreshold =
            xfadeSec >= 1 ? xfadeSec + 0.06 : GAPLESS_TRIGGER_SEC;
          if (remainingRealSec <= triggerThreshold && remainingRealSec > 0) {
            const actualFade =
              xfadeSec >= 1
                ? Math.min(xfadeSec, Math.max(0.8, remainingRealSec))
                : 0;
            triggerSeamlessHandover(actualFade);
          } else if (
            nowPerf - lastPreloadCheckPerf >= PRELOAD_CHECK_MS &&
            remainingRealSec <= xfadeSec + 12
          ) {
            lastPreloadCheckPerf = nowPerf;
            const nextSong = state.peekNextTrackForPreload();
            if (nextSong && !isSameTrack(nextSong, state.currentSong)) {
              startStandbyPreload(nextSong, state.quality);
            }
          }
        }

        // B2: Throttled 4Hz (250ms) reactive currentTimeMs sync (eliminates 60fps store storm)
        if (
          ms !== lastPushedTimeMs &&
          nowPerf - lastStoreSyncPerf >= STORE_TIME_THROTTLE_MS
        ) {
          lastStoreSyncPerf = nowPerf;
          lastPushedTimeMs = ms;
          usePlayerStore.setState({ currentTimeMs: ms });
        }
      } else {
        if (statsPendingMsRef.current > 0) {
          flushListeningStatsPending();
        }
        statsLastPerfRef.current = 0;

        if (smoothedEnergyRef.current > 0.002) {
          smoothedEnergyRef.current *= 0.88;
          if (smoothedEnergyRef.current < 0.002) {
            smoothedEnergyRef.current = 0;
          }
          playbackClock.fftEnergy =
            Math.round(smoothedEnergyRef.current * 1000) / 1000;
        }
      }
    };

    const tick = () => {
      const nowPerf = performance.now();
      lastRafTickPerf = nowPerf;
      stepPlaybackRuntime(nowPerf, true);
      rafId = window.requestAnimationFrame(tick);
    };

    // 250ms background guardian ensures tray/hidden playback still fires time sync,
    // loudness normalization, standby prebuffer, and seamless Crossfade even when WebView freezes rAF
    const bgGuardTimer = window.setInterval(() => {
      const nowPerf = performance.now();
      const isHidden =
        windowHiddenRef.current ||
        (typeof document !== 'undefined' &&
          document.visibilityState === 'hidden');
      if (isHidden || nowPerf - lastRafTickPerf > 320) {
        stepPlaybackRuntime(nowPerf, false);
      }
    }, BACKGROUND_GUARD_INTERVAL_MS);

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(bgGuardTimer);
    };
  }, []);

  // Clean up AudioContext, timers & flush stats on unmount
  useEffect(() => {
    return () => {
      clearStallWatchdog();
      clearRetryTimers();
      clearTransientFadeTimers();
      clearOutgoingCleanupTimer();
      clearPendingAttachTimer();
      clearCrossfadeAbortTimer();
      if (crossfadeCleanupTimerRef.current !== null) {
        window.clearTimeout(crossfadeCleanupTimerRef.current);
      }
      if (sleepRestoreTimerRef.current !== null) {
        window.clearTimeout(sleepRestoreTimerRef.current);
      }
      flushListeningStatsPending();
      listeningStats.flush();
      audioStudio.setMusicPlayingState(false);
      audioStudio.detachMusicChain();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, []);

  return (
    <>
      <audio
        ref={deckARef}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
        aria-hidden="true"
        className="hidden"
      />
      <audio
        ref={deckBRef}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
        aria-hidden="true"
        className="hidden"
      />
    </>
  );
};

export default AudioEngine;
