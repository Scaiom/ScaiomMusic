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
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import {
  AlertCircle,
  Check,
  ChevronUp,
  Compass,
  Disc3,
  GripVertical,
  Heart,
  History,
  ListMusic,
  ListOrdered,
  ListPlus,
  Loader2,
  LocateFixed,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { isTauriRuntime } from '../services/api';
import { isSongLiked, usePlayerStore } from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type PlayMode,
  type PlayQuality,
  type Song,
} from '../types/music';
import { ArtistLinks } from './ArtistLinks';
import { PlatformBadge } from './PlatformBadge';
import { PlayingEqBars } from './PlayingEqBars';
import {
  ProgressSectionMarkers,
  snapRatioToSectionMarker,
} from './ProgressSectionMarkers';
import { TextMarquee } from './TextMarquee';
import {
  analyzeSongSections,
  findNearbySectionMarker,
  type SongSectionMarker,
} from '../utils/songSections';

type RepeatModeOption = Exclude<PlayMode, 'shuffle'>;

interface RepeatOptionItem {
  value: RepeatModeOption;
  title: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const REPEAT_OPTIONS: RepeatOptionItem[] = [
  {
    value: 'loop',
    title: '列表循环',
    icon: Repeat,
  },
  {
    value: 'single',
    title: '单曲循环',
    icon: Repeat1,
  },
  {
    value: 'sequence',
    title: '顺序播放',
    icon: ListOrdered,
  },
];

const HEART_BURST_SPARKS = [
  { angleDeg: -82, dist: 19, color: '#fb7185', size: 4.5 },
  { angleDeg: -22, dist: 17, color: '#f5cf86', size: 3.8 },
  { angleDeg: 38, dist: 18, color: '#fda4af', size: 4.2 },
  { angleDeg: 98, dist: 17, color: '#fb7185', size: 3.8 },
  { angleDeg: 158, dist: 18, color: '#f5cf86', size: 4.4 },
  { angleDeg: 218, dist: 17, color: '#fda4af', size: 4 },
] as const;

const TRACK_COVER_VARIANTS = {
  initial: ({ dir, reduced }: { dir: number; reduced: boolean }) =>
    reduced
      ? { opacity: 0 }
      : { opacity: 0, x: dir * 14, scale: 0.94 },
  animate: ({ reduced }: { dir: number; reduced: boolean }) => ({
    opacity: 1,
    x: 0,
    scale: 1,
    transition: reduced
      ? { duration: 0.08 }
      : { duration: 0.24, ease: EASE_OUT_CUBIC },
  }),
  exit: ({ dir, reduced }: { dir: number; reduced: boolean }) =>
    reduced
      ? { opacity: 0, transition: { duration: 0.06 } }
      : {
          opacity: 0,
          x: dir * -14,
          scale: 0.94,
          transition: { duration: 0.16, ease: EASE_OUT_CUBIC },
        },
};

const TRACK_META_VARIANTS = {
  initial: ({ dir, reduced }: { dir: number; reduced: boolean }) =>
    reduced ? { opacity: 0 } : { opacity: 0, x: dir * 16 },
  animate: ({ reduced }: { dir: number; reduced: boolean }) => ({
    opacity: 1,
    x: 0,
    transition: reduced
      ? { duration: 0.08 }
      : { duration: 0.22, ease: EASE_OUT_CUBIC },
  }),
  exit: ({ dir, reduced }: { dir: number; reduced: boolean }) =>
    reduced
      ? { opacity: 0, transition: { duration: 0.06 } }
      : {
          opacity: 0,
          x: dir * -16,
          transition: { duration: 0.15, ease: EASE_OUT_CUBIC },
        },
};

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

interface QualityOption {
  value: PlayQuality;
  badge: string;
  title: string;
  desc: string;
  premium?: boolean;
}

const QUALITY_OPTIONS: QualityOption[] = [
  {
    value: 'sq',
    badge: 'SQ',
    title: '无损品质 SQ',
    desc: '16-bit / 44.1kHz FLAC',
    premium: true,
  },
  {
    value: 'hq',
    badge: 'HQ',
    title: '极高音质 HQ',
    desc: '320kbps MP3',
  },
  {
    value: 'std',
    badge: 'STD',
    title: '标准音质 STD',
    desc: '128kbps MP3',
  },
];

const DOCK_POPOVER_SPRING = {
  type: 'spring' as const,
  stiffness: 500,
  damping: 34,
  mass: 0.68,
};

const DOCK_POPOVER_EXIT = {
  duration: 0.105,
  ease: EASE_OUT_CUBIC,
};

const DOCK_BUBBLE_ENTER = {
  duration: 0.14,
  ease: EASE_OUT_CUBIC,
};

const DOCK_BUBBLE_EXIT = {
  duration: 0.09,
  ease: EASE_OUT_CUBIC,
};

const DOCK_TIP_OPEN_DELAY_MS = 350;
const DOCK_TIP_GRACE_MS = 65;
const DOCK_TIP_WARM_POOL_MS = 450;

const GLASS_DOCK_BG_LIGHT =
  'var(--glass-dock-bg, linear-gradient(180deg, rgba(255, 255, 255, 0.76) 0%, rgba(246, 249, 255, 0.66) 100%))';
const GLASS_DOCK_BG_DARK =
  'var(--glass-dock-bg, linear-gradient(180deg, rgba(28, 34, 52, 0.64) 0%, rgba(16, 20, 34, 0.72) 100%))';
const GLASS_POPOVER_BG_LIGHT =
  'var(--glass-popover-bg, rgba(251, 252, 255, 0.80))';
const GLASS_POPOVER_BG_DARK =
  'var(--glass-popover-bg, rgba(17, 21, 35, 0.78))';
const GLASS_SHADOW_FLOAT_LIGHT =
  'var(--glass-shadow-float, 0 2px 6px rgba(22, 33, 58, 0.08), 0 12px 28px -6px rgba(22, 33, 58, 0.13), 0 28px 64px -16px rgba(22, 33, 58, 0.14))';
const GLASS_SHADOW_FLOAT_DARK =
  'var(--glass-shadow-float, 0 0 0 0.5px rgba(2, 5, 14, 0.58), 0 8px 20px -4px rgba(2, 5, 14, 0.48), 0 26px 64px -14px rgba(2, 5, 14, 0.62))';
const COVER_INSET_SHADOW_LIGHT =
  'inset 0 0 0 1px var(--cover-hairline, rgba(15, 23, 42, 0.10)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.72))';
const COVER_INSET_SHADOW_DARK =
  'inset 0 0 0 1px var(--cover-hairline, rgba(255, 255, 255, 0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.22))';

type DockTooltipId =
  | 'cover'
  | 'heart'
  | 'shuffle'
  | 'prev'
  | 'play'
  | 'next'
  | 'repeat'
  | 'quality'
  | 'lyrics'
  | 'desktop-lyric'
  | 'queue'
  | 'mute';

interface DockTooltipState {
  id: DockTooltipId;
  anchorX: number;
  instant: boolean;
}

/**
 * Applies a subtle 14px right-edge linear fade mask only when content overflows its container,
 * eliminating abrupt ellipsis truncation on the artist line without fading short names.
 */
const OverflowRightFade: React.FC<{
  resetKey: string;
  className?: string;
  children: React.ReactNode;
}> = ({ resetKey, className = '', children }) => {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);

  const measure = useCallback(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const outerW = outer.clientWidth || outer.getBoundingClientRect().width;
    const innerW = Math.max(inner.scrollWidth, inner.offsetWidth);
    const next = outerW > 0 && innerW > outerW + 1.5;
    setOverflowing((prev) => (prev === next ? prev : next));
  }, []);

  useLayoutEffect(() => {
    measure();
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(outer);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [measure, resetKey]);

  return (
    <div
      ref={outerRef}
      className={`overflow-hidden ${className}`}
      style={
        overflowing
          ? {
              maskImage:
                'linear-gradient(to right, #000 0%, #000 calc(100% - 14px), rgba(0, 0, 0, 0.78) calc(100% - 10.6px), rgba(0, 0, 0, 0.34) calc(100% - 5.9px), transparent 100%)',
              WebkitMaskImage:
                'linear-gradient(to right, #000 0%, #000 calc(100% - 14px), rgba(0, 0, 0, 0.78) calc(100% - 10.6px), rgba(0, 0, 0, 0.34) calc(100% - 5.9px), transparent 100%)',
            }
          : undefined
      }
    >
      <div ref={innerRef} className="inline-flex w-max max-w-none items-center">
        {children}
      </div>
    </div>
  );
};

const QUALITY_BADGE_MAP: Record<PlayQuality, string> = {
  sq: 'SQ',
  hq: 'HQ',
  std: 'STD',
};

/**
 * Isolated 60fps progress bar component using pure GPU `transform: scaleX(progressRatio)`
 * and `translate3d` thumb bead so high-frequency currentTimeMs updates cause zero layout reflows.
 */
const ProgressScrubber: React.FC = () => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const isLoadingAudio = usePlayerStore((s) => s.isLoadingAudio);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const prefersReducedMotion = useAppReducedMotion();
  const isLight = themeMode === 'light';
  const hasSong = Boolean(currentSong);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const lastBubbleMetricsRef = useRef<{
    clampedPx: number;
    arrowOffsetPx: number;
  }>({ clampedPx: 0, arrowOffsetPx: 0 });
  const [bubbleMetrics, setBubbleMetrics] = useState<{
    clampedPx: number;
    arrowOffsetPx: number;
  }>({ clampedPx: 0, arrowOffsetPx: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    ratio: number;
    timeMs: number;
  } | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<SongSectionMarker | null>(
    null
  );
  const [snappedMarkerId, setSnappedMarkerId] = useState<string | null>(null);

  useEffect(() => {
    if (hasSong) return;
    setIsDragging(false);
    setDragMs(null);
    setHoverInfo(null);
    setHoveredMarker(null);
    setSnappedMarkerId(null);
  }, [hasSong]);

  const safeDuration = Math.max(durationMs || 1, 1);
  const displayMs = hasSong
    ? isDragging && dragMs !== null
      ? dragMs
      : currentTimeMs
    : 0;
  const progressRatio = hasSong
    ? Math.max(0, Math.min(1, displayMs / safeDuration))
    : 0;

  const sectionMarkers = useMemo(
    () =>
      hasSong
        ? analyzeSongSections(currentSong, currentLyrics, safeDuration)
        : [],
    [currentSong, currentLyrics, hasSong, safeDuration]
  );

  const getRatioFromClientX = useCallback((clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasSong || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rawRatio = getRatioFromClientX(e.clientX);
    const snapped = snapRatioToSectionMarker(
      rawRatio,
      safeDuration,
      sectionMarkers,
      0.012,
      2200
    );
    const targetMs = Math.round(snapped.timeMs);
    setIsDragging(true);
    setDragMs(targetMs);
    setSnappedMarkerId(snapped.snappedMarker?.id ?? null);
    setHoverInfo({ ratio: snapped.ratio, timeMs: targetMs });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasSong) return;
    const rawRatio = getRatioFromClientX(e.clientX);
    if (isDragging) {
      const snapped = snapRatioToSectionMarker(
        rawRatio,
        safeDuration,
        sectionMarkers,
        0.012,
        2200
      );
      const targetMs = Math.round(snapped.timeMs);
      setSnappedMarkerId(snapped.snappedMarker?.id ?? null);
      setDragMs(targetMs);
      setHoverInfo({ ratio: snapped.ratio, timeMs: targetMs });
    } else {
      const targetMs = Math.round(rawRatio * safeDuration);
      setHoverInfo({ ratio: rawRatio, timeMs: targetMs });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasSong || !isDragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const rawRatio = getRatioFromClientX(e.clientX);
    const snapped = snapRatioToSectionMarker(
      rawRatio,
      safeDuration,
      sectionMarkers,
      0.012,
      2200
    );
    const targetMs = Math.round(snapped.timeMs);
    const rect = trackRef.current?.getBoundingClientRect();
    const stillInside = Boolean(
      rect &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom
    );
    setIsDragging(false);
    setDragMs(null);
    setSnappedMarkerId(null);
    if (!stillInside) {
      setHoverInfo(null);
    } else {
      setHoverInfo({
        ratio: rawRatio,
        timeMs: Math.round(rawRatio * safeDuration),
      });
    }
    seekTo(targetMs);
  };

  const handlePointerCancel = () => {
    setIsDragging(false);
    setDragMs(null);
    setSnappedMarkerId(null);
    setHoverInfo(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!hasSong) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      seekTo(Math.max(0, currentTimeMs - 5000));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      seekTo(Math.min(safeDuration, currentTimeMs + 5000));
    }
  };

  const snappedMarker = useMemo(
    () =>
      snappedMarkerId
        ? sectionMarkers.find((m) => m.id === snappedMarkerId) ?? null
        : null,
    [sectionMarkers, snappedMarkerId]
  );

  const activeBubble = !hasSong
    ? null
    : isDragging
      ? { ratio: progressRatio, timeMs: displayMs }
      : hoveredMarker
        ? { ratio: hoveredMarker.ratio, timeMs: hoveredMarker.timeMs }
        : hoverInfo;
  const activeSection =
    snappedMarker ??
    hoveredMarker ??
    (activeBubble
      ? findNearbySectionMarker(sectionMarkers, activeBubble.timeMs, 3200)
      : null);

  const measureBubblePosition = useCallback(
    (ratio: number) => {
      const trackEl = trackRef.current;
      if (!trackEl) return;
      const trackW =
        trackEl.clientWidth || trackEl.getBoundingClientRect().width;
      if (trackW <= 0) return;

      const fallbackWidth = activeSection?.previewText
        ? 180
        : activeSection
          ? 112
          : 52;
      const bubbleW = bubbleRef.current?.offsetWidth || fallbackWidth;
      const halfW = bubbleW / 2;
      const rawPx = Math.max(0, Math.min(1, ratio)) * trackW;
      const minPx = halfW - 16;
      const maxPx = trackW - halfW + 16;
      const clampedPx =
        minPx <= maxPx
          ? Math.max(minPx, Math.min(maxPx, rawPx))
          : trackW / 2;
      const maxArrowShift = Math.max(0, halfW - 10);
      const arrowOffsetPx = Math.max(
        -maxArrowShift,
        Math.min(maxArrowShift, rawPx - clampedPx)
      );

      const next = { clampedPx, arrowOffsetPx };
      lastBubbleMetricsRef.current = next;
      setBubbleMetrics((prev) =>
        Math.abs(prev.clampedPx - next.clampedPx) > 0.25 ||
        Math.abs(prev.arrowOffsetPx - next.arrowOffsetPx) > 0.25
          ? next
          : prev
      );
    },
    [activeSection]
  );

  useLayoutEffect(() => {
    if (!activeBubble) return;
    measureBubblePosition(activeBubble.ratio);
  }, [
    activeBubble,
    activeSection?.id,
    activeSection?.label,
    activeSection?.previewText,
    measureBubblePosition,
  ]);

  useEffect(() => {
    const trackEl = trackRef.current;
    if (!trackEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (activeBubble) {
        measureBubblePosition(activeBubble.ratio);
      }
    });
    ro.observe(trackEl);
    return () => ro.disconnect();
  }, [activeBubble, measureBubblePosition]);

  const renderedBubbleMetrics = activeBubble
    ? bubbleMetrics
    : lastBubbleMetricsRef.current;

  return (
    <div className="flex w-full items-center gap-2.5">
      <span className="tabular-nums w-9 shrink-0 text-right text-[10.5px] font-medium leading-none text-[var(--text-tertiary)]">
        {hasSong ? formatTime(displayMs) : '--:--'}
      </span>

      <div className="relative flex flex-1 items-center">
        <div
          ref={trackRef}
          role="slider"
          tabIndex={hasSong ? 0 : -1}
          aria-disabled={!hasSong}
          aria-label="播放进度"
          aria-valuemin={0}
          aria-valuemax={hasSong ? Math.round(safeDuration / 1000) : 0}
          aria-valuenow={hasSong ? Math.round(displayMs / 1000) : 0}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={() => {
            if (!isDragging) setHoverInfo(null);
          }}
          onKeyDown={handleKeyDown}
          className={`group relative flex h-[18px] w-full items-center touch-none rounded-full focus:outline-none ${
            hasSong ? 'cursor-pointer' : 'cursor-default opacity-50'
          }`}
        >
          {/* Slender luminous progress track */}
          <div
            data-dragging={isDragging ? 'true' : 'false'}
            className="lyric-progress-track w-full overflow-visible"
          >
            {/* Hover preview subtle ghost fill (GPU scaleX, zero reflow) */}
            {hasSong && hoverInfo && !isDragging && (
              <div
                className="pointer-events-none absolute inset-0 w-full origin-left rounded-full will-change-transform"
                style={{
                  transform: `scaleX(${hoverInfo.ratio})`,
                  background: 'var(--progress-buffer)',
                  opacity: 0.45,
                }}
              />
            )}

            {/* Luminous active progress fill (pure GPU scaleX compositor layer) */}
            <div
              className="lyric-progress-fill pointer-events-none absolute inset-0 w-full origin-left will-change-transform"
              style={{
                transform: `scaleX(${progressRatio})`,
              }}
            />

            {/* Audio buffering pure-GPU shimmer sweep along track (reduced-motion safe) */}
            {hasSong && isLoadingAudio && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden rounded-full"
              >
                {prefersReducedMotion ? (
                  <div
                    className="h-full w-full rounded-full"
                    style={{
                      background:
                        'linear-gradient(90deg, var(--accent-soft) 0%, var(--accent) 50%, var(--accent-soft) 100%)',
                      opacity: 0.48,
                    }}
                  />
                ) : (
                  <motion.div
                    initial={{ x: '-100%' }}
                    animate={{ x: '230%' }}
                    transition={{
                      duration: 1.32,
                      repeat: Infinity,
                      ease: 'easeInOut',
                    }}
                    className="h-full w-[44%] rounded-full will-change-transform"
                    style={{
                      background:
                        'linear-gradient(90deg, transparent 0%, var(--accent-soft) 30%, var(--accent) 50%, var(--accent-soft) 70%, transparent 100%)',
                      opacity: 0.82,
                    }}
                  />
                )}
              </div>
            )}

            {/* Zero-reflow GPU-translated thumb bead (sibling so scaleX never squishes circle) */}
            {hasSong && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 will-change-transform"
                style={{
                  transform: `translate3d(${(progressRatio - 1) * 100}%, 0, 0)`,
                }}
              >
                <span
                  className="pointer-events-none absolute right-0 top-1/2 h-[10px] w-[10px] rounded-full"
                  style={{
                    background: 'var(--text-primary)',
                    boxShadow: isLight
                      ? '0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 8px var(--accent-glow)'
                      : '0 0 10px rgba(255, 255, 255, 0.85), 0 0 4px var(--accent-glow)',
                    opacity: isDragging || hoverInfo || hoveredMarker ? 1 : 0,
                    transform: `translate(50%, -50%) scale(${
                      prefersReducedMotion
                        ? 1
                        : isDragging
                          ? 1.22
                          : hoverInfo || hoveredMarker
                            ? 1.08
                            : 0.72
                    })`,
                    transition: prefersReducedMotion
                      ? 'opacity 120ms linear'
                      : 'opacity 150ms var(--ease-out), transform 200ms var(--ease-spring)',
                  }}
                />
              </div>
            )}
          </div>

          {/* Chorus & Bridge entry markers */}
          {hasSong && (
            <ProgressSectionMarkers
              markers={sectionMarkers}
              durationMs={safeDuration}
              hoveredMarkerId={hoveredMarker?.id ?? null}
              snappedMarkerId={snappedMarkerId}
              onSeekToMarker={(m) => seekTo(m.timeMs)}
              onHoverMarker={setHoveredMarker}
            />
          )}
        </div>

        {/* Floating L3 glass time & section tooltip bubble with measured pixel clamp & dynamic pointer triangle */}
        <div
          className="pointer-events-none absolute bottom-[calc(100%+11px)] z-30 -translate-x-1/2"
          style={{ left: `${renderedBubbleMetrics.clampedPx.toFixed(1)}px` }}
        >
          <AnimatePresence>
            {activeBubble && (
              <motion.div
                ref={bubbleRef}
                key="progress-time-bubble"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: 4 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.06 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: 2,
                        transition: DOCK_BUBBLE_EXIT,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : DOCK_BUBBLE_ENTER
                }
                className="pointer-events-none relative rounded-xl px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-primary)] tabular-nums"
                style={{
                  background: isLight
                    ? GLASS_POPOVER_BG_LIGHT
                    : GLASS_POPOVER_BG_DARK,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow: isLight
                    ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}`
                    : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}`,
                  transformOrigin: 'bottom center',
                }}
              >
                <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                  {activeSection && (
                    <span
                      className="inline-flex items-center gap-1 font-semibold"
                      style={{
                        color:
                          activeSection.kind === 'bridge'
                            ? 'var(--accent-secondary)'
                            : 'var(--accent)',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background:
                            activeSection.kind === 'bridge'
                              ? 'var(--accent-secondary)'
                              : 'var(--accent)',
                        }}
                      />
                      <span>{activeSection.label}</span>
                    </span>
                  )}
                  <span className="tabular-nums">{formatTime(activeBubble.timeMs)}</span>
                </div>
                {activeSection?.previewText && (
                  <p className="mt-0.5 max-w-[200px] truncate text-center text-[10px] font-normal text-[var(--text-tertiary)]">
                    {activeSection.previewText}
                  </p>
                )}

                {/* Dynamic downward micro-triangle anchored directly to hovered tick even when bubble edge-clamps */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -bottom-[4.5px] left-1/2 h-2 w-2 rounded-[1.5px]"
                  style={{
                    transform: `translate3d(calc(-50% + ${renderedBubbleMetrics.arrowOffsetPx.toFixed(1)}px), 0, 0) rotate(45deg)`,
                    background: isLight
                      ? GLASS_POPOVER_BG_LIGHT
                      : GLASS_POPOVER_BG_DARK,
                    borderRight: '1px solid var(--glass-border-strong)',
                    borderBottom: '1px solid var(--glass-border-strong)',
                  }}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <span className="tabular-nums w-9 shrink-0 text-left text-[10.5px] font-medium leading-none text-[var(--text-tertiary)]">
        {hasSong ? formatTime(durationMs) : '--:--'}
      </span>
    </div>
  );
};

