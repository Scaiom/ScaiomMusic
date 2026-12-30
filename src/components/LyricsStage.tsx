import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'framer-motion';
import {
  Check,
  ChevronDown,
  Heart,
  ListOrdered,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { getCachedLyrics, lyricGet } from '../services/api';
import {
  isSongLiked,
  playbackClock,
  usePlayerStore,
} from '../store/playerStore';
import {
  resolvePlatform,
  type PlayMode,
  type StageTab,
} from '../types/music';
import { LyricRenderer } from './LyricRenderer';
import { LyricToolbar } from './LyricToolbar';
import { WallpaperBackdropLayer } from './WallpaperBackdropLayer';
import { StageExtras } from './StageExtras';
import { ArtistLinks } from './ArtistLinks';
import { ProgressSectionMarkers } from './ProgressSectionMarkers';
import {
  analyzeSongSections,
  findNearbySectionMarker,
  type SongSectionMarker,
} from '../utils/songSections';
import { StageStylePicker } from './StageStylePicker';
import {
  StageWindowControls,
  handleStageHeaderDoubleClick,
} from './StageWindowControls';
import { AppleAmllStage } from './player-styles/AppleAmllStage';
import { LyricifyImmersiveStage } from './player-styles/LyricifyImmersiveStage';
import {
  STAGE_PULL_DISMISS_DISTANCE_PX,
  StageLeftReturnPill,
  StagePullDismissHint,
  StagePullDismissProvider,
  computeDampedPullOffset,
  isStageBlankTarget,
  shouldDismissPullGesture,
  useStageMouseBackButton,
  type StagePullDismissController,
} from './StageReturnGestures';

const STAGE_TABS: Array<{ id: StageTab; label: string }> = [
  { id: 'playing', label: '正在播放' },
  { id: 'comments', label: '评论' },
  { id: 'queue', label: '播放队列' },
  { id: 'similar', label: '相似歌曲' },
];

function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

const STAGE_REPEAT_OPTIONS: Array<{
  value: Exclude<PlayMode, 'shuffle'>;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'loop', label: '列表循环', desc: '播完队列后从头循环', icon: Repeat },
  { value: 'single', label: '单曲循环', desc: '反复播放当前单曲', icon: Repeat1 },
  { value: 'sequence', label: '顺序播放', desc: '按序播完队列后暂停', icon: ListOrdered },
];

function RepeatModeIcon({ mode }: { mode: PlayMode }) {
  switch (mode) {
    case 'single':
      return <Repeat1 className="w-[17px] h-[17px]" />;
    case 'sequence':
      return <ListOrdered className="w-[17px] h-[17px]" />;
    case 'loop':
    default:
      return <Repeat className="w-[17px] h-[17px]" />;
  }
}

function repeatModeTitle(mode: PlayMode): string {
  switch (mode) {
    case 'single':
      return '单曲循环';
    case 'sequence':
      return '顺序播放';
    case 'loop':
      return '列表循环';
    default:
      return '选择循环模式';
  }
}

/**
 * High-frequency GPU-composited slender luminous progress bar inside LyricsStage.
 * Reads playbackClock directly in rAF — zero React re-renders during playback!
 */
