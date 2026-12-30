import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  ChevronDown,
  Disc3,
  FastForward,
  Heart,
  ListMusic,
  ListOrdered,
  MessageCircleHeart,
  MoreHorizontal,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Rewind,
  Shuffle,
  Sparkles,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  isSongLiked,
  playbackClock,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../../store/playerStore';
import { ProgressSectionMarkers } from '../ProgressSectionMarkers';
import {
  analyzeSongSections,
  findNearbySectionMarker,
  type SongSectionMarker,
} from '../../utils/songSections';
import {
  resolvePlatform,
  type PlayMode,
  type StageTab,
} from '../../types/music';
import { ArtistLinks } from '../ArtistLinks';
import { TextMarquee } from '../TextMarquee';
import { LyricStreamViewport } from '../LyricStreamViewport';
import { StageExtras } from '../StageExtras';
import { StageStylePicker } from '../StageStylePicker';
import { useStagePullDismiss } from '../StageReturnGestures';
import {
  StageWindowControls,
  handleStageHeaderDoubleClick,
} from '../StageWindowControls';

function formatAmllTime(ms: number, negative = false): string {
  const safe = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const min = Math.floor(safe / 60);
  const sec = safe % 60;
  return `${negative ? '-' : ''}${min}:${String(sec).padStart(2, '0')}`;
}

const AMLL_PAUSED_COVER_SCALE = 0.82;
const AMLL_PAUSED_TOP_INSET_RATIO = (1 - AMLL_PAUSED_COVER_SCALE) / 2;
const AMLL_HANDLE_PULL_ACTIVATE_PX = 6;
const AMLL_COVER_PULL_ACTIVATE_PX = 10;
const AMLL_COVER_TOP_PULL_ZONE_RATIO = 0.42;
const AMLL_COVER_SPRING = {
  type: 'spring' as const,
  stiffness: 280,
  damping: 20,
  mass: 0.95,
};

function estimateAmllCoverSize(): number {
  if (typeof window === 'undefined') return 360;
  const ideal = Math.min(window.innerHeight * 0.44, window.innerWidth * 0.34);
  return Math.max(260, Math.min(640, ideal));
}

const REPEAT_OPTIONS: Array<{
  value: Exclude<PlayMode, 'shuffle'>;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'loop', label: '列表循环', icon: Repeat },
  { value: 'single', label: '单曲循环', icon: Repeat1 },
  { value: 'sequence', label: '顺序播放', icon: ListOrdered },
];

/**
 * AMLL BouncingSlider replica: thick rounded pill track, smooth 60fps rAF fill,
 * elapsed & click-to-toggle remaining/total time labels underneath.
 */
