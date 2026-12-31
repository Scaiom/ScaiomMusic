import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  ChevronRight,
  Disc3,
  Heart,
  ListMusic,
  ListOrdered,
  MessageCircleHeart,
  Minimize2,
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
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../../constants/motion';
import { getCachedPaletteSync, rgbToHex } from '../../services/artwork';
import {
  isSongLiked,
  playbackClock,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../../store/playerStore';
import { resolveEffectiveDepthBlurAmount } from '../../utils/lyricBlur';
import {
  ProgressSectionMarkers,
  snapRatioToSectionMarker,
} from '../ProgressSectionMarkers';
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
import { LyricOffsetPopover } from '../LyricOffsetPopover';
import {
  StageCoverCrossfade,
  preheatStageCoverImage,
} from '../LyricRenderer';
import { LyricStreamViewport } from '../LyricStreamViewport';
import { StageExtras } from '../StageExtras';
import { StageStylePicker } from '../StageStylePicker';
import {
  useStagePullDismiss,
  useStagePullGesture,
} from '../StageReturnGestures';
import {
  StageWindowControls,
  handleStageHeaderDoubleClick,
} from '../StageWindowControls';

function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

const LYRICIFY_PAUSED_COVER_SCALE = 0.86;
const LYRICIFY_COVER_SPRING = {
  type: 'spring' as const,
  stiffness: 310,
  damping: 28,
  mass: 0.92,
};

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
 * Edge-to-edge bottom hairline progress bar matching Figure 3 (Lyricify 4 Fullscreen).
 * - Zero idle rAF spin while paused
 * - Luminous Chorus/Bridge bands + light magnetic snap during drag
 */
const BottomEdgeProgressBar = React.memo(function BottomEdgeProgressBar() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const dragTimeMsRef = useRef(0);
  const [dragging, setDragging] = useState(false);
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

  const applyRatio = useCallback((ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${clamped.toFixed(5)})`;
    }
  }, []);

  // Paint immediately on seek/track change; run rAF loop ONLY while playing
  useEffect(() => {
    const syncOnce = () => {
      if (!draggingRef.current) {
        const dur = playbackClock.durationMs || durationMs || 1;
        applyRatio(playbackClock.currentTimeMs / dur);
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
  }, [isPlaying, durationMs, seekNonce, currentSong?.mid, applyRatio]);

  const ratioFromX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={Math.round(durationMs / 1000)}
      tabIndex={0}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const rawRatio = ratioFromX(e.clientX);
        const dur = playbackClock.durationMs || durationMs || 0;
        const snap = snapRatioToSectionMarker(rawRatio, dur, sectionMarkers);
        draggingRef.current = true;
        dragTimeMsRef.current = snap.timeMs;
        setDragging(true);
        setSnappedMarker(snap.snappedMarker);
        applyRatio(snap.ratio);
        setHoverInfo({ ratio: snap.ratio, timeMs: snap.timeMs });
      }}
      onPointerMove={(e) => {
        const rawRatio = ratioFromX(e.clientX);
        const dur = playbackClock.durationMs || durationMs || 0;
        if (!draggingRef.current) {
          setHoverInfo({ ratio: rawRatio, timeMs: rawRatio * dur });
          return;
        }
        const snap = snapRatioToSectionMarker(rawRatio, dur, sectionMarkers);
        dragTimeMsRef.current = snap.timeMs;
        setSnappedMarker(snap.snappedMarker);
        setHoverInfo({ ratio: snap.ratio, timeMs: snap.timeMs });
        applyRatio(snap.ratio);
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const rect = trackRef.current?.getBoundingClientRect();
        const stillInside = Boolean(
          rect &&
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom
        );
        const targetMs = dragTimeMsRef.current;
        draggingRef.current = false;
        setDragging(false);
        setSnappedMarker(null);
        if (!stillInside) {
          setHoverInfo(null);
        }
        seekTo(targetMs);
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
        setDragging(false);
        setSnappedMarker(null);
        setHoverInfo(null);
      }}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverInfo(null);
      }}
      className="group absolute bottom-0 inset-x-0 z-30 h-4 flex items-end cursor-pointer touch-none"
    >
      {(() => {
        const activeBubble =
          dragging && hoverInfo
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
              left: `${Math.max(6, Math.min(94, activeBubble.ratio * 100)).toFixed(2)}%`,
              transform: 'translateX(-50%)',
              backgroundColor:
                'var(--glass-popover-bg, rgba(14, 18, 30, 0.72))',
            }}
            className={`pointer-events-none absolute bottom-5 z-30 px-2.5 py-1 rounded-xl border backdrop-blur-2xl backdrop-saturate-[165%] text-[11px] font-medium text-white/95 tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_10px_28px_rgba(4,7,16,0.42)] transition-colors duration-150 ${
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

      <div
        className={`w-full bg-white/[0.14] overflow-hidden transition-[height] duration-150 ${
          dragging ? 'h-[6px]' : 'h-[3.5px] group-hover:h-[6px]'
        }`}
      >
        <div
          ref={fillRef}
          style={{
            transformOrigin: 'left center',
            transform: 'scaleX(0)',
          }}
          className="w-full h-full bg-white/[0.68] will-change-transform"
        />
      </div>

      <ProgressSectionMarkers
        markers={sectionMarkers}
        compact
        stageTheme
        durationMs={durationMs}
        snappedMarkerId={snappedMarker?.id ?? null}
        hoveredMarkerId={hoveredMarker?.id ?? null}
        onSeekToMarker={(m) => seekTo(m.timeMs)}
        onHoverMarker={setHoveredMarker}
      />
    </div>
  );
});

