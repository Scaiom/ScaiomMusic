import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useTransform,
} from 'framer-motion';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Dices,
  Disc3,
  Heart,
  ListOrdered,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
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
import { LyricRenderer, preheatStageCoverImage } from './LyricRenderer';
import { LyricToolbar } from './LyricToolbar';
import { WallpaperBackdropLayer } from './WallpaperBackdropLayer';
import { StageExtras } from './StageExtras';
import { ArtistLinks } from './ArtistLinks';
import { TextMarquee } from './TextMarquee';
import {
  ProgressSectionMarkers,
  snapRatioToSectionMarker,
} from './ProgressSectionMarkers';
import {
  analyzeSongSections,
  findNearbySectionMarker,
  type SongSectionMarker,
} from '../utils/songSections';
import {
  StageStylePickerHost,
  StageStylePickerHostProvider,
} from './StageStylePicker';
import {
  StageWindowControls,
  handleStageHeaderDoubleClick,
} from './StageWindowControls';
import { AppleAmllStage } from './player-styles/AppleAmllStage';
import { LyricifyImmersiveStage } from './player-styles/LyricifyImmersiveStage';
import { TheaterStageViewport } from './theater/TheaterStageViewport';
import { useTheaterIdleHud } from '../hooks/useTheaterIdleHud';
import {
  STAGE_EDGE_SWIPE_DISMISS_DISTANCE_PX,
  STAGE_PULL_DISMISS_DISTANCE_PX,
  StageEdgeSwipeHint,
  StageLeftReturnPill,
  StagePullDismissHint,
  StagePullDismissProvider,
  computeDampedEdgeSwipeOffset,
  computeDampedPullOffset,
  isStageBlankTarget,
  shouldDismissEdgeSwipe,
  shouldDismissPullGesture,
  useStageLeftEdgeSwipe,
  useStageMouseBackButton,
  useStagePullGesture,
  type StagePullDismissController,
} from './StageReturnGestures';

const STAGE_TABS: Array<{ id: StageTab; label: string }> = [
  { id: 'playing', label: '正在播放' },
  { id: 'comments', label: '评论' },
  { id: 'queue', label: '播放队列' },
  { id: 'similar', label: '相似歌曲' },
];

interface CoverRectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
  borderRadius: number;
  rotateDeg: number;
  scale: number;
}

interface FlipCoverGhostState {
  id: number;
  coverUrl: string;
  from: CoverRectSnapshot;
  to: CoverRectSnapshot;
  direction: 'open' | 'close';
}

function parseRadiusPx(el: HTMLElement | null, fallback: number): number {
  if (!el || typeof window === 'undefined') return fallback;
  const raw = window.getComputedStyle(el).borderRadius;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function getPlayerBarCoverSnapshot(): CoverRectSnapshot | null {
  if (typeof document === 'undefined') return null;
  const el =
    document.querySelector<HTMLElement>('[data-playerbar-cover]') ??
    document.querySelector<HTMLElement>(
      'footer[aria-label="底部播控栏"] button[aria-label="展开全屏歌词舞台"]'
    );
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 4 || r.height <= 4) return null;
  return {
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
    borderRadius: parseRadiusPx(el, 12),
    rotateDeg: 0,
    scale: 1,
  };
}

function getStageCoverSnapshot(
  stageRoot: HTMLElement | null,
  normalizeToViewport = false
): CoverRectSnapshot | null {
  if (!stageRoot) return null;
  const activeLayout = stageRoot.getAttribute('data-active-stage-layout');
  const scopedTarget = activeLayout
    ? stageRoot.querySelector<HTMLElement>(
        `[data-stage-layout="${activeLayout}"] [data-stage-cover="true"]`
      )
    : null;
  const target =
    scopedTarget ??
    stageRoot.querySelector<HTMLElement>('[data-stage-cover="true"]') ??
    stageRoot.querySelector<HTMLElement>('main .aspect-square');
  if (!target) return null;
  const r = target.getBoundingClientRect();
  if (r.width <= 8 || r.height <= 8) return null;

  let left = r.left;
  let top = r.top;
  if (normalizeToViewport) {
    const rootRect = stageRoot.getBoundingClientRect();
    left = r.left - rootRect.left;
    top = r.top - rootRect.top;
  }

  const innerRadiusTarget =
    target.querySelector<HTMLElement>('[role="button"]') ?? target;
  const fallbackRadius = r.width >= 200 ? 22 : 14;
  const parsedRotate = Number.parseFloat(
    target.getAttribute('data-stage-cover-rotate') ?? '0'
  );
  const parsedScale = Number.parseFloat(
    target.getAttribute('data-stage-cover-scale') ?? '1'
  );

  return {
    left,
    top,
    width: r.width,
    height: r.height,
    borderRadius: parseRadiusPx(innerRadiusTarget, fallbackRadius),
    rotateDeg: Number.isFinite(parsedRotate) ? parsedRotate : 0,
    scale:
      Number.isFinite(parsedScale) && parsedScale > 0.2 ? parsedScale : 1,
  };
}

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
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'loop', label: '列表循环', icon: Repeat },
  { value: 'single', label: '单曲循环', icon: Repeat1 },
  { value: 'sequence', label: '顺序播放', icon: ListOrdered },
];

function RepeatModeIcon({ mode }: { mode: PlayMode }) {
  switch (mode) {
    case 'single':
      return <Repeat1 className="w-[17px] h-[17px]" strokeWidth={1.8} />;
    case 'sequence':
      return <ListOrdered className="w-[17px] h-[17px]" strokeWidth={1.8} />;
    case 'loop':
    default:
      return <Repeat className="w-[17px] h-[17px]" strokeWidth={1.8} />;
  }
}

function repeatModeTitle(mode: PlayMode): string {
  switch (mode) {
    case 'single':
      return '单曲循环';
    case 'sequence':
      return '顺序播放';
    case 'loop':
    default:
      return '列表循环';
  }
}

/**
 * High-frequency GPU-composited slender luminous progress bar inside LyricsStage.
 * - Zero idle rAF spin while paused
 * - Chorus / Bridge luminous highlight bands + light magnetic snap during drag
 */
