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
  playbackLoadState,
  streamGetPlayUrl,
  trayUpdateState,
  windowSetCloseToTray,
} from '../services/api';
import {
  getLocalPlaybackSavedAt,
  persistPlaybackSessionNow,
  playbackClock,
  usePlayerStore,
} from '../store/playerStore';
import { audioStudio } from '../services/audioStudio';
import { listeningStats } from '../services/listeningStats';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type MusicPlatform,
  type PlayQuality,
  type Song,
} from '../types/music';

function formatQualityLabel(quality: PlayQuality | string, format?: string): string {
  const rawFmt = (format ?? '').trim();
  const fmtLower = rawFmt.toLowerCase();
  const tier = String(quality).trim().toLowerCase();

  // Preserve pre-formatted display labels such as "本地 FLAC" or "FLAC SQ"
  if (rawFmt.length > 0 && !['flac', 'mp3', 'ogg', 'm4a', 'aac', 'wav', 'opus'].includes(fmtLower)) {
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

function getNextLowerQuality(q: PlayQuality): PlayQuality | null {
  if (q === 'sq') return 'hq';
  if (q === 'hq') return 'std';
  return null;
}

function describePlaybackFailure(
  audio: HTMLAudioElement | null,
  playError: unknown,
  actualQuality: string
): string {
  const mediaErr = audio?.error;
  const qualSuffix = actualQuality ? `（${actualQuality}）` : '';

  if (mediaErr) {
    switch (mediaErr.code) {
      case 2: // MEDIA_ERR_NETWORK
        return '音频流网络连接中断，自动重试仍未恢复，请检查网络后点击播放重试';
      case 3: // MEDIA_ERR_DECODE
        return `音频流解码异常${qualSuffix}，已自动刷新重试仍失败，请切换音质或切歌`;
      case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED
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

/**
 * Headless AudioEngine component:
 * - Mounts hidden <audio crossOrigin="anonymous"> + Web Audio API AnalyserNode
 * - Syncs high-precision currentTimeMs (60fps rAF) & low-frequency fftEnergy
 *   to both playbackClock (zero-rerender rAF consumers) and playerStore
 * - Lazily resolves fresh audio stream URLs on playback start while faithfully
 *   restoring saved song, queue, progress position, and volume across restarts
 * - Handles Tauri system tray sync, tray playback controls, and graceful quit flushes
 */
export const AudioEngine: React.FC = () => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Web Audio graph refs (lazily initialized on first play gesture)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const freqDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const webAudioDisabledRef = useRef<boolean>(false);

  // Playback lifecycle & anti-race refs
  const loadSeqRef = useRef<number>(0);
  const lyricSeqRef = useRef<number>(0);
  const loadedSongMidRef = useRef<string | null>(null);
  const loadedQualityRef = useRef<PlayQuality | null>(null);
  const loadingKeyRef = useRef<string | null>(null);
  const pendingSeekMsRef = useRef<number | null>(null);
  const smoothedEnergyRef = useRef<number>(0);
  const userInteractedPlaybackRef = useRef<boolean>(false);
  const streamRecoveryRef = useRef<{
    songKey: string;
    attempts: number;
    effectiveQuality: PlayQuality;
    inFlight: boolean;
  }>({
    songKey: '',
    attempts: 0,
    effectiveQuality: 'sq',
    inFlight: false,
  });
  const startStreamLoadRef = useRef<
    (
      song: Song,
      targetQuality: PlayQuality,
      resumeMs: number,
      isRecovery: boolean
    ) => void
  >(() => {});

  // Listening stats telemetry refs (real active playback accumulation)
  const statsLastPerfRef = useRef<number>(0);
  const statsPendingMsRef = useRef<number>(0);
  const statsPendingSongRef = useRef<Song | null>(null);
  const statsSessionKeyRef = useRef<string | null>(null);
  const statsSessionListenedMsRef = useRef<number>(0);
  const statsSessionCountedRef = useRef<boolean>(false);

  const flushListeningStatsPending = () => {
    if (statsPendingMsRef.current > 0 && statsPendingSongRef.current) {
      listeningStats.recordListeningTime(
        statsPendingSongRef.current,
        statsPendingMsRef.current
      );
      statsPendingMsRef.current = 0;
    }
  };

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const quality = usePlayerStore((s) => s.quality);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekRequestMs = usePlayerStore((s) => s.seekRequestMs);

  // Ensure Web Audio AnalyserNode is wired once (safe against repeat calls)
  const ensureAudioGraph = () => {
    const audio = audioRef.current;
    if (!audio || webAudioDisabledRef.current) return;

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
        const source = ctx.createMediaElementSource(audio);
        const analyser = audioStudio.connectMusicChain(ctx, source);

        audioCtxRef.current = ctx;
        sourceNodeRef.current = source;
        analyserRef.current = analyser;
        freqDataRef.current = new Uint8Array(
          new ArrayBuffer(analyser.frequencyBinCount)
        );
      } catch {
        webAudioDisabledRef.current = true;
      }
    }

    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume().catch(() => {
        // Autoplay policy will resume on next explicit user gesture
      });
    }
  };

  // Bootstrap persisted desktop login status, liked IDs, and disk playback memory once on mount
  useEffect(() => {
    let active = true;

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

      // Concurrently inspect both QQ Music & NetEase Cloud Music sessions and pull isolated liked pools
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
            .catch(() => {
              // Keep existing QQ likedIds if library fetch fails transiently
            })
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
            .catch(() => {
              // Keep existing NetEase likedIds if library fetch fails transiently
            })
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

  // Sync live track title & play/pause state to Windows system tray tooltip & menu
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void trayUpdateState(
      currentSong?.title ?? null,
      currentSong?.artistText ?? null,
      isPlaying
    );
  }, [currentSong?.title, currentSong?.artistText, isPlaying]);

  // Listen to native Tauri tray commands & graceful exit flush handshake
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let mounted = true;

    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const off = await listen<string>('tray-action', async (event) => {
          const action = event.payload;
          const store = usePlayerStore.getState();
          if (action === 'toggle-play') {
            store.togglePlay();
          } else if (action === 'prev') {
            store.prevTrack();
          } else if (action === 'next') {
            store.nextTrack(true);
          } else if (action === 'window-hidden') {
            await persistPlaybackSessionNow(true);
          } else if (action === 'prepare-quit') {
            await persistPlaybackSessionNow(true);
            await appExitNow();
          }
        });
        if (mounted) {
          unlisten = off;
        } else {
          off();
        }
      } catch {
        // ignore if event bridge unavailable
      }
    })();

    return () => {
      mounted = false;
      unlisten?.();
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
      if (document.visibilityState === 'hidden') {
        flushListeningStatsPending();
        listeningStats.flush();
        void persistPlaybackSessionNow(true);
      }
    };

    window.addEventListener('pagehide', flushSync);
    window.addEventListener('beforeunload', flushSync);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('pagehide', flushSync);
      window.removeEventListener('beforeunload', flushSync);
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

  // Automatically fetch word-by-word QRC/YRC/AMLL/LRC lyrics whenever currentSong changes
  // Routes by song.platform ?? 'qq' and locks the single resolved result (zero mid-play jump)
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

  // Low-priority background prefetch of next & previous queue track lyrics 1.5s after playback starts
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
        const { queue, queueIndex, playMode, playHistory } = state;
        const activeSong = state.currentSong;
        if (!activeSong || queue.length <= 1) return;

        const isSame = (a: typeof activeSong, b: typeof activeSong) =>
          isSameTrack(a, b);

        let idx = queueIndex;
        if (idx < 0 || idx >= queue.length || !isSame(queue[idx], activeSong)) {
          idx = queue.findIndex((item) => isSame(item, activeSong));
        }
        if (idx < 0) return;

        const nextSong =
          playMode === 'sequence'
            ? idx + 1 < queue.length
              ? queue[idx + 1]
              : null
            : queue[(idx + 1) % queue.length];

        const prevSong =
          playMode === 'shuffle' && playHistory.length > 0
            ? playHistory[playHistory.length - 1]
            : playMode === 'sequence'
              ? idx > 0
                ? queue[idx - 1]
                : null
              : queue[(idx - 1 + queue.length) % queue.length];

        const targets: Array<{ id: number; mid: string; platform: MusicPlatform }> = [];
        for (const candidate of [nextSong, prevSong]) {
          if (!candidate || isSame(candidate, activeSong)) continue;
          const candPlatform = resolvePlatform(candidate.platform);
          if (
            targets.some(
              (t) =>
                t.platform === candPlatform &&
                ((Boolean(t.mid) && t.mid === candidate.mid) ||
                  (t.id > 0 && t.id === candidate.id))
            )
          ) {
            continue;
          }
          targets.push({
            id: candidate.id,
            mid: candidate.mid,
            platform: candPlatform,
          });
        }

        if (targets.length === 0) return;
        void lyricPrefetch(targets[0].id, targets[0].mid, targets[0].platform);

        if (targets.length > 1) {
          secondaryTimer = window.setTimeout(() => {
            if (!cancelled) {
              void lyricPrefetch(
                targets[1].id,
                targets[1].mid,
                targets[1].platform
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

  // Clear stale <audio> source immediately if currentSong changes while paused
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!currentSong) {
      loadSeqRef.current++;
      loadingKeyRef.current = null;
      streamRecoveryRef.current = {
        songKey: '',
        attempts: 0,
        effectiveQuality: usePlayerStore.getState().quality,
        inFlight: false,
      };
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      loadedSongMidRef.current = null;
      loadedQualityRef.current = null;
      playbackClock.currentTimeMs = 0;
      playbackClock.fftEnergy = 0;
      playbackClock.isPlaying = false;
      return;
    }

    const currentSongKey = getSongUniqueKey(currentSong);
    if (streamRecoveryRef.current.songKey !== currentSongKey) {
      streamRecoveryRef.current = {
        songKey: currentSongKey,
        attempts: 0,
        effectiveQuality: usePlayerStore.getState().quality,
        inFlight: false,
      };
    }

    if (
      loadedSongMidRef.current !== null &&
      loadedSongMidRef.current !== currentSongKey &&
      !usePlayerStore.getState().isPlaying
    ) {
      loadSeqRef.current++;
      loadingKeyRef.current = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      loadedSongMidRef.current = null;
      loadedQualityRef.current = null;
    }
  }, [currentSong?.id, currentSong?.mid, currentSong?.platform]);

  // Unified stream loader + transparent automatic retry & quality fallback helper
  const attemptAutomaticRecovery = (
    expectedSeq: number,
    playError: unknown
  ): boolean => {
    const el = audioRef.current;
    const state = usePlayerStore.getState();
    const song = state.currentSong;
    if (!el || !song || !state.isPlaying) return false;
    if (expectedSeq !== loadSeqRef.current) return false;

    const songKey = getSongUniqueKey(song);
    const rec = streamRecoveryRef.current;
    if (rec.songKey !== songKey) {
      rec.songKey = songKey;
      rec.attempts = 0;
      rec.effectiveQuality = state.quality;
      rec.inFlight = false;
    }
    if (rec.inFlight) {
      return true;
    }

    const resumeMs = Math.max(
      0,
      Math.round(
        (Number.isFinite(el.currentTime) && el.currentTime > 0
          ? el.currentTime * 1000
          : playbackClock.currentTimeMs) ||
          state.currentTimeMs ||
          0
      )
    );

    // Attempt 1: refresh stream URL (fresh vkey + healthy CDN node) at same quality.
    // Attempt 2: transparently step down one quality tier (sq -> hq -> std) without altering saved preference.
    let nextQuality: PlayQuality | null = null;
    if (rec.attempts === 0) {
      nextQuality = rec.effectiveQuality;
    } else if (rec.attempts === 1) {
      nextQuality = getNextLowerQuality(rec.effectiveQuality);
    }

    if (nextQuality !== null) {
      rec.attempts += 1;
      rec.effectiveQuality = nextQuality;
      rec.inFlight = true;
      loadedSongMidRef.current = null;
      loadedQualityRef.current = null;
      loadingKeyRef.current = null;
      startStreamLoadRef.current(song, nextQuality, resumeMs, true);
      return true;
    }

    // All automatic retries exhausted: clear loaded refs so clicking Play re-fetches fresh URL
    rec.inFlight = false;
    loadedSongMidRef.current = null;
    loadedQualityRef.current = null;
    loadingKeyRef.current = null;
    state.setIsLoadingAudio(false);
    state.setIsPlaying(false);
    state.setAudioError(describePlaybackFailure(el, playError, state.actualQuality));
    return false;
  };

  startStreamLoadRef.current = (
    song: Song,
    targetQuality: PlayQuality,
    resumePositionMs: number,
    isRecovery: boolean
  ) => {
    const audio = audioRef.current;
    if (!audio) return;

    const songPlatform = resolvePlatform(song.platform);
    const currentSongKey = getSongUniqueKey(song);
    const requestKey = `${currentSongKey}:${targetQuality}:${isRecovery ? streamRecoveryRef.current.attempts : 0}`;
    loadingKeyRef.current = requestKey;

    const store = usePlayerStore.getState();
    const seq = ++loadSeqRef.current;
    store.setIsLoadingAudio(true);
    if (!isRecovery) {
      store.setAudioError(null);
      streamRecoveryRef.current = {
        songKey: currentSongKey,
        attempts: 0,
        effectiveQuality: targetQuality,
        inFlight: false,
      };
    }

    streamGetPlayUrl(song.mid, song.mediaMid, targetQuality, songPlatform)
      .then((result) => {
        if (seq !== loadSeqRef.current) return;
        loadingKeyRef.current = null;
        streamRecoveryRef.current.inFlight = false;
        const el = audioRef.current;
        if (!el) return;

        if (!result.url) {
          loadedSongMidRef.current = null;
          loadedQualityRef.current = null;
          usePlayerStore.getState().setIsLoadingAudio(false);
          usePlayerStore.getState().setIsPlaying(false);
          usePlayerStore
            .getState()
            .setAudioError('当前曲目暂无可用音源，请确认已登录有效账号或切换音质');
          return;
        }

        loadedSongMidRef.current = currentSongKey;
        // Record user's requested quality so the effect does not re-trigger on a temporary fallback tier
        loadedQualityRef.current = usePlayerStore.getState().quality;

        const label = formatQualityLabel(result.quality, result.format);
        usePlayerStore
          .getState()
          .setActualQuality(result.isPreview ? `${label} · 试听` : label);

        if (pendingSeekMsRef.current === null) {
          pendingSeekMsRef.current = resumePositionMs;
        }

        el.crossOrigin = 'anonymous';
        el.src = result.url;
        el.load();

        if (usePlayerStore.getState().isPlaying) {
          ensureAudioGraph();
          void el
            .play()
            .then(() => {
              if (seq !== loadSeqRef.current) return;
              usePlayerStore.getState().setIsLoadingAudio(false);
            })
            .catch((err: unknown) => {
              if (seq !== loadSeqRef.current) return;
              const name = err instanceof Error ? err.name : '';
              if (name === 'AbortError') return;
              if (name === 'NotAllowedError') {
                usePlayerStore.getState().setIsLoadingAudio(false);
                usePlayerStore.getState().setIsPlaying(false);
                return;
              }
              attemptAutomaticRecovery(seq, err);
            });
        } else {
          usePlayerStore.getState().setIsLoadingAudio(false);
        }
      })
      .catch((err: unknown) => {
        if (seq !== loadSeqRef.current) return;
        loadingKeyRef.current = null;
        streamRecoveryRef.current.inFlight = false;
        loadedSongMidRef.current = null;
        loadedQualityRef.current = null;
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

  // Resolve fresh stream URL lazily when playback is active (or when switching quality on a loaded track)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentSong) return;

    const currentSongKey = getSongUniqueKey(currentSong);

    const isQualitySwitch =
      loadedSongMidRef.current === currentSongKey &&
      loadedQualityRef.current !== null &&
      loadedQualityRef.current !== quality;

    const alreadyLoaded =
      loadedSongMidRef.current === currentSongKey &&
      loadedQualityRef.current === quality &&
      Boolean(audio.src);

    // On cold launch (isPlaying === false) with no active stream loaded yet, stay idle until
    // user clicks Play so restored position is preserved & stream URL is resolved fresh!
    if (!isPlaying && !isQualitySwitch) {
      return;
    }

    if (alreadyLoaded) {
      return;
    }

    if (streamRecoveryRef.current.inFlight && streamRecoveryRef.current.songKey === currentSongKey && !isQualitySwitch) {
      return;
    }

    const requestKey = `${currentSongKey}:${quality}:0`;
    if (loadingKeyRef.current === requestKey) {
      return;
    }

    userInteractedPlaybackRef.current = true;

    const store = usePlayerStore.getState();
    const resumePositionMs = isQualitySwitch
      ? Math.max(0, Math.round(audio.currentTime * 1000))
      : Math.max(
          0,
          Math.round(playbackClock.currentTimeMs || store.currentTimeMs || 0)
        );

    startStreamLoadRef.current(currentSong, quality, resumePositionMs, false);
  }, [currentSong?.id, currentSong?.mid, currentSong?.mediaMid, currentSong?.platform, quality, isPlaying]);

  // React to play / pause state toggles for already-loaded streams
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentSong) return;

    playbackClock.isPlaying = isPlaying;
    const currentSongKey = getSongUniqueKey(currentSong);

    if (isPlaying) {
      userInteractedPlaybackRef.current = true;
      ensureAudioGraph();
      if (
        loadedSongMidRef.current === currentSongKey &&
        audio.src &&
        audio.paused
      ) {
        const seq = loadSeqRef.current;
        void audio.play().catch((err: unknown) => {
          if (seq !== loadSeqRef.current) return;
          const name = err instanceof Error ? err.name : '';
          if (name === 'AbortError') return;
          if (name === 'NotAllowedError') {
            usePlayerStore.getState().setIsPlaying(false);
            return;
          }
          attemptAutomaticRecovery(seq, err);
        });
      }
    } else {
      if (!audio.paused) {
        audio.pause();
      }
    }
  }, [isPlaying, currentSong?.id, currentSong?.mid, currentSong?.platform]);

  // Sync volume & mute state
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = isMuted;
    audio.volume = isMuted ? 0 : Math.max(0, Math.min(1, volume));
  }, [volume, isMuted]);

  // Sleep timer countdown with gentle 5-second audio fade-out before pausing
  useEffect(() => {
    if (!sleepTimerEndAt) {
      audioStudio.setSleepFadeFactor(1);
      const audio = audioRef.current;
      if (audio) {
        const state = usePlayerStore.getState();
        audio.volume = state.isMuted
          ? 0
          : Math.max(0, Math.min(1, state.volume));
      }
      return;
    }

    const FADE_WINDOW_MS = 5000;
    const timer = window.setInterval(() => {
      const state = usePlayerStore.getState();
      const endAt = state.sleepTimerEndAt;
      if (!endAt) return;

      const remaining = endAt - Date.now();
      const audio = audioRef.current;
      const baseVol = state.isMuted
        ? 0
        : Math.max(0, Math.min(1, state.volume));

      if (remaining <= 0) {
        state.setIsPlaying(false);
        state.clearSleepTimer();
        audioStudio.stopAllAmbient(true);
        audioStudio.setSleepFadeFactor(1);
        if (audio) {
          audio.pause();
          audio.volume = baseVol;
        }
        return;
      }

      if (remaining <= FADE_WINDOW_MS) {
        const factor = Math.max(0, Math.min(1, remaining / FADE_WINDOW_MS));
        if (audio) {
          audio.volume = baseVol * factor;
        }
        audioStudio.setSleepFadeFactor(factor);
      }
    }, 250);

    return () => {
      window.clearInterval(timer);
    };
  }, [sleepTimerEndAt]);

  // Handle explicit seek requests from ProgressScrubber / LyricRenderer / keyboard shortcuts
  useEffect(() => {
    if (seekRequestMs === null) return;
    const audio = audioRef.current;
    if (!audio) return;

    const targetSec = Math.max(0, seekRequestMs / 1000);
    if (audio.src && audio.readyState >= 1) {
      const clampedSec =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? Math.min(targetSec, Math.max(0, audio.duration - 0.05))
          : targetSec;
      try {
        audio.currentTime = clampedSec;
      } catch {
        pendingSeekMsRef.current = seekRequestMs;
      }
      playbackClock.currentTimeMs = Math.round(clampedSec * 1000);
      if (usePlayerStore.getState().isPlaying && audio.paused) {
        ensureAudioGraph();
        void audio.play().catch(() => {});
      }
    } else {
      pendingSeekMsRef.current = seekRequestMs;
      playbackClock.currentTimeMs = Math.max(0, Math.round(seekRequestMs));
    }

    usePlayerStore.getState().clearSeekRequest();
  }, [seekNonce, seekRequestMs]);

  // Bind native <audio> lifecycle events (ended, loadedmetadata, buffering, error)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        const ms = Math.round(audio.duration * 1000);
        usePlayerStore.getState().setDurationMs(ms);
      }

      if (pendingSeekMsRef.current !== null) {
        const seekSec = Math.max(0, pendingSeekMsRef.current / 1000);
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
          // ignore if stream disallows seek before buffer
        }
        pendingSeekMsRef.current = null;
      }
    };

    const onCanPlay = () => {
      usePlayerStore.getState().setIsLoadingAudio(false);
    };

    const onWaiting = () => {
      if (usePlayerStore.getState().isPlaying) {
        usePlayerStore.getState().setIsLoadingAudio(true);
      }
    };

    const onPlaying = () => {
      streamRecoveryRef.current.attempts = 0;
      streamRecoveryRef.current.inFlight = false;
      usePlayerStore.getState().setIsLoadingAudio(false);
      usePlayerStore.getState().setAudioError(null);
    };

    const onEnded = () => {
      flushListeningStatsPending();
      statsSessionListenedMsRef.current = 0;
      statsSessionCountedRef.current = false;
      const state = usePlayerStore.getState();
      if (state.sleepTimerAfterCurrent) {
        state.clearSleepTimer();
        state.setIsPlaying(false);
        audioStudio.stopAllAmbient();
        return;
      }
      if (state.playMode === 'single') {
        audio.currentTime = 0;
        playbackClock.currentTimeMs = 0;
        state.setCurrentTimeMs(0);
        void audio.play().catch(() => {
          state.setIsPlaying(false);
        });
        return;
      }
      state.nextTrack(false);
    };

    const onError = () => {
      const state = usePlayerStore.getState();
      if (!audio.src || loadingKeyRef.current !== null) return;
      if (attemptAutomaticRecovery(loadSeqRef.current, null)) {
        return;
      }
      loadedSongMidRef.current = null;
      loadedQualityRef.current = null;
      state.setIsLoadingAudio(false);
      state.setIsPlaying(false);
      state.setAudioError(describePlaybackFailure(audio, null, state.actualQuality));
    };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, []);

  // 60fps requestAnimationFrame loop syncing currentTimeMs + low-band fftEnergy
  useEffect(() => {
    let rafId = 0;
    let lastPushedTimeMs = -1;
    let lastPushedEnergy = -1;

    const tick = () => {
      const audio = audioRef.current;
      const playing = Boolean(audio && !audio.paused && !audio.ended);
      playbackClock.isPlaying = playing;

      if (audio && playing) {
        const ms = Math.round(audio.currentTime * 1000);
        playbackClock.currentTimeMs = ms;

        // Real listening stats accumulation (clamped monotonic delta)
        const activeSong = usePlayerStore.getState().currentSong;
        const nowPerf = performance.now();
        if (activeSong) {
          const songKey = getSongUniqueKey(activeSong);
          if (statsSessionKeyRef.current !== songKey) {
            flushListeningStatsPending();
            statsSessionKeyRef.current = songKey;
            statsSessionListenedMsRef.current = 0;
            statsSessionCountedRef.current = false;
            statsPendingSongRef.current = activeSong;
            statsLastPerfRef.current = nowPerf;
          } else if (statsLastPerfRef.current > 0) {
            const delta = Math.max(0, Math.min(1500, nowPerf - statsLastPerfRef.current));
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
            }

            if (statsPendingMsRef.current >= 1000) {
              flushListeningStatsPending();
            }
          } else {
            statsPendingSongRef.current = activeSong;
            statsLastPerfRef.current = nowPerf;
          }
        }

        let rawEnergy = 0;
        const analyser = analyserRef.current;
        const bins = freqDataRef.current;
        if (analyser && bins) {
          analyser.getByteFrequencyData(bins);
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
        const roundedEnergy = Math.round(smoothedEnergyRef.current * 1000) / 1000;
        playbackClock.fftEnergy = roundedEnergy;

        if (
          ms !== lastPushedTimeMs ||
          Math.abs(roundedEnergy - lastPushedEnergy) >= 0.004
        ) {
          lastPushedTimeMs = ms;
          lastPushedEnergy = roundedEnergy;
          usePlayerStore.setState({
            currentTimeMs: ms,
            fftEnergy: roundedEnergy,
          });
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
          const roundedEnergy = Math.round(smoothedEnergyRef.current * 1000) / 1000;
          playbackClock.fftEnergy = roundedEnergy;
          if (
            Math.abs(roundedEnergy - lastPushedEnergy) >= 0.004 ||
            roundedEnergy === 0
          ) {
            lastPushedEnergy = roundedEnergy;
            usePlayerStore.setState({ fftEnergy: roundedEnergy });
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Clean up AudioContext & flush stats on unmount
  useEffect(() => {
    return () => {
      flushListeningStatsPending();
      listeningStats.flush();
      audioStudio.detachMusicChain();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, []);

  return (
    <audio
      ref={audioRef}
      crossOrigin="anonymous"
      preload="auto"
      playsInline
      aria-hidden="true"
      className="hidden"
    />
  );
};

export default AudioEngine;
