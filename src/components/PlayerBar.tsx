import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle,
  Check,
  ChevronUp,
  Disc3,
  Heart,
  ListMusic,
  ListOrdered,
  Loader2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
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
import { ProgressSectionMarkers } from './ProgressSectionMarkers';
import {
  analyzeSongSections,
  findNearbySectionMarker,
  type SongSectionMarker,
} from '../utils/songSections';

type RepeatModeOption = Exclude<PlayMode, 'shuffle'>;

interface RepeatOptionItem {
  value: RepeatModeOption;
  title: string;
  desc: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const REPEAT_OPTIONS: RepeatOptionItem[] = [
  {
    value: 'loop',
    title: '列表循环',
    desc: '播完队列后自动从头循环',
    icon: Repeat,
  },
  {
    value: 'single',
    title: '单曲循环',
    desc: '反复播放当前这一首歌曲',
    icon: Repeat1,
  },
  {
    value: 'sequence',
    title: '顺序播放',
    desc: '按队列顺序播完后自动暂停',
    icon: ListOrdered,
  },
];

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
    desc: '320kbps 立体声 MP3',
  },
  {
    value: 'std',
    badge: 'STD',
    title: '标准音质 STD',
    desc: '128kbps 流畅播放',
  },
];

const QUALITY_BADGE_MAP: Record<PlayQuality, string> = {
  sq: 'SQ',
  hq: 'HQ',
  std: 'STD',
};

/**
 * Isolated 60fps progress bar component so high-frequency currentTimeMs updates
 * never re-render the rest of PlayerBar.
 */