const AmllProgressSlider = React.memo(function AmllProgressSlider() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const elapsedRef = useRef<HTMLSpanElement | null>(null);
  const rightTimeRef = useRef<HTMLButtonElement | null>(null);
  const draggingRef = useRef(false);
  const dragRatioRef = useRef(0);

  const [dragging, setDragging] = useState(false);
  const [showRemaining, setShowRemaining] = useState(true);
  const [hoverInfo, setHoverInfo] = useState<{
    ratio: number;
    timeMs: number;
  } | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<SongSectionMarker | null>(
    null
  );
  const showRemainingRef = useRef(true);

  const sectionMarkers = useMemo(
    () => analyzeSongSections(currentSong, currentLyrics, durationMs),
    [currentSong, currentLyrics, durationMs]
  );

  useEffect(() => {
    showRemainingRef.current = showRemaining;
  }, [showRemaining]);

  const paintRatio = useCallback((ratio: number, curMs: number, durMs: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${clamped.toFixed(5)})`;
    }
    if (elapsedRef.current) {
      const next = formatAmllTime(curMs, false);
      if (elapsedRef.current.textContent !== next) {
        elapsedRef.current.textContent = next;
      }
    }
    if (rightTimeRef.current) {
      const rem = Math.max(0, durMs - curMs);
      const next = showRemainingRef.current
        ? formatAmllTime(rem, true)
        : formatAmllTime(durMs, false);
      if (rightTimeRef.current.textContent !== next) {
        rightTimeRef.current.textContent = next;
      }
    }
  }, []);

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (!draggingRef.current) {
        const dur = playbackClock.durationMs || durationMs || 1;
        const cur = playbackClock.currentTimeMs;
        paintRatio(cur / dur, cur, dur);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [durationMs, paintRatio]);

  const ratioFromClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  return (
    <div className="w-full select-none">
      <div
        ref={trackRef}
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs / 1000)}
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const ratio = ratioFromClientX(e.clientX);
          const dur = playbackClock.durationMs || durationMs || 0;
          draggingRef.current = true;
          dragRatioRef.current = ratio;
          setDragging(true);
          paintRatio(ratio, ratio * dur, dur);
        }}
        onPointerMove={(e) => {
          const ratio = ratioFromClientX(e.clientX);
          const dur = playbackClock.durationMs || durationMs || 0;
          setHoverInfo({ ratio, timeMs: ratio * dur });
          if (!draggingRef.current) return;
          dragRatioRef.current = ratio;
          paintRatio(ratio, ratio * dur, dur);
        }}
        onPointerUp={(e) => {
          if (!draggingRef.current) return;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          const dur = playbackClock.durationMs || durationMs || 0;
          draggingRef.current = false;
          setDragging(false);
          seekTo(dragRatioRef.current * dur);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setDragging(false);
        }}
        onPointerLeave={() => {
          if (!draggingRef.current) setHoverInfo(null);
        }}
        onKeyDown={(e) => {
          const cur = playbackClock.currentTimeMs;
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            seekTo(cur + 5000);
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            seekTo(Math.max(0, cur - 5000));
          }
        }}
        className="group relative w-full h-6 flex items-center cursor-pointer touch-none"
      >
        {(() => {
          const activeBubble = hoveredMarker
            ? { ratio: hoveredMarker.ratio, timeMs: hoveredMarker.timeMs }
            : hoverInfo;
          const activeSection =
            hoveredMarker ??
            (activeBubble
              ? findNearbySectionMarker(sectionMarkers, activeBubble.timeMs, 3200)
              : null);
          if (!activeBubble || !activeSection) return null;
          return (
            <div
              style={{
                left: `${Math.max(10, Math.min(90, activeBubble.ratio * 100)).toFixed(2)}%`,
                transform: 'translateX(-50%)',
                backgroundColor: 'rgba(18, 22, 38, 0.92)',
              }}
              className="pointer-events-none absolute bottom-[26px] z-30 px-2.5 py-1 rounded-xl border border-white/[0.18] backdrop-blur-xl text-[11px] font-medium text-white/95 tabular-nums shadow-lg"
            >
              <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                <span
                  className={`inline-flex items-center gap-1 font-semibold ${
                    activeSection.kind === 'bridge'
                      ? 'text-sky-300'
                      : 'text-rose-300'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${
                      activeSection.kind === 'bridge'
                        ? 'bg-sky-300'
                        : 'bg-rose-300'
                    }`}
                  />
                  <span>{activeSection.label}</span>
                </span>
                <span>{formatAmllTime(activeBubble.timeMs, false)}</span>
              </div>
              {activeSection.previewText && (
                <p className="mt-0.5 max-w-[190px] truncate text-center text-[10px] font-normal text-white/55">
                  {activeSection.previewText}
                </p>
              )}
            </div>
          );
        })()}

        <div
          style={{
            height: dragging
              ? 'calc(var(--amll-ui, 16px) * 0.62)'
              : 'calc(var(--amll-ui, 16px) * 0.44)',
          }}
          className="w-full rounded-full bg-white/[0.22] overflow-hidden transition-[height] duration-200 ease-lyric group-hover:!h-[calc(var(--amll-ui,16px)*0.56)]"
        >
          <div
            ref={fillRef}
            style={{
              transformOrigin: 'left center',
              transform: 'scaleX(0)',
            }}
            className="w-full h-full bg-white/[0.78] rounded-full will-change-transform"
          />
        </div>

        <ProgressSectionMarkers
          markers={sectionMarkers}
          stageTheme
          onSeekToMarker={(m) => seekTo(m.timeMs)}
          onHoverMarker={setHoveredMarker}
        />
      </div>

      <div
        style={{ fontSize: 'calc(var(--amll-ui, 16px) * 0.72)' }}
        className="flex items-center justify-between mt-[0.25em] font-medium text-white/50 tabular-nums"
      >
        <span ref={elapsedRef}>0:00</span>
        <button
          type="button"
          onClick={() => setShowRemaining((v) => !v)}
          title={showRemaining ? '切换显示总时长' : '切换显示剩余时间'}
          ref={rightTimeRef}
          className="hover:text-white/80 transition-colors"
        >
          -{formatAmllTime(durationMs, false)}
        </button>
      </div>
    </div>
  );
});

/**
 * Apple Music / AMLL horizontal frosted pill volume bar below the 5 media controls.
 * Supports pointer drag, exact ±1% mouse wheel precision (matching PlayerBar & LyricsStage),
 * click-to-mute, keyboard arrows, and floating % HUD badge.
 */
const AmllVolumeSlider = React.memo(function AmllVolumeSlider() {
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const hudTimerRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [wheelHudVisible, setWheelHudVisible] = useState(false);

  const effectiveVol = isMuted ? 0 : Math.max(0, Math.min(1, volume));
  const pct = Math.round(effectiveVol * 100);

  const showWheelHudTemporarily = useCallback((durationMs = 1050) => {
    setWheelHudVisible(true);
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
    }
    hudTimerRef.current = window.setTimeout(() => {
      setWheelHudVisible(false);
      hudTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current);
      }
    };
  }, []);

  // Native non-passive wheel listener: exact ±1% per wheel notch
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const state = usePlayerStore.getState();
      const currentPct = state.isMuted ? 0 : Math.round(state.volume * 100);
      const step = e.deltaY < 0 ? 1 : -1;
      const nextPct = Math.max(0, Math.min(100, currentPct + step));
      state.setVolume(nextPct / 100);
      showWheelHudTemporarily(1050);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [showWheelHudTemporarily]);

  const applyFromClientX = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      setVolume(Math.round(ratio * 100) / 100);
    },
    [setVolume]
  );

  return (
    <div
      ref={wrapRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        if (!draggingRef.current) setHovered(false);
      }}
      className="relative flex items-center gap-[0.65em] w-full px-0.5 select-none"
    >
      <button
        type="button"
        onClick={toggleMute}
        aria-label={effectiveVol === 0 ? '取消静音' : '静音'}
        title={effectiveVol === 0 ? '取消静音' : '静音'}
        style={{
          width: 'calc(var(--amll-ui, 16px) * 1.8)',
          height: 'calc(var(--amll-ui, 16px) * 1.8)',
        }}
        className="btn-press rounded-full inline-flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.1] shrink-0 transition-colors"
      >
        {effectiveVol === 0 ? (
          <VolumeX
            style={{
              width: 'calc(var(--amll-ui, 16px) * 0.96)',
              height: 'calc(var(--amll-ui, 16px) * 0.96)',
            }}
          />
        ) : (
          <Volume1
            style={{
              width: 'calc(var(--amll-ui, 16px) * 0.96)',
              height: 'calc(var(--amll-ui, 16px) * 0.96)',
            }}
          />
        )}
      </button>

      <div
        ref={trackRef}
        role="slider"
        aria-label="音量"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          setDragging(true);
          applyFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          applyFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          if (!draggingRef.current) return;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          draggingRef.current = false;
          setDragging(false);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setDragging(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            setVolume(Math.min(1, effectiveVol + 0.05));
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            setVolume(Math.max(0, effectiveVol - 0.05));
          }
        }}
        style={{ height: 'calc(var(--amll-ui, 16px) * 1.55)' }}
        className="group relative flex-1 flex items-center cursor-pointer touch-none"
      >
        <div
          style={{
            height: dragging
              ? 'calc(var(--amll-ui, 16px) * 0.56)'
              : 'calc(var(--amll-ui, 16px) * 0.40)',
          }}
          className="w-full rounded-full bg-white/[0.2] overflow-hidden transition-[height] duration-200 ease-lyric group-hover:!h-[calc(var(--amll-ui,16px)*0.52)]"
        >
          <div
            style={{
              width: `${pct}%`,
            }}
            className="h-full bg-white/[0.78] rounded-full transition-[width] duration-75"
          />
        </div>

        {(dragging || hovered || wheelHudVisible) && (
          <span
            style={{
              left: `${Math.max(8, Math.min(92, pct))}%`,
              transform: 'translateX(-50%)',
              backgroundColor: 'rgba(18, 22, 38, 0.9)',
              fontSize: 'calc(var(--amll-ui, 16px) * 0.68)',
            }}
            className="pointer-events-none absolute -top-7 px-2 py-0.5 rounded-lg border border-white/[0.15] font-medium text-white/95 tabular-nums shadow-md"
          >
            {pct}%
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={() => setVolume(Math.min(1, effectiveVol + 0.1))}
        aria-label="增大音量"
        title={`当前音量 ${pct}%`}
        style={{
          width: 'calc(var(--amll-ui, 16px) * 1.8)',
          height: 'calc(var(--amll-ui, 16px) * 1.8)',
        }}
        className="btn-press rounded-full inline-flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.1] shrink-0 transition-colors"
      >
        <Volume2
          style={{
            width: 'calc(var(--amll-ui, 16px) * 0.96)',
            height: 'calc(var(--amll-ui, 16px) * 0.96)',
          }}
        />
      </button>
    </div>
  );
});

/**
 * Fullscreen Apple Music / AMLL Stage (Figure 2 faithful replica based on
 * amll-dev/applemusic-like-lyrics PrebuiltLyricPlayer horizontal layout).
 */
export function AppleAmllStage() {
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const stageTab = usePlayerStore((s) => s.stageTab);
  const setStageTab = usePlayerStore((s) => s.setStageTab);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const playMode = usePlayerStore((s) => s.playMode);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const toggleShowTrans = usePlayerStore((s) => s.toggleShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const toggleShowRoma = usePlayerStore((s) => s.toggleShowRoma);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const toggleDepthBlur = usePlayerStore((s) => s.toggleDepthBlur);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);

  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);

  const canOpenCurrentAlbum = Boolean(
    currentSong &&
      (currentSong.album?.mid?.trim() ||
        (currentSong.album?.id && currentSong.album.id > 0) ||
        currentSong.album?.name?.trim())
  );

  const handleOpenCurrentAlbum = () => {
    if (!currentSong) return;
    const songPlatform = resolvePlatform(currentSong.platform);
    const albumMid = currentSong.album?.mid?.trim();
    const albumId = currentSong.album?.id;
    const albumName = currentSong.album?.name?.trim();
    setMenuOpen(false);
    if (albumMid) {
      openPlaylist(`album:${albumMid}`, songPlatform);
      return;
    }
    if (albumId && albumId > 0) {
      openPlaylist(`album:${albumId}`, songPlatform);
      return;
    }
    if (albumName) {
      navigateSearch(albumName);
    }
  };

  const [menuOpen, setMenuOpen] = useState(false);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const repeatRef = useRef<HTMLDivElement | null>(null);
  const coverBoxRef = useRef<HTMLDivElement | null>(null);
  const [coverBoxHeight, setCoverBoxHeight] = useState<number>(estimateAmllCoverSize);
  const pullDismiss = useStagePullDismiss();
  const pullDismissRef = useRef(pullDismiss);
  const suppressHandleClickUntilRef = useRef(0);
  const suppressCoverClickUntilRef = useRef(0);
  const activePullCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    pullDismissRef.current = pullDismiss;
  }, [pullDismiss]);

  useEffect(() => {
    return () => {
      activePullCleanupRef.current?.();
      activePullCleanupRef.current = null;
    };
  }, []);

  const beginPullGesture = useCallback(
    (e: React.PointerEvent<HTMLElement>, source: 'handle' | 'cover') => {
      if (e.button !== 0 || !pullDismissRef.current) return;

      if (source === 'cover') {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.height <= 0) return;
        const localY = e.clientY - rect.top;
        if (localY > rect.height * AMLL_COVER_TOP_PULL_ZONE_RATIO) {
          return;
        }
      }

      activePullCleanupRef.current?.();

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const activatePx =
        source === 'handle'
          ? AMLL_HANDLE_PULL_ACTIVATE_PX
          : AMLL_COVER_PULL_ACTIVATE_PX;

      let activated = false;
      const samples: Array<{ y: number; t: number }> = [
        { y: startY, t: performance.now() },
      ];

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        if (activePullCleanupRef.current === cleanup) {
          activePullCleanupRef.current = null;
        }
      };

      const suppressOwnClick = () => {
        const until = performance.now() + 140;
        if (source === 'handle') {
          suppressHandleClickUntilRef.current = until;
        } else {
          suppressCoverClickUntilRef.current = until;
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const now = performance.now();

        if (!activated) {
          if (dy < -14 || (Math.abs(dx) > 16 && dy < activatePx)) {
            cleanup();
            return;
          }
          if (dy >= activatePx && dy > Math.abs(dx) * 1.15) {
            activated = true;
            suppressOwnClick();
          } else {
            return;
          }
        }

        samples.push({ y: ev.clientY, t: now });
        while (samples.length > 2 && now - samples[0].t > 120) {
          samples.shift();
        }
        pullDismissRef.current?.updatePull(dy);
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!activated) return;
        suppressOwnClick();
        const now = performance.now();
        const dy = ev.clientY - startY;
        const refSample = samples[0] ?? { y: startY, t: now - 16 };
        const dtMs = Math.max(8, now - refSample.t);
        const velocityPxPerSec = ((ev.clientY - refSample.y) / dtMs) * 1000;
        pullDismissRef.current?.finishPull(dy, velocityPxPerSec);
      };

      const onPointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!activated) return;
        suppressOwnClick();
        pullDismissRef.current?.cancelPull();
      };

      activePullCleanupRef.current = () => {
        cleanup();
        if (activated) {
          pullDismissRef.current?.cancelPull();
        }
      };

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    },
    []
  );

  const handleGrabBarClick = useCallback(() => {
    if (performance.now() < suppressHandleClickUntilRef.current) {
      suppressHandleClickUntilRef.current = 0;
      return;
    }
    setLyricsOpen(false);
  }, [setLyricsOpen]);

  const handleCoverClick = useCallback(() => {
    if (performance.now() < suppressCoverClickUntilRef.current) {
      suppressCoverClickUntilRef.current = 0;
      return;
    }
    togglePlay();
  }, [togglePlay]);

  useLayoutEffect(() => {
    if (stageTab !== 'playing') return;
    const el = coverBoxRef.current;
    if (!el) return;

    const syncHeight = () => {
      const next = el.getBoundingClientRect().height;
      if (next > 0) {
        setCoverBoxHeight((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
      }
    };

    syncHeight();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncHeight);
      return () => window.removeEventListener('resize', syncHeight);
    }

    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect?.height ?? el.getBoundingClientRect().height;
      if (measured > 0) {
        setCoverBoxHeight((prev) => (Math.abs(prev - measured) > 0.5 ? measured : prev));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [stageTab]);

  const pausedHandleOffsetPx = Math.round(coverBoxHeight * AMLL_PAUSED_TOP_INSET_RATIO * 100) / 100;

  useEffect(() => {
    if (!menuOpen && !repeatOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (repeatOpen && repeatRef.current && !repeatRef.current.contains(e.target as Node)) {
        setRepeatOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpen, repeatOpen]);

  const RepeatIcon =
    playMode === 'single'
      ? Repeat1
      : playMode === 'sequence'
        ? ListOrdered
        : Repeat;

  return (
    <div className="relative z-10 w-full h-full flex flex-col overflow-hidden">
      {/* Full-Width Transparent Draggable Window Top Bar (h-[48px], double-click to maximize/restore) */}
      <header
        data-tauri-drag-region
        onDoubleClick={handleStageHeaderDoubleClick}
        className="group/winbar pointer-events-auto absolute top-0 inset-x-0 z-30 flex h-[48px] w-full items-center justify-between px-5 select-none"
      >
        {stageTab !== 'playing' && (
          <div className="flex items-center shrink-0" data-tauri-drag-region="false">
            <button
              type="button"
              onClick={() => setStageTab('playing')}
              className="btn-press inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-white text-[#141418] text-[12px] font-semibold shadow-[0_6px_20px_rgba(0,0,0,0.28)]"
            >
              <span>返回歌词</span>
            </button>
          </div>
        )}

        {/* Flexible full-height window drag spacer */}
        <div className="flex-1 h-full min-w-[24px]" data-tauri-drag-region />

        {/* Right: Style Picker + Collapse Stage + Subtle Divider + Window Controls (— □ ×) */}
        <div
          data-tauri-drag-region="false"
          className="flex items-center shrink-0 opacity-55 group-hover/winbar:opacity-100 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200"
        >
          <div className="flex items-center gap-2">
            <StageStylePicker placement="bottom-right" variant="floating" />
            <button
              type="button"
              onClick={() => setLyricsOpen(false)}
              aria-label="收起播放页"
              title="收起播放页 (Esc)"
              className="btn-press inline-flex items-center justify-center w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.14] backdrop-blur-xl text-white/85 hover:text-white transition-colors"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>

          <StageWindowControls inheritOpacity />
        </div>
      </header>

      {stageTab !== 'playing' ? (
        <div className="flex-1 min-h-0 pt-14 pb-6">
          <StageExtras tab={stageTab} />
        </div>
      ) : (
        /* AMLL PrebuiltLyricPlayer Horizontal Grid: 44% Adaptive Left Info/Controls + 56% Full-Width Right Lyrics */
        <div className="w-full h-full grid grid-cols-1 md:grid-cols-[0.44fr_0.56fr] items-center min-h-0 px-[clamp(24px,4vw,80px)] gap-x-[clamp(20px,3vw,64px)]">
          {/* Left Column: Proportional AMLL panel (`min(44vh, 34vw)`, scales cleanly up to 2K/4K) */}
          <div className="flex flex-col items-center justify-center py-5 min-w-0">
            <div
              data-stage-no-dblclick="true"
              style={
                {
                  width: 'clamp(260px, min(44vh, 34vw), 640px)',
                  '--amll-ui': 'clamp(14px, min(1.85vh, 1.25vw), 25px)',
                  fontSize: 'var(--amll-ui)',
                } as React.CSSProperties
              }
              className="max-w-full flex flex-col"
            >
              {/* AMLL ControlThumb Handle Bar — springs in lockstep with paused cover top edge */}
              <motion.div
                initial={false}
                animate={{ y: isPlaying ? 0 : pausedHandleOffsetPx }}
                transition={AMLL_COVER_SPRING}
                style={{
                  marginBottom: 'max(2px, calc(var(--amll-ui) * 0.95 - 11px))',
                }}
                className="relative z-20 flex justify-center will-change-transform"
              >
                <button
                  type="button"
                  onPointerDown={(e) => beginPullGesture(e, 'handle')}
                  onClick={handleGrabBarClick}
                  aria-label="点击或向下拖拽收起歌词舞台"
                  title="点击或向下轻拽返回主界面"
                  data-amll-grab-handle="true"
                  style={{
                    width: 'max(96px, calc(var(--amll-ui) * 4.2))',
                    height: '28px',
                  }}
                  className="group inline-flex items-center justify-center rounded-full cursor-grab active:cursor-grabbing touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 'calc(var(--amll-ui) * 2.5)',
                      height: 'calc(var(--amll-ui) * 0.3)',
                    }}
                    className={`block rounded-full transition-[background-color,transform,box-shadow] duration-150 ${
                      pullDismiss?.readyToDismiss
                        ? 'bg-white scale-x-[1.16] shadow-[0_0_12px_rgba(255,255,255,0.65)]'
                        : pullDismiss?.isPulling
                          ? 'bg-white/[0.82] scale-x-[1.1]'
                          : 'bg-white/[0.34] group-hover:bg-white/[0.64] group-hover:scale-x-[1.06] group-active:scale-95'
                    }`}
                  />
                </button>
              </motion.div>

              {/* AMLL Square Cover: Full size when playing, gently smaller when paused — genuine tactile spring */}
              <div
                ref={coverBoxRef}
                className="relative z-10 w-full aspect-square mb-[1.2em]"
              >
                <motion.div
                  animate={{
                    scale: isPlaying ? 1 : AMLL_PAUSED_COVER_SCALE,
                    boxShadow: isPlaying
                      ? '0 28px 66px rgba(0,0,0,0.44), 0 8px 22px rgba(0,0,0,0.26)'
                      : '0 12px 30px rgba(0,0,0,0.28), 0 4px 12px rgba(0,0,0,0.18)',
                  }}
                  transition={AMLL_COVER_SPRING}
                  onPointerDown={(e) => beginPullGesture(e, 'cover')}
                  onClick={handleCoverClick}
                  role="button"
                  tabIndex={0}
                  data-cover-playing={isPlaying ? 'true' : 'false'}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      togglePlay();
                    }
                  }}
                  aria-label={isPlaying ? '暂停播放' : '开始播放'}
                  style={{ borderRadius: 'max(14px, 4%)' }}
                  className="relative w-full h-full overflow-hidden ring-1 ring-white/[0.14] cursor-pointer will-change-transform"
                >
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={currentSong?.mid || currentSong?.coverUrl || 'empty-cover'}
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.93, transition: { duration: 0.14 } }}
                      transition={{
                        type: 'spring',
                        stiffness: 270,
                        damping: 22,
                        mass: 0.85,
                      }}
                      className="w-full h-full"
                    >
                      {currentSong?.coverUrl ? (
                        <img
                          src={currentSong.coverUrl}
                          alt={currentSong.title}
                          className="w-full h-full object-cover select-none"
                          draggable={false}
                        />
                      ) : (
                        <div className="w-full h-full bg-white/[0.1] flex items-center justify-center">
                          <Disc3 className="w-16 h-16 text-white/35" />
                        </div>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </motion.div>
              </div>

              {/* AMLL MusicInfo + Dedicated Artist Row (up to 6 + popover) & Album Marquee Row + Circular More MenuButton */}
              <div className="mb-[0.88em] min-w-0">
                <div className="flex items-center justify-between gap-[0.75em] min-w-0">
                  <div className="flex-1 min-w-0">
                    <TextMarquee
                      resetKey={`${currentSong?.mid || currentSong?.id || 'empty'}:title:${currentSong?.title || ''}`}
                      className="w-full"
                      fadeWidth={18}
                    >
                      <h1
                        title={currentSong?.title}
                        style={{ fontSize: 'calc(var(--amll-ui) * 1.24)' }}
                        className="font-semibold text-white/95 leading-snug whitespace-nowrap"
                      >
                        {currentSong?.title ?? '未在播放'}
                      </h1>
                    </TextMarquee>
                  </div>

                  {/* Circular ··· Action Menu */}
                  <div ref={menuRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setMenuOpen((v) => !v)}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    aria-label="更多操作"
                    title="更多操作与视图"
                    style={{
                      width: 'calc(var(--amll-ui) * 2.05)',
                      height: 'calc(var(--amll-ui) * 2.05)',
                    }}
                    className="btn-press rounded-full bg-white/[0.14] hover:bg-white/[0.24] inline-flex items-center justify-center text-white/90"
                  >
                    <MoreHorizontal
                      style={{
                        width: 'calc(var(--amll-ui) * 1.05)',
                        height: 'calc(var(--amll-ui) * 1.05)',
                      }}
                    />
                  </button>

                  <AnimatePresence>
                    {menuOpen && (
                      <motion.div
                        key="amll-more-menu"
                        role="menu"
                        initial={{ opacity: 0, scale: 0.92, y: 6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.94, y: 4 }}
                        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                        style={{
                          transformOrigin: 'bottom right',
                          backgroundColor: 'rgba(18, 22, 36, 0.94)',
                        }}
                        className="absolute bottom-[calc(100%+10px)] right-0 z-50 w-52 p-1.5 rounded-2xl border border-white/[0.16] backdrop-blur-3xl shadow-[0_18px_48px_rgba(0,0,0,0.55)] text-white"
                      >
                        {currentSong && (
                          <button
                            type="button"
                            onClick={() => {
                              void toggleLike(currentSong);
                              setMenuOpen(false);
                            }}
                            className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] hover:bg-white/[0.1]"
                          >
                            <span>{isLiked ? '取消喜欢' : '添加到我喜欢'}</span>
                            <Heart
                              className={`w-3.5 h-3.5 ${
                                isLiked
                                  ? 'fill-rose-400 text-rose-400'
                                  : 'text-white/70'
                              }`}
                            />
                          </button>
                        )}

                        {canOpenCurrentAlbum && (
                          <button
                            type="button"
                            onClick={handleOpenCurrentAlbum}
                            title={
                              currentSong?.album?.name
                                ? `前往专辑：${currentSong.album.name}`
                                : '前往专辑'
                            }
                            className="btn-press w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-[12.5px] text-white/90 hover:bg-white/[0.1] hover:text-white"
                          >
                            <span className="truncate">
                              前往专辑
                              {currentSong?.album?.name
                                ? ` · ${currentSong.album.name}`
                                : ''}
                            </span>
                            <Disc3 className="w-3.5 h-3.5 text-white/70 shrink-0" />
                          </button>
                        )}

                        <div className="h-px bg-white/[0.1] my-1" />

                        {(
                          [
                            { id: 'comments', label: '精彩评论', icon: MessageCircleHeart },
                            { id: 'queue', label: '播放队列', icon: ListMusic },
                            { id: 'similar', label: '相似歌曲', icon: Sparkles },
                          ] as Array<{
                            id: Exclude<StageTab, 'playing'>;
                            label: string;
                            icon: React.ComponentType<{ className?: string }>;
                          }>
                        ).map((item) => {
                          const Icon = item.icon;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                setStageTab(item.id);
                                setMenuOpen(false);
                              }}
                              className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] text-white/85 hover:bg-white/[0.1] hover:text-white"
                            >
                              <span>{item.label}</span>
                              <Icon className="w-3.5 h-3.5 text-white/65" />
                            </button>
                          );
                        })}

                        <div className="h-px bg-white/[0.1] my-1" />

                        <button
                          type="button"
                          onClick={toggleShowTrans}
                          className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] text-white/85 hover:bg-white/[0.1]"
                        >
                          <span>中文译文</span>
                          {showTrans && <Check className="w-3.5 h-3.5 text-white" />}
                        </button>
                        <button
                          type="button"
                          onClick={toggleShowRoma}
                          className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] text-white/85 hover:bg-white/[0.1]"
                        >
                          <span>罗马音 / 音译</span>
                          {showRoma && <Check className="w-3.5 h-3.5 text-white" />}
                        </button>
                        <button
                          type="button"
                          onClick={toggleDepthBlur}
                          className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] text-white/85 hover:bg-white/[0.1]"
                        >
                          <span>远距景深虚化</span>
                          {depthBlurEnabled && (
                            <Check className="w-3.5 h-3.5 text-white" />
                          )}
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                </div>

                {currentSong && (
                  <div className="mt-[0.26em] space-y-[0.22em] min-w-0">
                    {/* Row 1: Dedicated Artist Row (full display for up to 6 artists, +N frosted popover beyond) */}
                    <div
                      style={{ fontSize: 'calc(var(--amll-ui) * 0.94)' }}
                      className="min-w-0 leading-[1.38]"
                    >
                      <ArtistLinks
                        artists={currentSong.artists}
                        artistText={currentSong.artistText}
                        maxVisible={6}
                        wrapNames
                        popoverPlacement="top"
                        className="font-medium text-white/80 leading-[1.38]"
                        linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
                        separatorClassName="text-white/38"
                      />
                    </div>

                    {/* Row 2: Dedicated Album Row (minimal Disc3 micro-icon + soft secondary tone + edge-feathered marquee) */}
                    {currentSong.album?.name?.trim() && (
                      <div
                        style={{ fontSize: 'calc(var(--amll-ui) * 0.80)' }}
                        className="min-w-0 leading-snug"
                      >
                        <button
                          type="button"
                          onClick={handleOpenCurrentAlbum}
                          onDoubleClick={(e) => e.stopPropagation()}
                          disabled={!canOpenCurrentAlbum}
                          aria-label={`前往专辑：${currentSong.album.name}`}
                          title={`前往专辑：${currentSong.album.name}`}
                          className="group/album btn-press inline-flex max-w-full items-center gap-[0.38em] min-w-0 text-left font-normal text-white/52 hover:text-white/92 disabled:cursor-default disabled:hover:text-white/52 transition-colors"
                        >
                          <Disc3
                            aria-hidden="true"
                            style={{
                              width: 'calc(var(--amll-ui) * 0.82)',
                              height: 'calc(var(--amll-ui) * 0.82)',
                            }}
                            className="shrink-0 text-white/42 group-hover/album:text-white/85 transition-colors"
                          />
                          <TextMarquee
                            resetKey={`${currentSong.mid || currentSong.id}:album:${currentSong.album.name}`}
                            className="min-w-0"
                            fadeWidth={18}
                          >
                            <span className="group-hover/album:underline underline-offset-2">
                              {currentSong.album.name}
                            </span>
                          </TextMarquee>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* AMLL BouncingSlider Progress Bar */}
              <div className="mb-[0.75em]">
                <AmllProgressSlider />
              </div>

              {/* AMLL Five Frameless White Media Buttons (proportional to `--amll-ui`) */}
              <div className="flex items-center justify-between px-0.5 mb-[0.85em]">
                <button
                  type="button"
                  onClick={() =>
                    setPlayMode(playMode === 'shuffle' ? 'loop' : 'shuffle')
                  }
                  aria-label="随机播放"
                  title={playMode === 'shuffle' ? '随机播放（已开启）' : '随机播放'}
                  style={{
                    width: 'calc(var(--amll-ui) * 2.45)',
                    height: 'calc(var(--amll-ui) * 2.45)',
                  }}
                  className={`btn-press rounded-full inline-flex items-center justify-center transition-colors ${
                    playMode === 'shuffle'
                      ? 'bg-white/[0.18] text-white'
                      : 'text-white/55 hover:text-white hover:bg-white/[0.1]'
                  }`}
                >
                  <Shuffle
                    style={{
                      width: 'calc(var(--amll-ui) * 1.12)',
                      height: 'calc(var(--amll-ui) * 1.12)',
                    }}
                  />
                </button>

                <button
                  type="button"
                  onClick={prevTrack}
                  aria-label="上一首"
                  title="上一首"
                  style={{
                    width: 'calc(var(--amll-ui) * 2.75)',
                    height: 'calc(var(--amll-ui) * 2.75)',
                  }}
                  className="btn-press rounded-full inline-flex items-center justify-center text-white/90 hover:text-white hover:bg-white/[0.12]"
                >
                  <Rewind
                    style={{
                      width: 'calc(var(--amll-ui) * 1.5)',
                      height: 'calc(var(--amll-ui) * 1.5)',
                    }}
                    className="fill-current"
                  />
                </button>

                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? '暂停' : '播放'}
                  title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
                  style={{
                    width: 'calc(var(--amll-ui) * 3.4)',
                    height: 'calc(var(--amll-ui) * 3.4)',
                  }}
                  className="btn-press rounded-full inline-flex items-center justify-center text-white hover:bg-white/[0.12]"
                >
                  {isPlaying ? (
                    <Pause
                      style={{
                        width: 'calc(var(--amll-ui) * 2.2)',
                        height: 'calc(var(--amll-ui) * 2.2)',
                      }}
                      className="fill-current"
                    />
                  ) : (
                    <Play
                      style={{
                        width: 'calc(var(--amll-ui) * 2.2)',
                        height: 'calc(var(--amll-ui) * 2.2)',
                      }}
                      className="fill-current ml-[0.12em]"
                    />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => nextTrack(true)}
                  aria-label="下一首"
                  title="下一首"
                  style={{
                    width: 'calc(var(--amll-ui) * 2.75)',
                    height: 'calc(var(--amll-ui) * 2.75)',
                  }}
                  className="btn-press rounded-full inline-flex items-center justify-center text-white/90 hover:text-white hover:bg-white/[0.12]"
                >
                  <FastForward
                    style={{
                      width: 'calc(var(--amll-ui) * 1.5)',
                      height: 'calc(var(--amll-ui) * 1.5)',
                    }}
                    className="fill-current"
                  />
                </button>

                <div ref={repeatRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setRepeatOpen((v) => !v)}
                    aria-label="循环模式"
                    title="循环模式"
                    style={{
                      width: 'calc(var(--amll-ui) * 2.45)',
                      height: 'calc(var(--amll-ui) * 2.45)',
                    }}
                    className={`btn-press rounded-full inline-flex items-center justify-center transition-colors ${
                      playMode === 'loop' || playMode === 'single'
                        ? 'text-white hover:bg-white/[0.12]'
                        : 'text-white/55 hover:text-white hover:bg-white/[0.1]'
                    }`}
                  >
                    <RepeatIcon
                      style={{
                        width: 'calc(var(--amll-ui) * 1.12)',
                        height: 'calc(var(--amll-ui) * 1.12)',
                      }}
                    />
                  </button>

                  <AnimatePresence>
                    {repeatOpen && (
                      <motion.div
                        key="amll-repeat-popover"
                        initial={{ opacity: 0, scale: 0.92, y: 6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.94, y: 4 }}
                        transition={{ duration: 0.15 }}
                        style={{
                          transformOrigin: 'bottom right',
                          backgroundColor: 'rgba(18, 22, 36, 0.94)',
                        }}
                        className="absolute bottom-[calc(100%+10px)] right-0 z-50 w-44 p-1.5 rounded-2xl border border-white/[0.16] backdrop-blur-3xl shadow-[0_18px_44px_rgba(0,0,0,0.52)]"
                      >
                        {REPEAT_OPTIONS.map((opt) => {
                          const Icon = opt.icon;
                          const active = playMode === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => {
                                setPlayMode(opt.value);
                                setRepeatOpen(false);
                              }}
                              className={`btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] ${
                                active
                                  ? 'bg-white/[0.16] text-white font-medium'
                                  : 'text-white/75 hover:bg-white/[0.08] hover:text-white'
                              }`}
                            >
                              <span className="inline-flex items-center gap-2">
                                <Icon className="w-3.5 h-3.5" />
                                <span>{opt.label}</span>
                              </span>
                              {active && <Check className="w-3.5 h-3.5" />}
                            </button>
                          );
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>

              {/* Apple Music / AMLL Horizontal Frosted Pill Volume Bar */}
              <div className="mt-0.5">
                <AmllVolumeSlider />
              </div>
            </div>
          </div>

          {/* Right Column: Full-Width Adaptive AMLL Lyric Frame (NO 780px cap!) */}
          <div className="h-full min-h-0 py-4 pl-[clamp(8px,2vw,44px)] pr-0 overflow-visible">
            <LyricStreamViewport
              align="left"
              anchorRatio={0.44}
              contentClassName="pt-[32vh] pb-[46vh] w-full pr-[clamp(20px,5.5vw,120px)]"
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default AppleAmllStage;