/**
 * Slender luminous volume slider with pointer capture, 1% precision wheel nudging,
 * pure-GPU spring HUD without `filter: blur`, and gentle percentage-tracking horizontal offset.
 */
interface VolumeSliderProps {
  onMuteTipEnter: (el: HTMLElement) => void;
  onMuteTipLeave: (immediate?: boolean) => void;
  onHudVisibleChange?: (visible: boolean) => void;
}

const VolumeSlider: React.FC<VolumeSliderProps> = ({
  onMuteTipEnter,
  onMuteTipLeave,
  onHudVisibleChange,
}) => {
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const isLight = themeMode === 'light';

  const prefersReducedMotion = useAppReducedMotion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);

  const [dragging, setDragging] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [hudVisible, setHudVisible] = useState(false);

  const effectiveVol = isMuted ? 0 : volume;
  const volumePct = Math.round(effectiveVol * 100);
  const showHud = hudVisible || hovering || dragging;
  // Subtle percentage-coupled horizontal drift (-14px at 0% -> +14px at 100%)
  const hudOffsetX = prefersReducedMotion ? 0 : Math.round((effectiveVol - 0.5) * 28);

  useEffect(() => {
    onHudVisibleChange?.(showHud);
  }, [showHud, onHudVisibleChange]);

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
          if (!draggingRef.current) {
            setHudVisible(false);
          }
          hideTimerRef.current = null;
        }, delayMs);
      }
    },
    [clearHideTimer]
  );

  useEffect(() => {
    return () => clearHideTimer();
  }, [clearHideTimer]);

  // Surface HUD when global shortcuts (Ctrl+↑/↓ or M) adjust volume
  useEffect(() => {
    const onVolumeHud = () => showHudTemporarily(1000);
    window.addEventListener('scaiom:volume-hud', onVolumeHud);
    return () => window.removeEventListener('scaiom:volume-hud', onVolumeHud);
  }, [showHudTemporarily]);

  // Native non-passive wheel listener: precisely ±1% per wheel notch + pop HUD
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const state = usePlayerStore.getState();
      const currentPct = state.isMuted ? 0 : Math.round(state.volume * 100);
      const step = e.deltaY < 0 ? 1 : -1;
      const nextPct = Math.max(0, Math.min(100, currentPct + step));
      state.setVolume(nextPct / 100);
      showHudTemporarily(1050);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [showHudTemporarily]);

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const snappedPct = Math.round(ratio * 100);
      setVolume(snappedPct / 100);
    },
    [setVolume]
  );

  const VolumeIcon =
    isMuted || volumePct === 0
      ? VolumeX
      : volumePct < 45
        ? Volume1
        : Volume2;

  return (
    <div ref={containerRef} className="flex h-full shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => {
          onMuteTipLeave(true);
          toggleMute();
          showHudTemporarily(950);
        }}
        onMouseEnter={(e) => onMuteTipEnter(e.currentTarget)}
        onMouseLeave={() => onMuteTipLeave(false)}
        onFocus={(e) => onMuteTipEnter(e.currentTarget)}
        onBlur={() => onMuteTipLeave(true)}
        aria-label={isMuted ? '取消静音' : '静音'}
        className="btn-press-icon flex h-[30px] w-[30px] items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
      >
        <VolumeIcon className="h-[16px] w-[16px]" strokeWidth={1.8} />
      </button>

      <div className="relative flex h-full items-center">
        {/* Pure-GPU L3 Volume Popover aligned to unified dock top baseline */}
        <div className="pointer-events-none absolute bottom-[calc(100%+12px)] left-1/2 z-50 -translate-x-1/2">
          <AnimatePresence>
            {showHud && (
              <motion.div
                key="volume-hud-popover"
                role="status"
                aria-live="polite"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: 4, x: hudOffsetX }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0, x: hudOffsetX }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.06 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: 2,
                        x: hudOffsetX,
                        transition: DOCK_BUBBLE_EXIT,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : DOCK_BUBBLE_ENTER
                }
                style={{
                  transformOrigin: 'bottom center',
                  background: isLight
                    ? GLASS_POPOVER_BG_LIGHT
                    : GLASS_POPOVER_BG_DARK,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow: isLight
                    ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}, 0 0 18px -10px var(--accent-glow)`
                    : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}, 0 0 20px -10px var(--accent-glow)`,
                }}
                className="relative flex min-w-[82px] flex-col items-center gap-1.5 rounded-2xl px-3 py-2"
              >
                <div className="flex items-center gap-1.5">
                  <VolumeIcon
                    className="h-[13.5px] w-[13.5px] shrink-0"
                    style={{
                      color:
                        volumePct === 0
                          ? 'var(--text-tertiary)'
                          : 'var(--accent)',
                    }}
                    strokeWidth={1.75}
                  />
                  <span className="tabular-nums text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
                    {volumePct}%
                  </span>
                </div>

                {/* Miniature luminous fill mirror inside HUD */}
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                  <div
                    className="h-full w-full origin-left rounded-full will-change-transform"
                    style={{
                      transform: `scaleX(${effectiveVol})`,
                      background:
                        'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
                      boxShadow: '0 0 8px var(--accent-glow)',
                    }}
                  />
                </div>

                {/* Subtle downward anchor pointer toward volume bar */}
                <span
                  aria-hidden="true"
                  className="absolute -bottom-[4.5px] left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 rounded-[1.5px]"
                  style={{
                    background: isLight
                      ? GLASS_POPOVER_BG_LIGHT
                      : GLASS_POPOVER_BG_DARK,
                    borderRight: '1px solid var(--glass-border-strong)',
                    borderBottom: '1px solid var(--glass-border-strong)',
                  }}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="音量调节"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={volumePct}
          onPointerEnter={() => setHovering(true)}
          onPointerLeave={() => setHovering(false)}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            draggingRef.current = true;
            setDragging(true);
            clearHideTimer();
            setHudVisible(true);
            updateFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (draggingRef.current) {
              updateFromClientX(e.clientX);
            }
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
              e.stopPropagation();
              const nextPct = Math.min(100, volumePct + 1);
              setVolume(nextPct / 100);
              showHudTemporarily(1000);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.preventDefault();
              e.stopPropagation();
              const nextPct = Math.max(0, volumePct - 1);
              setVolume(nextPct / 100);
              showHudTemporarily(1000);
            }
          }}
          className="group relative flex h-5 w-[52px] min-[1080px]:w-[68px] xl:w-[80px] cursor-pointer items-center touch-none rounded-full focus:outline-none"
        >
          <div
            data-dragging={dragging ? 'true' : 'false'}
            className="lyric-progress-track w-full overflow-visible"
          >
            <div
              className="lyric-progress-fill pointer-events-none absolute inset-0 w-full origin-left will-change-transform"
              style={{ transform: `scaleX(${effectiveVol})` }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 will-change-transform"
              style={{
                transform: `translate3d(${(effectiveVol - 1) * 100}%, 0, 0)`,
              }}
            >
              <span
                className="pointer-events-none absolute right-0 top-1/2 h-[9px] w-[9px] rounded-full"
                style={{
                  background: 'var(--text-primary)',
                  boxShadow: isLight
                    ? '0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 8px var(--accent-glow)'
                    : '0 0 8px rgba(255, 255, 255, 0.78)',
                  opacity: dragging || hovering ? 1 : 0,
                  transform: `translate(50%, -50%) scale(${
                    prefersReducedMotion
                      ? 1
                      : dragging
                        ? 1.22
                        : hovering
                          ? 1.08
                          : 0.72
                  })`,
                  transition: prefersReducedMotion
                    ? 'opacity 120ms linear'
                    : 'opacity 150ms var(--ease-out), transform 200ms var(--ease-spring)',
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * Lyricify-inspired floating lyrics bubble icon (crisp SVG).
 */
const LyricsBubbleIcon: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={active ? 2.0 : 1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H11l-4 3.5V16H7.5A2.5 2.5 0 0 1 5 13.5v-7Z" />
    <path d="M8.5 8.5h7" />
    <path d="M8.5 11.8h4.5" />
  </svg>
);

/**
 * Compact desktop floating lyric ("词" inside floating rounded frame) icon.
 */
const DesktopLyricIcon: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={active ? 2.0 : 1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3.5" y="4.5" width="17" height="15" rx="4" />
    <text
      x="12"
      y="12.15"
      textAnchor="middle"
      dominantBaseline="central"
      fill="currentColor"
      stroke="none"
      fontSize="10.5"
      fontWeight={active ? 700 : 600}
      fontFamily="Inter, 'HarmonyOS Sans SC', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', sans-serif"
    >
      词
    </text>
  </svg>
);

type QueueDrawerTab = 'queue' | 'upnext' | 'history';

const QUEUE_TABS_ORDER: readonly QueueDrawerTab[] = [
  'queue',
  'upnext',
  'history',
] as const;

const QUEUE_ROW_HEIGHT_PX = 48;
const QUEUE_ROW_GAP_PX = 2;
const QUEUE_ROW_STEP_PX = QUEUE_ROW_HEIGHT_PX + QUEUE_ROW_GAP_PX; // 50px fixed virtual step
const QUEUE_VIRTUAL_OVERSCAN = 6;
const QUEUE_DRAG_EDGE_ZONE_PX = 36;
const QUEUE_UNDO_TIMEOUT_MS = 5000;

/**
 * Lazy-decoded queue thumbnail with graceful broken-image vinyl disc placeholder.
 */
const QueueTrackCover: React.FC<{
  coverUrl?: string;
  title: string;
  isLight: boolean;
  isCurrent?: boolean;
  isPlaying?: boolean;
  sizeClass?: string;
}> = React.memo(
  ({
    coverUrl,
    title,
    isLight,
    isCurrent = false,
    isPlaying = false,
    sizeClass = 'h-9 w-9 rounded-lg',
  }) => {
    const [imgFailed, setImgFailed] = useState(false);

    useEffect(() => {
      setImgFailed(false);
    }, [coverUrl]);

    const showFallback = !coverUrl || !coverUrl.trim() || imgFailed;

    return (
      <div className={`relative shrink-0 overflow-hidden ${sizeClass}`}>
        {showFallback ? (
          <div
            className="flex h-full w-full items-center justify-center"
            style={{
              background: isLight
                ? 'linear-gradient(135deg, rgba(226, 232, 244, 0.92) 0%, rgba(241, 245, 253, 0.96) 100%)'
                : 'linear-gradient(135deg, rgba(38, 46, 68, 0.88) 0%, rgba(24, 30, 48, 0.94) 100%)',
            }}
          >
            <Disc3
              className="h-4 w-4 text-[var(--text-tertiary)] opacity-75"
              strokeWidth={1.65}
            />
          </div>
        ) : (
          <img
            src={coverUrl}
            alt={title}
            loading="lazy"
            decoding="async"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover"
          />
        )}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
          style={{
            boxShadow: isLight
              ? COVER_INSET_SHADOW_LIGHT
              : COVER_INSET_SHADOW_DARK,
          }}
        />
        {isCurrent && (
          <span className="absolute inset-0 z-20 flex items-center justify-center bg-black/[0.42]">
            <PlayingEqBars
              isPlaying={isPlaying}
              size="sm"
              className="text-white"
            />
          </span>
        )}
      </div>
    );
  }
);

QueueTrackCover.displayName = 'QueueTrackCover';

function checkListMixedPlatforms(list: readonly Song[]): boolean {
  if (list.length < 2) return false;
  const first = resolvePlatform(list[0]?.platform);
  for (let i = 1; i < list.length; i += 1) {
    if (resolvePlatform(list[i]?.platform) !== first) {
      return true;
    }
  }
  return false;
}

interface QueueDrawerPopoverProps {
  isLight: boolean;
  prefersReducedMotion: boolean;
  showUndoBar: boolean;
  onDismissUndo: () => void;
  onCloseDrawer: () => void;
  onExploreDiscover: () => void;
}

/**
 * Three-view (`队列` / `插播` / `历史`) fixed-50px virtualized queue drawer with:
 * - Pinned "即将插播" preview section inside the main Queue view
 * - One-click "定位当前曲目" button (lights up when current track scrolls out of view + 600ms glass pulse)
 * - Pointer-Events `GripVertical` drag-and-drop reordering with 36px top/bottom auto-scroll
 * - Embedded 5s Undo capsule for accidental track removals
 */
const QueueDrawerPopover: React.FC<QueueDrawerPopoverProps> = ({
  isLight,
  prefersReducedMotion,
  showUndoBar,
  onDismissUndo,
  onCloseDrawer,
  onExploreDiscover,
}) => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const upNextStack = usePlayerStore((s) => s.upNextStack);
  const playHistory = usePlayerStore((s) => s.playHistory);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const lastRemovedQueueItem = usePlayerStore((s) => s.lastRemovedQueueItem);

  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playSong = usePlayerStore((s) => s.playSong);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const removeFromUpNext = usePlayerStore((s) => s.removeFromUpNext);
  const clearUpNext = usePlayerStore((s) => s.clearUpNext);
  const clearPlayHistory = usePlayerStore((s) => s.clearPlayHistory);
  const undoLastQueueRemove = usePlayerStore((s) => s.undoLastQueueRemove);

  const [activeTab, setActiveTab] = useState<QueueDrawerTab>('queue');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(320);
  const [upNextHeaderHeight, setUpNextHeaderHeight] = useState(0);
  const [locatedPulseKey, setLocatedPulseKey] = useState<string | null>(null);
  const [dragVisual, setDragVisual] = useState<{
    fromIndex: number;
    overIndex: number;
    moved: boolean;
    song: Song;
  } | null>(null);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const upNextSectionRef = useRef<HTMLDivElement | null>(null);
  const ghostRowRef = useRef<HTMLDivElement | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const initialCenteredRef = useRef(false);
  const prevSongKeyRef = useRef<string>(
    currentSong ? getSongUniqueKey(currentSong) : ''
  );

  const dragStateRef = useRef<{
    active: boolean;
    fromIndex: number;
    overIndex: number;
    startClientY: number;
    lastClientY: number;
    moved: boolean;
    song: Song | null;
  }>({
    active: false,
    fromIndex: -1,
    overIndex: -1,
    startClientY: 0,
    lastClientY: 0,
    moved: false,
    song: null,
  });

  const pillTransition = getPillTransition(prefersReducedMotion);

  const reversedHistory = useMemo(
    () => (playHistory.length > 0 ? [...playHistory].reverse() : []),
    [playHistory]
  );

  const activeList =
    activeTab === 'queue'
      ? queue
      : activeTab === 'upnext'
        ? upNextStack
        : reversedHistory;

  const hasMixedPlatforms = useMemo(
    () => checkListMixedPlatforms(activeList),
    [activeList]
  );

  const activeQueueIndex = useMemo(() => {
    if (!currentSong || queue.length === 0) return -1;
    if (
      queueIndex >= 0 &&
      queueIndex < queue.length &&
      isSameTrack(queue[queueIndex], currentSong)
    ) {
      return queueIndex;
    }
    return queue.findIndex((s) => isSameTrack(s, currentSong));
  }, [currentSong, queue, queueIndex]);

  const showPinnedUpNext = activeTab === 'queue' && upNextStack.length > 0;
  const pinnedUpNextPreview = useMemo(
    () => (showPinnedUpNext ? upNextStack.slice(0, 3) : []),
    [showPinnedUpNext, upNextStack]
  );
  const effectiveHeaderOffset = showPinnedUpNext ? upNextHeaderHeight : 0;

  // Measure scroll viewport height via ResizeObserver
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const syncHeight = () => {
      const h = el.clientHeight;
      if (h > 0) {
        setViewportHeight((prev) => (prev === h ? prev : h));
      }
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Measure pinned "即将插播" section height accurately for virtual scroll math
  useLayoutEffect(() => {
    if (!showPinnedUpNext) {
      setUpNextHeaderHeight(0);
      return;
    }
    const sectionEl = upNextSectionRef.current;
    if (!sectionEl) return;
    const measureHeader = () => {
      // Include the 8px bottom margin separating pinned section from main virtual list
      const nextH = sectionEl.offsetHeight > 0 ? sectionEl.offsetHeight + 8 : 0;
      setUpNextHeaderHeight((prev) => (prev === nextH ? prev : nextH));
    };
    measureHeader();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureHeader);
    ro.observe(sectionEl);
    return () => ro.disconnect();
  }, [showPinnedUpNext, pinnedUpNextPreview.length, upNextStack.length]);

  const computeTargetCenterScrollTop = useCallback(
    (targetIdx: number, headerOffset: number, vpHeight: number): number => {
      const safeVp = vpHeight > 0 ? vpHeight : 300;
      const rowCenter =
        headerOffset +
        targetIdx * QUEUE_ROW_STEP_PX +
        QUEUE_ROW_HEIGHT_PX / 2;
      return Math.max(0, Math.round(rowCenter - safeVp / 2));
    },
    []
  );

  // Center onto currently playing track synchronously on initial drawer open
  useLayoutEffect(() => {
    if (initialCenteredRef.current) return;
    initialCenteredRef.current = true;
    const el = viewportRef.current;
    if (!el || activeQueueIndex < 0) return;
    const headerH =
      upNextSectionRef.current && upNextStack.length > 0
        ? upNextSectionRef.current.offsetHeight + 8
        : 0;
    const vpH = el.clientHeight || 320;
    const targetTop = computeTargetCenterScrollTop(
      activeQueueIndex,
      headerH,
      vpH
    );
    el.scrollTop = targetTop;
    setScrollTop(targetTop);
  }, [activeQueueIndex, computeTargetCenterScrollTop, upNextStack.length]);

  // Follow song changes smoothly while drawer stays open on Queue tab (unless dragging)
  const currentSongKey = currentSong ? getSongUniqueKey(currentSong) : '';
  useEffect(() => {
    if (prevSongKeyRef.current === currentSongKey) return;
    prevSongKeyRef.current = currentSongKey;
    if (
      activeTab !== 'queue' ||
      activeQueueIndex < 0 ||
      dragStateRef.current.active
    ) {
      return;
    }
    const el = viewportRef.current;
    if (!el) return;
    const targetTop = computeTargetCenterScrollTop(
      activeQueueIndex,
      effectiveHeaderOffset,
      el.clientHeight || viewportHeight
    );
    el.scrollTo({
      top: targetTop,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, [
    activeQueueIndex,
    activeTab,
    computeTargetCenterScrollTop,
    currentSongKey,
    effectiveHeaderOffset,
    prefersReducedMotion,
    viewportHeight,
  ]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  const triggerLocatePulse = useCallback((songKey: string) => {
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    setLocatedPulseKey(songKey);
    pulseTimerRef.current = window.setTimeout(() => {
      setLocatedPulseKey((cur) => (cur === songKey ? null : cur));
      pulseTimerRef.current = null;
    }, 600);
  }, []);

  const handleLocateCurrentTrack = useCallback(() => {
    if (activeQueueIndex < 0) return;
    const targetSong = queue[activeQueueIndex];
    const targetKey = targetSong ? getSongUniqueKey(targetSong) : '';

    const performScroll = () => {
      const el = viewportRef.current;
      if (!el) return;
      const headerH =
        upNextSectionRef.current && upNextStack.length > 0
          ? upNextSectionRef.current.offsetHeight + 8
          : 0;
      const targetTop = computeTargetCenterScrollTop(
        activeQueueIndex,
        headerH,
        el.clientHeight || viewportHeight
      );
      el.scrollTo({
        top: targetTop,
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      });
      if (targetKey) {
        triggerLocatePulse(targetKey);
      }
    };

    if (activeTab !== 'queue') {
      setActiveTab('queue');
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(performScroll);
      });
    } else {
      performScroll();
    }
  }, [
    activeQueueIndex,
    activeTab,
    computeTargetCenterScrollTop,
    prefersReducedMotion,
    queue,
    triggerLocatePulse,
    upNextStack.length,
    viewportHeight,
  ]);

  // Determine whether currently playing track is scrolled outside visible viewport
  const isCurrentOutOfView = useMemo(() => {
    if (activeQueueIndex < 0) return false;
    if (activeTab !== 'queue') return true;
    const rowTop = effectiveHeaderOffset + activeQueueIndex * QUEUE_ROW_STEP_PX;
    const rowBottom = rowTop + QUEUE_ROW_HEIGHT_PX;
    return (
      rowBottom < scrollTop + 14 ||
      rowTop > scrollTop + Math.max(120, viewportHeight) - 14
    );
  }, [
    activeQueueIndex,
    activeTab,
    effectiveHeaderOffset,
    scrollTop,
    viewportHeight,
  ]);

  const handleSwitchTab = useCallback((nextTab: QueueDrawerTab) => {
    setActiveTab((prev) => {
      if (prev === nextTab) return prev;
      if (viewportRef.current) {
        viewportRef.current.scrollTop = 0;
      }
      setScrollTop(0);
      return nextTab;
    });
  }, []);

  // Pointer-events drag-and-drop reordering with 36px top/bottom edge auto-scroll
  const updateGhostAndOverIndex = useCallback(
    (clientY: number) => {
      const st = dragStateRef.current;
      const vpEl = viewportRef.current;
      if (!st.active || !vpEl || queue.length <= 1) return;

      const rect = vpEl.getBoundingClientRect();
      const localY = clientY - rect.top;
      const clampedGhostY = Math.max(
        6,
        Math.min(
          Math.max(6, rect.height - QUEUE_ROW_HEIGHT_PX - 6),
          localY - QUEUE_ROW_HEIGHT_PX / 2
        )
      );
      if (ghostRowRef.current) {
        ghostRowRef.current.style.transform = `translate3d(0, ${clampedGhostY.toFixed(1)}px, 0)`;
      }

      // Convert pointer Y into virtualized list index (accounting for 8px top padding + pinned section)
      const headerH =
        upNextSectionRef.current && upNextStack.length > 0
          ? upNextSectionRef.current.offsetHeight + 8
          : 0;
      const listContentY = localY + vpEl.scrollTop - 8 - headerH;
      const nextOver = Math.max(
        0,
        Math.min(
          queue.length - 1,
          Math.floor(listContentY / QUEUE_ROW_STEP_PX)
        )
      );

      const hasMoved =
        st.moved || Math.abs(clientY - st.startClientY) >= 3;
      if (nextOver !== st.overIndex || hasMoved !== st.moved) {
        st.overIndex = nextOver;
        st.moved = hasMoved;
        if (st.song) {
          setDragVisual({
            fromIndex: st.fromIndex,
            overIndex: nextOver,
            moved: hasMoved,
            song: st.song,
          });
        }
      }
    },
    [queue.length, upNextStack.length]
  );

  const handleGripPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, index: number, song: Song) => {
      if (e.button !== 0 || activeTab !== 'queue' || queue.length <= 1) return;
      e.preventDefault();
      e.stopPropagation();

      dragStateRef.current = {
        active: true,
        fromIndex: index,
        overIndex: index,
        startClientY: e.clientY,
        lastClientY: e.clientY,
        moved: false,
        song,
      };
      setDragVisual({
        fromIndex: index,
        overIndex: index,
        moved: false,
        song,
      });
      window.requestAnimationFrame(() => {
        updateGhostAndOverIndex(e.clientY);
      });
    },
    [activeTab, queue.length, updateGhostAndOverIndex]
  );

  useEffect(() => {
    if (!dragVisual) return;

    let autoScrollRaf = 0;

    const finishDrag = (commit: boolean) => {
      const st = dragStateRef.current;
      if (!st.active) return;
      const { fromIndex, overIndex, moved } = st;
      dragStateRef.current = {
        active: false,
        fromIndex: -1,
        overIndex: -1,
        startClientY: 0,
        lastClientY: 0,
        moved: false,
        song: null,
      };
      setDragVisual(null);
      if (commit && moved && fromIndex >= 0 && overIndex >= 0 && fromIndex !== overIndex) {
        reorderQueue(fromIndex, overIndex);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      dragStateRef.current.lastClientY = e.clientY;
      updateGhostAndOverIndex(e.clientY);
    };

    const onPointerUp = () => finishDrag(true);
    const onPointerCancel = () => finishDrag(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        finishDrag(false);
      }
    };

    const autoScrollStep = () => {
      const st = dragStateRef.current;
      const vpEl = viewportRef.current;
      if (!st.active) return;
      if (vpEl && st.moved) {
        const rect = vpEl.getBoundingClientRect();
        const y = st.lastClientY;
        let delta = 0;
        if (y < rect.top + QUEUE_DRAG_EDGE_ZONE_PX) {
          const ratio = Math.min(
            1,
            (rect.top + QUEUE_DRAG_EDGE_ZONE_PX - y) / QUEUE_DRAG_EDGE_ZONE_PX
          );
          delta = -Math.ceil(2 + ratio * 7.5);
        } else if (y > rect.bottom - QUEUE_DRAG_EDGE_ZONE_PX) {
          const ratio = Math.min(
            1,
            (y - (rect.bottom - QUEUE_DRAG_EDGE_ZONE_PX)) /
              QUEUE_DRAG_EDGE_ZONE_PX
          );
          delta = Math.ceil(2 + ratio * 7.5);
        }
        if (delta !== 0) {
          const prevTop = vpEl.scrollTop;
          vpEl.scrollTop = Math.max(0, prevTop + delta);
          if (vpEl.scrollTop !== prevTop) {
            setScrollTop(vpEl.scrollTop);
            updateGhostAndOverIndex(y);
          }
        }
      }
      autoScrollRaf = window.requestAnimationFrame(autoScrollStep);
    };

    autoScrollRaf = window.requestAnimationFrame(autoScrollStep);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.cancelAnimationFrame(autoScrollRaf);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [ Boolean(dragVisual), reorderQueue, updateGhostAndOverIndex ]);

  // Fixed 50px step virtual window calculation (`overscan = 6`, ~20 mounted DOM rows)
  const listScrollOffset = Math.max(0, scrollTop - effectiveHeaderOffset);
  const virtualStart = Math.max(
    0,
    Math.floor(listScrollOffset / QUEUE_ROW_STEP_PX) - QUEUE_VIRTUAL_OVERSCAN
  );
  const virtualEnd = Math.min(
    activeList.length,
    Math.ceil((listScrollOffset + viewportHeight) / QUEUE_ROW_STEP_PX) +
      QUEUE_VIRTUAL_OVERSCAN
  );
  const virtualSlice = useMemo(
    () => activeList.slice(virtualStart, virtualEnd),
    [activeList, virtualEnd, virtualStart]
  );
  const totalVirtualHeight = Math.max(
    0,
    activeList.length * QUEUE_ROW_STEP_PX - QUEUE_ROW_GAP_PX
  );

  const headerTitle =
    activeTab === 'queue'
      ? '正在播放队列'
      : activeTab === 'upnext'
        ? '下一首优先插播'
        : '历史播放足迹';

  const headerSubtitle =
    activeTab === 'queue'
      ? upNextStack.length > 0
        ? `共 ${queue.length} 首曲目 · ${upNextStack.length} 首即将插播`
        : `共 ${queue.length} 首曲目`
      : activeTab === 'upnext'
        ? upNextStack.length > 0
          ? `优先于常规队列依次播放 (${upNextStack.length} 首)`
          : '暂无待插播曲目'
        : playHistory.length > 0
          ? `最近聆听过的 ${playHistory.length} 首曲目`
          : '暂无历史播放记录';

  const dropIndicatorTopPx =
    dragVisual &&
    dragVisual.moved &&
    dragVisual.fromIndex !== dragVisual.overIndex
      ? dragVisual.fromIndex < dragVisual.overIndex
        ? (dragVisual.overIndex + 1) * QUEUE_ROW_STEP_PX - 1
        : dragVisual.overIndex * QUEUE_ROW_STEP_PX - 1
      : null;

  const undoVisible = Boolean(showUndoBar && lastRemovedQueueItem);

  return (
    <motion.div
      key="queue-drawer-popover"
      role="dialog"
      aria-label="播放队列与历史抽屉"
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
          ? { opacity: 0, transition: { duration: 0.06 } }
          : {
              opacity: 0,
              scale: 0.97,
              y: 3,
              transition: DOCK_POPOVER_EXIT,
            }
      }
      transition={
        prefersReducedMotion ? { duration: 0.08 } : DOCK_POPOVER_SPRING
      }
      className="absolute bottom-[calc(100%+12px)] right-0 z-50 flex h-[min(460px,calc(100vh-136px))] max-h-[min(460px,calc(100vh-136px))] w-[min(360px,calc(100vw-24px))] flex-col overflow-hidden rounded-[22px]"
      style={{
        background: isLight ? GLASS_POPOVER_BG_LIGHT : GLASS_POPOVER_BG_DARK,
        border: '1px solid var(--glass-border-strong)',
        backdropFilter: 'blur(36px) saturate(190%)',
        WebkitBackdropFilter: 'blur(36px) saturate(190%)',
        boxShadow: isLight
          ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}`
          : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}`,
        transformOrigin: 'bottom right',
      }}
    >
      {/* Top Header + Locate Active Track + Contextual Clear + 3-Segment Sliding Glass Tabs */}
      <div className="shrink-0 border-b border-[var(--glass-border)] px-3.5 pb-2.5 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                {headerTitle}
              </h3>
              {hasMixedPlatforms && (
                <span
                  className="shrink-0 rounded-full border bg-[var(--accent-soft)] px-2 py-[1px] text-[10px] font-medium text-[var(--accent)]"
                  style={{
                    borderColor:
                      'var(--accent-border, color-mix(in srgb, var(--accent) 34%, transparent))',
                  }}
                >
                  双源混播
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate tabular-nums text-[11px] text-[var(--text-tertiary)]">
              {headerSubtitle}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {activeQueueIndex >= 0 && (
              <button
                type="button"
                onClick={handleLocateCurrentTrack}
                aria-label="定位当前播放曲目"
                title={
                  isCurrentOutOfView
                    ? '一键定位到当前播放曲目'
                    : '当前播放曲目已在视野内（点击居中）'
                }
                className="btn-press-icon relative flex h-7 w-7 items-center justify-center rounded-full border transition-colors duration-150"
                style={{
                  background: isCurrentOutOfView
                    ? 'var(--accent-soft)'
                    : 'var(--glass-bg)',
                  borderColor: isCurrentOutOfView
                    ? 'color-mix(in srgb, var(--accent) 38%, transparent)'
                    : 'var(--glass-border)',
                  color: isCurrentOutOfView
                    ? 'var(--accent)'
                    : 'var(--text-tertiary)',
                  boxShadow: isCurrentOutOfView
                    ? '0 0 10px -3px var(--accent-glow)'
                    : 'none',
                }}
              >
                <LocateFixed className="h-3.5 w-3.5" strokeWidth={1.85} />
              </button>
            )}

            {activeTab === 'queue' && queue.length > 1 && (
              <button
                type="button"
                onClick={clearQueue}
                className="btn-press-icon flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                <span>清空</span>
              </button>
            )}

            {activeTab === 'upnext' && upNextStack.length > 0 && (
              <button
                type="button"
                onClick={clearUpNext}
                className="btn-press-icon flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                <span>清空插播</span>
              </button>
            )}

            {activeTab === 'history' && playHistory.length > 0 && (
              <button
                type="button"
                onClick={clearPlayHistory}
                className="btn-press-icon flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                <span>清空历史</span>
              </button>
            )}
          </div>
        </div>

        {/* 3-Segment Sliding Glass Capsule Tabs: 队列 / 插播 / 历史 */}
        <div
          role="tablist"
          aria-label="播放列表视图切换"
          className="mt-2.5 grid grid-cols-3 gap-1 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-1"
        >
          {QUEUE_TABS_ORDER.map((tabId, idx) => {
            const selected = activeTab === tabId;
            const count =
              tabId === 'queue'
                ? queue.length
                : tabId === 'upnext'
                  ? upNextStack.length
                  : playHistory.length;
            const label =
              tabId === 'queue'
                ? '队列'
                : tabId === 'upnext'
                  ? '插播'
                  : '历史';

            return (
              <button
                key={tabId}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => handleSwitchTab(tabId)}
                onKeyDown={(e) => {
                  let nextIdx: number | null = null;
                  if (e.key === 'ArrowRight') {
                    nextIdx = (idx + 1) % QUEUE_TABS_ORDER.length;
                  } else if (e.key === 'ArrowLeft') {
                    nextIdx =
                      (idx - 1 + QUEUE_TABS_ORDER.length) %
                      QUEUE_TABS_ORDER.length;
                  } else if (e.key === 'Home') {
                    nextIdx = 0;
                  } else if (e.key === 'End') {
                    nextIdx = QUEUE_TABS_ORDER.length - 1;
                  }
                  if (nextIdx === null) return;
                  e.preventDefault();
                  e.stopPropagation();
                  handleSwitchTab(QUEUE_TABS_ORDER[nextIdx]);
                  tabRefs.current[nextIdx]?.focus();
                }}
                className={`btn-press relative flex h-7 items-center justify-center gap-1.5 rounded-[9px] px-2 text-[11.5px] font-medium transition-colors ${
                  selected
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {selected && (
                  <motion.span
                    layoutId="playerbar-queue-tab-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-[9px] border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)]"
                    style={{ boxShadow: 'var(--glass-highlight)' }}
                  />
                )}
                <span className="relative z-10 inline-flex items-center gap-1">
                  <span>{label}</span>
                  {tabId === 'upnext' && upNextStack.length > 0 && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        background: 'var(--accent)',
                        boxShadow: '0 0 6px var(--accent-glow)',
                      }}
                    />
                  )}
                </span>
                <span
                  className={`relative z-10 tabular-nums text-[10.5px] ${
                    selected
                      ? 'text-[var(--text-secondary)]'
                      : 'text-[var(--text-tertiary)] opacity-80'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Virtualized Scroll Body + Floating Drag Ghost + Embedded Undo Bar */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={viewportRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className={`flex-1 overflow-y-auto px-2 pt-2 ${
            undoVisible ? 'pb-14' : 'pb-2'
          }`}
        >
          {/* Pinned "即将插播" quick section at top of Queue view when upNextStack is non-empty */}
          {showPinnedUpNext && (
            <div
              ref={upNextSectionRef}
              className="mb-2 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2"
            >
              <div className="mb-1 flex items-center justify-between px-1.5">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--accent)]">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      background: 'var(--accent)',
                      boxShadow: '0 0 6px var(--accent-glow)',
                    }}
                  />
                  <span>即将插播 ({upNextStack.length})</span>
                </span>

                <div className="flex items-center gap-1">
                  {upNextStack.length > 3 && (
                    <button
                      type="button"
                      onClick={() => handleSwitchTab('upnext')}
                      className="btn-press rounded-full px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      查看全部
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={clearUpNext}
                    className="btn-press rounded-full px-2 py-0.5 text-[10.5px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    清空
                  </button>
                </div>
              </div>

              <ul className="flex flex-col gap-0.5">
                {pinnedUpNextPreview.map((item, uIdx) => {
                  const itemKey = getSongUniqueKey(item);
                  const itemPlatform = resolvePlatform(item.platform);
                  return (
                    <li
                      key={`pinned-upnext-${itemKey}-${uIdx}`}
                      data-context-song={itemKey}
                      className="group flex h-10 items-center gap-2 rounded-xl px-1.5 hover:bg-[var(--glass-bg-hover)]"
                    >
                      <button
                        type="button"
                        onClick={() => playSong(item)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <QueueTrackCover
                          coverUrl={item.coverUrl}
                          title={item.title}
                          isLight={isLight}
                          sizeClass="h-7 w-7 rounded-md"
                        />
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <p className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                            {item.title}
                          </p>
                          {hasMixedPlatforms && (
                            <PlatformBadge platform={itemPlatform} />
                          )}
                        </div>
                      </button>
                      <span className="shrink-0 truncate max-w-[78px] text-[10.5px] text-[var(--text-tertiary)] group-hover:hidden">
                        {item.artistText}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeFromUpNext(itemKey)}
                        aria-label={`取消插播 ${item.title}`}
                        className="btn-press-icon hidden h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[#fb7185] group-hover:flex"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Refined Empty States with Frosted Glass Icon Badges & Actionable Guidance */}
          {activeList.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-5 py-10 text-center">
              <div
                className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-bg)] text-[var(--text-secondary)]"
                style={{ boxShadow: 'var(--glass-highlight)' }}
              >
                {activeTab === 'queue' ? (
                  <ListMusic className="h-5 w-5 opacity-80" strokeWidth={1.7} />
                ) : activeTab === 'upnext' ? (
                  <ListPlus className="h-5 w-5 opacity-80" strokeWidth={1.7} />
                ) : (
                  <History className="h-5 w-5 opacity-80" strokeWidth={1.7} />
                )}
              </div>
              <p className="text-[13px] font-semibold text-[var(--text-primary)]">
                {activeTab === 'queue'
                  ? '播放队列暂为空'
                  : activeTab === 'upnext'
                    ? '暂无下一首插播曲目'
                    : '尚无历史播放足迹'}
              </p>
              <p className="mt-1 max-w-[240px] text-[11.5px] leading-[1.45] text-[var(--text-tertiary)]">
                {activeTab === 'queue'
                  ? '前往发现页或歌单挑选心仪曲目，开启沉浸聆听体验'
                  : activeTab === 'upnext'
                    ? '在任意歌曲右键菜单中选择「下一首播放」，即可排入优先插播栈'
                    : '完整聆听或切歌后的曲目会自动记录于此，方便随时回溯重温'}
              </p>
              {activeTab === 'queue' && (
                <button
                  type="button"
                  onClick={onExploreDiscover}
                  className="btn-press mt-3.5 inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-hover)] px-3.5 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <Compass className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>前往发现页探索</span>
                </button>
              )}
            </div>
          ) : (
            <ul
              className="relative w-full"
              style={{ height: `${totalVirtualHeight}px` }}
            >
              {/* Luminous drop slot indicator line during pointer drag reorder */}
              {activeTab === 'queue' && dropIndicatorTopPx !== null && (
                <li
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-1.5 z-30 h-[2px] rounded-full"
                  style={{
                    top: `${dropIndicatorTopPx}px`,
                    background: 'var(--accent)',
                    boxShadow: '0 0 8px var(--accent-glow)',
                  }}
                />
              )}

              {virtualSlice.map((item, localIdx) => {
                const realIdx = virtualStart + localIdx;
                const itemKey = getSongUniqueKey(item);
                const isCurrent = isSameTrack(currentSong, item);
                const itemPlatform = resolvePlatform(item.platform);
                const isPulsing =
                  activeTab === 'queue' && locatedPulseKey === itemKey;
                const isBeingDragged =
                  activeTab === 'queue' &&
                  dragVisual?.moved &&
                  dragVisual.fromIndex === realIdx;
                const canReorder = activeTab === 'queue' && queue.length > 1;

                return (
                  <li
                    key={`${activeTab}-${itemKey}-${realIdx}`}
                    data-context-song={itemKey}
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      top: `${realIdx * QUEUE_ROW_STEP_PX}px`,
                      height: `${QUEUE_ROW_HEIGHT_PX}px`,
                      background: isPulsing
                        ? 'var(--accent-soft)'
                        : isCurrent
                          ? 'var(--glass-bg-active)'
                          : 'transparent',
                      boxShadow: isPulsing
                        ? 'inset 0 0 0 1px var(--accent), 0 0 16px -4px var(--accent-glow)'
                        : 'none',
                      opacity: isBeingDragged ? 0.35 : 1,
                      transition:
                        'background-color 180ms var(--ease-out), box-shadow 220ms var(--ease-out), opacity 120ms linear',
                    }}
                    className="group flex items-center gap-1.5 rounded-xl px-1.5 hover:bg-[var(--glass-bg-hover)]"
                  >
                    {canReorder && (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`拖拽调整 ${item.title} 顺序`}
                        onPointerDown={(e) =>
                          handleGripPointerDown(e, realIdx, item)
                        }
                        className="flex h-7 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-[var(--text-tertiary)] opacity-0 transition-opacity duration-150 hover:text-[var(--text-primary)] active:cursor-grabbing group-hover:opacity-70 focus-visible:opacity-100"
                      >
                        <GripVertical className="h-3.5 w-3.5" strokeWidth={1.8} />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        if (activeTab === 'queue') {
                          playOrResume(item, queue);
                        } else if (isCurrent) {
                          playOrResume(item);
                        } else {
                          playSong(item);
                        }
                      }}
                      className={`flex min-w-0 flex-1 items-center gap-2.5 text-left ${
                        canReorder ? '' : 'pl-1'
                      }`}
                    >
                      <QueueTrackCover
                        coverUrl={item.coverUrl}
                        title={item.title}
                        isLight={isLight}
                        isCurrent={isCurrent}
                        isPlaying={isPlaying}
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {activeTab === 'upnext' && realIdx === 0 && (
                            <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1 py-[1px] text-[9.5px] font-semibold leading-none text-[var(--accent)]">
                              NEXT
                            </span>
                          )}
                          <p
                            className="truncate text-[12.5px] font-medium"
                            style={{
                              color: isCurrent
                                ? 'var(--accent)'
                                : 'var(--text-primary)',
                            }}
                          >
                            {item.title}
                          </p>
                          {hasMixedPlatforms && (
                            <PlatformBadge platform={itemPlatform} />
                          )}
                        </div>
                        <div className="min-w-0">
                          <ArtistLinks
                            artists={item.artists}
                            artistText={item.artistText}
                            platform={itemPlatform}
                            className="text-[11px] text-[var(--text-tertiary)]"
                            onNavigate={onCloseDrawer}
                          />
                        </div>
                      </div>
                    </button>

                    <span
                      className={`shrink-0 pr-1 tabular-nums text-[11px] text-[var(--text-tertiary)] ${
                        activeTab === 'history' ? '' : 'group-hover:hidden'
                      }`}
                    >
                      {formatTime(item.durationMs)}
                    </span>

                    {activeTab === 'queue' && (
                      <button
                        type="button"
                        onClick={() => removeFromQueue(item.id, itemPlatform)}
                        aria-label={`从队列移除 ${item.title}`}
                        className="btn-press-icon hidden h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[#fb7185] group-hover:flex"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    )}

                    {activeTab === 'upnext' && (
                      <button
                        type="button"
                        onClick={() => removeFromUpNext(itemKey)}
                        aria-label={`取消插播 ${item.title}`}
                        className="btn-press-icon hidden h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[#fb7185] group-hover:flex"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* 60fps GPU-translated floating drag preview row */}
        {dragVisual && dragVisual.moved && (
          <div
            ref={ghostRowRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2.5 top-0 z-40 flex h-[48px] items-center gap-2 rounded-xl border border-[var(--glass-border-strong)] px-2.5 will-change-transform"
            style={{
              background: isLight
                ? 'rgba(252, 253, 255, 0.92)'
                : 'rgba(24, 30, 48, 0.92)',
              backdropFilter: 'blur(20px) saturate(180%)',
              WebkitBackdropFilter: 'blur(20px) saturate(180%)',
              boxShadow: isLight
                ? '0 10px 26px -6px rgba(15, 23, 42, 0.20)'
                : '0 12px 28px -6px rgba(2, 5, 14, 0.65)',
            }}
          >
            <GripVertical
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              strokeWidth={1.9}
            />
            <QueueTrackCover
              coverUrl={dragVisual.song.coverUrl}
              title={dragVisual.song.title}
              isLight={isLight}
              sizeClass="h-8 w-8 rounded-lg"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                {dragVisual.song.title}
              </p>
              <p className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                {dragVisual.song.artistText}
              </p>
            </div>
          </div>
        )}

        {/* Embedded Bottom Removal Undo Capsule (`bottom-2.5 inset-x-2.5 z-30`, auto-dismisses after 5s) */}
        <AnimatePresence>
          {undoVisible && lastRemovedQueueItem && (
            <motion.div
              key={`queue-undo-${lastRemovedQueueItem.removedAt}`}
              role="status"
              aria-live="polite"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 8, scale: 0.97 }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, y: 0, scale: 1 }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0, transition: { duration: 0.06 } }
                  : {
                      opacity: 0,
                      y: 6,
                      scale: 0.97,
                      transition: DOCK_BUBBLE_EXIT,
                    }
              }
              transition={
                prefersReducedMotion ? { duration: 0.08 } : DOCK_BUBBLE_ENTER
              }
              className="pointer-events-auto absolute inset-x-2.5 bottom-2.5 z-30 flex items-center justify-between gap-2 rounded-xl border border-[var(--glass-border-strong)] px-3 py-2 text-[11.5px]"
              style={{
                background: isLight
                  ? 'rgba(250, 252, 255, 0.92)'
                  : 'rgba(20, 26, 42, 0.92)',
                backdropFilter: 'blur(24px) saturate(190%)',
                WebkitBackdropFilter: 'blur(24px) saturate(190%)',
                boxShadow: isLight
                  ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}`
                  : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}`,
              }}
            >
              <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">
                已移除《
                <span className="font-medium text-[var(--text-primary)]">
                  {lastRemovedQueueItem.song.title}
                </span>
                》
              </span>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    undoLastQueueRemove();
                    onDismissUndo();
                  }}
                  className="btn-press inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:brightness-110"
                >
                  <RotateCcw className="h-3 w-3" strokeWidth={2} />
                  <span>撤销</span>
                </button>
                <button
                  type="button"
                  onClick={onDismissUndo}
                  aria-label="关闭撤销提示"
                  className="btn-press-icon flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" strokeWidth={1.75} />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
};

export const PlayerBar: React.FC = () => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const upNextStack = usePlayerStore((s) => s.upNextStack);
  const lastRemovedQueueItem = usePlayerStore((s) => s.lastRemovedQueueItem);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoadingAudio = usePlayerStore((s) => s.isLoadingAudio);
  const audioError = usePlayerStore((s) => s.audioError);
  const playMode = usePlayerStore((s) => s.playMode);
  const quality = usePlayerStore((s) => s.quality);
  const actualQuality = usePlayerStore((s) => s.actualQuality);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const queueDrawerOpen = usePlayerStore((s) => s.queueDrawerOpen);
  const themeMode = usePlayerStore((s) => s.themeMode);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const playSong = usePlayerStore((s) => s.playSong);
  const setIsPlaying = usePlayerStore((s) => s.setIsPlaying);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const setQuality = usePlayerStore((s) => s.setQuality);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const toggleLyricsOpen = usePlayerStore((s) => s.toggleLyricsOpen);
  const setQueueDrawerOpen = usePlayerStore((s) => s.setQueueDrawerOpen);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const setAudioError = usePlayerStore((s) => s.setAudioError);

  const isDesktopTauri = isTauriRuntime();
  const hasCurrentSong = Boolean(currentSong);

  const [qualityOpen, setQualityOpen] = useState(false);
  const [repeatMenuOpen, setRepeatMenuOpen] = useState(false);
  const [desktopLyricVisible, setDesktopLyricVisible] = useState(false);
  const [desktopLyricLocked, setDesktopLyricLocked] = useState(false);
  const [volumeHudActive, setVolumeHudActive] = useState(false);
  const [dockTip, setDockTip] = useState<DockTooltipState | null>(null);
  const [heartPulseKey, setHeartPulseKey] = useState(0);
  const [heartBurstId, setHeartBurstId] = useState<number | null>(null);
  const [prevImpulseKey, setPrevImpulseKey] = useState(0);
  const [nextImpulseKey, setNextImpulseKey] = useState(0);
  const [trackDir, setTrackDir] = useState<1 | -1>(1);
  const [mainCoverFailed, setMainCoverFailed] = useState(false);
  const [compactHideAlbum, setCompactHideAlbum] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1080 : false
  );
  const [dismissedUndoAt, setDismissedUndoAt] = useState<number | null>(null);
  const [undoWindowOpen, setUndoWindowOpen] = useState(false);

  const dockRef = useRef<HTMLDivElement | null>(null);
  const leftMetaRef = useRef<HTMLDivElement | null>(null);
  const qualityWrapRef = useRef<HTMLDivElement | null>(null);
  const queueWrapRef = useRef<HTMLDivElement | null>(null);
  const repeatWrapRef = useRef<HTMLDivElement | null>(null);
  const repeatPopoverRef = useRef<HTMLDivElement | null>(null);
  const tipOpenTimerRef = useRef<number | null>(null);
  const tipGraceTimerRef = useRef<number | null>(null);
  const tipCoolTimerRef = useRef<number | null>(null);
  const tipWarmRef = useRef(false);
  const lastTipAnchorXRef = useRef(0);
  const explicitTrackDirRef = useRef<1 | -1 | null>(null);
  const prevSongKeyRef = useRef<string | null>(
    currentSong ? getSongUniqueKey(currentSong) : null
  );
  const prevQueueIndexRef = useRef<number>(queueIndex);
  const heartBurstTimerRef = useRef<number | null>(null);
  const prefersReducedMotion = useAppReducedMotion();

  const isLight = themeMode === 'light';
  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);
  const isShuffle = playMode === 'shuffle';
  const currentSongKey = currentSong ? getSongUniqueKey(currentSong) : 'empty';

  useEffect(() => {
    setMainCoverFailed(false);
  }, [currentSongKey, currentSong?.coverUrl]);

  // Responsive priority degradation: collapse secondary album capsule when viewport <1080px or left meta <145px
  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    const evaluateCompact = () => {
      const winW = window.innerWidth;
      const metaEl = leftMetaRef.current;
      const metaW = metaEl ? metaEl.clientWidth : 999;
      const nextHide = winW < 1080 || (metaEl !== null && metaW > 0 && metaW < 145);
      setCompactHideAlbum((prev) => (prev === nextHide ? prev : nextHide));
    };
    evaluateCompact();
    window.addEventListener('resize', evaluateCompact);
    let ro: ResizeObserver | null = null;
    if (leftMetaRef.current && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(evaluateCompact);
      ro.observe(leftMetaRef.current);
    }
    return () => {
      window.removeEventListener('resize', evaluateCompact);
      ro?.disconnect();
    };
  }, [hasCurrentSong]);

  // Manage 5-second auto-dismiss lifecycle for queue removal Undo capsule
  useEffect(() => {
    if (!lastRemovedQueueItem) {
      setUndoWindowOpen(false);
      return;
    }
    if (dismissedUndoAt === lastRemovedQueueItem.removedAt) {
      setUndoWindowOpen(false);
      return;
    }
    const elapsed = Date.now() - lastRemovedQueueItem.removedAt;
    if (elapsed >= QUEUE_UNDO_TIMEOUT_MS) {
      setUndoWindowOpen(false);
      return;
    }
    setUndoWindowOpen(true);
    const timer = window.setTimeout(() => {
      setUndoWindowOpen(false);
      setDismissedUndoAt(lastRemovedQueueItem.removedAt);
    }, QUEUE_UNDO_TIMEOUT_MS - elapsed);
    return () => window.clearTimeout(timer);
  }, [dismissedUndoAt, lastRemovedQueueItem]);

  // Compute track transition direction cleanly across clicks, keyboard shortcuts, and queue jumps
  useEffect(() => {
    const prevKey = prevSongKeyRef.current;
    const prevIdx = prevQueueIndexRef.current;
    if (prevKey !== currentSongKey) {
      let nextDir: 1 | -1 = explicitTrackDirRef.current ?? 1;
      if (explicitTrackDirRef.current === null && prevIdx >= 0 && queueIndex >= 0) {
        if (queue.length > 2 && prevIdx === queue.length - 1 && queueIndex === 0) {
          nextDir = 1;
        } else if (
          queue.length > 2 &&
          prevIdx === 0 &&
          queueIndex === queue.length - 1
        ) {
          nextDir = -1;
        } else {
          nextDir = queueIndex < prevIdx ? -1 : 1;
        }
      }
      explicitTrackDirRef.current = null;
      setTrackDir(nextDir);
      prevSongKeyRef.current = currentSongKey;
    }
    prevQueueIndexRef.current = queueIndex;
  }, [currentSongKey, queueIndex, queue.length]);

  const triggerHeartBurst = useCallback(() => {
    setHeartPulseKey((k) => k + 1);
    if (prefersReducedMotion) return;
    if (heartBurstTimerRef.current !== null) {
      window.clearTimeout(heartBurstTimerRef.current);
    }
    const id = Date.now();
    setHeartBurstId(id);
    heartBurstTimerRef.current = window.setTimeout(() => {
      setHeartBurstId((cur) => (cur === id ? null : cur));
      heartBurstTimerRef.current = null;
    }, 520);
  }, [prefersReducedMotion]);

  useEffect(() => {
    return () => {
      if (heartBurstTimerRef.current !== null) {
        window.clearTimeout(heartBurstTimerRef.current);
      }
      if (tipOpenTimerRef.current !== null) {
        window.clearTimeout(tipOpenTimerRef.current);
      }
      if (tipGraceTimerRef.current !== null) {
        window.clearTimeout(tipGraceTimerRef.current);
      }
      if (tipCoolTimerRef.current !== null) {
        window.clearTimeout(tipCoolTimerRef.current);
      }
    };
  }, []);

  const clearDockTipTimers = useCallback(() => {
    if (tipOpenTimerRef.current !== null) {
      window.clearTimeout(tipOpenTimerRef.current);
      tipOpenTimerRef.current = null;
    }
    if (tipGraceTimerRef.current !== null) {
      window.clearTimeout(tipGraceTimerRef.current);
      tipGraceTimerRef.current = null;
    }
    if (tipCoolTimerRef.current !== null) {
      window.clearTimeout(tipCoolTimerRef.current);
      tipCoolTimerRef.current = null;
    }
  }, []);

  const measureDockAnchorX = useCallback((el: HTMLElement): number => {
    const dock = dockRef.current;
    if (!dock) return 0;
    const dockRect = dock.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const rawCenter = elRect.left - dockRect.left + elRect.width / 2;
    const edgePad = Math.min(72, Math.max(44, dockRect.width * 0.08));
    return Math.round(
      Math.max(edgePad, Math.min(dockRect.width - edgePad, rawCenter))
    );
  }, []);

  const handleDockTipEnter = useCallback(
    (id: DockTooltipId, el: HTMLElement) => {
      clearDockTipTimers();
      const anchorX = measureDockAnchorX(el);
      if (tipWarmRef.current) {
        setDockTip({ id, anchorX, instant: true });
        return;
      }
      tipOpenTimerRef.current = window.setTimeout(() => {
        tipOpenTimerRef.current = null;
        if (!el.isConnected) return;
        tipWarmRef.current = true;
        setDockTip({ id, anchorX: measureDockAnchorX(el), instant: false });
      }, DOCK_TIP_OPEN_DELAY_MS);
    },
    [clearDockTipTimers, measureDockAnchorX]
  );

  const handleDockTipLeave = useCallback(
    (immediate = false) => {
      if (tipOpenTimerRef.current !== null) {
        window.clearTimeout(tipOpenTimerRef.current);
        tipOpenTimerRef.current = null;
      }
      if (tipGraceTimerRef.current !== null) {
        window.clearTimeout(tipGraceTimerRef.current);
        tipGraceTimerRef.current = null;
      }
      const scheduleCool = () => {
        if (tipCoolTimerRef.current !== null) {
          window.clearTimeout(tipCoolTimerRef.current);
        }
        tipCoolTimerRef.current = window.setTimeout(() => {
          tipWarmRef.current = false;
          tipCoolTimerRef.current = null;
        }, DOCK_TIP_WARM_POOL_MS);
      };
      if (immediate) {
        setDockTip(null);
        scheduleCool();
        return;
      }
      tipGraceTimerRef.current = window.setTimeout(() => {
        tipGraceTimerRef.current = null;
        setDockTip(null);
        scheduleCool();
      }, DOCK_TIP_GRACE_MS);
    },
    []
  );

  const handleMuteTipEnter = useCallback(
    (el: HTMLElement) => handleDockTipEnter('mute', el),
    [handleDockTipEnter]
  );

  // Listen to global shortcut micro-impulses (Ctrl+←/→ & L)
  useEffect(() => {
    const onTrackImpulse = (e: Event) => {
      const dir = (e as CustomEvent<'prev' | 'next'>).detail;
      if (dir === 'prev') {
        explicitTrackDirRef.current = -1;
        setTrackDir(-1);
        setPrevImpulseKey((k) => k + 1);
      } else if (dir === 'next') {
        explicitTrackDirRef.current = 1;
        setTrackDir(1);
        setNextImpulseKey((k) => k + 1);
      }
    };
    const onHeartBurst = () => triggerHeartBurst();

    window.addEventListener('scaiom:track-impulse', onTrackImpulse);
    window.addEventListener('scaiom:heart-burst', onHeartBurst);
    return () => {
      window.removeEventListener('scaiom:track-impulse', onTrackImpulse);
      window.removeEventListener('scaiom:heart-burst', onHeartBurst);
    };
  }, [triggerHeartBurst]);

  // F2: Sync native desktop floating lyric visibility & cursor pass-through lock state
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    (async () => {
      try {
        const [{ invoke }, { listen }] = await Promise.all([
          import('@tauri-apps/api/core'),
          import('@tauri-apps/api/event'),
        ]);
        if (!active) return;

        const off = await listen<{ visible?: boolean; locked?: boolean }>(
          'desktop-lyric-state',
          (ev) => {
            if (!active || !ev.payload) return;
            if (typeof ev.payload.visible === 'boolean') {
              setDesktopLyricVisible(ev.payload.visible);
            }
            if (typeof ev.payload.locked === 'boolean') {
              setDesktopLyricLocked(ev.payload.locked);
            }
          }
        );
        if (!active) {
          off();
          return;
        }
        unlisten = off;

        const state = await invoke<{ visible?: boolean; locked?: boolean }>(
          'desktop_lyric_get_state'
        );
        if (active && state) {
          setDesktopLyricVisible(Boolean(state.visible));
          setDesktopLyricLocked(Boolean(state.locked));
        }
      } catch {
        // ignore outside Tauri shell
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleToggleDesktopLyric = useCallback(async () => {
    if (!isTauriRuntime()) {
      setDesktopLyricVisible((v) => !v);
      return;
    }
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const next = await invoke<{ visible?: boolean; locked?: boolean }>(
        'desktop_lyric_toggle'
      );
      if (next) {
        setDesktopLyricVisible(Boolean(next.visible));
        setDesktopLyricLocked(Boolean(next.locked));
      }
    } catch {
      // ignore desktop lyric toggle errors
    }
  }, []);

  const handleToggleDesktopLyricLock = useCallback(
    async (e: React.MouseEvent<HTMLButtonElement>) => {
      if (!desktopLyricVisible && !desktopLyricLocked) return;
      e.preventDefault();
      e.stopPropagation();
      if (!isTauriRuntime()) {
        setDesktopLyricLocked((v) => !v);
        return;
      }
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const next = await invoke<{ visible?: boolean; locked?: boolean }>(
          'desktop_lyric_set_locked',
          { locked: !desktopLyricLocked }
        );
        if (next) {
          setDesktopLyricVisible(Boolean(next.visible));
          setDesktopLyricLocked(Boolean(next.locked));
        }
      } catch {
        // ignore
      }
    },
    [desktopLyricVisible, desktopLyricLocked]
  );

  // Close popovers on outside click / prioritized capture Escape (prevents bleed-through)
  useEffect(() => {
    if (!qualityOpen && !repeatMenuOpen && !queueDrawerOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        qualityOpen &&
        qualityWrapRef.current &&
        !qualityWrapRef.current.contains(target)
      ) {
        setQualityOpen(false);
      }
      if (
        repeatMenuOpen &&
        repeatWrapRef.current &&
        !repeatWrapRef.current.contains(target) &&
        (!repeatPopoverRef.current || !repeatPopoverRef.current.contains(target))
      ) {
        setRepeatMenuOpen(false);
      }
      if (
        queueDrawerOpen &&
        queueWrapRef.current &&
        !queueWrapRef.current.contains(target)
      ) {
        setQueueDrawerOpen(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[data-custom-context-menu="true"]')) return;
      if (qualityOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setQualityOpen(false);
        return;
      }
      if (repeatMenuOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setRepeatMenuOpen(false);
        return;
      }
      if (queueDrawerOpen && !usePlayerStore.getState().lyricsOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setQueueDrawerOpen(false);
      }
    };

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [qualityOpen, repeatMenuOpen, queueDrawerOpen, setQueueDrawerOpen]);

  const handleToggleShuffle = () => {
    setRepeatMenuOpen(false);
    setPlayMode(isShuffle ? 'loop' : 'shuffle');
  };

  const handleSelectRepeatMode = (mode: RepeatModeOption) => {
    setPlayMode(mode);
    setRepeatMenuOpen(false);
  };

  const handlePrevClick = () => {
    explicitTrackDirRef.current = -1;
    setTrackDir(-1);
    setPrevImpulseKey((k) => k + 1);
    prevTrack();
  };

  const handleNextClick = () => {
    explicitTrackDirRef.current = 1;
    setTrackDir(1);
    setNextImpulseKey((k) => k + 1);
    nextTrack(true);
  };

  const repeatTitle =
    playMode === 'single'
      ? '单曲循环'
      : playMode === 'sequence'
        ? '顺序播放'
        : playMode === 'loop'
          ? '列表循环'
          : '选择循环模式';

  const handleOpenCurrentAlbum = () => {
    if (!currentSong) return;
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
  };

  const canOpenCurrentAlbum = Boolean(
    currentSong &&
      (currentSong.album?.mid?.trim() ||
        (currentSong.album?.id && currentSong.album.id > 0) ||
        currentSong.album?.name?.trim())
  );

  const showAlbumCapsule = canOpenCurrentAlbum && !compactHideAlbum;
  const canSkipOnError = queue.length > 1 || upNextStack.length > 0;

  const handleExploreDiscover = useCallback(() => {
    setQueueDrawerOpen(false);
    if (lyricsOpen) {
      toggleLyricsOpen();
    }
    setActivePage('discover');
  }, [lyricsOpen, setActivePage, setQueueDrawerOpen, toggleLyricsOpen]);

  const handleRetryCurrentAudio = useCallback(() => {
    if (!currentSong) {
      setAudioError(null);
      return;
    }
    const resumeMs = usePlayerStore.getState().currentTimeMs;
    setAudioError(null);
    if (isPlaying) {
      setIsPlaying(false);
      window.requestAnimationFrame(() => {
        playSong(currentSong);
        if (resumeMs > 1000) {
          seekTo(resumeMs);
        }
      });
    } else {
      setIsPlaying(true);
    }
  }, [currentSong, isPlaying, playSong, seekTo, setAudioError, setIsPlaying]);

  const handleErrorSkipNext = useCallback(() => {
    setAudioError(null);
    explicitTrackDirRef.current = 1;
    setTrackDir(1);
    setNextImpulseKey((k) => k + 1);
    nextTrack(true);
  }, [nextTrack, setAudioError]);

  const handleLikeClick = () => {
    if (!currentSong) return;
    if (!isLiked) {
      triggerHeartBurst();
    }
    void toggleLike(currentSong);
  };

  const dockShadow = isLight
    ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}, 0 18px 42px -18px var(--accent-soft)`
    : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}, 0 18px 46px -18px var(--accent-soft)`;

  const volumePct = Math.round((isMuted ? 0 : volume) * 100);

  const activeDockTipContent = useMemo(() => {
    if (!dockTip) return null;
    if (dockTip.id === 'repeat' && repeatMenuOpen) return null;
    if (dockTip.id === 'quality' && qualityOpen) return null;
    if (dockTip.id === 'queue' && queueDrawerOpen) return null;
    if (dockTip.id === 'mute' && volumeHudActive) return null;

    switch (dockTip.id) {
      case 'cover':
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>展开全屏歌词舞台</span>
            <kbd className="kbd-cap font-sans">F</kbd>
          </span>
        );
      case 'heart':
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>{isLiked ? '已喜欢' : '喜欢这首歌'}</span>
            <kbd className="kbd-cap font-sans">L</kbd>
          </span>
        );
      case 'shuffle':
        return (
          <span>{isShuffle ? '随机播放（已开启）' : '开启随机播放'}</span>
        );
      case 'prev':
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>上一首</span>
            <kbd className="kbd-cap font-sans">Ctrl+←</kbd>
          </span>
        );
      case 'play':
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>{isPlaying ? '暂停' : '播放'}</span>
            <kbd className="kbd-cap font-sans">Space</kbd>
          </span>
        );
      case 'next':
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>下一首</span>
            <kbd className="kbd-cap font-sans">Ctrl+→</kbd>
          </span>
        );
      case 'repeat':
        return <span>{repeatTitle}</span>;
      case 'quality':
        return (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span>音质偏好</span>
            <span className="text-[var(--text-tertiary)]">
              {QUALITY_BADGE_MAP[quality]} · {actualQuality}
            </span>
          </span>
        );
      case 'lyrics':
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>{lyricsOpen ? '收起歌词沉浸' : '歌词沉浸'}</span>
            <kbd className="kbd-cap font-sans">F</kbd>
          </span>
        );
      case 'desktop-lyric':
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>
              {desktopLyricVisible
                ? desktopLyricLocked
                  ? '桌面歌词（已锁穿透 · 右键解锁）'
                  : '关闭桌面歌词（右键锁穿透）'
                : '桌面悬浮歌词'}
            </span>
            <kbd className="kbd-cap font-sans">Ctrl+Alt+D</kbd>
          </span>
        );
      case 'queue':
        return (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span>
              播放队列 ({queue.length})
              {upNextStack.length > 0 ? ` · 插播 ${upNextStack.length}` : ''}
            </span>
            <kbd className="kbd-cap font-sans">Q</kbd>
          </span>
        );
      case 'mute':
        return (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span>{isMuted ? '取消静音' : `音量 ${volumePct}%`}</span>
            <kbd className="kbd-cap font-sans">M</kbd>
          </span>
        );
      default:
        return null;
    }
  }, [
    dockTip,
    repeatMenuOpen,
    qualityOpen,
    queueDrawerOpen,
    volumeHudActive,
    isLiked,
    isShuffle,
    isPlaying,
    repeatTitle,
    quality,
    actualQuality,
    lyricsOpen,
    desktopLyricVisible,
    desktopLyricLocked,
    queue.length,
    upNextStack.length,
    isMuted,
    volumePct,
  ]);

  const trackMotionCustom = { dir: trackDir, reduced: prefersReducedMotion };
  if (dockTip) {
    lastTipAnchorXRef.current = dockTip.anchorX;
  }
  const playIconState = isLoadingAudio
    ? 'loading'
    : isPlaying
      ? 'pause'
      : 'play';

  return (
    <footer
      aria-label="底部播控栏"
      className="pointer-events-none absolute inset-x-0 bottom-[14px] z-30 flex flex-col items-center px-3 select-none"
    >
      {/* Gentle non-intrusive audio error toast with one-click Retry & Skip Next self-healing */}
      <AnimatePresence>
        {audioError && (
          <motion.div
            key="playerbar-audio-error"
            role="status"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: 4 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, scale: 1, y: 0 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.06 } }
                : {
                    opacity: 0,
                    scale: 0.97,
                    y: 2,
                    transition: DOCK_BUBBLE_EXIT,
                  }
            }
            transition={prefersReducedMotion ? { duration: 0.08 } : DOCK_BUBBLE_ENTER}
            className="pointer-events-auto mx-auto mb-3 flex w-fit max-w-[min(92vw,560px)] items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] text-[var(--text-primary)]"
            style={{
              background: isLight
                ? GLASS_POPOVER_BG_LIGHT
                : GLASS_POPOVER_BG_DARK,
              border: '1px solid rgba(251, 113, 133, 0.34)',
              backdropFilter: 'blur(36px) saturate(190%)',
              WebkitBackdropFilter: 'blur(36px) saturate(190%)',
              boxShadow: isLight
                ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}`
                : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}`,
              transformOrigin: 'bottom center',
            }}
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#fb7185]" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate">{audioError}</span>
            <div className="flex shrink-0 items-center gap-1 pl-0.5">
              {currentSong && (
                <button
                  type="button"
                  onClick={handleRetryCurrentAudio}
                  className="btn-press inline-flex items-center gap-1 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-hover)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <RotateCcw className="h-3 w-3" strokeWidth={1.85} />
                  <span>重试</span>
                </button>
              )}
              {canSkipOnError && (
                <button
                  type="button"
                  onClick={handleErrorSkipNext}
                  className="btn-press inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:brightness-110"
                >
                  <SkipForward className="h-3 w-3" strokeWidth={1.85} />
                  <span>下一首</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setAudioError(null)}
                aria-label="关闭提示"
                className="btn-press-icon ml-0.5 flex h-4 w-4 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" strokeWidth={1.75} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Centered Adaptive Translucent Glass Floating Island Dock (L2 Material + Symmetric Elastic 3-Column Grid) */}
      <div
        ref={dockRef}
        className="pointer-events-auto relative grid h-[80px] w-[min(95%,1200px)] xl:w-[min(92%,1200px)] grid-cols-[minmax(196px,1fr)_minmax(316px,456px)_minmax(196px,1fr)] lg:grid-cols-[minmax(236px,1fr)_minmax(348px,464px)_minmax(236px,1fr)] items-center gap-2.5 lg:gap-4 rounded-[20px] px-3.5 lg:px-5 transition-[box-shadow,border-color,background-color] duration-300 ease-lyric"
        style={{
          background: isLight ? GLASS_DOCK_BG_LIGHT : GLASS_DOCK_BG_DARK,
          backdropFilter: 'blur(32px) saturate(190%)',
          WebkitBackdropFilter: 'blur(32px) saturate(190%)',
          border: isLight
            ? '1px solid rgba(22, 33, 58, 0.085)'
            : '1px solid rgba(255, 255, 255, 0.16)',
          boxShadow: dockShadow,
        }}
      >
        {/* Lightweight Warm-Pool Dock Control Tooltip (350ms cold / 450ms warm / 0ms instant switch) */}
        <div
          className="pointer-events-none absolute bottom-[calc(100%+12px)] z-[60] -translate-x-1/2"
          style={{ left: `${lastTipAnchorXRef.current}px` }}
        >
          <AnimatePresence>
            {dockTip && activeDockTipContent && (
              <motion.div
                key="dock-control-tooltip"
                role="tooltip"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : dockTip.instant
                      ? false
                      : { opacity: 0, scale: 0.96, y: 4 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.06 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: 2,
                        transition: { duration: 0.08, ease: EASE_OUT_CUBIC },
                      }
                }
                transition={
                  prefersReducedMotion
                    ? { duration: 0.06 }
                    : dockTip.instant
                      ? { duration: 0 }
                      : { duration: 0.125, ease: EASE_OUT_CUBIC }
                }
                className="pointer-events-none whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)]"
                style={{
                  transformOrigin: 'bottom center',
                  background: isLight
                    ? GLASS_POPOVER_BG_LIGHT
                    : GLASS_POPOVER_BG_DARK,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
                }}
              >
                {activeDockTipContent}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        {/* Clipped decorative glass optical highlights (keeps popovers unclipped) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-[20px]"
        >
          {/* Crisp top glass specular hairline */}
          <div
            className="absolute inset-x-7 top-0 h-px"
            style={{
              background: isLight
                ? 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.98) 28%, rgba(255,255,255,1) 50%, rgba(255,255,255,0.98) 72%, transparent 100%)'
                : 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.34) 24%, rgba(255,255,255,0.48) 50%, rgba(255,255,255,0.34) 76%, transparent 100%)',
            }}
          />
          {/* Subtle top-down frosted luminosity sheen */}
          <div
            className="absolute inset-0"
            style={{
              background: isLight
                ? 'linear-gradient(180deg, rgba(255,255,255,0.34) 0%, rgba(255,255,255,0) 52%)'
                : 'linear-gradient(180deg, rgba(255,255,255,0.065) 0%, rgba(255,255,255,0) 50%)',
            }}
          />
          {/* Whisper-soft album accent ambient mist near cover */}
          <div
            className="absolute inset-0 transition-opacity duration-500"
            style={{
              background:
                'radial-gradient(240px 92px at 8% 50%, var(--accent-soft) 0%, transparent 74%)',
              opacity: currentSong ? (isLight ? 0.34 : 0.45) : 0,
            }}
          />
        </div>

        {/* LEFT ZONE: 50x50 FLIP-anchored Cover + Directional PopLayout Meta + TextMarquee + GPU Heart Burst */}
        <div
          data-context-song={currentSong ? currentSongKey : undefined}
          className="relative z-10 flex min-w-0 items-center gap-3"
        >
          {currentSong ? (
            <>
              <button
                type="button"
                data-playerbar-cover="true"
                onClick={() => {
                  handleDockTipLeave(true);
                  toggleLyricsOpen();
                }}
                onMouseEnter={(e) => handleDockTipEnter('cover', e.currentTarget)}
                onMouseLeave={() => handleDockTipLeave(false)}
                onFocus={(e) => handleDockTipEnter('cover', e.currentTarget)}
                onBlur={() => handleDockTipLeave(true)}
                aria-label="展开全屏歌词舞台"
                className="btn-press group/cover relative h-[50px] w-[50px] shrink-0 overflow-hidden rounded-[12px] [isolation:isolate] [backface-visibility:hidden]"
                style={{
                  boxShadow: currentSong.accentColor
                    ? `0 6px 18px -5px ${currentSong.accentColor}66, 0 0 14px -4px var(--accent-glow)`
                    : isLight
                      ? '0 4px 14px -4px rgba(22, 33, 58, 0.16), 0 0 14px -4px var(--accent-soft)'
                      : '0 6px 18px -5px rgba(0, 0, 0, 0.34), 0 0 14px -4px var(--accent-soft)',
                  transition:
                    'transform 180ms var(--ease-out), scale 130ms var(--ease-out), box-shadow 260ms var(--ease-out)',
                }}
              >
                <AnimatePresence
                  mode="popLayout"
                  initial={false}
                  custom={trackMotionCustom}
                >
                  {!currentSong.coverUrl || mainCoverFailed ? (
                    <motion.div
                      key={`${currentSongKey}-fallback`}
                      custom={trackMotionCustom}
                      variants={TRACK_COVER_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      className="absolute inset-0 flex h-full w-full items-center justify-center"
                      style={{
                        background: isLight
                          ? 'linear-gradient(135deg, rgba(226, 232, 244, 0.94) 0%, rgba(241, 245, 253, 0.98) 100%)'
                          : 'linear-gradient(135deg, rgba(38, 46, 68, 0.90) 0%, rgba(22, 28, 44, 0.96) 100%)',
                      }}
                    >
                      <Disc3
                        className="h-5 w-5 text-[var(--text-tertiary)] opacity-75"
                        strokeWidth={1.65}
                      />
                    </motion.div>
                  ) : (
                    <motion.img
                      key={currentSongKey}
                      custom={trackMotionCustom}
                      variants={TRACK_COVER_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      src={currentSong.coverUrl}
                      alt={currentSong.title}
                      decoding="async"
                      onError={() => setMainCoverFailed(true)}
                      className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover/cover:scale-[1.07]"
                    />
                  )}
                </AnimatePresence>

                {/* Dual-theme optical inset hairline & top bevel (replaces double 2px dark frame) */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                  style={{
                    boxShadow: isLight
                      ? COVER_INSET_SHADOW_LIGHT
                      : COVER_INSET_SHADOW_DARK,
                  }}
                />
                {/* Hover expand cue: crisp vignette + 24px micro-glass upward capsule */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center opacity-0 transition-opacity duration-[180ms] ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover/cover:opacity-100 group-focus-visible/cover:opacity-100"
                  style={{
                    background:
                      'radial-gradient(circle, rgba(8, 11, 20, 0.12) 0%, rgba(8, 11, 20, 0.34) 100%)',
                  }}
                >
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full border border-white/[0.28] bg-black/[0.42] backdrop-blur-[6px] shadow-[inset_0_1px_0_rgba(255,255,255,0.32),0_4px_10px_rgba(0,0,0,0.32)] ${
                      prefersReducedMotion
                        ? ''
                        : 'translate-y-[2px] scale-90 transition-transform duration-[180ms] ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover/cover:translate-y-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/cover:scale-100 group-focus-visible/cover:translate-y-0 group-focus-visible/cover:scale-100'
                    }`}
                  >
                    <ChevronUp
                      className="h-[14px] w-[14px] text-white"
                      strokeWidth={2.1}
                    />
                  </span>
                </span>
              </button>

              <div
                ref={leftMetaRef}
                className="flex min-w-0 flex-1 flex-col justify-center gap-0.5"
              >
                {/* Row 1: Directional Song Title (with revived TextMarquee) + GPU Starburst Heart */}
                <div className="flex min-w-0 items-center gap-1.5">
                  <div className="relative min-w-0 max-w-full overflow-x-clip py-[1px] -my-[1px]">
                    <AnimatePresence
                      mode="popLayout"
                      initial={false}
                      custom={trackMotionCustom}
                    >
                      <motion.div
                        key={currentSongKey}
                        custom={trackMotionCustom}
                        variants={TRACK_META_VARIANTS}
                        initial="initial"
                        animate="animate"
                        exit="exit"
                        className="min-w-0 max-w-full"
                      >
                        <button
                          type="button"
                          onClick={toggleLyricsOpen}
                          className="btn-press block min-w-0 max-w-full overflow-hidden text-left text-[13.5px] font-semibold leading-[19px] tracking-[-0.012em] text-[var(--text-primary)] hover:underline hover:decoration-black/30 dark:hover:decoration-white/40 hover:underline-offset-2"
                          title={currentSong.title}
                        >
                          <TextMarquee
                            resetKey={currentSongKey}
                            fadeWidth={14}
                            speedPxPerSec={26}
                            pauseMs={2200}
                            className="min-w-0 max-w-full"
                          >
                            <span>{currentSong.title}</span>
                          </TextMarquee>
                        </button>
                      </motion.div>
                    </AnimatePresence>
                  </div>

                  {/* Heart button with 6 pure-GPU starburst particles & expanding halo ring */}
                  <div className="relative shrink-0 overflow-visible">
                    <motion.button
                      type="button"
                      onClick={handleLikeClick}
                      onMouseEnter={(e) => handleDockTipEnter('heart', e.currentTarget)}
                      onMouseLeave={() => handleDockTipLeave(false)}
                      onFocus={(e) => handleDockTipEnter('heart', e.currentTarget)}
                      onBlur={() => handleDockTipLeave(true)}
                      whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
                      transition={{ duration: 0.12, ease: EASE_OUT_CUBIC }}
                      aria-label={isLiked ? '取消喜欢' : '添加到我喜欢'}
                      className="relative z-10 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full transition-[background-color,color] duration-150 hover:bg-[var(--glass-bg-hover)]"
                      style={{
                        color: isLiked
                          ? 'var(--heart-red)'
                          : 'var(--text-tertiary)',
                      }}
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
                        className="flex items-center justify-center"
                      >
                        <Heart
                          className="h-[14.5px] w-[14.5px]"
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

                    {/* 6 Pure GPU Starburst Particles + Expanding Ring */}
                    {heartBurstId !== null && !prefersReducedMotion && (
                      <span
                        key={heartBurstId}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center overflow-visible"
                      >
                        <motion.span
                          initial={{ scale: 0.45, opacity: 0.8 }}
                          animate={{ scale: 2.05, opacity: 0 }}
                          transition={{ duration: 0.44, ease: EASE_OUT_CUBIC }}
                          className="absolute h-5 w-5 rounded-full will-change-transform"
                          style={{
                            border: '1.5px solid var(--heart-red)',
                          }}
                        />
                        {HEART_BURST_SPARKS.map((spark, i) => {
                          const rad = (spark.angleDeg * Math.PI) / 180;
                          const tx = Math.cos(rad) * spark.dist;
                          const ty = Math.sin(rad) * spark.dist;
                          return (
                            <motion.span
                              key={i}
                              initial={{
                                x: 0,
                                y: 0,
                                scale: 0.25,
                                opacity: 1,
                                rotate: spark.angleDeg + 45,
                              }}
                              animate={{
                                x: tx,
                                y: ty,
                                scale: [0.3, 1.2, 0],
                                opacity: [1, 0.95, 0],
                                rotate: spark.angleDeg + 95,
                              }}
                              transition={{
                                duration: 0.46,
                                ease: EASE_OUT_CUBIC,
                              }}
                              className="absolute rounded-[1.5px] will-change-transform"
                              style={{
                                width: `${spark.size}px`,
                                height: `${spark.size}px`,
                                background: spark.color,
                                boxShadow: `0 0 6px ${spark.color}`,
                              }}
                            />
                          );
                        })}
                      </span>
                    )}
                  </div>
                </div>

                {/* Row 2: Directional Artist Links + Compact Album Capsule with revived TextMarquee */}
                <div className="relative min-w-0 overflow-hidden">
                  <AnimatePresence
                    mode="popLayout"
                    initial={false}
                    custom={trackMotionCustom}
                  >
                    <motion.div
                      key={currentSongKey}
                      custom={trackMotionCustom}
                      variants={TRACK_META_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      className="flex min-w-0 items-center gap-1.5"
                    >
                      <OverflowRightFade
                        resetKey={`${currentSongKey}:${currentSong.artistText}:${showAlbumCapsule ? 'alb' : 'solo'}`}
                        className={`min-w-0 ${
                          showAlbumCapsule ? 'max-w-[56%]' : 'max-w-full'
                        }`}
                      >
                        <ArtistLinks
                          artists={currentSong.artists}
                          artistText={currentSong.artistText}
                          platform={resolvePlatform(currentSong.platform)}
                          className="text-[12px] leading-[17px] text-[var(--text-secondary)]"
                        />
                      </OverflowRightFade>

                      {showAlbumCapsule && (
                        <>
                          <span
                            aria-hidden="true"
                            className="shrink-0 text-[11px] text-[var(--text-muted)]"
                          >
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={handleOpenCurrentAlbum}
                            aria-label={
                              currentSong.album?.name
                                ? `进入专辑：${currentSong.album.name}`
                                : '进入当前歌曲专辑'
                            }
                            title={
                              currentSong.album?.name
                                ? `进入专辑：${currentSong.album.name}`
                                : '进入当前歌曲专辑'
                            }
                            className="btn-press-icon group/alb inline-flex min-w-0 max-w-[44%] items-center gap-1 overflow-hidden rounded-full border border-transparent bg-[var(--glass-bg-inset,rgba(22,34,62,0.042))] dark:bg-[var(--glass-bg-inset,rgba(255,255,255,0.048))] px-1.5 py-[1px] text-[11px] leading-[16px] text-[var(--text-tertiary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <Disc3
                              className="h-[11.5px] w-[11.5px] shrink-0 text-[var(--text-tertiary)] transition-colors group-hover/alb:text-[var(--accent)]"
                              strokeWidth={1.75}
                            />
                            <TextMarquee
                              resetKey={`${currentSongKey}:album:${currentSong.album?.name ?? ''}`}
                              fadeWidth={10}
                              speedPxPerSec={22}
                              pauseMs={2600}
                              className="min-w-0 flex-1"
                            >
                              <span>{currentSong.album?.name || '专辑'}</span>
                            </TextMarquee>
                          </button>
                        </>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>
            </>
          ) : (
            <button
              type="button"
              onClick={handleExploreDiscover}
              aria-label="尚未选择播放曲目，前往发现页挑选音乐"
              className="btn-press group/empty flex min-w-0 items-center gap-2.5 rounded-2xl pr-2 text-left transition-colors"
            >
              <div className="flex h-[50px] w-[50px] shrink-0 items-center justify-center rounded-[12px] border border-[var(--glass-border)] bg-[var(--glass-bg)] transition-colors group-hover/empty:border-[var(--glass-border-strong)] group-hover/empty:bg-[var(--glass-bg-hover)]">
                <Disc3
                  className="h-5 w-5 text-[var(--text-tertiary)] opacity-55 transition-colors group-hover/empty:text-[var(--accent)] group-hover/empty:opacity-90"
                  strokeWidth={1.6}
                />
              </div>
              <div className="min-w-0">
                <p className="truncate text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors group-hover/empty:text-[var(--text-primary)]">
                  尚未选择播放曲目
                </p>
                <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-[var(--text-tertiary)] transition-colors group-hover/empty:text-[var(--accent)]">
                  <Compass className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">去发现页挑选好音乐</span>
                </p>
              </div>
            </button>
          )}
        </div>

        {/* CENTER ZONE: 5 Refined Transport Controls + Integrated GPU scaleX Progress Bar */}
        <div className="relative z-10 flex h-full min-w-0 flex-col items-center justify-center gap-1.5">
          <div className="flex items-center gap-2.5">
            {/* Shuffle */}
            <button
              type="button"
              onClick={handleToggleShuffle}
              onMouseEnter={(e) => handleDockTipEnter('shuffle', e.currentTarget)}
              onMouseLeave={() => handleDockTipLeave(false)}
              onFocus={(e) => handleDockTipEnter('shuffle', e.currentTarget)}
              onBlur={() => handleDockTipLeave(true)}
              aria-label="随机播放"
              className="btn-press-icon relative flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)]"
              style={{
                color: isShuffle
                  ? 'var(--text-primary)'
                  : 'var(--text-tertiary)',
              }}
            >
              <Shuffle
                className="h-[15px] w-[15px]"
                strokeWidth={isShuffle ? 2.0 : 1.8}
              />
              {isShuffle && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-[1.5px] h-[2px] w-2 rounded-full"
                  style={{
                    background: 'var(--accent)',
                    boxShadow: '0 0 6px var(--accent-glow)',
                  }}
                />
              )}
            </button>

            {/* Previous with tactile leftward micro-impulse */}
            <button
              type="button"
              disabled={!hasCurrentSong}
              aria-disabled={!hasCurrentSong}
              onClick={handlePrevClick}
              onMouseEnter={(e) => {
                if (hasCurrentSong) handleDockTipEnter('prev', e.currentTarget);
              }}
              onMouseLeave={() => handleDockTipLeave(false)}
              onFocus={(e) => {
                if (hasCurrentSong) handleDockTipEnter('prev', e.currentTarget);
              }}
              onBlur={() => handleDockTipLeave(true)}
              aria-label="上一首"
              className="btn-press-icon flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-primary)] opacity-85 hover:bg-[var(--glass-bg-hover)] hover:opacity-100 disabled:pointer-events-none disabled:opacity-35"
            >
              <motion.span
                key={prevImpulseKey}
                initial={false}
                animate={
                  prevImpulseKey > 0 && !prefersReducedMotion
                    ? { x: [0, -4.5, 0.8, 0], scale: [1, 0.9, 1.04, 1] }
                    : { x: 0, scale: 1 }
                }
                transition={{ duration: 0.28, ease: EASE_OUT_CUBIC }}
                className="flex items-center justify-center"
              >
                <SkipBack
                  className="h-[16px] w-[16px]"
                  strokeWidth={1.8}
                  fill="currentColor"
                />
              </motion.span>
            </button>

            {/* Luminous Frosted Circular Play / Pause Button with Non-Blocking popLayout Crossfade */}
            <button
              type="button"
              disabled={!hasCurrentSong}
              aria-disabled={!hasCurrentSong}
              onClick={togglePlay}
              onMouseEnter={(e) => {
                if (hasCurrentSong) handleDockTipEnter('play', e.currentTarget);
              }}
              onMouseLeave={() => handleDockTipLeave(false)}
              onFocus={(e) => {
                if (hasCurrentSong) handleDockTipEnter('play', e.currentTarget);
              }}
              onBlur={() => handleDockTipLeave(true)}
              aria-label={isPlaying ? '暂停' : '播放'}
              className="btn-press-icon relative flex h-[36px] w-[36px] items-center justify-center rounded-full text-[var(--text-primary)] [@media(hover:hover)_and_(pointer:fine)]:enabled:hover:scale-[1.05] disabled:pointer-events-none disabled:opacity-40"
              style={{
                background: isLight
                  ? 'linear-gradient(155deg, rgba(255,255,255,0.98) 0%, rgba(242,246,254,0.88) 100%)'
                  : 'linear-gradient(155deg, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.12) 100%)',
                border: isLight
                  ? '1px solid rgba(22, 32, 56, 0.12)'
                  : '1px solid rgba(255, 255, 255, 0.3)',
                boxShadow: isLight
                  ? 'inset 0 1px 0.5px rgba(255,255,255,1), inset 0 -1px 1px rgba(22,32,56,0.08), 0 5px 14px -4px rgba(22,32,56,0.18), 0 0 16px -6px var(--accent-glow)'
                  : 'inset 0 1px 0.5px rgba(255,255,255,0.42), inset 0 -1px 1px rgba(0,0,0,0.28), 0 6px 18px -5px rgba(4,7,16,0.42), 0 0 18px -5px var(--accent-glow)',
                transition:
                  'transform 160ms var(--ease-out), scale 120ms var(--ease-out), background-color 180ms var(--ease-out), box-shadow 220ms var(--ease-out)',
              }}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={playIconState}
                  initial={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.84, rotate: -18, filter: 'blur(1.5px)' }
                  }
                  animate={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 1, scale: 1, rotate: 0, filter: 'blur(0px)' }
                  }
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0, transition: { duration: 0.06 } }
                      : {
                          opacity: 0,
                          scale: 0.84,
                          rotate: 18,
                          filter: 'blur(1.5px)',
                          transition: { duration: 0.09, ease: EASE_OUT_CUBIC },
                        }
                  }
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.06 }
                      : { duration: 0.14, ease: EASE_OUT_CUBIC }
                  }
                  className="flex items-center justify-center"
                >
                  {isLoadingAudio ? (
                    <Loader2
                      className="h-[16px] w-[16px] animate-spin"
                      strokeWidth={2}
                    />
                  ) : isPlaying ? (
                    <Pause
                      className="h-[16px] w-[16px]"
                      strokeWidth={2}
                      fill="currentColor"
                    />
                  ) : (
                    <Play
                      className="ml-0.5 h-[16px] w-[16px]"
                      strokeWidth={2}
                      fill="currentColor"
                    />
                  )}
                </motion.span>
              </AnimatePresence>
            </button>

            {/* Next with tactile rightward micro-impulse */}
            <button
              type="button"
              disabled={!hasCurrentSong}
              aria-disabled={!hasCurrentSong}
              onClick={handleNextClick}
              onMouseEnter={(e) => {
                if (hasCurrentSong) handleDockTipEnter('next', e.currentTarget);
              }}
              onMouseLeave={() => handleDockTipLeave(false)}
              onFocus={(e) => {
                if (hasCurrentSong) handleDockTipEnter('next', e.currentTarget);
              }}
              onBlur={() => handleDockTipLeave(true)}
              aria-label="下一首"
              className="btn-press-icon flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-primary)] opacity-85 hover:bg-[var(--glass-bg-hover)] hover:opacity-100 disabled:pointer-events-none disabled:opacity-35"
            >
              <motion.span
                key={nextImpulseKey}
                initial={false}
                animate={
                  nextImpulseKey > 0 && !prefersReducedMotion
                    ? { x: [0, 4.5, -0.8, 0], scale: [1, 0.9, 1.04, 1] }
                    : { x: 0, scale: 1 }
                }
                transition={{ duration: 0.28, ease: EASE_OUT_CUBIC }}
                className="flex items-center justify-center"
              >
                <SkipForward
                  className="h-[16px] w-[16px]"
                  strokeWidth={1.8}
                  fill="currentColor"
                />
              </motion.span>
            </button>

            {/* Repeat Mode Trigger */}
            <div ref={repeatWrapRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  handleDockTipLeave(true);
                  setQualityOpen(false);
                  setQueueDrawerOpen(false);
                  setRepeatMenuOpen((prev) => !prev);
                }}
                onMouseEnter={(e) => handleDockTipEnter('repeat', e.currentTarget)}
                onMouseLeave={() => handleDockTipLeave(false)}
                onFocus={(e) => handleDockTipEnter('repeat', e.currentTarget)}
                onBlur={() => handleDockTipLeave(true)}
                aria-haspopup="menu"
                aria-expanded={repeatMenuOpen}
                aria-label={repeatTitle}
                className="btn-press-icon relative flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)]"
                style={{
                  background: repeatMenuOpen
                    ? 'var(--glass-bg-active)'
                    : undefined,
                  color:
                    playMode === 'loop' ||
                    playMode === 'single' ||
                    repeatMenuOpen
                      ? 'var(--text-primary)'
                      : 'var(--text-tertiary)',
                }}
              >
                {playMode === 'single' ? (
                  <Repeat1 className="h-[15px] w-[15px]" strokeWidth={2.0} />
                ) : playMode === 'sequence' ? (
                  <ListOrdered className="h-[15px] w-[15px]" strokeWidth={1.8} />
                ) : (
                  <Repeat
                    className="h-[15px] w-[15px]"
                    strokeWidth={playMode === 'loop' ? 2.0 : 1.8}
                  />
                )}
                {(playMode === 'loop' || playMode === 'single') && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-[1.5px] h-[2px] w-2 rounded-full"
                    style={{
                      background: 'var(--accent)',
                      boxShadow: '0 0 6px var(--accent-glow)',
                    }}
                  />
                )}
              </button>
            </div>
          </div>

          {/* Repeat Mode Popover anchored to unified dock top baseline */}
          <div
            ref={repeatPopoverRef}
            className="absolute bottom-[calc(100%+12px)] left-[calc(50%+86px)] z-50 -translate-x-1/2"
          >
            <AnimatePresence>
              {repeatMenuOpen && (
                <motion.div
                  key="repeat-mode-popover"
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
                      ? { opacity: 0, transition: { duration: 0.06 } }
                      : {
                          opacity: 0,
                          scale: 0.97,
                          y: 3,
                          transition: DOCK_POPOVER_EXIT,
                        }
                  }
                  transition={
                    prefersReducedMotion ? { duration: 0.08 } : DOCK_POPOVER_SPRING
                  }
                  className="w-[164px] rounded-2xl p-1.5"
                  style={{
                    transformOrigin: 'bottom center',
                    background: isLight
                      ? GLASS_POPOVER_BG_LIGHT
                      : GLASS_POPOVER_BG_DARK,
                    border: '1px solid var(--glass-border-strong)',
                    backdropFilter: 'blur(36px) saturate(190%)',
                    WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                    boxShadow: isLight
                      ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}`
                      : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}`,
                  }}
                >
                  <div className="flex flex-col gap-0.5">
                    {REPEAT_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      const selected = playMode === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          onClick={() => handleSelectRepeatMode(opt.value)}
                          className="btn-press flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left hover:bg-[var(--glass-bg-hover)]"
                          style={{
                            background: selected
                              ? 'var(--glass-bg-active)'
                              : 'transparent',
                          }}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
                              style={{
                                background: selected
                                  ? 'var(--accent-soft)'
                                  : 'var(--glass-bg)',
                                color: selected
                                  ? 'var(--accent)'
                                  : 'var(--text-secondary)',
                              }}
                            >
                              <Icon
                                className="h-[13.5px] w-[13.5px]"
                                strokeWidth={1.75}
                              />
                            </span>
                            <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                              {opt.title}
                            </span>
                          </div>

                          {selected && (
                            <Check
                              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                              strokeWidth={2}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <ProgressScrubber />
        </div>

        {/* RIGHT ZONE: Quality Capsule + Lyrics Stage + Queue Count Capsule + Smooth 1% Volume */}
        <div className="relative z-10 flex h-full min-w-0 items-center justify-end gap-0.5 min-[1020px]:gap-1 lg:gap-1.5">
          {/* Audio Quality Capsule (L3 Popover aligned to unified dock top baseline) */}
          <div ref={qualityWrapRef} className="relative flex h-full shrink-0 items-center">
            <button
              type="button"
              onClick={() => {
                handleDockTipLeave(true);
                setQueueDrawerOpen(false);
                setRepeatMenuOpen(false);
                setQualityOpen((prev) => !prev);
              }}
              onMouseEnter={(e) => handleDockTipEnter('quality', e.currentTarget)}
              onMouseLeave={() => handleDockTipLeave(false)}
              onFocus={(e) => handleDockTipEnter('quality', e.currentTarget)}
              onBlur={() => handleDockTipLeave(true)}
              aria-haspopup="menu"
              aria-expanded={qualityOpen}
              aria-label={`当前优先音质：${QUALITY_BADGE_MAP[quality]} (${actualQuality})`}
              className="btn-press-icon flex h-[28px] items-center justify-center rounded-full px-2 min-[1020px]:px-2.5 text-[10.5px] font-semibold tracking-wide"
              style={{
                background:
                  quality === 'sq'
                    ? 'var(--vip-gold-soft)'
                    : 'var(--glass-bg)',
                border:
                  quality === 'sq'
                    ? '1px solid rgba(245, 207, 134, 0.36)'
                    : '1px solid var(--glass-border)',
                color:
                  quality === 'sq'
                    ? 'var(--vip-gold)'
                    : 'var(--text-secondary)',
              }}
            >
              {QUALITY_BADGE_MAP[quality]}
            </button>

            <div className="absolute bottom-[calc(100%+12px)] left-1/2 z-50 -translate-x-1/2">
              <AnimatePresence>
                {qualityOpen && (
                  <motion.div
                    key="quality-menu-popover"
                    role="menu"
                    aria-label="音质选择"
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
                        ? { opacity: 0, transition: { duration: 0.06 } }
                        : {
                            opacity: 0,
                            scale: 0.97,
                            y: 3,
                            transition: DOCK_POPOVER_EXIT,
                          }
                    }
                    transition={
                      prefersReducedMotion ? { duration: 0.08 } : DOCK_POPOVER_SPRING
                    }
                    className="w-[236px] rounded-2xl p-2"
                    style={{
                      background: isLight
                        ? GLASS_POPOVER_BG_LIGHT
                        : GLASS_POPOVER_BG_DARK,
                      border: '1px solid var(--glass-border-strong)',
                      backdropFilter: 'blur(36px) saturate(190%)',
                      WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                      boxShadow: isLight
                        ? `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_LIGHT}`
                        : `var(--glass-highlight), ${GLASS_SHADOW_FLOAT_DARK}`,
                      transformOrigin: 'bottom center',
                    }}
                  >
                    <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1 text-[11px] text-[var(--text-tertiary)]">
                      <span>流媒体音质偏好</span>
                      <span className="tabular-nums font-medium text-[var(--text-secondary)]">
                        {actualQuality}
                      </span>
                    </div>

                    <div className="flex flex-col gap-0.5">
                      {QUALITY_OPTIONS.map((opt) => {
                        const selected = quality === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            onClick={() => {
                              setQuality(opt.value);
                              setQualityOpen(false);
                            }}
                            className="btn-press flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-left hover:bg-[var(--glass-bg-hover)]"
                            style={{
                              background: selected
                                ? 'var(--glass-bg-active)'
                                : 'transparent',
                            }}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                  {opt.title}
                                </span>
                                {opt.premium && (
                                  <span
                                    className="inline-flex h-[16px] items-center justify-center rounded-[4px] px-1.5 text-[9.5px] font-semibold leading-none tracking-[0.03em]"
                                    style={{
                                      background: 'var(--vip-gold-soft)',
                                      color: 'var(--vip-gold)',
                                    }}
                                  >
                                    VIP
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 tabular-nums text-[10.5px] text-[var(--text-tertiary)]">
                                {opt.desc}
                              </p>
                            </div>

                            {selected && (
                              <Check
                                className="h-4 w-4 shrink-0 text-[var(--accent)]"
                                strokeWidth={2}
                              />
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

          {/* Full-screen Lyrics Stage Toggle */}
          <button
            type="button"
            onClick={() => {
              handleDockTipLeave(true);
              toggleLyricsOpen();
            }}
            onMouseEnter={(e) => handleDockTipEnter('lyrics', e.currentTarget)}
            onMouseLeave={() => handleDockTipLeave(false)}
            onFocus={(e) => handleDockTipEnter('lyrics', e.currentTarget)}
            onBlur={() => handleDockTipLeave(true)}
            aria-label={lyricsOpen ? '收起歌词沉浸' : '打开歌词沉浸'}
            className="btn-press-icon flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
            style={{
              background: lyricsOpen ? 'var(--glass-bg-active)' : undefined,
              border: lyricsOpen
                ? '1px solid var(--glass-border-strong)'
                : '1px solid transparent',
              color: lyricsOpen
                ? 'var(--text-primary)'
                : 'var(--text-secondary)',
            }}
          >
            <LyricsBubbleIcon active={lyricsOpen} />
          </button>

          {/* Desktop Floating Word-by-Word Lyric Toggle (F2 - automatically hidden outside Tauri shell) */}
          {isDesktopTauri && (
            <button
              type="button"
              onClick={() => void handleToggleDesktopLyric()}
              onContextMenu={(e) => void handleToggleDesktopLyricLock(e)}
              onMouseEnter={(e) =>
                handleDockTipEnter('desktop-lyric', e.currentTarget)
              }
              onMouseLeave={() => handleDockTipLeave(false)}
              onFocus={(e) =>
                handleDockTipEnter('desktop-lyric', e.currentTarget)
              }
              onBlur={() => handleDockTipLeave(true)}
              aria-label={
                desktopLyricVisible ? '关闭桌面悬浮歌词' : '打开桌面悬浮歌词'
              }
              aria-pressed={desktopLyricVisible}
              className="btn-press-icon relative flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              style={{
                background: desktopLyricVisible
                  ? 'var(--glass-bg-active)'
                  : undefined,
                border: desktopLyricVisible
                  ? '1px solid var(--glass-border-strong)'
                  : '1px solid transparent',
                color: desktopLyricVisible
                  ? 'var(--accent)'
                  : 'var(--text-secondary)',
              }}
            >
              <DesktopLyricIcon active={desktopLyricVisible} />
              {desktopLyricVisible && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-[1.5px] h-[2px] w-2 rounded-full"
                  style={{
                    background: desktopLyricLocked
                      ? '#fbbf24'
                      : 'var(--accent)',
                    boxShadow: desktopLyricLocked
                      ? '0 0 6px rgba(251, 191, 36, 0.85)'
                      : '0 0 6px var(--accent-glow)',
                  }}
                />
              )}
            </button>
          )}

          {/* Play Queue Count Capsule + Floating L3 Glass 3-View Virtualized Queue Popover */}
          <div ref={queueWrapRef} className="relative flex h-full shrink-0 items-center">
            <button
              type="button"
              onClick={() => {
                handleDockTipLeave(true);
                setQualityOpen(false);
                setRepeatMenuOpen(false);
                setQueueDrawerOpen(!queueDrawerOpen);
              }}
              onMouseEnter={(e) => handleDockTipEnter('queue', e.currentTarget)}
              onMouseLeave={() => handleDockTipLeave(false)}
              onFocus={(e) => handleDockTipEnter('queue', e.currentTarget)}
              onBlur={() => handleDockTipLeave(true)}
              aria-label="播放队列"
              aria-expanded={queueDrawerOpen}
              className="btn-press-icon relative flex h-[28px] items-center gap-1 rounded-full px-2 min-[1020px]:px-2.5 hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              style={{
                background: queueDrawerOpen
                  ? 'var(--glass-bg-active)'
                  : 'var(--glass-bg)',
                border: queueDrawerOpen
                  ? '1px solid var(--glass-border-strong)'
                  : '1px solid var(--glass-border)',
                color: queueDrawerOpen
                  ? 'var(--text-primary)'
                  : 'var(--text-secondary)',
              }}
            >
              <ListMusic className="h-[15px] w-[15px]" strokeWidth={1.8} />
              <span className="tabular-nums text-[10.5px] font-medium leading-none opacity-85">
                {queue.length}
              </span>
              {upNextStack.length > 0 && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    background: 'var(--accent)',
                    boxShadow: '0 0 6px var(--accent-glow)',
                  }}
                />
              )}
            </button>

            <AnimatePresence>
              {queueDrawerOpen && (
                <QueueDrawerPopover
                  isLight={isLight}
                  prefersReducedMotion={prefersReducedMotion}
                  showUndoBar={undoWindowOpen}
                  onDismissUndo={() => {
                    setUndoWindowOpen(false);
                    if (lastRemovedQueueItem) {
                      setDismissedUndoAt(lastRemovedQueueItem.removedAt);
                    }
                  }}
                  onCloseDrawer={() => setQueueDrawerOpen(false)}
                  onExploreDiscover={handleExploreDiscover}
                />
              )}
            </AnimatePresence>
          </div>

          {/* Volume Slider */}
          <VolumeSlider
            onMuteTipEnter={handleMuteTipEnter}
            onMuteTipLeave={handleDockTipLeave}
            onHudVisibleChange={setVolumeHudActive}
          />
        </div>
      </div>
    </footer>
  );
};

export default PlayerBar;