/**
 * Compact Lyricify frosted inline volume slider aligned to ±1% precision
 * with unified spring-scaled floating volume HUD popover.
 */
const LyricifyVolumeSlider = React.memo(function LyricifyVolumeSlider() {
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const prefersReducedMotion = useAppReducedMotion();

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hudVisible, setHudVisible] = useState(false);

  const effectiveVol = isMuted ? 0 : Math.max(0, Math.min(1, volume));
  const volumePct = Math.round(effectiveVol * 100);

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
      state.setVolume(nextPct / 100);
      showHudTemporarily(1050);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [showHudTemporarily]);

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      setVolume(Math.round(ratio * 100) / 100);
    },
    [setVolume]
  );

  const VolumeIcon =
    volumePct === 0 ? VolumeX : volumePct < 45 ? Volume1 : Volume2;

  return (
    <div
      ref={wrapRef}
      className="hidden md:flex items-center gap-2 pl-3 ml-1 border-l border-white/[0.12] select-none"
    >
      <button
        type="button"
        onClick={() => {
          toggleMute();
          showHudTemporarily(950);
        }}
        aria-label={volumePct === 0 ? '取消静音' : '静音'}
        title={volumePct === 0 ? '取消静音' : `音量 ${volumePct}%（点击静音）`}
        className="btn-press w-8 h-8 rounded-full inline-flex items-center justify-center text-white/65 hover:text-white hover:bg-white/[0.1] transition-colors"
      >
        <VolumeIcon className="w-[17px] h-[17px]" />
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
            setVolume(Math.min(100, volumePct + 1) / 100);
            showHudTemporarily(1000);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            setVolume(Math.max(0, volumePct - 1) / 100);
            showHudTemporarily(1000);
          }
        }}
        className="group relative w-[76px] h-5 flex items-center cursor-pointer touch-none"
      >
        <div className="pointer-events-none absolute bottom-[30px] left-1/2 z-50 -translate-x-1/2">
          <AnimatePresence>
            {hudVisible && (
              <motion.div
                key="lyricify-volume-hud"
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
                transition={
                  prefersReducedMotion
                    ? { duration: 0.1, ease: EASE_OUT_CUBIC }
                    : {
                        type: 'spring',
                        stiffness: 480,
                        damping: 32,
                        mass: 0.7,
                      }
                }
                style={{
                  transformOrigin: '50% 100%',
                  backgroundColor:
                    'var(--glass-popover-bg, rgba(14, 18, 30, 0.72))',
                }}
                className="relative flex min-w-[78px] flex-col items-center gap-1.5 rounded-2xl border border-white/[0.16] px-3 py-2 backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_14px_34px_rgba(4,7,16,0.44)]"
              >
                <div className="flex items-center gap-1.5">
                  <VolumeIcon className="w-3.5 h-3.5 text-rose-300" />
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
              transform: `scaleX(${effectiveVol.toFixed(4)})`,
            }}
            className="lyric-progress-fill w-full will-change-transform"
          />
        </div>
        <div
          style={{ left: `${(effectiveVol * 100).toFixed(2)}%` }}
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
 * Lyricify 4 Fullscreen Immersive Stage (Figure 3 faithful replica — NO top-left logo!):
 * - Unified pull-down gesture (top center grab handle + cover/blank drag)
 * - Bottom-left: square cover (FLIP anchored) + bold title + artist/album + unified theme rose-red heartbeat heart
 * - Bottom-right: minimal frameless 5-button playback controls + compact frosted volume slider
 * - Very bottom edge: full-bleed hairline progress bar with Chorus/Bridge bands & magnetic snap
 */