const StageProgressBar = React.memo(function StageProgressBar() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const elapsedRef = useRef<HTMLSpanElement | null>(null);
  const draggingRef = useRef<boolean>(false);
  const dragTimeMsRef = useRef<number>(0);

  const [isDragging, setIsDragging] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{
    ratio: number;
    timeMs: number;
  } | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<SongSectionMarker | null>(
    null
  );
  const [snappedMarker, setSnappedMarker] = useState<SongSectionMarker | null>(
    null
  );

  const sectionMarkers = useMemo(
    () => analyzeSongSections(currentSong, currentLyrics, durationMs),
    [currentSong, currentLyrics, durationMs]
  );

  const applyVisualRatio = useCallback((ratio: number, timeMs: number) => {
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
  }, []);

  // Paint immediately on state/seek/track updates; run rAF loop ONLY while actively playing
  useEffect(() => {
    const syncOnce = () => {
      if (!draggingRef.current) {
        const dur = playbackClock.durationMs || durationMs || 1;
        const cur = playbackClock.currentTimeMs;
        applyVisualRatio(cur / dur, cur);
      }
    };
    syncOnce();

    if (!isPlaying) return;

    let rafId = 0;
    const tick = () => {
      syncOnce();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, durationMs, seekNonce, currentSong?.mid, applyVisualRatio]);

  const computeRatioFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const rawRatio = computeRatioFromClientX(e.clientX);
    const dur = playbackClock.durationMs || durationMs || 0;
    const snap = snapRatioToSectionMarker(rawRatio, dur, sectionMarkers);
    draggingRef.current = true;
    dragTimeMsRef.current = snap.timeMs;
    setIsDragging(true);
    setSnappedMarker(snap.snappedMarker);
    applyVisualRatio(snap.ratio, snap.timeMs);
    setHoverInfo({ ratio: snap.ratio, timeMs: snap.timeMs });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rawRatio = computeRatioFromClientX(e.clientX);
    const dur = playbackClock.durationMs || durationMs || 0;
    if (!draggingRef.current) {
      setHoverInfo({ ratio: rawRatio, timeMs: rawRatio * dur });
      return;
    }
    const snap = snapRatioToSectionMarker(rawRatio, dur, sectionMarkers);
    dragTimeMsRef.current = snap.timeMs;
    setSnappedMarker(snap.snappedMarker);
    setHoverInfo({ ratio: snap.ratio, timeMs: snap.timeMs });
    applyVisualRatio(snap.ratio, snap.timeMs);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const targetMs = dragTimeMsRef.current;
    const rect = trackRef.current?.getBoundingClientRect();
    const stillInside = Boolean(
      rect &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom
    );
    draggingRef.current = false;
    setIsDragging(false);
    setSnappedMarker(null);
    if (!stillInside) {
      setHoverInfo(null);
    }
    seekTo(targetMs);
  };

  const handlePointerCancel = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setIsDragging(false);
    setSnappedMarker(null);
    setHoverInfo(null);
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
        onPointerCancel={handlePointerCancel}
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
          const activeBubble =
            isDragging && hoverInfo
              ? hoverInfo
              : hoveredMarker
                ? { ratio: hoveredMarker.ratio, timeMs: hoveredMarker.timeMs }
                : hoverInfo;
          if (!activeBubble) return null;
          const activeSection =
            snappedMarker ??
            hoveredMarker ??
            findNearbySectionMarker(sectionMarkers, activeBubble.timeMs, 3200);
          return (
            <div
              style={{
                left: `${Math.max(8, Math.min(92, activeBubble.ratio * 100)).toFixed(2)}%`,
                transform: 'translateX(-50%)',
                backgroundColor:
                  'var(--glass-popover-bg, rgba(14, 18, 30, 0.72))',
              }}
              className={`pointer-events-none absolute bottom-[26px] z-30 px-2.5 py-1 rounded-xl border backdrop-blur-2xl backdrop-saturate-[165%] text-[11px] font-medium text-white/95 tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_10px_28px_rgba(4,7,16,0.42)] transition-colors duration-150 ${
                snappedMarker
                  ? 'border-rose-300/45 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_8px_22px_rgba(242,139,168,0.28)]'
                  : 'border-white/[0.16]'
              }`}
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

        {/* Chorus & Bridge Highlight Bands + Markers */}
        <ProgressSectionMarkers
          markers={sectionMarkers}
          stageTheme
          durationMs={durationMs}
          snappedMarkerId={snappedMarker?.id ?? null}
          hoveredMarkerId={hoveredMarker?.id ?? null}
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
  const prefersReducedMotion = useAppReducedMotion();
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
      className="hidden lg:flex items-center gap-1.5 xl:gap-2 ml-0.5 xl:ml-1 pl-2 xl:pl-2.5 border-l border-white/[0.1] shrink-0"
    >
      <button
        type="button"
        onClick={() => {
          onToggleMute();
          showHudTemporarily(950);
        }}
        aria-label={volumePct === 0 ? '取消静音' : '静音'}
        className="btn-press btn-press-icon w-7 h-7 rounded-full inline-flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.08]"
      >
        <VolumeIcon className="w-4 h-4" strokeWidth={1.8} />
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
        className="group relative w-14 xl:w-20 h-5 flex items-center cursor-pointer touch-none"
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
                    : { opacity: 0, scale: 0.92, y: 6, filter: 'blur(2px)' }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.1 } }
                    : {
                        opacity: 0,
                        scale: 0.95,
                        y: 4,
                        filter: 'blur(1px)',
                        transition: {
                          duration: 0.14,
                          ease: EASE_OUT_CUBIC,
                        },
                      }
                }
                transition={{
                  type: 'spring',
                  stiffness: 480,
                  damping: 32,
                  mass: 0.7,
                }}
                style={{
                  transformOrigin: '50% 100%',
                  backgroundColor:
                    'var(--glass-popover-bg, rgba(14, 18, 30, 0.72))',
                }}
                className="relative flex min-w-[78px] flex-col items-center gap-1.5 rounded-2xl border border-white/[0.16] px-3 py-2 backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_14px_34px_rgba(4,7,16,0.44)]"
              >
                <div className="flex items-center gap-1.5">
                  <VolumeIcon
                    className="w-3.5 h-3.5 text-rose-300"
                    strokeWidth={1.8}
                  />
                  <span className="tabular-nums text-[12.5px] font-semibold text-white/95">
                    {volumePct}%
                  </span>
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    className="h-full w-full rounded-full bg-gradient-to-r from-indigo-300 to-rose-300 will-change-transform"
                    style={{
                      transformOrigin: 'left center',
                      transform: `scaleX(${(volumePct / 100).toFixed(4)})`,
                    }}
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
          style={{
            left: `${(Math.max(0, Math.min(1, value)) * 100).toFixed(2)}%`,
          }}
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

/**
 * Editorial & Art Theater Stage Shell — wrapped inside StagePullDismissProvider
 * so it can directly consume `useStagePullGesture()` just like Apple AMLL & Lyricify.
 */
interface EditorialStageContentProps {
  isTheaterMode: boolean;
  isJizuraMode: boolean;
  theaterHud: ReturnType<typeof useTheaterIdleHud>;
  stageRepeatOpen: boolean;
  setStageRepeatOpen: React.Dispatch<React.SetStateAction<boolean>>;
  stageRepeatRef: React.RefObject<HTMLDivElement | null>;
}