const StageProgressBar = React.memo(function StageProgressBar() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const elapsedRef = useRef<HTMLSpanElement | null>(null);
  const draggingRef = useRef<boolean>(false);
  const dragRatioRef = useRef<number>(0);

  const [isDragging, setIsDragging] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{
    ratio: number;
    timeMs: number;
  } | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<SongSectionMarker | null>(
    null
  );

  const sectionMarkers = useMemo(
    () => analyzeSongSections(currentSong, currentLyrics, durationMs),
    [currentSong, currentLyrics, durationMs]
  );

  const applyVisualRatio = useCallback(
    (ratio: number, timeMs: number) => {
      const clamped = Math.max(0, Math.min(1, ratio));
      if (fillRef.current) {
        fillRef.current.style.transform = `scaleX(${clamped.toFixed(5)})`;
      }
      if (thumbRef.current) {
        thumbRef.current.style.left = `${(clamped * 100).toFixed(3)}%`;
      }
      if (elapsedRef.current) {
        const nextText = formatClock(timeMs);
        if (elapsedRef.current.textContent !== nextText) {
          elapsedRef.current.textContent = nextText;
        }
      }
    },
    []
  );

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (!draggingRef.current) {
        const dur = playbackClock.durationMs || durationMs || 1;
        const cur = playbackClock.currentTimeMs;
        applyVisualRatio(cur / dur, cur);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [durationMs, applyVisualRatio]);

  const computeRatioFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const ratio = computeRatioFromClientX(e.clientX);
    const dur = playbackClock.durationMs || durationMs || 0;
    draggingRef.current = true;
    dragRatioRef.current = ratio;
    setIsDragging(true);
    applyVisualRatio(ratio, ratio * dur);
    setHoverInfo({ ratio, timeMs: ratio * dur });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = computeRatioFromClientX(e.clientX);
    const dur = playbackClock.durationMs || durationMs || 0;
    setHoverInfo({ ratio, timeMs: ratio * dur });
    if (draggingRef.current) {
      dragRatioRef.current = ratio;
      applyVisualRatio(ratio, ratio * dur);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const dur = playbackClock.durationMs || durationMs || 0;
    const targetMs = dragRatioRef.current * dur;
    draggingRef.current = false;
    setIsDragging(false);
    seekTo(targetMs);
  };

  return (
    <div className="w-full flex items-center gap-3.5 select-none">
      <span
        ref={elapsedRef}
        className="w-11 text-right text-[11.5px] font-medium text-white/60 tabular-nums shrink-0"
      >
        {formatClock(playbackClock.currentTimeMs)}
      </span>

      <div
        ref={trackRef}
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs / 1000)}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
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
        className="group relative flex-1 h-5 flex items-center cursor-pointer touch-none"
      >
        {/* Hover / Drag Time & Section Bubble */}
        {(() => {
          const activeBubble = hoveredMarker
            ? { ratio: hoveredMarker.ratio, timeMs: hoveredMarker.timeMs }
            : hoverInfo;
          if (!activeBubble) return null;
          const activeSection =
            hoveredMarker ??
            findNearbySectionMarker(sectionMarkers, activeBubble.timeMs, 3200);
          return (
            <div
              style={{
                left: `${Math.max(8, Math.min(92, activeBubble.ratio * 100)).toFixed(2)}%`,
                transform: 'translateX(-50%)',
                backgroundColor: 'rgba(18, 22, 38, 0.92)',
              }}
              className="pointer-events-none absolute bottom-[26px] z-30 px-2.5 py-1 rounded-xl bg-[#121626]/[0.92] border border-white/[0.18] backdrop-blur-xl text-[11px] font-medium text-white/95 tabular-nums shadow-[0_6px_16px_rgba(0,0,0,0.4)]"
            >
              <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                {activeSection && (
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
                )}
                <span>{formatClock(activeBubble.timeMs)}</span>
              </div>
              {activeSection?.previewText && (
                <p className="mt-0.5 max-w-[210px] truncate text-center text-[10px] font-normal text-white/55">
                  {activeSection.previewText}
                </p>
              )}
            </div>
          );
        })()}

        {/* Slender Luminous Track */}
        <div
          data-dragging={isDragging ? 'true' : 'false'}
          className="lyric-progress-track w-full overflow-hidden"
        >
          <div
            ref={fillRef}
            style={{
              transformOrigin: 'left center',
              transform: 'scaleX(0)',
            }}
            className="lyric-progress-fill w-full will-change-transform"
          />
        </div>

        {/* Chorus & Bridge Markers */}
        <ProgressSectionMarkers
          markers={sectionMarkers}
          stageTheme
          onSeekToMarker={(m) => seekTo(m.timeMs)}
          onHoverMarker={setHoveredMarker}
        />

        {/* Soft Luminous Thumb */}
        <div
          ref={thumbRef}
          style={{ left: '0%' }}
          className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.85)] transition-[opacity,transform] duration-150 ease-lyric ${
            isDragging
              ? 'opacity-100 scale-110'
              : 'opacity-0 scale-75 group-hover:opacity-100 group-hover:scale-100'
          }`}
        />
      </div>

      <span className="w-11 text-left text-[11.5px] font-medium text-white/50 tabular-nums shrink-0">
        {formatClock(durationMs)}
      </span>
    </div>
  );
});

/**
 * Custom translucent Lyricify slender volume bar with 1% wheel precision
 * and an elegant spring-scaled floating volume HUD popover.
 */
const StageVolumeSlider = React.memo(function StageVolumeSlider({
  value,
  onChange,
  onToggleMute,
}: {
  value: number;
  onChange: (next: number) => void;
  onToggleMute: () => void;
}) {
  const prefersReducedMotion = useReducedMotion();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<boolean>(false);
  const hideTimerRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hudVisible, setHudVisible] = useState(false);

  const volumePct = Math.round(Math.max(0, Math.min(1, value)) * 100);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const showHudTemporarily = useCallback(
    (delayMs = 1050) => {
      clearHideTimer();
      setHudVisible(true);
      if (!draggingRef.current) {
        hideTimerRef.current = window.setTimeout(() => {
          if (!draggingRef.current) setHudVisible(false);
          hideTimerRef.current = null;
        }, delayMs);
      }
    },
    [clearHideTimer]
  );

  useEffect(() => {
    return () => clearHideTimer();
  }, [clearHideTimer]);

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
      onChange(nextPct / 100);
      showHudTemporarily(1050);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onChange, showHudTemporarily]);

  const updateFromClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onChange(Math.round(ratio * 100) / 100);
  };

  const VolumeIcon =
    volumePct === 0 ? VolumeX : volumePct < 45 ? Volume1 : Volume2;

  return (
    <div
      ref={wrapRef}
      className="hidden lg:flex items-center gap-2 ml-1 pl-2.5 border-l border-white/[0.1]"
    >
      <button
        type="button"
        onClick={() => {
          onToggleMute();
          showHudTemporarily(950);
        }}
        aria-label={volumePct === 0 ? '取消静音' : '静音'}
        className="btn-press w-7 h-7 rounded-full inline-flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.08]"
      >
        <VolumeIcon className="w-4 h-4" />
      </button>

      <div
        ref={trackRef}
        role="slider"
        aria-label="音量"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={volumePct}
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          setDragging(true);
          clearHideTimer();
          setHudVisible(true);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) updateFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          if (!draggingRef.current) return;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          draggingRef.current = false;
          setDragging(false);
          showHudTemporarily(900);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setDragging(false);
          showHudTemporarily(700);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            onChange(Math.min(100, volumePct + 1) / 100);
            showHudTemporarily(1000);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            onChange(Math.max(0, volumePct - 1) / 100);
            showHudTemporarily(1000);
          }
        }}
        className="group relative w-20 h-5 flex items-center cursor-pointer touch-none"
      >
        <div className="pointer-events-none absolute bottom-[32px] left-1/2 z-50 -translate-x-1/2">
          <AnimatePresence>
            {hudVisible && (
              <motion.div
                key="stage-volume-hud"
                role="status"
                aria-live="polite"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.56, y: 12, filter: 'blur(4px)' }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.14 } }
                    : {
                        opacity: 0,
                        scale: 0.72,
                        y: 8,
                        filter: 'blur(3px)',
                        transition: {
                          duration: 0.18,
                          ease: [0.23, 1, 0.32, 1],
                        },
                      }
                }
                transition={{
                  type: 'spring',
                  stiffness: 460,
                  damping: 28,
                  mass: 0.72,
                }}
                style={{
                  transformOrigin: '50% 100%',
                  backgroundColor: 'rgba(18, 22, 38, 0.9)',
                }}
                className="relative flex min-w-[78px] flex-col items-center gap-1.5 rounded-2xl border border-white/[0.18] px-3 py-2 backdrop-blur-2xl shadow-[0_14px_32px_rgba(0,0,0,0.45)]"
              >
                <div className="flex items-center gap-1.5">
                  <VolumeIcon className="w-3.5 h-3.5 text-rose-300" />
                  <span className="tabular-nums text-[12.5px] font-semibold text-white/95">
                    {volumePct}%
                  </span>
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-indigo-300 to-rose-300"
                    style={{ width: `${volumePct}%` }}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div
          data-dragging={dragging ? 'true' : 'false'}
          className="lyric-progress-track w-full overflow-hidden"
        >
          <div
            style={{
              transformOrigin: 'left center',
              transform: `scaleX(${Math.max(0, Math.min(1, value)).toFixed(4)})`,
            }}
            className="lyric-progress-fill w-full will-change-transform"
          />
        </div>
        <div
          style={{ left: `${(Math.max(0, Math.min(1, value)) * 100).toFixed(2)}%` }}
          className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)] transition-[opacity,transform] duration-150 ease-lyric ${
            dragging
              ? 'opacity-100 scale-110'
              : 'opacity-0 scale-75 group-hover:opacity-100 group-hover:scale-100'
          }`}
        />
      </div>
    </div>
  );
});