const ProgressScrubber: React.FC = () => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const isLight = themeMode === 'light';

  const trackRef = useRef<HTMLDivElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    ratio: number;
    timeMs: number;
  } | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<SongSectionMarker | null>(
    null
  );

  const safeDuration = Math.max(durationMs || 1, 1);
  const displayMs = isDragging && dragMs !== null ? dragMs : currentTimeMs;
  const progressRatio = Math.max(0, Math.min(1, displayMs / safeDuration));

  const sectionMarkers = useMemo(
    () => analyzeSongSections(currentSong, currentLyrics, safeDuration),
    [currentSong, currentLyrics, safeDuration]
  );

  const getRatioFromClientX = useCallback((clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const ratio = getRatioFromClientX(e.clientX);
    const targetMs = Math.round(ratio * safeDuration);
    setIsDragging(true);
    setDragMs(targetMs);
    setHoverInfo({ ratio, timeMs: targetMs });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = getRatioFromClientX(e.clientX);
    const targetMs = Math.round(ratio * safeDuration);
    setHoverInfo({ ratio, timeMs: targetMs });
    if (isDragging) {
      setDragMs(targetMs);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const ratio = getRatioFromClientX(e.clientX);
    const targetMs = Math.round(ratio * safeDuration);
    setIsDragging(false);
    setDragMs(null);
    seekTo(targetMs);
  };

  const handlePointerCancel = () => {
    setIsDragging(false);
    setDragMs(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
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

  const activeBubble = isDragging
    ? { ratio: progressRatio, timeMs: displayMs }
    : hoveredMarker
      ? { ratio: hoveredMarker.ratio, timeMs: hoveredMarker.timeMs }
      : hoverInfo;
  const activeSection =
    hoveredMarker ??
    (activeBubble
      ? findNearbySectionMarker(sectionMarkers, activeBubble.timeMs, 3200)
      : null);
  const clampedBubblePct = activeBubble
    ? Math.max(8, Math.min(92, activeBubble.ratio * 100))
    : 0;

  return (
    <div className="flex w-full items-center gap-2">
      <span className="tabular-nums w-8 shrink-0 text-right text-[10.5px] font-medium leading-none text-[var(--text-tertiary)]">
        {formatTime(displayMs)}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDuration / 1000)}
        aria-valuenow={Math.round(displayMs / 1000)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={() => {
          if (!isDragging) setHoverInfo(null);
        }}
        onKeyDown={handleKeyDown}
        className="group relative flex h-[18px] flex-1 cursor-pointer items-center touch-none focus:outline-none"
      >
        {/* Floating glass time & section tooltip bubble on hover / drag */}
        {activeBubble && (
          <div
            className="pointer-events-none absolute bottom-[26px] z-30 -translate-x-1/2 rounded-xl px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-primary)] tabular-nums"
            style={{
              left: `${clampedBubblePct}%`,
              background: isLight
                ? 'rgba(255, 255, 255, 0.9)'
                : 'rgba(22, 27, 42, 0.84)',
              border: '1px solid var(--glass-border-strong)',
              backdropFilter: 'blur(24px) saturate(165%)',
              WebkitBackdropFilter: 'blur(24px) saturate(165%)',
              boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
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
              <span>{formatTime(activeBubble.timeMs)}</span>
            </div>
            {activeSection?.previewText && (
              <p className="mt-0.5 max-w-[200px] truncate text-center text-[10px] font-normal text-[var(--text-tertiary)]">
                {activeSection.previewText}
              </p>
            )}
          </div>
        )}

        {/* Slender luminous progress track */}
        <div
          data-dragging={isDragging ? 'true' : 'false'}
          className="lyric-progress-track w-full overflow-visible"
        >
          {/* Hover preview subtle ghost fill */}
          {hoverInfo && !isDragging && (
            <div
              className="pointer-events-none absolute inset-y-0 left-0 rounded-full"
              style={{
                width: `${hoverInfo.ratio * 100}%`,
                background: 'var(--progress-buffer)',
                opacity: 0.45,
              }}
            />
          )}

          {/* Luminous active progress fill */}
          <div
            className="lyric-progress-fill relative"
            style={{
              width: `${progressRatio * 100}%`,
              willChange: 'width',
            }}
          >
            {/* Soft luminous thumb bead visible on hover or drag */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-0 top-1/2 h-[10px] w-[10px] -translate-y-1/2 translate-x-1/2 rounded-full"
              style={{
                background: 'var(--text-primary)',
                boxShadow: isLight
                  ? '0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 8px var(--accent-glow)'
                  : '0 0 10px rgba(255, 255, 255, 0.85), 0 0 4px var(--accent-glow)',
                opacity: isDragging || hoverInfo ? 1 : 0,
                transform: `translate(50%, -50%) scale(${isDragging ? 1.14 : hoverInfo ? 1 : 0.65})`,
                transition:
                  'opacity 150ms var(--ease-out), transform 160ms var(--ease-out)',
              }}
            />
          </div>
        </div>

        {/* Chorus & Bridge entry markers */}
        <ProgressSectionMarkers
          markers={sectionMarkers}
          onSeekToMarker={(m) => seekTo(m.timeMs)}
          onHoverMarker={setHoveredMarker}
        />
      </div>

      <span className="tabular-nums w-8 shrink-0 text-left text-[10.5px] font-medium leading-none text-[var(--text-tertiary)]">
        {formatTime(durationMs)}
      </span>
    </div>
  );
};

/**
 * Slender luminous volume slider with pointer capture, 1% precision wheel nudging,
 * and an elegant spring-scaled floating volume HUD anchored to the slider track.
 */
const VolumeSlider: React.FC = () => {
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const isLight = themeMode === 'light';

  const prefersReducedMotion = useReducedMotion();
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
    <div ref={containerRef} className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => {
          toggleMute();
          showHudTemporarily(950);
        }}
        aria-label={isMuted ? '取消静音' : '静音'}
        title={isMuted ? '取消静音' : `音量 ${volumePct}%（滚轮可 1% 精准微调）`}
        className="btn-press flex h-[30px] w-[30px] items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
      >
        <VolumeIcon className="h-[15.5px] w-[15.5px]" strokeWidth={1.85} />
      </button>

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
        className="group relative flex h-5 w-[66px] lg:w-[74px] xl:w-[80px] cursor-pointer items-center touch-none focus:outline-none"
      >
        {/* Elegant Spring-Scaled Volume Popover Growing Upward From Slider */}
        <div className="pointer-events-none absolute bottom-[32px] left-1/2 z-50 -translate-x-1/2">
          <AnimatePresence>
            {showHud && (
              <motion.div
                key="volume-hud-popover"
                role="status"
                aria-live="polite"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.62, y: 10, filter: 'blur(4px)' }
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
                        scale: 0.76,
                        y: 6,
                        filter: 'blur(3px)',
                        transition: {
                          duration: 0.16,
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
                  background: isLight
                    ? 'rgba(255, 255, 255, 0.9)'
                    : 'rgba(22, 27, 42, 0.86)',
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(28px) saturate(180%)',
                  WebkitBackdropFilter: 'blur(28px) saturate(180%)',
                  boxShadow:
                    'var(--glass-highlight), 0 14px 32px -8px rgba(4, 7, 16, 0.38), 0 0 20px -10px var(--accent-glow)',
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
                    strokeWidth={2.1}
                  />
                  <span className="tabular-nums text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
                    {volumePct}%
                  </span>
                </div>

                {/* Miniature luminous fill mirror inside HUD */}
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${volumePct}%`,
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
                      ? 'rgba(255, 255, 255, 0.9)'
                      : 'rgba(22, 27, 42, 0.86)',
                    borderRight: '1px solid var(--glass-border-strong)',
                    borderBottom: '1px solid var(--glass-border-strong)',
                  }}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div
          data-dragging={dragging ? 'true' : 'false'}
          className="lyric-progress-track w-full"
        >
          <div
            className="lyric-progress-fill relative"
            style={{ width: `${effectiveVol * 100}%` }}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-0 top-1/2 h-[9px] w-[9px] rounded-full"
              style={{
                background: 'var(--text-primary)',
                boxShadow: isLight
                  ? '0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 8px var(--accent-glow)'
                  : '0 0 8px rgba(255, 255, 255, 0.78)',
                opacity: dragging || hovering ? 1 : 0,
                transform: `translate(50%, -50%) scale(${dragging ? 1.12 : hovering ? 1 : 0.6})`,
                transition:
                  'opacity 140ms var(--ease-out), transform 150ms var(--ease-out)',
              }}
            />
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
    width="17"
    height="17"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={active ? 2.1 : 1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H11l-4 3.5V16H7.5A2.5 2.5 0 0 1 5 13.5v-7Z" />
    <path d="M8.5 8.5h7" />
    <path d="M8.5 11.8h4.5" />
  </svg>
);

export const PlayerBar: React.FC = () => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoadingAudio = usePlayerStore((s) => s.isLoadingAudio);
  const audioError = usePlayerStore((s) => s.audioError);
  const playMode = usePlayerStore((s) => s.playMode);
  const quality = usePlayerStore((s) => s.quality);
  const actualQuality = usePlayerStore((s) => s.actualQuality);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const queueDrawerOpen = usePlayerStore((s) => s.queueDrawerOpen);
  const themeMode = usePlayerStore((s) => s.themeMode);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const setQuality = usePlayerStore((s) => s.setQuality);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const toggleLyricsOpen = usePlayerStore((s) => s.toggleLyricsOpen);
  const setQueueDrawerOpen = usePlayerStore((s) => s.setQueueDrawerOpen);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);
  const setAudioError = usePlayerStore((s) => s.setAudioError);

  const [qualityOpen, setQualityOpen] = useState(false);
  const [repeatMenuOpen, setRepeatMenuOpen] = useState(false);
  const [heartPulseKey, setHeartPulseKey] = useState(0);
  const qualityWrapRef = useRef<HTMLDivElement | null>(null);
  const queueWrapRef = useRef<HTMLDivElement | null>(null);
  const repeatWrapRef = useRef<HTMLDivElement | null>(null);
  const prefersReducedMotion = useReducedMotion();

  const isLight = themeMode === 'light';
  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);
  const isShuffle = playMode === 'shuffle';
  const hasMixedPlatforms = useMemo(() => {
    if (queue.length < 2) return false;
    const first = resolvePlatform(queue[0]?.platform);
    return queue.some((item) => resolvePlatform(item.platform) !== first);
  }, [queue]);

  // Close popovers on outside click / Escape
  useEffect(() => {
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
        !repeatWrapRef.current.contains(target)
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
      if (e.key === 'Escape') {
        if (qualityOpen) setQualityOpen(false);
        if (repeatMenuOpen) setRepeatMenuOpen(false);
        if (queueDrawerOpen) setQueueDrawerOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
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

  const handleQueuePlay = (song: Song) => {
    playOrResume(song, queue);
  };

  const handleLikeClick = () => {
    if (!currentSong) return;
    if (!isLiked) {
      setHeartPulseKey((k) => k + 1);
    }
    void toggleLike(currentSong);
  };

  const dockShadow = isLight
    ? 'inset 0 1px 0 rgba(255, 255, 255, 0.96), inset 0 -1px 0 rgba(24, 34, 58, 0.045), 0 0 0 1px rgba(24, 34, 58, 0.06), 0 14px 36px -14px rgba(20, 30, 56, 0.14), 0 18px 42px -16px var(--accent-soft)'
    : 'inset 0 1px 0 rgba(255, 255, 255, 0.24), inset 0 -1px 0 rgba(255, 255, 255, 0.04), 0 14px 38px -14px rgba(4, 7, 16, 0.42), 0 18px 46px -16px var(--accent-soft)';

  return (
    <footer
      aria-label="底部播控栏"
      className="pointer-events-none absolute inset-x-0 bottom-[14px] z-30 flex flex-col items-center px-3 select-none"
    >
      {/* Gentle non-intrusive audio error toast above the floating dock */}
      {audioError && (
        <div
          role="status"
          className="popover-enter pointer-events-auto mx-auto mb-2.5 flex w-fit max-w-[460px] items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] text-[var(--text-primary)]"
          style={{
            background: isLight
              ? 'rgba(255, 255, 255, 0.88)'
              : 'rgba(22, 27, 42, 0.84)',
            border: '1px solid rgba(251, 113, 133, 0.34)',
            backdropFilter: 'blur(24px) saturate(165%)',
            WebkitBackdropFilter: 'blur(24px) saturate(165%)',
            boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
          }}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#fb7185]" />
          <span className="truncate">{audioError}</span>
          <button
            type="button"
            onClick={() => setAudioError(null)}
            aria-label="关闭提示"
            className="btn-press ml-1 flex h-4 w-4 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Centered Adaptive Light-Frosted Translucent Glass Floating Island Dock */}
      <div
        className="pointer-events-auto relative grid h-[76px] w-[min(92%,1200px)] grid-cols-[minmax(220px,1fr)_minmax(340px,1.35fr)_minmax(210px,1fr)] items-center gap-3 lg:gap-4 rounded-[20px] bg-white/[0.72] dark:bg-white/[0.085] px-4 lg:px-5 backdrop-blur-3xl backdrop-saturate-150 transition-[box-shadow,border-color,background-color] duration-300 ease-lyric"
        style={{
          border: isLight
            ? '1px solid rgba(255, 255, 255, 0.86)'
            : '1px solid rgba(255, 255, 255, 0.16)',
          boxShadow: dockShadow,
        }}
      >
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

        {/* LEFT ZONE: 50x50 Rounded-12 Cover (hover glow & expand cue) + 2-Line Meta & Bouncy Heart */}
        <div className="relative z-10 flex min-w-0 items-center gap-3">
          {currentSong ? (
            <>
              <button
                type="button"
                onClick={toggleLyricsOpen}
                aria-label="展开全屏歌词舞台"
                title="展开全屏歌词舞台"
                className="btn-press group/cover relative h-[50px] w-[50px] shrink-0 overflow-hidden rounded-[12px] border border-black/[0.08] dark:border-white/[0.18]"
                style={{
                  boxShadow: currentSong.accentColor
                    ? `0 6px 18px -5px ${currentSong.accentColor}66, 0 0 14px -4px var(--accent-glow)`
                    : '0 6px 18px -5px rgba(0, 0, 0, 0.34), 0 0 14px -4px var(--accent-soft)',
                  transition:
                    'transform 180ms var(--ease-out), box-shadow 260ms var(--ease-out)',
                }}
              >
                <img
                  src={currentSong.coverUrl}
                  alt={currentSong.title}
                  className="h-full w-full object-cover transition-transform duration-300 ease-lyric group-hover/cover:scale-[1.07]"
                />
                {/* Subtle luminous rim over cover art */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-[12px] ring-1 ring-inset ring-white/20"
                />
                {/* Hover expand cue */}
                <span
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center bg-black/[0.34] opacity-0 backdrop-blur-[3px] transition-opacity duration-200 ease-lyric group-hover/cover:opacity-100"
                >
                  <ChevronUp
                    className="h-5 w-5 translate-y-1 text-white drop-shadow transition-transform duration-200 ease-lyric group-hover/cover:translate-y-0"
                    strokeWidth={2.2}
                  />
                </span>
              </button>

              <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
                {/* Row 1: Song Title + Bouncy Heart */}
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleLyricsOpen}
                    className="btn-press block min-w-0 truncate text-left text-[13.5px] font-semibold leading-[19px] tracking-[-0.012em] text-[var(--text-primary)] hover:underline hover:decoration-black/30 dark:hover:decoration-white/40 hover:underline-offset-2"
                    title={currentSong.title}
                  >
                    {currentSong.title}
                  </button>

                  <motion.button
                    type="button"
                    onClick={handleLikeClick}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.82 }}
                    aria-label={isLiked ? '取消喜欢' : '添加到我喜欢'}
                    title={isLiked ? '已喜欢' : '喜欢这首歌'}
                    className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full transition-colors duration-150 hover:bg-[var(--glass-bg-hover)]"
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
                        strokeWidth={2}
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
                </div>

                {/* Row 2: Clickable Artist Links + Clickable Compact Album Entry */}
                <div className="flex min-w-0 items-center gap-1.5">
                  <div
                    className={`min-w-0 ${
                      canOpenCurrentAlbum ? 'max-w-[54%]' : 'max-w-full'
                    }`}
                  >
                    <ArtistLinks
                      artists={currentSong.artists}
                      artistText={currentSong.artistText}
                      platform={resolvePlatform(currentSong.platform)}
                      className="text-[12px] leading-[17px] text-[var(--text-secondary)]"
                    />
                  </div>

                  {canOpenCurrentAlbum && (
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
                        className="btn-press group/alb inline-flex min-w-0 max-w-[46%] items-center gap-1 rounded-full border border-transparent bg-[var(--glass-bg)]/55 px-1.5 py-[1px] text-[11px] leading-[16px] text-[var(--text-tertiary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Disc3
                          className="h-[11.5px] w-[11.5px] shrink-0 text-[var(--text-tertiary)] transition-colors group-hover/alb:text-[var(--accent)]"
                          strokeWidth={2}
                        />
                        <span className="truncate">
                          {currentSong.album?.name || '专辑'}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-3 text-[12.5px] text-[var(--text-tertiary)]">
              <div className="flex h-[50px] w-[50px] shrink-0 items-center justify-center rounded-[12px] border border-[var(--glass-border)] bg-[var(--glass-bg)]">
                <Disc3 className="h-5 w-5 opacity-45" strokeWidth={1.6} />
              </div>
              <span className="truncate">尚未选择播放曲目</span>
            </div>
          )}
        </div>

        {/* CENTER ZONE: 5 Refined Transport Controls + Integrated Slender Progress Bar */}
        <div className="relative z-10 flex min-w-0 flex-col items-center justify-center gap-1">
          <div className="flex items-center gap-2.5">
            {/* Shuffle */}
            <button
              type="button"
              onClick={handleToggleShuffle}
              aria-label="随机播放"
              title={isShuffle ? '随机播放（已开启）' : '开启随机播放'}
              className="btn-press relative flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)]"
              style={{
                color: isShuffle
                  ? 'var(--text-primary)'
                  : 'var(--text-tertiary)',
              }}
            >
              <Shuffle className="h-[14.5px] w-[14.5px]" strokeWidth={1.9} />
              {isShuffle && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-[3px] h-[3.5px] w-[3.5px] rounded-full"
                  style={{
                    background: 'var(--accent)',
                    boxShadow: '0 0 6px var(--accent-glow)',
                  }}
                />
              )}
            </button>

            {/* Previous */}
            <button
              type="button"
              onClick={prevTrack}
              aria-label="上一首"
              title="上一首"
              className="btn-press flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-primary)] opacity-85 hover:bg-[var(--glass-bg-hover)] hover:opacity-100"
            >
              <SkipBack
                className="h-[16.5px] w-[16.5px]"
                strokeWidth={1.85}
                fill="currentColor"
              />
            </button>

            {/* Luminous Frosted Circular Play / Pause Primary Button */}
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? '暂停' : '播放'}
              title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
              className="btn-press relative flex h-[36px] w-[36px] items-center justify-center rounded-full text-[var(--text-primary)] hover:scale-[1.05] active:scale-[0.94]"
              style={{
                background: isLight
                  ? 'linear-gradient(155deg, rgba(255,255,255,0.98) 0%, rgba(242,246,254,0.88) 100%)'
                  : 'linear-gradient(155deg, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.12) 100%)',
                border: isLight
                  ? '1px solid rgba(22, 32, 56, 0.12)'
                  : '1px solid rgba(255, 255, 255, 0.3)',
                boxShadow: isLight
                  ? 'inset 0 1px 0 rgba(255,255,255,1), 0 5px 14px -4px rgba(22,32,56,0.16), 0 0 16px -6px var(--accent-glow)'
                  : 'inset 0 1px 0 rgba(255,255,255,0.34), 0 6px 18px -5px rgba(4,7,16,0.34), 0 0 18px -5px var(--accent-glow)',
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                transition:
                  'transform 160ms var(--ease-out), background-color 180ms var(--ease-out), box-shadow 220ms var(--ease-out)',
              }}
            >
              {isLoadingAudio ? (
                <Loader2 className="h-[16px] w-[16px] animate-spin" strokeWidth={2.2} />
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
            </button>

            {/* Next */}
            <button
              type="button"
              onClick={() => nextTrack(true)}
              aria-label="下一首"
              title="下一首"
              className="btn-press flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-primary)] opacity-85 hover:bg-[var(--glass-bg-hover)] hover:opacity-100"
            >
              <SkipForward
                className="h-[16.5px] w-[16.5px]"
                strokeWidth={1.85}
                fill="currentColor"
              />
            </button>

            {/* Repeat Mode Popover Selector (Shuffle stays independent on the left) */}
            <div ref={repeatWrapRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setQualityOpen(false);
                  setQueueDrawerOpen(false);
                  setRepeatMenuOpen((prev) => !prev);
                }}
                aria-haspopup="menu"
                aria-expanded={repeatMenuOpen}
                aria-label={repeatTitle}
                title={repeatTitle}
                className="btn-press relative flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)]"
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
                  <Repeat1 className="h-[14.5px] w-[14.5px]" strokeWidth={1.95} />
                ) : playMode === 'sequence' ? (
                  <ListOrdered className="h-[14.5px] w-[14.5px]" strokeWidth={1.9} />
                ) : (
                  <Repeat className="h-[14.5px] w-[14.5px]" strokeWidth={1.9} />
                )}
                {(playMode === 'loop' || playMode === 'single') && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-[3px] h-[3.5px] w-[3.5px] rounded-full"
                    style={{
                      background: 'var(--accent)',
                      boxShadow: '0 0 6px var(--accent-glow)',
                    }}
                  />
                )}
              </button>

              <div className="absolute bottom-[54px] left-1/2 z-50 -translate-x-1/2">
                <AnimatePresence>
                  {repeatMenuOpen && (
                    <motion.div
                      key="repeat-mode-popover"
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
                          ? { opacity: 0, transition: { duration: 0.12 } }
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
                      className="w-[218px] rounded-2xl p-1.5"
                      style={{
                        transformOrigin: '50% 100%',
                        background: isLight
                          ? 'rgba(255, 255, 255, 0.9)'
                          : 'rgba(22, 27, 42, 0.88)',
                        border: '1px solid var(--glass-border-strong)',
                        backdropFilter: 'blur(32px) saturate(175%)',
                        WebkitBackdropFilter: 'blur(32px) saturate(175%)',
                        boxShadow:
                          'var(--glass-highlight), var(--glass-shadow)',
                      }}
                    >
                      <div className="px-2.5 pb-1.5 pt-1 text-[11px] text-[var(--text-tertiary)]">
                        <span>播放循环模式</span>
                        {isShuffle && (
                          <span className="ml-1.5 text-[10px] text-[var(--accent)]">
                            当前随机中
                          </span>
                        )}
                      </div>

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
                              className="btn-press flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--glass-bg-hover)]"
                              style={{
                                background: selected
                                  ? 'var(--glass-bg-active)'
                                  : 'transparent',
                              }}
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span
                                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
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
                                    className="h-[14px] w-[14px]"
                                    strokeWidth={2}
                                  />
                                </span>
                                <div className="min-w-0">
                                  <p className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                    {opt.title}
                                  </p>
                                  <p className="mt-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                                    {opt.desc}
                                  </p>
                                </div>
                              </div>

                              {selected && (
                                <Check
                                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                                  strokeWidth={2.4}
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
          </div>

          <ProgressScrubber />
        </div>

        {/* RIGHT ZONE: Compact Balanced Quality Capsule + Lyrics Stage + Queue Count Capsule + Smooth 1% Volume */}
        <div className="relative z-10 flex min-w-0 items-center justify-end gap-1 lg:gap-1.5">
          {/* Audio Quality Capsule */}
          <div ref={qualityWrapRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setQueueDrawerOpen(false);
                setRepeatMenuOpen(false);
                setQualityOpen((prev) => !prev);
              }}
              aria-haspopup="menu"
              aria-expanded={qualityOpen}
              title={`当前优先音质：${QUALITY_BADGE_MAP[quality]} (${actualQuality})`}
              className="btn-press flex h-[26px] items-center justify-center rounded-[9px] px-2 text-[10.5px] font-semibold tracking-wide"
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

            {qualityOpen && (
              <div
                role="menu"
                aria-label="音质选择"
                className="popover-enter absolute bottom-[62px] left-1/2 z-50 w-[236px] -translate-x-1/2 rounded-2xl p-2"
                style={{
                  background: isLight
                    ? 'rgba(255, 255, 255, 0.92)'
                    : 'rgba(22, 27, 42, 0.88)',
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(32px) saturate(175%)',
                  WebkitBackdropFilter: 'blur(32px) saturate(175%)',
                  boxShadow: 'var(--glass-highlight), var(--glass-shadow)',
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
                        className="btn-press flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left hover:bg-[var(--glass-bg-hover)]"
                        style={{
                          background: selected ? 'var(--glass-bg-active)' : 'transparent',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                              {opt.title}
                            </span>
                            {opt.premium && (
                              <span
                                className="rounded px-1 py-[1px] text-[9px] font-semibold"
                                style={{
                                  background: 'var(--vip-gold-soft)',
                                  color: 'var(--vip-gold)',
                                }}
                              >
                                VIP
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                            {opt.desc}
                          </p>
                        </div>

                        {selected && (
                          <Check
                            className="h-4 w-4 shrink-0 text-[var(--accent)]"
                            strokeWidth={2.2}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Full-screen Lyrics Stage Toggle */}
          <button
            type="button"
            onClick={toggleLyricsOpen}
            aria-label={lyricsOpen ? '收起歌词舞台' : '打开沉浸歌词舞台'}
            title="沉浸逐字歌词"
            className="btn-press flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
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

          {/* Play Queue Count Capsule + Floating Glass Queue Popover */}
          <div ref={queueWrapRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setQualityOpen(false);
                setRepeatMenuOpen(false);
                setQueueDrawerOpen(!queueDrawerOpen);
              }}
              aria-label="播放队列"
              aria-expanded={queueDrawerOpen}
              title={`播放队列 (${queue.length})`}
              className="btn-press relative flex h-[28px] items-center gap-1 rounded-full px-2 hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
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
              <ListMusic className="h-[14.5px] w-[14.5px]" strokeWidth={1.85} />
              <span className="tabular-nums text-[10.5px] font-medium leading-none opacity-85">
                {queue.length}
              </span>
            </button>

            {queueDrawerOpen && (
              <div
                role="dialog"
                aria-label="当前播放队列"
                className="popover-enter absolute bottom-[64px] right-0 z-50 flex max-h-[430px] w-[348px] flex-col overflow-hidden rounded-[22px]"
                style={{
                  background: isLight
                    ? 'rgba(255, 255, 255, 0.92)'
                    : 'rgba(20, 25, 40, 0.9)',
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(180%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(180%)',
                  boxShadow: 'var(--glass-highlight), var(--glass-shadow)',
                  transformOrigin: 'bottom right',
                }}
              >
                <div className="flex items-center justify-between border-b border-[var(--glass-border)] px-4 py-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        正在播放队列
                      </h3>
                      {hasMixedPlatforms && (
                        <span className="rounded-full bg-[var(--accent-soft)] border border-[var(--accent-glow)]/40 px-2 py-[1px] text-[10px] font-medium text-[var(--accent)]">
                          双源混播
                        </span>
                      )}
                    </div>
                    <p className="tabular-nums text-[11px] text-[var(--text-tertiary)]">
                      共 {queue.length} 首曲目
                    </p>
                  </div>

                  {queue.length > 1 && (
                    <button
                      type="button"
                      onClick={clearQueue}
                      className="btn-press flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>清空</span>
                    </button>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-2">
                  {queue.length === 0 ? (
                    <div className="py-12 text-center text-[12.5px] text-[var(--text-tertiary)]">
                      播放队列空空如也
                    </div>
                  ) : (
                    <ul className="flex flex-col gap-0.5">
                      {queue.map((item) => {
                        const isCurrent = isSameTrack(currentSong, item);
                        const itemPlatform = resolvePlatform(item.platform);
                        return (
                          <li
                            key={getSongUniqueKey(item)}
                            className="group flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-[var(--glass-bg-hover)]"
                            style={{
                              background: isCurrent
                                ? 'var(--glass-bg-active)'
                                : 'transparent',
                              transition: 'background-color 160ms var(--ease-out)',
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => handleQueuePlay(item)}
                              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                            >
                              <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-[var(--glass-border)]">
                                <img
                                  src={item.coverUrl}
                                  alt={item.title}
                                  className="h-full w-full object-cover"
                                />
                                {isCurrent && isPlaying && (
                                  <span className="absolute inset-0 flex items-center justify-center gap-[2px] bg-black/[0.42]">
                                    <span className="h-3 w-[2px] rounded-full bg-white animate-eq-1" />
                                    <span className="h-3 w-[2px] rounded-full bg-white animate-eq-2" />
                                    <span className="h-3 w-[2px] rounded-full bg-white animate-eq-3" />
                                  </span>
                                )}
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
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
                                    onNavigate={() => setQueueDrawerOpen(false)}
                                  />
                                </div>
                              </div>
                            </button>

                            <span className="tabular-nums text-[11px] text-[var(--text-tertiary)] group-hover:hidden">
                              {formatTime(item.durationMs)}
                            </span>

                            <button
                              type="button"
                              onClick={() =>
                                removeFromQueue(item.id, itemPlatform)
                              }
                              aria-label={`从队列移除 ${item.title}`}
                              className="btn-press hidden h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[#fb7185] group-hover:flex"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Volume Slider */}
          <VolumeSlider />
        </div>
      </div>
    </footer>
  );
};

export default PlayerBar;