export function LyricifyImmersiveStage() {
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const stageTab = usePlayerStore((s) => s.stageTab);
  const setStageTab = usePlayerStore((s) => s.setStageTab);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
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
  const depthBlurAmount = usePlayerStore((s) => s.depthBlurAmount);
  const toggleDepthBlur = usePlayerStore((s) => s.toggleDepthBlur);
  const effectiveDepthBlurPct = Math.round(
    resolveEffectiveDepthBlurAmount(depthBlurEnabled, depthBlurAmount) * 100
  );
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);

  const prefersReducedMotion = useAppReducedMotion();
  const coverTransition = useMemo(
    () =>
      prefersReducedMotion
        ? { duration: 0.12, ease: EASE_OUT_CUBIC }
        : LYRICIFY_COVER_SPRING,
    [prefersReducedMotion]
  );
  const ambientGlowColor = useMemo(() => {
    const cached = getCachedPaletteSync(currentSong?.coverUrl);
    return cached?.[1]
      ? rgbToHex(cached[1])
      : (accentPalette?.[1] ?? 'var(--accent-glow)');
  }, [currentSong?.coverUrl, accentPalette]);

  // Silently preheat upcoming track cover for 0ms double-buffer hit
  useEffect(() => {
    const nextCover =
      queue.length > 1
        ? queue[(queueIndex + 1 + queue.length) % queue.length]?.coverUrl
        : undefined;
    if (nextCover) void preheatStageCoverImage(nextCover);
  }, [queue, queueIndex]);

  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);
  const [heartPulseKey, setHeartPulseKey] = useState(0);

  const pullDismiss = useStagePullDismiss();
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

  const handleOpenAlbum = () => {
    if (!currentSong || !canOpenCurrentAlbum) return;
    const songPlatform = resolvePlatform(currentSong.platform);
    const albumMid = currentSong.album?.mid?.trim();
    const albumId = currentSong.album?.id;
    const albumName = currentSong.album?.name?.trim();
    if (albumMid) {
      openPlaylist(`album:${albumMid}`, songPlatform);
    } else if (albumId && albumId > 0) {
      openPlaylist(`album:${albumId}`, songPlatform);
    } else if (albumName) {
      navigateSearch(albumName);
    }
  };

  const [repeatOpen, setRepeatOpen] = useState(false);
  const repeatRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!repeatOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (repeatRef.current && !repeatRef.current.contains(e.target as Node)) {
        setRepeatOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setRepeatOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [repeatOpen]);

  const RepeatIcon =
    playMode === 'single'
      ? Repeat1
      : playMode === 'sequence'
        ? ListOrdered
        : Repeat;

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
      {/* Top Bar: Full-width draggable header (h-[48px]), subtle pull handle, soft-reveal window controls */}
      <header
        data-tauri-drag-region
        onDoubleClick={handleStageHeaderDoubleClick}
        className="group/winbar relative z-30 shrink-0 flex h-[48px] w-full items-center justify-between px-6 select-none"
      >
        {stageTab !== 'playing' && (
          <div
            data-tauri-drag-region="false"
            className="flex items-center gap-2 shrink-0"
          >
            <button
              type="button"
              onClick={() => setStageTab('playing')}
              className="btn-press inline-flex items-center h-8 px-3.5 rounded-full bg-white text-[#141418] text-[12px] font-semibold shadow-lg"
            >
              返回歌词
            </button>
          </div>
        )}

        {/* Flexible full-height window drag spacer */}
        <div className="flex-1 h-full min-w-[24px]" data-tauri-drag-region />

        {/* Subtle Center Pull-Down Handle Pill */}
        <div
          data-tauri-drag-region="false"
          className="pointer-events-auto absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
        >
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              beginPull(e, { source: 'handle', activatePx: 6 });
            }}
            onClick={() => {
              if (shouldSuppressClick('handle')) return;
              setLyricsOpen(false);
            }}
            aria-label="点击或向下拖拽收起全屏歌词舞台"
            title="向下轻拽或点击返回主界面"
            className="group inline-flex items-center justify-center w-20 h-7 rounded-full cursor-grab active:cursor-grabbing touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 opacity-35 group-hover/winbar:opacity-100 hover:opacity-100 transition-opacity duration-200"
          >
            <span
              aria-hidden="true"
              className={`block w-10 h-[4px] rounded-full transition-[background-color,transform,box-shadow] duration-150 ${
                pullDismiss?.readyToDismiss
                  ? 'bg-white scale-x-[1.18] shadow-[0_0_12px_rgba(255,255,255,0.7)]'
                  : pullDismiss?.isPulling
                    ? 'bg-white/[0.84] scale-x-[1.1]'
                    : 'bg-white/[0.4] group-hover:bg-white/[0.72]'
              }`}
            />
          </button>
        </div>

        <div
          data-tauri-drag-region="false"
          className="flex items-center shrink-0"
        >
          {/* Quick subtle switches revealed smoothly when hovering near top bar; stays crisp (opacity-95) when drawer tabs are active */}
          <div
            className={`flex items-center gap-1.5 transition-opacity duration-200 ${
              stageTab !== 'playing'
                ? 'opacity-95 hover:opacity-100 focus-within:opacity-100'
                : 'opacity-55 group-hover/winbar:opacity-100 hover:opacity-100 focus-within:opacity-100'
            }`}
          >
            <button
              type="button"
              onClick={toggleShowTrans}
              title={showTrans ? '隐藏译文' : '显示译文'}
              className={`btn-press h-8 px-2.5 rounded-full border text-[11.5px] font-medium backdrop-blur-xl ${
                showTrans
                  ? 'bg-white/[0.16] border-white/[0.22] text-white'
                  : 'bg-white/[0.06] border-white/[0.1] text-white/60 hover:text-white'
              }`}
            >
              译
            </button>
            <button
              type="button"
              onClick={toggleShowRoma}
              title={showRoma ? '隐藏罗马音' : '显示罗马音'}
              className={`btn-press h-8 px-2.5 rounded-full border text-[11.5px] font-medium backdrop-blur-xl ${
                showRoma
                  ? 'bg-white/[0.16] border-white/[0.22] text-white'
                  : 'bg-white/[0.06] border-white/[0.1] text-white/60 hover:text-white'
              }`}
            >
              音
            </button>
            <button
              type="button"
              onClick={toggleDepthBlur}
              title={
                depthBlurEnabled
                  ? `景深虚化 ${effectiveDepthBlurPct}%（点击关闭）`
                  : '开启景深虚化'
              }
              className={`btn-press h-8 px-2.5 rounded-full border text-[11.5px] font-medium backdrop-blur-xl ${
                depthBlurEnabled
                  ? 'bg-white/[0.16] border-white/[0.22] text-white'
                  : 'bg-white/[0.06] border-white/[0.1] text-white/60 hover:text-white'
              }`}
            >
              虚化
            </button>

            <LyricOffsetPopover
              placement="bottom-right"
              variant="compact"
              triggerClassName="h-8 px-2.5 backdrop-blur-xl"
            />

            <div className="hidden sm:flex items-center gap-1 mx-0.5">
              {(
                [
                  { id: 'comments', title: '评论', icon: MessageCircleHeart },
                  { id: 'queue', title: '播放队列', icon: ListMusic },
                  { id: 'similar', title: '相似歌曲', icon: Sparkles },
                ] as Array<{
                  id: Exclude<StageTab, 'playing'>;
                  title: string;
                  icon: React.ComponentType<{ className?: string }>;
                }>
              ).map((tabItem) => {
                const Icon = tabItem.icon;
                const active = stageTab === tabItem.id;
                return (
                  <button
                    key={tabItem.id}
                    type="button"
                    onClick={() => setStageTab(active ? 'playing' : tabItem.id)}
                    title={tabItem.title}
                    aria-label={tabItem.title}
                    className={`btn-press w-8 h-8 rounded-full border inline-flex items-center justify-center backdrop-blur-xl ${
                      active
                        ? 'bg-white text-[#141418] border-white'
                        : 'bg-white/[0.07] hover:bg-white/[0.16] border-white/[0.12] text-white/75 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </button>
                );
              })}
            </div>

            <StageStylePicker placement="bottom-right" variant="floating" />
          </div>

          {/* Iconic Figure-3 Top-Right Inward Collapse Button */}
          <button
            type="button"
            onClick={() => setLyricsOpen(false)}
            aria-label="退出全屏播放页"
            title="退出全屏 (Esc)"
            className="btn-press ml-1.5 w-8 h-8 rounded-full inline-flex items-center justify-center text-white/75 hover:text-white hover:bg-white/[0.14] transition-colors"
          >
            <Minimize2 className="w-[18px] h-[18px]" />
          </button>

          {/* Rightmost soft-reveal window controls (— □ ×) separated by subtle vertical hairline */}
          <StageWindowControls />
        </div>
      </header>

      {/* Main Centered Lyrics Stage (adaptive full-width frame, NO 1080px cap!) */}
      <main
        className={`relative z-10 flex-1 min-h-0 overflow-y-hidden overflow-x-visible ${
          stageTab !== 'playing' ? 'pb-2' : ''
        }`}
      >
        {stageTab === 'playing' ? (
          <LyricStreamViewport
            align="center"
            anchorRatio={0.46}
            contentClassName="pt-[32vh] pb-[42vh] w-full max-w-[min(88vw,1920px)] mx-auto px-[clamp(20px,4vw,96px)]"
          />
        ) : (
          <StageExtras tab={stageTab} />
        )}
      </main>

      {/* Figure-3 Minimal Floating Bottom Row: Left Cover/Meta/Rose-Heart + Right 5 Controls + Compact Volume */}
      <footer className="relative z-20 shrink-0 w-full max-w-[min(94vw,2040px)] mx-auto px-[clamp(24px,3.2vw,64px)] pb-[clamp(22px,2.8vh,44px)] pt-2 flex items-end justify-between gap-6">
        {/* Bottom-Left: Cover + Fit-Wrapped Title/Artist/Album + Adjacent Rose Heart */}
        <div className="flex items-center gap-[clamp(12px,1.35vw,22px)] min-w-0 flex-1">
          {currentSong && (
            <>
              <div
                data-stage-cover="true"
                data-stage-cover-rotate="0"
                data-stage-cover-scale={String(
                  isPlaying ? 1 : LYRICIFY_PAUSED_COVER_SCALE
                )}
                style={{
                  width: 'clamp(58px, min(6.8vh, 5.2vw), 92px)',
                  height: 'clamp(58px, min(6.8vh, 5.2vw), 92px)',
                  borderRadius: 'clamp(10px, 1.15vh, 16px)',
                }}
                className="relative shrink-0"
              >
                {/* 1:1 spring-locked contact shadow + bottom album-tinted diffuse glow */}
                <motion.div
                  aria-hidden="true"
                  initial={false}
                  animate={{
                    scale: isPlaying
                      ? 1
                      : LYRICIFY_PAUSED_COVER_SCALE * 0.955,
                    y: isPlaying ? 0 : -3,
                    opacity: isPlaying ? 1 : 0.46,
                  }}
                  transition={coverTransition}
                  style={{ borderRadius: 'inherit' }}
                  className="pointer-events-none absolute inset-0 will-change-transform"
                >
                  <div
                    style={{
                      borderRadius: 'inherit',
                      boxShadow: `0 18px 38px -6px rgba(2,5,14,0.56), 0 8px 20px -4px color-mix(in srgb, ${ambientGlowColor} 28%, rgba(2,5,14,0.58))`,
                    }}
                    className="absolute inset-0"
                  />
                  <div
                    style={{
                      backgroundColor: ambientGlowColor,
                      borderRadius: 'inherit',
                      opacity: isPlaying ? 0.34 : 0.16,
                    }}
                    className="absolute inset-x-[8%] -bottom-[10%] top-[24%] blur-[20px] transition-opacity duration-300"
                  />
                </motion.div>

                <motion.div
                  initial={false}
                  animate={{
                    scale: isPlaying ? 1 : LYRICIFY_PAUSED_COVER_SCALE,
                  }}
                  transition={coverTransition}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    beginPull(e, { source: 'cover', activatePx: 10 });
                  }}
                  onClick={() => {
                    if (shouldSuppressClick('cover')) return;
                    togglePlay();
                  }}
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
                  style={{ borderRadius: 'inherit' }}
                  className="relative z-10 w-full h-full overflow-hidden [isolation:isolate] [backface-visibility:hidden] cursor-pointer will-change-transform"
                >
                  <StageCoverCrossfade
                    coverUrl={currentSong.coverUrl}
                    alt={currentSong.title}
                    prefersReducedMotion={prefersReducedMotion}
                    fallbackIconClassName="w-6 h-6 text-white/40"
                  />
                  {/* Sandwich optical bevel: hairline + top bevel + bottom counter-bevel + diagonal micro-sheen */}
                  <div
                    aria-hidden="true"
                    style={{
                      borderRadius: 'inherit',
                      backgroundImage:
                        'linear-gradient(160deg, rgba(255,255,255,0.075) 0%, rgba(255,255,255,0.015) 26%, transparent 52%)',
                      boxShadow:
                        'inset 0 0 0 1px var(--cover-hairline, rgba(255,255,255,0.14)), inset 0 1px 0.5px var(--cover-top-bevel, rgba(255,255,255,0.24)), inset 0 -1px 0.5px rgba(0,0,0,0.36)',
                    }}
                    className="pointer-events-none absolute inset-0 z-10"
                  />
                </motion.div>
              </div>

              <div className="w-fit min-w-0 max-w-[clamp(210px,32vw,540px)]">
                {canOpenCurrentAlbum ? (
                  <button
                    type="button"
                    onClick={handleOpenAlbum}
                    onDoubleClick={(e) => e.stopPropagation()}
                    aria-label={`前往专辑：${currentSong.album?.name || currentSong.title}`}
                    title={
                      currentSong.album?.name
                        ? `${currentSong.title} · 前往专辑《${currentSong.album.name}》`
                        : currentSong.title
                    }
                    className="group/album btn-press inline-flex max-w-full items-center gap-1 min-w-0 text-left text-white hover:text-white transition-colors"
                  >
                    <TextMarquee
                      resetKey={`${currentSong.mid || currentSong.id}:title:${currentSong.title}`}
                      className="flex-1 basis-auto min-w-0"
                      fadeWidth={18}
                    >
                      <h1 className="text-[clamp(17px,1.95vh,28px)] font-bold tracking-[-0.015em] leading-tight whitespace-nowrap group-hover/album:underline decoration-white/40 underline-offset-4">
                        {currentSong.title}
                      </h1>
                    </TextMarquee>
                    <ChevronRight
                      aria-hidden="true"
                      className="w-[clamp(14px,1.55vh,20px)] h-[clamp(14px,1.55vh,20px)] shrink-0 text-white/75 opacity-0 -translate-x-0.5 group-hover/album:opacity-85 group-hover/album:translate-x-0 group-focus-visible/album:opacity-85 group-focus-visible/album:translate-x-0 transition-[opacity,transform] duration-150"
                    />
                  </button>
                ) : (
                  <TextMarquee
                    resetKey={`${currentSong.mid || currentSong.id}:title:${currentSong.title}`}
                    className="max-w-full"
                    fadeWidth={18}
                  >
                    <h1
                      title={currentSong.title}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="text-[clamp(17px,1.95vh,28px)] font-bold text-white tracking-[-0.015em] leading-tight whitespace-nowrap"
                    >
                      {currentSong.title}
                    </h1>
                  </TextMarquee>
                )}

                {/* Row 1: Dedicated Artist Row (clamped to maxVisible={4} so multi-artist tracks never invade lyrics) */}
                <div className="mt-1 min-w-0 max-h-[2.75em] overflow-y-auto scrollbar-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  <ArtistLinks
                    artists={currentSong.artists}
                    artistText={currentSong.artistText}
                    platform={resolvePlatform(currentSong.platform)}
                    maxVisible={4}
                    wrapNames
                    popoverPlacement="top"
                    className="text-[clamp(13.5px,1.48vh,20px)] font-medium text-white/80 leading-[1.35]"
                    linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
                    separatorClassName="text-white/38"
                  />
                </div>

                {/* Row 2: Dedicated Album Row */}
                {currentSong.album?.name?.trim() && (
                  <div className="mt-0.5 min-w-0">
                    <button
                      type="button"
                      onClick={handleOpenAlbum}
                      onDoubleClick={(e) => e.stopPropagation()}
                      disabled={!canOpenCurrentAlbum}
                      aria-label={`前往专辑：${currentSong.album.name}`}
                      title={`前往专辑：${currentSong.album.name}`}
                      className="group/album btn-press inline-flex max-w-full items-center gap-1.5 min-w-0 text-left text-[clamp(11.5px,1.25vh,16px)] font-normal text-white/52 hover:text-white/92 disabled:cursor-default disabled:hover:text-white/52 transition-colors leading-snug"
                    >
                      <Disc3
                        aria-hidden="true"
                        className="w-[clamp(12px,1.3vh,16px)] h-[clamp(12px,1.3vh,16px)] shrink-0 text-white/42 group-hover/album:text-white/85 transition-colors"
                      />
                      <TextMarquee
                        resetKey={`${currentSong.mid || currentSong.id}:album:${currentSong.album.name}`}
                        className="flex-1 basis-auto min-w-0"
                        fadeWidth={18}
                      >
                        <span className="group-hover/album:underline underline-offset-2">
                          {currentSong.album.name}
                        </span>
                      </TextMarquee>
                      {canOpenCurrentAlbum && (
                        <ChevronRight
                          aria-hidden="true"
                          className="w-[clamp(12px,1.3vh,16px)] h-[clamp(12px,1.3vh,16px)] shrink-0 text-white/70 opacity-0 -translate-x-0.5 group-hover/album:opacity-85 group-hover/album:translate-x-0 group-focus-visible/album:opacity-85 group-focus-visible/album:translate-x-0 transition-[opacity,transform] duration-150"
                        />
                      )}
                    </button>
                  </div>
                )}
              </div>

              {/* Unified Theme Rose-Red Heart with Heartbeat Micro-Bounce (hugs track info directly) */}
              <motion.button
                type="button"
                onClick={handleLikeClick}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.82 }}
                aria-label={isLiked ? '取消喜欢' : '喜欢'}
                title={isLiked ? '已喜欢' : '添加到我喜欢'}
                style={{
                  color: isLiked ? 'var(--heart-red)' : undefined,
                }}
                className="w-[clamp(36px,3.8vh,48px)] h-[clamp(36px,3.8vh,48px)] rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] shrink-0 text-white/55 hover:text-white transition-colors"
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
                    className="w-[clamp(20px,2.1vh,28px)] h-[clamp(20px,2.1vh,28px)]"
                    fill={isLiked ? 'currentColor' : 'none'}
                    style={{
                      filter: isLiked
                        ? 'drop-shadow(0 0 9px rgba(251, 113, 133, 0.56))'
                        : 'none',
                      transition: 'filter 200ms var(--ease-out)',
                    }}
                  />
                </motion.span>
              </motion.button>
            </>
          )}
        </div>

        {/* Bottom-Right: Frameless Minimal 5 Playback Controls + Compact Frosted Volume Bar */}
        <div className="flex items-center gap-[clamp(10px,1.2vw,20px)] shrink-0">
          <button
            type="button"
            onClick={() =>
              setPlayMode(playMode === 'shuffle' ? 'loop' : 'shuffle')
            }
            aria-label="随机播放"
            title={playMode === 'shuffle' ? '随机播放（已开启）' : '随机播放'}
            className={`btn-press w-[clamp(36px,3.8vh,48px)] h-[clamp(36px,3.8vh,48px)] rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] ${
              playMode === 'shuffle'
                ? 'text-white'
                : 'text-white/60 hover:text-white'
            }`}
          >
            <Shuffle className="w-[clamp(17px,1.8vh,24px)] h-[clamp(17px,1.8vh,24px)]" />
          </button>

          <button
            type="button"
            onClick={prevTrack}
            aria-label="上一首"
            title="上一首"
            className="btn-press w-[clamp(36px,3.8vh,50px)] h-[clamp(36px,3.8vh,50px)] rounded-full inline-flex items-center justify-center text-white/90 hover:text-white hover:bg-white/[0.1]"
          >
            <SkipBack className="w-[clamp(20px,2.1vh,28px)] h-[clamp(20px,2.1vh,28px)] fill-current" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? '暂停' : '播放'}
            title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
            className="btn-press w-[clamp(44px,4.8vh,62px)] h-[clamp(44px,4.8vh,62px)] rounded-full inline-flex items-center justify-center text-white hover:bg-white/[0.12]"
          >
            {isPlaying ? (
              <Pause className="w-[clamp(24px,2.6vh,36px)] h-[clamp(24px,2.6vh,36px)] fill-current" />
            ) : (
              <Play className="w-[clamp(24px,2.6vh,36px)] h-[clamp(24px,2.6vh,36px)] fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => nextTrack(true)}
            aria-label="下一首"
            title="下一首"
            className="btn-press w-[clamp(36px,3.8vh,50px)] h-[clamp(36px,3.8vh,50px)] rounded-full inline-flex items-center justify-center text-white/90 hover:text-white hover:bg-white/[0.1]"
          >
            <SkipForward className="w-[clamp(20px,2.1vh,28px)] h-[clamp(20px,2.1vh,28px)] fill-current" />
          </button>

          <div ref={repeatRef} className="relative">
            <button
              type="button"
              onClick={() => setRepeatOpen((v) => !v)}
              aria-label="循环模式"
              title="循环模式"
              className={`btn-press w-[clamp(36px,3.8vh,48px)] h-[clamp(36px,3.8vh,48px)] rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] ${
                playMode === 'loop' || playMode === 'single'
                  ? 'text-white'
                  : 'text-white/60 hover:text-white'
              }`}
            >
              <RepeatIcon className="w-[clamp(17px,1.8vh,24px)] h-[clamp(17px,1.8vh,24px)]" />
            </button>

            <AnimatePresence>
              {repeatOpen && (
                <motion.div
                  key="lyricify-repeat-popover"
                  initial={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.94, y: 6 }
                  }
                  animate={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 1, scale: 1, y: 0 }
                  }
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0, transition: { duration: 0.1 } }
                      : {
                          opacity: 0,
                          scale: 0.96,
                          y: 4,
                          transition: { duration: 0.12, ease: EASE_OUT_CUBIC },
                        }
                  }
                  transition={{
                    duration: prefersReducedMotion ? 0.1 : 0.16,
                    ease: EASE_OUT_CUBIC,
                  }}
                  style={{
                    transformOrigin: 'bottom right',
                    backgroundColor:
                      'var(--glass-popover-bg, rgba(14, 18, 30, 0.72))',
                  }}
                  className="absolute bottom-[calc(100%+10px)] right-0 z-50 w-44 p-1.5 rounded-2xl border border-white/[0.16] backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_18px_44px_rgba(4,7,16,0.48)]"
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

          <LyricifyVolumeSlider />
        </div>
      </footer>

      {/* Edge-to-Edge Bottom Progress Hairline */}
      <BottomEdgeProgressBar />
    </div>
  );
}

export default LyricifyImmersiveStage;