export function LyricsStage() {
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const stageTab = usePlayerStore((s) => s.stageTab);
  const setStageTab = usePlayerStore((s) => s.setStageTab);
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const queueLength = usePlayerStore((s) => s.queue.length);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const playMode = usePlayerStore((s) => s.playMode);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const setCurrentLyrics = usePlayerStore((s) => s.setCurrentLyrics);
  const setLyricsLoading = usePlayerStore((s) => s.setLyricsLoading);

  const prefersReducedMotion = useReducedMotion();
  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);
  const [stageRepeatOpen, setStageRepeatOpen] = useState(false);
  const stageRepeatRef = useRef<HTMLDivElement | null>(null);

  const pullY = useMotionValue(0);
  const pullScale = useTransform(pullY, [0, 160], [1, 0.965]);
  const pullRadius = useTransform(pullY, [0, 110], [0, 24]);
  const pullBackdropOpacity = useTransform(pullY, [0, 18, 160], [0, 0.44, 0.14]);
  const pullResetAnimRef = useRef<ReturnType<typeof animate> | null>(null);
  const isPullingRef = useRef(false);
  const [isPulling, setIsPulling] = useState(false);
  const [readyToDismiss, setReadyToDismiss] = useState(false);

  const closeStage = useCallback(() => {
    setLyricsOpen(false);
  }, [setLyricsOpen]);

  // Reset pull preview cleanly every time stage opens
  useEffect(() => {
    if (lyricsOpen) {
      pullResetAnimRef.current?.stop();
      pullResetAnimRef.current = null;
      pullY.set(0);
      isPullingRef.current = false;
      setIsPulling(false);
      setReadyToDismiss(false);
    }
  }, [lyricsOpen, pullY]);

  useEffect(() => {
    return () => {
      pullResetAnimRef.current?.stop();
    };
  }, []);

  const springPullBack = useCallback(() => {
    pullResetAnimRef.current?.stop();
    pullResetAnimRef.current = animate(pullY, 0, {
      type: 'spring',
      stiffness: 420,
      damping: 32,
      mass: 0.85,
    });
  }, [pullY]);

  const updatePull = useCallback(
    (rawDy: number) => {
      pullResetAnimRef.current?.stop();
      pullResetAnimRef.current = null;
      if (!isPullingRef.current) {
        isPullingRef.current = true;
        setIsPulling(true);
      }
      pullY.set(computeDampedPullOffset(rawDy));
      const nextReady = rawDy > STAGE_PULL_DISMISS_DISTANCE_PX;
      setReadyToDismiss((prev) => (prev === nextReady ? prev : nextReady));
    },
    [pullY]
  );

  const finishPull = useCallback(
    (rawDy: number, velocityPxPerSec: number): boolean => {
      isPullingRef.current = false;
      setIsPulling(false);
      setReadyToDismiss(false);
      if (shouldDismissPullGesture(rawDy, velocityPxPerSec)) {
        setLyricsOpen(false);
        return true;
      }
      springPullBack();
      return false;
    },
    [setLyricsOpen, springPullBack]
  );

  const cancelPull = useCallback(() => {
    isPullingRef.current = false;
    setIsPulling(false);
    setReadyToDismiss(false);
    springPullBack();
  }, [springPullBack]);

  const pullDismissController = useMemo<StagePullDismissController>(
    () => ({
      updatePull,
      finishPull,
      cancelPull,
      isPulling,
      readyToDismiss,
    }),
    [updatePull, finishPull, cancelPull, isPulling, readyToDismiss]
  );

  // Mouse back side button (button === 3) closes fullscreen stage and blocks browser back
  useStageMouseBackButton(lyricsOpen, closeStage);

  const handleStageDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (isPullingRef.current) return;
      if (!isStageBlankTarget(e.target, e.clientY)) return;
      setLyricsOpen(false);
    },
    [setLyricsOpen]
  );

  useEffect(() => {
    if (!stageRepeatOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        stageRepeatRef.current &&
        !stageRepeatRef.current.contains(e.target as Node)
      ) {
        setStageRepeatOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setStageRepeatOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [stageRepeatOpen]);

  // Resilient fallback: AudioEngine already fetches lyrics on song change,
  // so only fetch here if LyricsStage is open and lyrics haven't been loaded yet.
  useEffect(() => {
    if (!lyricsOpen || !currentSong) return;

    const existing = usePlayerStore.getState();
    if (existing.currentLyrics || existing.lyricsLoading) return;

    const songPlatform = resolvePlatform(currentSong.platform);
    const cached = getCachedLyrics(currentSong.id, currentSong.mid, songPlatform);
    if (cached) {
      setCurrentLyrics(cached);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      const latest = usePlayerStore.getState();
      if (cancelled || latest.currentLyrics || latest.lyricsLoading) return;
      setLyricsLoading(true);
      lyricGet(currentSong.id, currentSong.mid, { platform: songPlatform })
        .then((parsed) => {
          if (cancelled) return;
          setCurrentLyrics(parsed);
        })
        .catch(() => {
          if (!cancelled) {
            setCurrentLyrics({
              isWordByWord: false,
              lines: [],
              hasTrans: false,
              hasRoma: false,
            });
          }
        })
        .finally(() => {
          if (!cancelled) setLyricsLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [lyricsOpen, currentSong, setCurrentLyrics, setLyricsLoading]);

  // ESC to close LyricsStage cleanly
  useEffect(() => {
    if (!lyricsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        setLyricsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lyricsOpen, setLyricsOpen]);

  return (
    <AnimatePresence>
      {lyricsOpen && (
        <motion.section
          key="lyrics-stage"
          role="dialog"
          aria-modal="true"
          aria-label="沉浸式动态歌词舞台"
          initial={
            prefersReducedMotion
              ? { opacity: 0 }
              : { y: '100%', opacity: 0.94 }
          }
          animate={
            prefersReducedMotion ? { opacity: 1 } : { y: '0%', opacity: 1 }
          }
          exit={
            prefersReducedMotion
              ? { opacity: 0, transition: { duration: 0.18 } }
              : {
                  y: '100%',
                  opacity: 0.92,
                  transition: { duration: 0.34, ease: [0.32, 0.72, 0, 1] },
                }
          }
          transition={{ duration: 0.46, ease: [0.32, 0.72, 0, 1] }}
          onDoubleClick={handleStageDoubleClick}
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-transparent text-white select-none"
        >
          {/* Soft dimmed backdrop revealed only while pulling stage downward */}
          <motion.div
            aria-hidden="true"
            style={{ opacity: pullBackdropOpacity }}
            className="pointer-events-none absolute inset-0 bg-black"
          />

          <StagePullDismissProvider value={pullDismissController}>
            <motion.div
              style={
                prefersReducedMotion
                  ? { y: pullY }
                  : { y: pullY, scale: pullScale, borderRadius: pullRadius }
              }
              className="relative flex-1 w-full h-full flex flex-col overflow-hidden bg-[#0b0e16] will-change-transform"
            >
              {/* ================= Dual-Layer Custom Wallpaper + Lyricify Apple Music iOS WebGL ================= */}
              <WallpaperBackdropLayer surface="stage" behindLyrics forceDark />

              {/* Left-edge magnetic frosted return pill (shared across all fullscreen player styles) */}
              <StageLeftReturnPill onClose={closeStage} suppressed={isPulling} />

              {/* Whisper-subtle top pull feedback badge during active pull-down drag */}
              <StagePullDismissHint
                visible={isPulling}
                readyToDismiss={readyToDismiss}
              />

              {playerStyle === 'apple' ? (
            <AppleAmllStage />
          ) : playerStyle === 'lyricify' ? (
            <LyricifyImmersiveStage />
          ) : (
            <>
              {/* ================= TOP STAGE HEADER (Editorial Pill Switcher) ================= */}
              <header
                data-tauri-drag-region
                onDoubleClick={handleStageHeaderDoubleClick}
                className="group/winbar relative z-30 shrink-0 grid grid-cols-[1fr_auto_1fr] items-center min-h-[48px] px-[clamp(20px,2.8vw,48px)] pt-[clamp(14px,1.6vh,24px)] pb-2 select-none"
              >
                {/* Left: Collapse Stage Button + Flexible Drag Spacer */}
                <div
                  data-tauri-drag-region
                  className="flex items-center h-full min-w-0"
                >
                  <div
                    data-tauri-drag-region="false"
                    className="flex items-center shrink-0"
                  >
                    <button
                      type="button"
                      onClick={() => setLyricsOpen(false)}
                      aria-label="收起全屏歌词舞台"
                      title="收起歌词舞台 (Esc)"
                      className="btn-press inline-flex items-center justify-center w-9 h-9 rounded-full bg-white/[0.1] hover:bg-white/[0.18] border border-white/[0.12] backdrop-blur-xl text-white/80 hover:text-white"
                    >
                      <ChevronDown className="w-5 h-5" />
                    </button>
                  </div>
                  <div
                    className="flex-1 h-full min-w-[16px]"
                    data-tauri-drag-region
                  />
                </div>

                {/* Center: High-Contrast Floating Pill Tabs */}
                <nav
                  aria-label="歌词舞台视图切换"
                  data-tauri-drag-region="false"
                  className="inline-flex items-center gap-2"
                >
                  {STAGE_TABS.map((item) => {
                    const active = stageTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setStageTab(item.id)}
                        aria-current={active ? 'page' : undefined}
                        className={`btn-press relative px-4 sm:px-5 h-9 rounded-full text-[13px] tracking-tight transition-colors duration-150 ${
                          active
                            ? 'text-[#141418] font-semibold'
                            : 'bg-white/[0.11] hover:bg-white/[0.19] backdrop-blur-xl text-white/85 hover:text-white font-medium'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="stage-tab-pill"
                            transition={{
                              type: 'spring',
                              stiffness: 440,
                              damping: 34,
                            }}
                            className="absolute inset-0 rounded-full bg-white shadow-[0_6px_22px_rgba(0,0,0,0.22)]"
                          />
                        )}
                        <span className="relative z-10 inline-flex items-center gap-1.5">
                          <span>{item.label}</span>
                          {item.id === 'queue' && queueLength > 0 && (
                            <span
                              className={`text-[11px] tabular-nums ${
                                active ? 'text-[#141418]/60' : 'text-white/60'
                              }`}
                            >
                              {queueLength}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </nav>

                {/* Right: Flexible Drag Spacer + Style Switcher + ESC Collapse + Window Controls (— □ ×) */}
                <div
                  data-tauri-drag-region
                  className="flex items-center justify-end h-full min-w-0"
                >
                  <div
                    className="flex-1 h-full min-w-[16px]"
                    data-tauri-drag-region
                  />
                  <div
                    data-tauri-drag-region="false"
                    className="flex items-center shrink-0"
                  >
                    <div className="flex items-center gap-2">
                      <StageStylePicker
                        placement="bottom-right"
                        variant="floating"
                      />
                      <button
                        type="button"
                        onClick={() => setLyricsOpen(false)}
                        className="btn-press hidden lg:inline-flex items-center h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.1] backdrop-blur-xl text-[11px] font-medium text-white/65 hover:text-white tracking-wide transition-colors"
                      >
                        ESC 收起
                      </button>
                    </div>
                    <StageWindowControls />
                  </div>
                </div>
              </header>

              {/* ================= MAIN STAGE CONTENT (overflow-visible prevents clipping tilted artwork shadow) ================= */}
              <main className="relative z-10 flex-1 min-h-0 overflow-visible">
                <AnimatePresence initial={false} mode="wait">
                  {stageTab === 'playing' ? (
                    <motion.div
                      key="tab-playing"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                      className="w-full h-full"
                    >
                      <LyricRenderer />
                    </motion.div>
                  ) : (
                    <motion.div
                      key={`tab-${stageTab}`}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
                      className="w-full h-full"
                    >
                      <StageExtras tab={stageTab} />
                    </motion.div>
                  )}
                </AnimatePresence>
              </main>

              {/* ================= BOTTOM COMPACT TRANSLUCENT CONTROL DOCK + LYRIC TOOLBAR ================= */}
              <footer className="relative z-20 shrink-0 px-[clamp(24px,3.2vw,60px)] pb-[clamp(18px,2vh,30px)] pt-2">
                <div className="w-full max-w-[min(92vw,1840px)] mx-auto px-[clamp(20px,2.2vw,38px)] py-[clamp(12px,1.4vh,18px)] rounded-[24px] bg-white/[0.055] border border-white/[0.11] backdrop-blur-3xl shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_18px_48px_rgba(4,7,18,0.34)]">
                  {/* Slender Luminous Progress Bar */}
                  <div className="mb-2.5">
                    <StageProgressBar />
                  </div>

                  {/* Controls + LyricToolbar Row */}
                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4">
                    {/* Left: Compact Track Anchor + Heart + Volume */}
                    <div className="flex items-center gap-3 min-w-0">
                      {currentSong && (
                        <>
                          <div className="min-w-0 max-w-[clamp(180px,18vw,340px)] hidden sm:block">
                            <p className="text-[clamp(13.5px,1.45vh,16.5px)] font-semibold text-white/95 truncate leading-tight">
                              {currentSong.title}
                            </p>
                            <div className="mt-0.5 min-w-0">
                              <ArtistLinks
                                artists={currentSong.artists}
                                artistText={currentSong.artistText}
                                className="text-[clamp(11.5px,1.2vh,13.5px)] text-white/55"
                                linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
                              />
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleLike(currentSong)}
                            aria-label={isLiked ? '取消喜欢' : '添加到我喜欢'}
                            title={isLiked ? '已喜欢' : '喜欢'}
                            className="btn-press w-8 h-8 rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] shrink-0"
                          >
                            <Heart
                              className={`w-4 h-4 transition-colors duration-150 ${
                                isLiked
                                  ? 'fill-rose-400 text-rose-400'
                                  : 'text-white/60 hover:text-white'
                              }`}
                            />
                          </button>
                        </>
                      )}

                      {/* Subtle Inline Volume Control */}
                      <StageVolumeSlider
                        value={isMuted ? 0 : volume}
                        onChange={setVolume}
                        onToggleMute={toggleMute}
                      />
                    </div>

                    {/* Center: Airy Lyricify Playback Controls */}
                    <div className="flex items-center justify-center gap-2.5 sm:gap-3.5">
                      <button
                        type="button"
                        onClick={() => {
                          setStageRepeatOpen(false);
                          setPlayMode(
                            playMode === 'shuffle' ? 'loop' : 'shuffle'
                          );
                        }}
                        title={
                          playMode === 'shuffle'
                            ? '随机播放（已开启）'
                            : '随机播放'
                        }
                        aria-label="随机播放"
                        className={`btn-press relative w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-white/[0.09] ${
                          playMode === 'shuffle'
                            ? 'text-white'
                            : 'text-white/55 hover:text-white'
                        }`}
                      >
                        <Shuffle className="w-[16px] h-[16px]" />
                        {playMode === 'shuffle' && (
                          <span
                            aria-hidden="true"
                            className="absolute bottom-1 h-1 w-1 rounded-full bg-rose-300"
                          />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={prevTrack}
                        title="上一首"
                        aria-label="上一首"
                        className="btn-press w-9 h-9 rounded-full inline-flex items-center justify-center text-white/85 hover:text-white hover:bg-white/[0.1]"
                      >
                        <SkipBack className="w-[19px] h-[19px] fill-current" />
                      </button>

                      <button
                        type="button"
                        onClick={togglePlay}
                        title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
                        aria-label={isPlaying ? '暂停' : '播放'}
                        className="btn-press w-11 h-11 rounded-full inline-flex items-center justify-center bg-white/[0.94] hover:bg-white text-[#101423] shadow-[0_6px_24px_rgba(255,255,255,0.28)]"
                      >
                        {isPlaying ? (
                          <Pause className="w-5 h-5 fill-current" />
                        ) : (
                          <Play className="w-5 h-5 fill-current ml-0.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => nextTrack(true)}
                        title="下一首"
                        aria-label="下一首"
                        className="btn-press w-9 h-9 rounded-full inline-flex items-center justify-center text-white/85 hover:text-white hover:bg-white/[0.1]"
                      >
                        <SkipForward className="w-[19px] h-[19px] fill-current" />
                      </button>

                      <div ref={stageRepeatRef} className="relative">
                        <button
                          type="button"
                          onClick={() => setStageRepeatOpen((prev) => !prev)}
                          aria-haspopup="menu"
                          aria-expanded={stageRepeatOpen}
                          title={repeatModeTitle(playMode)}
                          aria-label={repeatModeTitle(playMode)}
                          className={`btn-press relative w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-white/[0.09] ${
                            playMode === 'loop' ||
                            playMode === 'single' ||
                            stageRepeatOpen
                              ? 'text-white'
                              : 'text-white/55 hover:text-white'
                          }`}
                        >
                          <RepeatModeIcon mode={playMode} />
                          {(playMode === 'loop' || playMode === 'single') && (
                            <span
                              aria-hidden="true"
                              className="absolute bottom-1 h-1 w-1 rounded-full bg-rose-300"
                            />
                          )}
                        </button>

                        <div className="absolute bottom-[46px] left-1/2 z-50 -translate-x-1/2">
                          <AnimatePresence>
                            {stageRepeatOpen && (
                              <motion.div
                                key="stage-repeat-popover"
                                role="menu"
                                aria-label="播放循环模式"
                                initial={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, scale: 0.9, y: 8 }
                                }
                                animate={
                                  prefersReducedMotion
                                    ? { opacity: 1 }
                                    : { opacity: 1, scale: 1, y: 0 }
                                }
                                exit={
                                  prefersReducedMotion
                                    ? {
                                        opacity: 0,
                                        transition: { duration: 0.12 },
                                      }
                                    : {
                                        opacity: 0,
                                        scale: 0.93,
                                        y: 6,
                                        transition: {
                                          duration: 0.15,
                                          ease: [0.23, 1, 0.32, 1],
                                        },
                                      }
                                }
                                transition={{
                                  duration: 0.18,
                                  ease: [0.23, 1, 0.32, 1],
                                }}
                                style={{
                                  transformOrigin: '50% 100%',
                                  backgroundColor: 'rgba(18, 22, 38, 0.94)',
                                }}
                                className="w-[208px] rounded-2xl border border-white/[0.18] p-1.5 backdrop-blur-3xl shadow-[0_18px_42px_rgba(0,0,0,0.5)]"
                              >
                                <div className="px-2.5 pb-1.5 pt-1 text-[11px] text-white/45">
                                  播放循环模式
                                </div>
                                <div className="flex flex-col gap-0.5">
                                  {STAGE_REPEAT_OPTIONS.map((opt) => {
                                    const Icon = opt.icon;
                                    const selected = playMode === opt.value;
                                    return (
                                      <button
                                        key={opt.value}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={selected}
                                        onClick={() => {
                                          setPlayMode(opt.value);
                                          setStageRepeatOpen(false);
                                        }}
                                        className={`btn-press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                                          selected
                                            ? 'bg-white/[0.15] text-white'
                                            : 'text-white/75 hover:bg-white/[0.08] hover:text-white'
                                        }`}
                                      >
                                        <div className="flex items-center gap-2.5 min-w-0">
                                          <Icon className="w-4 h-4 shrink-0 text-rose-300" />
                                          <div className="min-w-0">
                                            <p className="text-[12.5px] font-medium">
                                              {opt.label}
                                            </p>
                                            <p className="text-[10.5px] text-white/45">
                                              {opt.desc}
                                            </p>
                                          </div>
                                        </div>
                                        {selected && (
                                          <Check className="w-3.5 h-3.5 shrink-0 text-rose-300" />
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>
                    </div>

                    {/* Right: Lyricify Precision Floating Toolbar */}
                    <div className="flex items-center justify-end">
                      <LyricToolbar />
                    </div>
                  </div>
                </div>
              </footer>
            </>
          )}
            </motion.div>
          </StagePullDismissProvider>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

export default LyricsStage;