const EditorialStageContent = React.memo(function EditorialStageContent({
  isTheaterMode,
  isJizuraMode,
  theaterHud,
  stageRepeatOpen,
  setStageRepeatOpen,
  stageRepeatRef,
}: EditorialStageContentProps) {
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const stageTab = usePlayerStore((s) => s.stageTab);
  const setStageTab = usePlayerStore((s) => s.setStageTab);
  const rerollJizuraCut = usePlayerStore((s) => s.rerollJizuraCut);
  const cycleFoliaTheme = usePlayerStore((s) => s.cycleFoliaTheme);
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
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);

  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = useMemo(
    () => getPillTransition(prefersReducedMotion),
    [prefersReducedMotion]
  );
  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);
  const [heartPulseKey, setHeartPulseKey] = useState(0);

  const { beginPull, shouldSuppressClick } = useStagePullGesture();

  const handleLikeClick = useCallback(() => {
    if (!currentSong) return;
    if (!isLiked) {
      setHeartPulseKey((k) => k + 1);
    }
    void toggleLike(currentSong);
  }, [currentSong, isLiked, toggleLike]);

  const canOpenCurrentAlbum = Boolean(
    currentSong &&
      (currentSong.album?.mid?.trim() ||
        (currentSong.album?.id && currentSong.album.id > 0) ||
        currentSong.album?.name?.trim())
  );

  const handleOpenCurrentAlbum = useCallback(() => {
    if (!currentSong || !canOpenCurrentAlbum) return;
    const songPlatform = resolvePlatform(currentSong.platform);
    const albumMid = currentSong.album?.mid?.trim();
    const albumId = currentSong.album?.id;
    const albumName = currentSong.album?.name?.trim();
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
  }, [currentSong, canOpenCurrentAlbum, openPlaylist, navigateSearch]);

  return (
    <div
      onPointerDown={(e) =>
        beginPull(e, {
          source: 'blank',
          activatePx: 12,
          onlyBlankOrCover: true,
        })
      }
      className="relative z-10 w-full h-full flex flex-col overflow-hidden"
    >
      {/* ================= TOP STAGE HEADER (Editorial & Art Theater Shared Chrome) ================= */}
      <header
        data-tauri-drag-region
        onDoubleClick={handleStageHeaderDoubleClick}
        {...(isTheaterMode ? theaterHud.chromeHoverHandlers : {})}
        className={`group/winbar relative z-30 shrink-0 grid grid-cols-[1fr_auto_1fr] items-center min-h-[48px] px-[clamp(20px,2.8vw,48px)] pt-[clamp(14px,1.6vh,24px)] pb-2 select-none transition-[opacity,transform] duration-300 ease-out ${
          isTheaterMode && !theaterHud.hudVisible
            ? 'opacity-0 -translate-y-3 pointer-events-none'
            : 'opacity-100 translate-y-0'
        }`}
      >
        {/* Left: Collapse Stage Button (click or pull down) + Flexible Drag Spacer */}
        <div data-tauri-drag-region className="flex items-center h-full min-w-0">
          <div
            data-tauri-drag-region="false"
            className="flex items-center shrink-0"
          >
            <button
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                beginPull(e, { source: 'collapse-btn', activatePx: 6 });
              }}
              onClick={() => {
                if (shouldSuppressClick('collapse-btn')) return;
                setLyricsOpen(false);
              }}
              aria-label="收起全屏歌词舞台"
              title="收起歌词舞台（点击或下拉，Esc）"
              className="btn-press btn-press-icon inline-flex items-center justify-center w-9 h-9 rounded-full bg-white/[0.1] hover:bg-white/[0.18] border border-white/[0.12] backdrop-blur-xl text-white/80 hover:text-white cursor-pointer"
            >
              <ChevronDown className="w-5 h-5" strokeWidth={1.75} />
            </button>
          </div>
          <div className="flex-1 h-full min-w-[16px]" data-tauri-drag-region />
        </div>

        {/* Center: Quiet Floating Pill Tabs (inactive tabs stay frameless to reduce visual noise) */}
        <nav
          aria-label="歌词舞台视图切换"
          data-tauri-drag-region="false"
          className="inline-flex items-center gap-1.5"
        >
          {STAGE_TABS.map((item) => {
            const active = stageTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStageTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`btn-press relative px-4 sm:px-5 h-9 rounded-full text-[13px] tracking-tight ${
                  active
                    ? 'text-[#141418] font-semibold'
                    : 'bg-transparent hover:bg-white/[0.12] text-white/65 hover:text-white font-medium'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="stage-tab-pill"
                    transition={pillTransition}
                    className="absolute inset-0 rounded-full bg-gradient-to-b from-white via-white/[0.97] to-white/[0.91] shadow-[inset_0_1px_0_#ffffff,inset_0_-1px_0_rgba(14,18,30,0.14),0_6px_20px_rgba(2,5,14,0.28)]"
                  />
                )}
                <span className="relative z-10 inline-flex items-center gap-1.5">
                  <span>{item.label}</span>
                  {item.id === 'queue' && queueLength > 0 && (
                    <span
                      className={`text-[11px] tabular-nums ${
                        active ? 'text-[#141418]/60' : 'text-white/55'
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

        {/* Right: Flexible Drag Spacer + Theater Quick Action + ESC Collapse + Window Controls (No duplicate StageStylePicker — lives in bottom LyricToolbar!) */}
        <div
          data-tauri-drag-region
          className="flex items-center justify-end h-full min-w-0"
        >
          <div className="flex-1 h-full min-w-[16px]" data-tauri-drag-region />
          <div
            data-tauri-drag-region="false"
            className="flex items-center shrink-0"
          >
            <div className="flex items-center gap-2">
              {isTheaterMode &&
                (isJizuraMode ? (
                  <button
                    type="button"
                    onClick={rerollJizuraCut}
                    title="重抽分镜 (R)"
                    className="btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.16] backdrop-blur-xl text-[12px] font-medium text-white/90 hover:text-white"
                  >
                    <Dices
                      className="w-3.5 h-3.5 shrink-0 text-amber-200"
                      strokeWidth={1.75}
                    />
                    <span>JIZURA 重抽</span>
                    <kbd className="kbd-cap hidden sm:inline-flex !bg-white/[0.12] !border-white/[0.2] !text-white/85">
                      R
                    </kbd>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={cycleFoliaTheme}
                    title="切换 Folia 场景 (T)"
                    className="btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.16] backdrop-blur-xl text-[12px] font-medium text-white/90 hover:text-white"
                  >
                    <Sparkles
                      className="w-3.5 h-3.5 shrink-0 text-violet-200"
                      strokeWidth={1.75}
                    />
                    <span>换 Folia</span>
                    <kbd className="kbd-cap hidden sm:inline-flex !bg-white/[0.12] !border-white/[0.2] !text-white/85">
                      T
                    </kbd>
                  </button>
                ))}
              <button
                type="button"
                onClick={() => setLyricsOpen(false)}
                className="btn-press hidden lg:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full bg-white/[0.06] hover:bg-white/[0.15] border border-white/[0.1] backdrop-blur-xl text-[11px] font-medium text-white/75 hover:text-white tracking-wide opacity-45 group-hover/winbar:opacity-95 hover:opacity-100 focus-visible:opacity-100"
              >
                <kbd className="kbd-cap !h-[17px] !px-1.5 !bg-white/[0.1] !border-white/[0.18] !text-white/85 text-[9.5px]">
                  ESC
                </kbd>
                <span>收起</span>
              </button>
            </div>
            <StageWindowControls />
          </div>
        </div>
      </header>

      {/* ================= MAIN STAGE CONTENT (stable key="tab-extras" prevents StageExtras unmount/cache wipe) ================= */}
      <main
        className={`relative z-10 flex-1 min-h-0 overflow-visible ${
          isTheaterMode && stageTab === 'playing' ? 'pointer-events-none' : ''
        }`}
      >
        <AnimatePresence initial={false} mode="wait">
          {stageTab === 'playing' ? (
            isTheaterMode ? (
              <div key="tab-theater-playing" className="w-full h-full" />
            ) : (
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
            )
          ) : (
            <motion.div
              key="tab-extras"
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
      <footer
        {...(isTheaterMode ? theaterHud.chromeHoverHandlers : {})}
        className={`relative z-20 shrink-0 px-[clamp(24px,3.2vw,60px)] pb-[clamp(18px,2vh,30px)] pt-2 transition-[opacity,transform] duration-300 ease-out ${
          isTheaterMode && !theaterHud.hudVisible
            ? 'opacity-0 translate-y-4 pointer-events-none'
            : 'opacity-100 translate-y-0'
        }`}
      >
        <div className="w-full max-w-[min(92vw,1840px)] mx-auto px-[clamp(20px,2.2vw,38px)] py-[clamp(12px,1.4vh,18px)] rounded-[24px] bg-white/[0.055] border border-white/[0.11] backdrop-blur-3xl shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_18px_48px_rgba(4,7,18,0.34)]">
          {/* Slender Luminous Progress Bar */}
          <div className="mb-2.5">
            <StageProgressBar />
          </div>

          {/* Controls + LyricToolbar Row (strictly symmetric minmax(0,1fr) side tracks for 1000×800 center lock) */}
          <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2.5 lg:gap-4">
            {/* Left: Compact Track Anchor + Unified Heartbeat Heart + Volume */}
            <div className="flex items-center gap-2 xl:gap-3 min-w-0">
              {currentSong && (
                <>
                  <div className="w-fit min-w-0 max-w-[clamp(136px,15.5vw,320px)] hidden sm:block">
                    {canOpenCurrentAlbum ? (
                      <button
                        type="button"
                        onClick={handleOpenCurrentAlbum}
                        onDoubleClick={(e) => e.stopPropagation()}
                        aria-label={`前往专辑：${currentSong.album?.name || currentSong.title}`}
                        title={
                          currentSong.album?.name
                            ? `${currentSong.title} · 前往专辑《${currentSong.album.name}》`
                            : currentSong.title
                        }
                        className="group/album btn-press inline-flex max-w-full items-center gap-1 min-w-0 text-left text-white/95 hover:text-white transition-colors"
                      >
                        <TextMarquee
                          resetKey={`${currentSong.mid || currentSong.id}:stage-dock:${currentSong.title}`}
                          className="flex-1 basis-auto min-w-0"
                          fadeWidth={16}
                          speedPxPerSec={24}
                          pauseMs={2400}
                        >
                          <p className="text-[clamp(13.5px,1.45vh,16.5px)] font-semibold whitespace-nowrap leading-tight group-hover/album:underline decoration-white/40 underline-offset-2">
                            {currentSong.title}
                          </p>
                        </TextMarquee>
                        <ChevronRight
                          aria-hidden="true"
                          className="w-3.5 h-3.5 shrink-0 text-white/70 opacity-0 -translate-x-0.5 group-hover/album:opacity-85 group-hover/album:translate-x-0 group-focus-visible/album:opacity-85 group-focus-visible/album:translate-x-0 transition-[opacity,transform] duration-150"
                        />
                      </button>
                    ) : (
                      <TextMarquee
                        resetKey={`${currentSong.mid || currentSong.id}:stage-dock:${currentSong.title}`}
                        className="max-w-full"
                        fadeWidth={16}
                        speedPxPerSec={24}
                        pauseMs={2400}
                      >
                        <p
                          title={currentSong.title}
                          onDoubleClick={(e) => e.stopPropagation()}
                          className="text-[clamp(13.5px,1.45vh,16.5px)] font-semibold text-white/95 whitespace-nowrap leading-tight"
                        >
                          {currentSong.title}
                        </p>
                      </TextMarquee>
                    )}
                    <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                      <div className="min-w-0 shrink">
                        <ArtistLinks
                          artists={currentSong.artists}
                          artistText={currentSong.artistText}
                          platform={resolvePlatform(currentSong.platform)}
                          maxVisible={3}
                          popoverPlacement="top"
                          className="text-[clamp(11.5px,1.2vh,13.5px)] text-white/55"
                          linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
                        />
                      </div>
                      {currentSong.album?.name?.trim() && canOpenCurrentAlbum && (
                        <button
                          type="button"
                          onClick={handleOpenCurrentAlbum}
                          onDoubleClick={(e) => e.stopPropagation()}
                          aria-label={`前往专辑：${currentSong.album.name}`}
                          title={`前往专辑：${currentSong.album.name}`}
                          className="group/album btn-press hidden xl:inline-flex items-center gap-1 max-w-[136px] shrink-0 px-1.5 py-[1px] rounded-full bg-white/[0.06] hover:bg-white/[0.14] border border-white/[0.1] text-[11px] text-white/55 hover:text-white/92 transition-colors"
                        >
                          <Disc3
                            aria-hidden="true"
                            className="w-2.5 h-2.5 shrink-0 text-white/45 group-hover/album:text-white/85 transition-colors"
                          />
                          <TextMarquee
                            resetKey={`${currentSong.mid || currentSong.id}:dock-album:${currentSong.album.name}`}
                            className="flex-1 basis-auto min-w-0"
                            fadeWidth={12}
                            speedPxPerSec={22}
                          >
                            <span>{currentSong.album.name}</span>
                          </TextMarquee>
                          <ChevronRight
                            aria-hidden="true"
                            className="w-2.5 h-2.5 shrink-0 text-white/70 opacity-0 -translate-x-0.5 group-hover/album:opacity-85 group-hover/album:translate-x-0 group-focus-visible/album:opacity-85 group-focus-visible/album:translate-x-0 transition-[opacity,transform] duration-150"
                          />
                        </button>
                      )}
                    </div>
                  </div>
                  <motion.button
                    type="button"
                    onClick={handleLikeClick}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
                    aria-label={isLiked ? '取消喜欢' : '添加到我喜欢'}
                    title={isLiked ? '已喜欢' : '喜欢'}
                    style={{
                      color: isLiked ? 'var(--heart-red)' : undefined,
                    }}
                    className="w-8 h-8 rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] shrink-0 text-white/60 hover:text-white transition-colors"
                  >
                    <motion.span
                      key={heartPulseKey}
                      initial={
                        heartPulseKey > 0 && !prefersReducedMotion
                          ? { scale: 0.72 }
                          : false
                      }
                      animate={
                        heartPulseKey > 0 && !prefersReducedMotion
                          ? { scale: [0.72, 1.32, 0.94, 1] }
                          : { scale: 1 }
                      }
                      transition={{
                        duration: 0.36,
                        ease: [0.22, 1, 0.36, 1],
                      }}
                      className="inline-flex items-center justify-center"
                    >
                      <Heart
                        className="w-4 h-4"
                        strokeWidth={1.8}
                        fill={isLiked ? 'currentColor' : 'none'}
                        style={{
                          filter: isLiked
                            ? 'drop-shadow(0 0 8px rgba(251, 113, 133, 0.52))'
                            : 'none',
                          transition: 'filter 200ms var(--ease-out)',
                        }}
                      />
                    </motion.span>
                  </motion.button>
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
                  setPlayMode(playMode === 'shuffle' ? 'loop' : 'shuffle');
                }}
                title={
                  playMode === 'shuffle' ? '随机播放（已开启）' : '随机播放'
                }
                aria-label="随机播放"
                className={`btn-press btn-press-icon relative w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-white/[0.09] ${
                  playMode === 'shuffle'
                    ? 'text-white'
                    : 'text-white/55 hover:text-white'
                }`}
              >
                <Shuffle className="w-[16px] h-[16px]" strokeWidth={1.8} />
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
                className="btn-press btn-press-icon w-9 h-9 rounded-full inline-flex items-center justify-center text-white/85 hover:text-white hover:bg-white/[0.1]"
              >
                <SkipBack
                  className="w-[19px] h-[19px] fill-current"
                  strokeWidth={1.75}
                />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
                aria-label={isPlaying ? '暂停' : '播放'}
                className="btn-press w-11 h-11 rounded-full inline-flex items-center justify-center bg-white/[0.94] hover:bg-white text-[#101423] shadow-[0_6px_24px_rgba(255,255,255,0.28)]"
              >
                {isPlaying ? (
                  <Pause className="w-5 h-5 fill-current" strokeWidth={1.75} />
                ) : (
                  <Play
                    className="w-5 h-5 fill-current ml-0.5"
                    strokeWidth={1.75}
                  />
                )}
              </button>

              <button
                type="button"
                onClick={() => nextTrack(true)}
                title="下一首"
                aria-label="下一首"
                className="btn-press btn-press-icon w-9 h-9 rounded-full inline-flex items-center justify-center text-white/85 hover:text-white hover:bg-white/[0.1]"
              >
                <SkipForward
                  className="w-[19px] h-[19px] fill-current"
                  strokeWidth={1.75}
                />
              </button>

              <div ref={stageRepeatRef} className="relative">
                <button
                  type="button"
                  onClick={() => setStageRepeatOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={stageRepeatOpen}
                  title={repeatModeTitle(playMode)}
                  aria-label={repeatModeTitle(playMode)}
                  className={`btn-press btn-press-icon relative w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-white/[0.09] ${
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
                            : { opacity: 0, scale: 0.96, y: 5 }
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
                                transition: { duration: 0.09 },
                              }
                            : {
                                opacity: 0,
                                scale: 0.97,
                                y: 3,
                                transition: {
                                  duration: 0.12,
                                  ease: EASE_OUT_CUBIC,
                                },
                              }
                        }
                        transition={{
                          duration: prefersReducedMotion ? 0.1 : 0.17,
                          ease: EASE_OUT_CUBIC,
                        }}
                        style={{
                          transformOrigin: '50% 100%',
                          backgroundColor:
                            'var(--glass-popover-bg, rgba(14, 18, 30, 0.72))',
                        }}
                        className="w-[158px] rounded-2xl border border-white/[0.16] p-1.5 backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_18px_44px_rgba(4,7,16,0.48)]"
                      >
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
                                className={`btn-press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left ${
                                  selected
                                    ? 'bg-white/[0.15] text-white'
                                    : 'text-white/75 hover:bg-white/[0.08] hover:text-white'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <Icon className="w-4 h-4 shrink-0 text-rose-300" />
                                  <span className="text-[12.5px] font-medium">
                                    {opt.label}
                                  </span>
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

            {/* Right: Lyricify Precision Floating Toolbar embedded cleanly inside the Dock */}
            <div className="flex items-center justify-end min-w-0">
              <LyricToolbar embedded />
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
});

export function LyricsStage() {
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const stageTab = usePlayerStore((s) => s.stageTab);
  const stageMode = usePlayerStore((s) => s.stageMode);
  const foliaTheme = usePlayerStore((s) => s.foliaTheme);
  const jizuraConfig = usePlayerStore((s) => s.jizuraConfig);
  const stylePickerOpen = usePlayerStore((s) => s.stylePickerOpen);
  const setStylePickerOpen = usePlayerStore((s) => s.setStylePickerOpen);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const setCurrentLyrics = usePlayerStore((s) => s.setCurrentLyrics);
  const setLyricsLoading = usePlayerStore((s) => s.setLyricsLoading);

  const prefersReducedMotion = useAppReducedMotion();
  const [stageRepeatOpen, setStageRepeatOpen] = useState(false);
  const stageRepeatRef = useRef<HTMLDivElement | null>(null);
  const stageRootRef = useRef<HTMLElement | null>(null);

  const isTheaterMode = stageMode !== 'classic';
  const isJizuraMode = stageMode === 'jizura';
  const isFoliaMode = stageMode === 'folia';
  const hasSingableLyrics = Boolean(
    currentLyrics && currentLyrics.lines.length > 0
  );
  const theaterHud = useTheaterIdleHud({
    enabled: lyricsOpen && isTheaterMode && stageTab === 'playing',
    lockedVisible: !isPlaying || stylePickerOpen || stageRepeatOpen,
    idleDelayMs: 3000,
  });
  const pauseBackdropForTheater =
    stageTab === 'playing' &&
    ((isJizuraMode && hasSingableLyrics && !jizuraConfig.blendAlbumBackdrop) ||
      (isFoliaMode && foliaTheme === 'folia-orbit'));

  // Unified vertical pull-down + left-edge right-swipe motion values
  const pullY = useMotionValue(0);
  const pullX = useMotionValue(0);
  const pullScale = useTransform([pullY, pullX], ([y, x]: number[]) => {
    const progress = Math.max(
      Math.min(1, Math.max(0, y) / 160),
      Math.min(1, Math.max(0, x) / 220)
    );
    return 1 - progress * 0.035;
  });
  const pullRadius = useTransform([pullY, pullX], ([y, x]: number[]) => {
    const progress = Math.max(
      Math.min(1, Math.max(0, y) / 110),
      Math.min(1, Math.max(0, x) / 140)
    );
    return progress * 24;
  });
  const pullBackdropOpacity = useTransform(
    [pullY, pullX],
    ([y, x]: number[]) => {
      const activeDist = Math.max(Math.abs(y), Math.max(0, x));
      return activeDist <= 0
        ? 0
        : Math.max(0.06, 0.46 * (1 - Math.min(1, activeDist / 280) * 0.86));
    }
  );

  const pullAnimRef = useRef<ReturnType<typeof animate> | null>(null);
  const edgeSwipeAnimRef = useRef<ReturnType<typeof animate> | null>(null);
  const isPullingRef = useRef(false);
  const isEdgeSwipingRef = useRef(false);
  const dismissedByGestureRef = useRef(false);
  const [gestureExitMode, setGestureExitMode] = useState<
    'none' | 'pull' | 'edge-swipe'
  >('none');
  const [isPulling, setIsPulling] = useState(false);
  const [readyToDismiss, setReadyToDismiss] = useState(false);
  const [isEdgeSwiping, setIsEdgeSwiping] = useState(false);
  const [readyToEdgeDismiss, setReadyToEdgeDismiss] = useState(false);

  // Lightweight FLIP cover fly-in / fly-out ghost state
  const flipSeqRef = useRef(0);
  const prevLyricsOpenRef = useRef(lyricsOpen);
  const prevSampleStyleRef = useRef(playerStyle);
  const lastStageCoverRef = useRef<CoverRectSnapshot | null>(null);
  const [flipGhost, setFlipGhost] = useState<FlipCoverGhostState | null>(null);

  // Keep fresh snapshot of the visible stage cover across layout switches & play/pause scale springs
  useEffect(() => {
    if (prevSampleStyleRef.current !== playerStyle) {
      prevSampleStyleRef.current = playerStyle;
      lastStageCoverRef.current = null;
    }
    if (!lyricsOpen || isTheaterMode || stageTab !== 'playing') {
      if (isTheaterMode || stageTab !== 'playing') {
        lastStageCoverRef.current = null;
      }
      return;
    }
    const capture = () => {
      const snap = getStageCoverSnapshot(stageRootRef.current, false);
      if (snap) lastStageCoverRef.current = snap;
    };
    const rafId = window.requestAnimationFrame(capture);
    const midTimer = window.setTimeout(capture, 260);
    const steadyTimer = window.setTimeout(capture, 520);
    window.addEventListener('resize', capture);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(midTimer);
      window.clearTimeout(steadyTimer);
      window.removeEventListener('resize', capture);
    };
  }, [
    lyricsOpen,
    isTheaterMode,
    stageTab,
    playerStyle,
    currentSong?.mid,
    isPlaying,
  ]);

  // Silently preheat current cover display decode for 0ms FLIP & stage cover hit
  useEffect(() => {
    if (currentSong?.coverUrl) {
      void preheatStageCoverImage(currentSong.coverUrl);
    }
  }, [currentSong?.coverUrl]);

  // Hide real target cover cleanly during open-FLIP to guarantee zero double-image handoff
  useLayoutEffect(() => {
    if (
      !flipGhost ||
      flipGhost.direction !== 'open' ||
      prefersReducedMotion ||
      !stageRootRef.current
    ) {
      return;
    }
    const target = stageRootRef.current.querySelector<HTMLElement>(
      '[data-stage-cover="true"]'
    );
    if (!target) return;
    const prevVisibility = target.style.visibility;
    target.style.visibility = 'hidden';
    return () => {
      target.style.visibility = prevVisibility;
    };
  }, [flipGhost, prefersReducedMotion]);

  // Trigger FLIP cover transition on stage open / close (strictly respects useAppReducedMotion)
  useLayoutEffect(() => {
    const wasOpen = prevLyricsOpenRef.current;
    prevLyricsOpenRef.current = lyricsOpen;
    if (wasOpen === lyricsOpen) return;

    if (prefersReducedMotion || !currentSong?.coverUrl) {
      setFlipGhost(null);
      return;
    }

    if (lyricsOpen) {
      // Opening: fly from PlayerBar cover -> Target stage cover
      if (isTheaterMode || stageTab !== 'playing') return;
      const fromRect = getPlayerBarCoverSnapshot();
      if (!fromRect) return;

      let cancelled = false;
      const raf = window.requestAnimationFrame(() => {
        if (cancelled) return;
        const toRect = getStageCoverSnapshot(stageRootRef.current, true);
        if (!toRect) return;
        flipSeqRef.current += 1;
        setFlipGhost({
          id: flipSeqRef.current,
          coverUrl: currentSong.coverUrl,
          from: fromRect,
          to: toRect,
          direction: 'open',
        });
      });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(raf);
      };
    }

    // Closing: skip cover FLIP if stage already glided off-screen via pull/swipe momentum
    if (dismissedByGestureRef.current) {
      return;
    }
    if (isTheaterMode || stageTab !== 'playing') return;

    const fromRect =
      getStageCoverSnapshot(stageRootRef.current, false) ??
      lastStageCoverRef.current;
    const toRect = getPlayerBarCoverSnapshot();
    if (!fromRect || !toRect) return;

    flipSeqRef.current += 1;
    setFlipGhost({
      id: flipSeqRef.current,
      coverUrl: currentSong.coverUrl,
      from: fromRect,
      to: toRect,
      direction: 'close',
    });
  }, [
    lyricsOpen,
    prefersReducedMotion,
    currentSong?.coverUrl,
    isTheaterMode,
    stageTab,
  ]);

  const closeStage = useCallback(() => {
    const liveCover = getStageCoverSnapshot(stageRootRef.current, false);
    if (liveCover) {
      lastStageCoverRef.current = liveCover;
    }
    setLyricsOpen(false);
  }, [setLyricsOpen]);

  // Reset gesture & hoisted picker cleanly on open/close
  useEffect(() => {
    if (lyricsOpen) {
      pullAnimRef.current?.stop();
      pullAnimRef.current = null;
      edgeSwipeAnimRef.current?.stop();
      edgeSwipeAnimRef.current = null;
      pullY.set(0);
      pullX.set(0);
      isPullingRef.current = false;
      isEdgeSwipingRef.current = false;
      dismissedByGestureRef.current = false;
      setGestureExitMode('none');
      setIsPulling(false);
      setReadyToDismiss(false);
      setIsEdgeSwiping(false);
      setReadyToEdgeDismiss(false);
    } else {
      setStylePickerOpen(false);
      setStageRepeatOpen(false);
    }
  }, [lyricsOpen, pullY, pullX, setStylePickerOpen]);

  useEffect(() => {
    return () => {
      pullAnimRef.current?.stop();
      edgeSwipeAnimRef.current?.stop();
    };
  }, []);

  const springPullBack = useCallback(() => {
    pullAnimRef.current?.stop();
    pullAnimRef.current = animate(pullY, 0, {
      type: 'spring',
      stiffness: 420,
      damping: 32,
      mass: 0.85,
    });
  }, [pullY]);

  const springEdgeSwipeBack = useCallback(() => {
    edgeSwipeAnimRef.current?.stop();
    edgeSwipeAnimRef.current = animate(pullX, 0, {
      type: 'spring',
      stiffness: 420,
      damping: 32,
      mass: 0.85,
    });
  }, [pullX]);

  const updatePull = useCallback(
    (rawDy: number) => {
      pullAnimRef.current?.stop();
      pullAnimRef.current = null;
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

  // Momentum-inheriting pull dismiss: carries release velocity off bottom edge before closing lyricsOpen
  const finishPull = useCallback(
    (rawDy: number, velocityPxPerSec: number): boolean => {
      isPullingRef.current = false;
      setIsPulling(false);
      setReadyToDismiss(false);
      if (!shouldDismissPullGesture(rawDy, velocityPxPerSec)) {
        springPullBack();
        return false;
      }

      dismissedByGestureRef.current = true;
      setGestureExitMode('pull');
      setStylePickerOpen(false);

      if (prefersReducedMotion) {
        setLyricsOpen(false);
        return true;
      }

      const vh = typeof window !== 'undefined' ? window.innerHeight || 900 : 900;
      const targetY = vh + 36;
      const clampedVelocity = Math.max(480, Math.min(3200, velocityPxPerSec));
      let closed = false;
      const commitClose = () => {
        if (closed) return;
        closed = true;
        setLyricsOpen(false);
      };

      pullAnimRef.current?.stop();
      const controls = animate(pullY, targetY, {
        type: 'spring',
        velocity: clampedVelocity,
        stiffness: 290,
        damping: 34,
        mass: 0.88,
        restDelta: 10,
        restSpeed: 60,
        onUpdate: (latest) => {
          if (latest >= vh * 0.94) {
            commitClose();
          }
        },
      });
      pullAnimRef.current = controls;
      controls.then(commitClose);
      return true;
    },
    [prefersReducedMotion, pullY, setLyricsOpen, setStylePickerOpen, springPullBack]
  );

  const cancelPull = useCallback(() => {
    isPullingRef.current = false;
    setIsPulling(false);
    setReadyToDismiss(false);
    springPullBack();
  }, [springPullBack]);

  const updateEdgeSwipe = useCallback(
    (rawDx: number) => {
      edgeSwipeAnimRef.current?.stop();
      edgeSwipeAnimRef.current = null;
      if (!isEdgeSwipingRef.current) {
        isEdgeSwipingRef.current = true;
        setIsEdgeSwiping(true);
      }
      pullX.set(computeDampedEdgeSwipeOffset(rawDx));
      const nextReady = rawDx > STAGE_EDGE_SWIPE_DISMISS_DISTANCE_PX;
      setReadyToEdgeDismiss((prev) => (prev === nextReady ? prev : nextReady));
    },
    [pullX]
  );

  const finishEdgeSwipe = useCallback(
    (rawDx: number, velocityPxPerSec: number): boolean => {
      isEdgeSwipingRef.current = false;
      setIsEdgeSwiping(false);
      setReadyToEdgeDismiss(false);
      if (!shouldDismissEdgeSwipe(rawDx, velocityPxPerSec)) {
        springEdgeSwipeBack();
        return false;
      }

      dismissedByGestureRef.current = true;
      setGestureExitMode('edge-swipe');
      setStylePickerOpen(false);

      if (prefersReducedMotion) {
        setLyricsOpen(false);
        return true;
      }

      const vw = typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440;
      const targetX = vw + 40;
      const clampedVelocity = Math.max(520, Math.min(3400, velocityPxPerSec));
      let closed = false;
      const commitClose = () => {
        if (closed) return;
        closed = true;
        setLyricsOpen(false);
      };

      edgeSwipeAnimRef.current?.stop();
      const controls = animate(pullX, targetX, {
        type: 'spring',
        velocity: clampedVelocity,
        stiffness: 290,
        damping: 34,
        mass: 0.88,
        restDelta: 10,
        restSpeed: 60,
        onUpdate: (latest) => {
          if (latest >= vw * 0.94) {
            commitClose();
          }
        },
      });
      edgeSwipeAnimRef.current = controls;
      controls.then(commitClose);
      return true;
    },
    [
      prefersReducedMotion,
      pullX,
      setLyricsOpen,
      setStylePickerOpen,
      springEdgeSwipeBack,
    ]
  );

  const cancelEdgeSwipe = useCallback(() => {
    isEdgeSwipingRef.current = false;
    setIsEdgeSwiping(false);
    setReadyToEdgeDismiss(false);
    springEdgeSwipeBack();
  }, [springEdgeSwipeBack]);

  const pullDismissController = useMemo<StagePullDismissController>(
    () => ({
      updatePull,
      finishPull,
      cancelPull,
      updateEdgeSwipe,
      finishEdgeSwipe,
      cancelEdgeSwipe,
      isPulling,
      readyToDismiss,
      isEdgeSwiping,
      readyToEdgeDismiss,
    }),
    [
      updatePull,
      finishPull,
      cancelPull,
      updateEdgeSwipe,
      finishEdgeSwipe,
      cancelEdgeSwipe,
      isPulling,
      readyToDismiss,
      isEdgeSwiping,
      readyToEdgeDismiss,
    ]
  );

  // Unified left-edge right-swipe across all 3 layouts + Art Theater
  useStageLeftEdgeSwipe(lyricsOpen && !stylePickerOpen, pullDismissController);

  // Mouse back side button (button === 3) closes fullscreen stage and blocks browser back
  useStageMouseBackButton(lyricsOpen, closeStage);

  const handleStageDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (isPullingRef.current || isEdgeSwipingRef.current) return;
      if (!isStageBlankTarget(e.target, e.clientY)) return;
      closeStage();
    },
    [closeStage]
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
        e.stopPropagation();
        setStageRepeatOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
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
        closeStage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lyricsOpen, closeStage]);

  const stageLayoutKey = isTheaterMode ? 'editorial' : playerStyle;

  const sectionExit =
    gestureExitMode !== 'none'
      ? { opacity: 0, transition: { duration: 0.01 } }
      : prefersReducedMotion
        ? { opacity: 0, transition: { duration: 0.18 } }
        : {
            y: '100%',
            opacity: 0.92,
            transition: { duration: 0.34, ease: [0.32, 0.72, 0, 1] as const },
          };

  return (
    <>
      <AnimatePresence>
        {lyricsOpen && (
          <motion.section
            ref={stageRootRef}
            key="lyrics-stage"
            role="dialog"
            data-lyrics-stage-root="true"
            data-active-stage-layout={stageLayoutKey}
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
            exit={sectionExit}
            transition={{ duration: 0.44, ease: [0.32, 0.72, 0, 1] }}
            onDoubleClick={handleStageDoubleClick}
            style={
              {
                // Stage backdrop is always forceDark — pin stage-local optical tokens so
                // light app theme never turns dark-stage popovers or skeletons white-on-white.
                '--glass-popover-bg': 'rgba(14, 18, 30, 0.72)',
                '--glass-border': 'rgba(255, 255, 255, 0.11)',
                '--cover-hairline': 'rgba(255, 255, 255, 0.14)',
                '--cover-top-bevel': 'rgba(255, 255, 255, 0.24)',
                '--skeleton-bg': 'rgba(255, 255, 255, 0.068)',
                '--skeleton-bevel': 'rgba(255, 255, 255, 0.08)',
                '--skeleton-sheen':
                  'linear-gradient(115deg, transparent 22%, rgba(255, 255, 255, 0.105) 50%, transparent 78%)',
              } as React.CSSProperties
            }
            className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-transparent text-white select-none"
          >
            {/* Soft dimmed backdrop revealed while pulling downward or swiping from left edge */}
            <motion.div
              aria-hidden="true"
              style={{ opacity: pullBackdropOpacity }}
              className="pointer-events-none absolute inset-0 bg-black"
            />

            <StageStylePickerHostProvider>
              <StagePullDismissProvider value={pullDismissController}>
                <motion.div
                  style={
                    prefersReducedMotion
                      ? { y: pullY, x: pullX }
                      : {
                          y: pullY,
                          x: pullX,
                          scale: pullScale,
                          borderRadius: pullRadius,
                        }
                  }
                  className={`relative flex-1 w-full h-full flex flex-col overflow-hidden bg-[#0b0e16] will-change-transform ${
                    isPulling || isEdgeSwiping || gestureExitMode !== 'none'
                      ? 'shadow-[0_32px_88px_rgba(0,0,0,0.68),0_0_0_1px_rgba(255,255,255,0.15),inset_0_1px_0_rgba(255,255,255,0.22)]'
                      : ''
                  } ${
                    isTheaterMode &&
                    stageTab === 'playing' &&
                    !theaterHud.hudVisible
                      ? 'cursor-none'
                      : ''
                  }`}
                >
                  {/* ================= Dual-Layer Custom Wallpaper + Lyricify Apple Music iOS WebGL ================= */}
                  <WallpaperBackdropLayer
                    surface="stage"
                    behindLyrics
                    forceDark
                    paused={pauseBackdropForTheater}
                  />

                  {/* ================= Art Theater Full-Bleed Canvas Layer (behind floating HUD) ================= */}
                  {isTheaterMode && stageTab === 'playing' && (
                    <TheaterStageViewport hudVisible={theaterHud.hudVisible} />
                  )}

                  {/* Left-edge magnetic frosted return pill (shared across all fullscreen player styles) */}
                  <StageLeftReturnPill
                    onClose={closeStage}
                    suppressed={
                      isPulling ||
                      isEdgeSwiping ||
                      (isTheaterMode && !theaterHud.hudVisible)
                    }
                  />

                  {/* Whisper-subtle top pull feedback badge during active pull-down drag */}
                  <StagePullDismissHint
                    visible={isPulling}
                    readyToDismiss={readyToDismiss}
                  />

                  {/* Whisper-subtle left-edge swipe feedback badge during active right-swipe */}
                  <StageEdgeSwipeHint
                    visible={isEdgeSwiping}
                    readyToDismiss={readyToEdgeDismiss}
                  />

                  {/* ================= 3-Layout Crossfade Micro-Scale Switcher (mode="popLayout") ================= */}
                  <div className="relative z-10 flex-1 w-full h-full min-h-0 overflow-hidden">
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.div
                        key={stageLayoutKey}
                        data-stage-layout={stageLayoutKey}
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.975 }
                        }
                        animate={
                          prefersReducedMotion
                            ? { opacity: 1 }
                            : { opacity: 1, scale: 1 }
                        }
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.975 }
                        }
                        transition={{
                          duration: prefersReducedMotion ? 0.12 : 0.24,
                          ease: [0.23, 1, 0.32, 1],
                        }}
                        className="w-full h-full flex flex-col overflow-hidden"
                      >
                        {!isTheaterMode && playerStyle === 'apple' ? (
                          <AppleAmllStage />
                        ) : !isTheaterMode && playerStyle === 'lyricify' ? (
                          <LyricifyImmersiveStage />
                        ) : (
                          <EditorialStageContent
                            isTheaterMode={isTheaterMode}
                            isJizuraMode={isJizuraMode}
                            theaterHud={theaterHud}
                            stageRepeatOpen={stageRepeatOpen}
                            setStageRepeatOpen={setStageRepeatOpen}
                            stageRepeatRef={stageRepeatRef}
                          />
                        )}
                      </motion.div>
                    </AnimatePresence>
                  </div>
                </motion.div>

                {/* Single Top-Level Persistent StageStylePicker Popover Host (survives all layout/mode switches!) */}
                <StageStylePickerHost />
              </StagePullDismissProvider>
            </StageStylePickerHostProvider>
          </motion.section>
        )}
      </AnimatePresence>

      {/* Pure GPU Compositor FLIP Cover Fly-In / Fly-Out Spring Transition Overlay (translate3d/scale/rotate only) */}
      <AnimatePresence>
        {flipGhost && !prefersReducedMotion && (() => {
          const toW = Math.max(1, flipGhost.to.width);
          const toH = Math.max(1, flipGhost.to.height);
          const fromCenterX = flipGhost.from.left + flipGhost.from.width / 2;
          const fromCenterY = flipGhost.from.top + flipGhost.from.height / 2;
          const toCenterX = flipGhost.to.left + toW / 2;
          const toCenterY = flipGhost.to.top + toH / 2;
          const dx = fromCenterX - toCenterX;
          const dy = fromCenterY - toCenterY;
          const fromScaleX =
            (flipGhost.from.width * flipGhost.from.scale) / toW;
          const fromScaleY =
            (flipGhost.from.height * flipGhost.from.scale) / toH;
          const toScale = flipGhost.to.scale;
          const initialTransform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${fromScaleX.toFixed(4)}, ${fromScaleY.toFixed(4)}) rotate(${flipGhost.from.rotateDeg}deg)`;
          const targetTransform = `translate3d(0px, 0px, 0) scale(${toScale.toFixed(4)}, ${toScale.toFixed(4)}) rotate(${flipGhost.to.rotateDeg}deg)`;

          return (
            <motion.div
              key={`stage-flip-cover-${flipGhost.id}`}
              aria-hidden="true"
              initial={{
                transform: initialTransform,
                opacity: 0.98,
              }}
              animate={{
                transform: targetTransform,
                opacity: flipGhost.direction === 'open' ? 1 : [0.98, 1, 0],
              }}
              exit={{ opacity: 0, transition: { duration: 0.06 } }}
              transition={{
                transform: {
                  type: 'spring',
                  stiffness: 320,
                  damping: 30,
                  mass: 0.88,
                },
                opacity:
                  flipGhost.direction === 'open'
                    ? { duration: 0.2, ease: EASE_OUT_CUBIC }
                    : {
                        duration: 0.34,
                        times: [0, 0.78, 1],
                        ease: 'easeOut',
                      },
              }}
              onAnimationComplete={() => {
                setFlipGhost((cur) => (cur?.id === flipGhost.id ? null : cur));
              }}
              style={{
                left: flipGhost.to.left,
                top: flipGhost.to.top,
                width: toW,
                height: toH,
                borderRadius: flipGhost.to.borderRadius,
                transformOrigin: 'center center',
                outline: '1px solid transparent',
              }}
              className="pointer-events-none fixed z-[70] overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.46)] [isolation:isolate] [backface-visibility:hidden] will-change-transform"
            >
              <img
                src={flipGhost.coverUrl}
                alt=""
                className="w-full h-full object-cover select-none"
                draggable={false}
              />
              <div
                aria-hidden="true"
                style={{
                  borderRadius: 'inherit',
                  backgroundImage:
                    'linear-gradient(160deg, rgba(255,255,255,0.075) 0%, rgba(255,255,255,0.015) 26%, transparent 52%)',
                  boxShadow:
                    'inset 0 0 0 1px var(--cover-hairline, rgba(255,255,255,0.14)), inset 0 1px 0.5px var(--cover-top-bevel, rgba(255,255,255,0.24)), inset 0 -1px 0.5px rgba(0,0,0,0.36)',
                }}
                className="pointer-events-none absolute inset-0"
              />
            </motion.div>
          );
        })()}
      </AnimatePresence>
    </>
  );
}

export default LyricsStage;
