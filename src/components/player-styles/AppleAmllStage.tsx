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
  ChevronRight,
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
  EASE_OUT_CUBIC,
  getPillTransition,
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

function formatAmllTime(ms: number, negative = false): string {
  const safe = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const min = Math.floor(safe / 60);
  const sec = safe % 60;
  return `${negative ? '-' : ''}${min}:${String(sec).padStart(2, '0')}`;
}

const AMLL_STAGE_TABS: Array<{ id: StageTab; label: string }> = [
  { id: 'playing', label: '正在播放' },
  { id: 'comments', label: '评论' },
  { id: 'queue', label: '播放队列' },
  { id: 'similar', label: '相似歌曲' },
];

const AMLL_PAUSED_COVER_SCALE = 0.82;
const AMLL_PAUSED_TOP_INSET_RATIO = (1 - AMLL_PAUSED_COVER_SCALE) / 2;
const AMLL_HANDLE_PULL_ACTIVATE_PX = 6;
const AMLL_COVER_PULL_ACTIVATE_PX = 10;
const AMLL_COVER_TOP_PULL_ZONE_RATIO = 0.42;
const AMLL_COVER_SPRING = {
  type: 'spring' as const,
  stiffness: 310,
  damping: 28,
  mass: 0.92,
};

function estimateAmllCoverSize(): number {
  if (typeof window === 'undefined') return 380;
  const ideal = Math.min(
    window.innerHeight * 0.44,
    window.innerWidth * 0.34
  );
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
 * AMLL BouncingSlider replica:
 * - Zero idle rAF loop while paused (repaints cleanly on seek/song/duration changes)
 * - Always shows floating time preview bubble (plus section badge near Chorus/Bridge)
 * - Light magnetic snap onto Chorus / Bridge entry points while dragging
 */
const AmllProgressSlider = React.memo(function AmllProgressSlider() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const elapsedRef = useRef<HTMLSpanElement | null>(null);
  const rightTimeRef = useRef<HTMLButtonElement | null>(null);
  const draggingRef = useRef(false);
  const dragTimeMsRef = useRef(0);

  const [dragging, setDragging] = useState(false);
  const [showRemaining, setShowRemaining] = useState(true);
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
  const showRemainingRef = useRef(true);

  const sectionMarkers = useMemo(
    () => analyzeSongSections(currentSong, currentLyrics, durationMs),
    [currentSong, currentLyrics, durationMs]
  );

  useEffect(() => {
    showRemainingRef.current = showRemaining;
    if (!draggingRef.current) {
      const dur = playbackClock.durationMs || durationMs || 1;
      const cur = playbackClock.currentTimeMs;
      const rem = Math.max(0, dur - cur);
      if (rightTimeRef.current) {
        rightTimeRef.current.textContent = showRemaining
          ? formatAmllTime(rem, true)
          : formatAmllTime(dur, false);
      }
    }
  }, [showRemaining, durationMs]);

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

  // Paint immediately on state/seek/track updates; run rAF loop ONLY while actively playing
  useEffect(() => {
    const syncOnce = () => {
      if (!draggingRef.current) {
        const dur = playbackClock.durationMs || durationMs || 1;
        const cur = playbackClock.currentTimeMs;
        paintRatio(cur / dur, cur, dur);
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
  }, [isPlaying, durationMs, seekNonce, currentSong?.mid, paintRatio]);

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
          const rawRatio = ratioFromClientX(e.clientX);
          const dur = playbackClock.durationMs || durationMs || 0;
          const snap = snapRatioToSectionMarker(rawRatio, dur, sectionMarkers);
          draggingRef.current = true;
          dragTimeMsRef.current = snap.timeMs;
          setDragging(true);
          setSnappedMarker(snap.snappedMarker);
          paintRatio(snap.ratio, snap.timeMs, dur);
          setHoverInfo({ ratio: snap.ratio, timeMs: snap.timeMs });
        }}
        onPointerMove={(e) => {
          const rawRatio = ratioFromClientX(e.clientX);
          const dur = playbackClock.durationMs || durationMs || 0;
          if (!draggingRef.current) {
            setHoverInfo({ ratio: rawRatio, timeMs: rawRatio * dur });
            return;
          }
          const snap = snapRatioToSectionMarker(rawRatio, dur, sectionMarkers);
          dragTimeMsRef.current = snap.timeMs;
          setSnappedMarker(snap.snappedMarker);
          setHoverInfo({ ratio: snap.ratio, timeMs: snap.timeMs });
          paintRatio(snap.ratio, snap.timeMs, dur);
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
        {/* Always show time preview bubble on hover/drag; enrich with Chorus/Bridge tag when nearby */}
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
                left: `${Math.max(10, Math.min(90, activeBubble.ratio * 100)).toFixed(2)}%`,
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
                <span>{formatAmllTime(activeBubble.timeMs, false)}</span>
              </div>
              {activeSection?.previewText && (
                <p className="mt-0.5 max-w-[190px] truncate text-center text-[10px] font-normal text-white/55">
                  {activeSection.previewText}
                </p>
              )}
            </div>
          );
        })()}

        <div
          style={{
            height: 'calc(var(--amll-ui, 16px) * 0.62)',
          }}
          className={`w-full rounded-full bg-white/[0.22] overflow-hidden origin-center transition-transform duration-200 ease-lyric will-change-transform ${
            dragging
              ? 'scale-y-100'
              : 'scale-y-[0.71] [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-y-[0.9]'
          }`}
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
          durationMs={durationMs}
          snappedMarkerId={snappedMarker?.id ?? null}
          hoveredMarkerId={hoveredMarker?.id ?? null}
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
 * Aligned to exact ±1% precision across pointer drag, wheel, keyboard arrows, and step buttons,
 * with a unified spring-scaled floating volume HUD popover.
 */
const AmllVolumeSlider = React.memo(function AmllVolumeSlider() {
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const prefersReducedMotion = useAppReducedMotion();

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const hudTimerRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hudVisible, setHudVisible] = useState(false);

  const effectiveVol = isMuted ? 0 : Math.max(0, Math.min(1, volume));
  const pct = Math.round(effectiveVol * 100);

  const clearHudTimer = useCallback(() => {
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
    }
  }, []);

  const showHudTemporarily = useCallback(
    (delayMs = 1050) => {
      clearHudTimer();
      setHudVisible(true);
      if (!draggingRef.current) {
        hudTimerRef.current = window.setTimeout(() => {
          if (!draggingRef.current) setHudVisible(false);
          hudTimerRef.current = null;
        }, delayMs);
      }
    },
    [clearHudTimer]
  );

  useEffect(() => {
    return () => clearHudTimer();
  }, [clearHudTimer]);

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
      showHudTemporarily(1050);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [showHudTemporarily]);

  const applyFromClientX = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      setVolume(Math.round(ratio * 100) / 100);
    },
    [setVolume]
  );

  const VolumeIcon =
    pct === 0 ? VolumeX : pct < 45 ? Volume1 : Volume2;

  return (
    <div
      ref={wrapRef}
      className="relative flex items-center gap-[0.65em] w-full px-0.5 select-none"
    >
      <button
        type="button"
        onClick={() => {
          toggleMute();
          showHudTemporarily(950);
        }}
        aria-label={effectiveVol === 0 ? '取消静音' : '静音'}
        title={effectiveVol === 0 ? '取消静音' : '静音'}
        style={{
          width: 'calc(var(--amll-ui, 16px) * 1.8)',
          height: 'calc(var(--amll-ui, 16px) * 1.8)',
        }}
        className="btn-press btn-press-icon rounded-full inline-flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.1] shrink-0"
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
          clearHudTimer();
          setHudVisible(true);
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
            setVolume(Math.min(100, pct + 1) / 100);
            showHudTemporarily(1000);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            setVolume(Math.max(0, pct - 1) / 100);
            showHudTemporarily(1000);
          }
        }}
        style={{ height: 'calc(var(--amll-ui, 16px) * 1.55)' }}
        className="group relative flex-1 flex items-center cursor-pointer touch-none"
      >
        <div className="pointer-events-none absolute bottom-[30px] left-1/2 z-50 -translate-x-1/2">
          <AnimatePresence>
            {hudVisible && (
              <motion.div
                key="amll-volume-hud"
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
                  <VolumeIcon
                    className="w-3.5 h-3.5 text-rose-300"
                    strokeWidth={1.8}
                  />
                  <span className="tabular-nums text-[12.5px] font-semibold text-white/95">
                    {pct}%
                  </span>
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    className="h-full w-full rounded-full bg-gradient-to-r from-indigo-300 to-rose-300 will-change-transform"
                    style={{
                      transformOrigin: 'left center',
                      transform: `scaleX(${(pct / 100).toFixed(4)})`,
                    }}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div
          style={{
            height: 'calc(var(--amll-ui, 16px) * 0.56)',
          }}
          className={`w-full rounded-full bg-white/[0.2] overflow-hidden origin-center transition-transform duration-200 ease-lyric will-change-transform ${
            dragging
              ? 'scale-y-100'
              : 'scale-y-[0.71] [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-y-[0.93]'
          }`}
        >
          <div
            style={{
              transformOrigin: 'left center',
              transform: `scaleX(${(pct / 100).toFixed(4)})`,
            }}
            className="w-full h-full bg-white/[0.78] rounded-full will-change-transform"
          />
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          setVolume(Math.min(100, pct + 1) / 100);
          showHudTemporarily(950);
        }}
        aria-label="增大音量"
        title={`增大音量 +1%（当前 ${pct}%）`}
        style={{
          width: 'calc(var(--amll-ui, 16px) * 1.8)',
          height: 'calc(var(--amll-ui, 16px) * 1.8)',
        }}
        className="btn-press btn-press-icon rounded-full inline-flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.1] shrink-0"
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
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const queueLength = queue.length;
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
  const pillTransition = useMemo(
    () => getPillTransition(prefersReducedMotion),
    [prefersReducedMotion]
  );
  const coverTransition = useMemo(
    () =>
      prefersReducedMotion
        ? { duration: 0.12, ease: EASE_OUT_CUBIC }
        : AMLL_COVER_SPRING,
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
  const [coverBoxHeight, setCoverBoxHeight] =
    useState<number>(estimateAmllCoverSize);

  const pullDismiss = useStagePullDismiss();
  const { beginPull, shouldSuppressClick } = useStagePullGesture();

  const handleGrabBarClick = useCallback(() => {
    if (shouldSuppressClick('handle')) return;
    setLyricsOpen(false);
  }, [setLyricsOpen, shouldSuppressClick]);

  const handleCoverClick = useCallback(() => {
    if (shouldSuppressClick('cover')) return;
    togglePlay();
  }, [togglePlay, shouldSuppressClick]);

  useLayoutEffect(() => {
    if (stageTab !== 'playing') return;
    const el = coverBoxRef.current;
    if (!el) return;

    const syncHeight = () => {
      const next = el.getBoundingClientRect().height;
      if (next > 0) {
        setCoverBoxHeight((prev) =>
          Math.abs(prev - next) > 0.5 ? next : prev
        );
      }
    };

    syncHeight();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncHeight);
      return () => window.removeEventListener('resize', syncHeight);
    }

    const observer = new ResizeObserver((entries) => {
      const measured =
        entries[0]?.contentRect?.height ?? el.getBoundingClientRect().height;
      if (measured > 0) {
        setCoverBoxHeight((prev) =>
          Math.abs(prev - measured) > 0.5 ? measured : prev
        );
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [stageTab]);

  const pausedHandleOffsetPx =
    Math.round(coverBoxHeight * AMLL_PAUSED_TOP_INSET_RATIO * 100) / 100;

  useEffect(() => {
    if (!menuOpen && !repeatOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        menuOpen &&
        menuRef.current &&
        !menuRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
      }
      if (
        repeatOpen &&
        repeatRef.current &&
        !repeatRef.current.contains(e.target as Node)
      ) {
        setRepeatOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
        setRepeatOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen, repeatOpen]);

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
      {/* Full-Width Transparent Draggable Window Top Bar (h-[48px], double-click to maximize/restore) */}
      <header
        data-tauri-drag-region
        onDoubleClick={handleStageHeaderDoubleClick}
        className={`group/winbar pointer-events-auto absolute top-0 inset-x-0 z-30 h-[48px] w-full px-5 select-none ${
          stageTab !== 'playing'
            ? 'grid grid-cols-[1fr_auto_1fr] items-center'
            : 'flex items-center justify-between'
        }`}
      >
        {stageTab !== 'playing' ? (
          <>
            {/* Left spacer (window drag) */}
            <div className="h-full min-w-[20px]" data-tauri-drag-region />

            {/* Center: 4-Tab Horizontal Pill Switcher for rapid cross-tab jumping */}
            <nav
              aria-label="AMLL 舞台视图切换"
              data-tauri-drag-region="false"
              className="inline-flex items-center gap-1.5"
            >
              {AMLL_STAGE_TABS.map((item) => {
                const active = stageTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setStageTab(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`btn-press relative px-3.5 sm:px-4 h-8 rounded-full text-[12.5px] tracking-tight ${
                      active
                        ? 'text-[#141418] font-semibold'
                        : 'bg-white/[0.1] hover:bg-white/[0.18] backdrop-blur-xl text-white/[0.82] hover:text-white font-medium'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="amll-stage-tab-pill"
                        transition={pillTransition}
                        className="absolute inset-0 rounded-full bg-gradient-to-b from-white via-white/[0.97] to-white/[0.91] shadow-[inset_0_1px_0_#ffffff,inset_0_-1px_0_rgba(14,18,30,0.14),0_6px_20px_rgba(2,5,14,0.28)]"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center gap-1.5">
                      <span>{item.label}</span>
                      {item.id === 'queue' && queueLength > 0 && (
                        <span
                          className={`text-[10.5px] tabular-nums ${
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

            {/* Right: Drag spacer + Style Picker + Collapse + Window Controls */}
            <div
              data-tauri-drag-region
              className="flex items-center justify-end h-full min-w-0"
            >
              <div className="flex-1 h-full min-w-[12px]" data-tauri-drag-region />
              <div
                data-tauri-drag-region="false"
                className="flex items-center shrink-0 opacity-75 group-hover/winbar:opacity-100 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200"
              >
                <div className="flex items-center gap-2">
                  <LyricOffsetPopover
                    placement="bottom-right"
                    variant="compact"
                    triggerClassName="h-8 px-2.5 backdrop-blur-xl"
                  />
                  <StageStylePicker placement="bottom-right" variant="floating" />
                  <button
                    type="button"
                    onClick={() => setLyricsOpen(false)}
                    aria-label="收起播放页"
                    title="收起播放页 (Esc)"
                    className="btn-press btn-press-icon inline-flex items-center justify-center w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.14] backdrop-blur-xl text-white/85 hover:text-white"
                  >
                    <ChevronDown className="w-4 h-4" strokeWidth={1.8} />
                  </button>
                </div>
                <StageWindowControls inheritOpacity />
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Flexible full-height window drag spacer */}
            <div className="flex-1 h-full min-w-[24px]" data-tauri-drag-region />

            {/* Right: Style Picker + Collapse Stage + Subtle Divider + Window Controls (— □ ×) */}
            <div
              data-tauri-drag-region="false"
              className="flex items-center shrink-0 opacity-55 group-hover/winbar:opacity-100 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200"
            >
              <div className="flex items-center gap-2">
                <LyricOffsetPopover
                  placement="bottom-right"
                  variant="compact"
                  triggerClassName="h-8 px-2.5 backdrop-blur-xl"
                />
                <StageStylePicker placement="bottom-right" variant="floating" />
                <button
                  type="button"
                  onClick={() => setLyricsOpen(false)}
                  aria-label="收起播放页"
                  title="收起播放页 (Esc)"
                  className="btn-press btn-press-icon inline-flex items-center justify-center w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.14] backdrop-blur-xl text-white/85 hover:text-white"
                >
                  <ChevronDown className="w-4 h-4" strokeWidth={1.8} />
                </button>
              </div>

              <StageWindowControls inheritOpacity />
            </div>
          </>
        )}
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
                transition={coverTransition}
                style={{
                  marginBottom: 'max(2px, calc(var(--amll-ui) * 0.95 - 11px))',
                }}
                className="relative z-20 flex justify-center will-change-transform"
              >
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    beginPull(e, {
                      source: 'handle',
                      activatePx: AMLL_HANDLE_PULL_ACTIVATE_PX,
                    });
                  }}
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

              {/* AMLL Square Cover: Full size when playing, gently smaller when paused — GPU-decoupled ambient aura + spring */}
              <div
                ref={coverBoxRef}
                data-stage-cover="true"
                data-stage-cover-rotate="0"
                data-stage-cover-scale={String(
                  isPlaying ? 1 : AMLL_PAUSED_COVER_SCALE
                )}
                style={{ borderRadius: 'max(14px, 4%)' }}
                className="relative z-10 w-full aspect-square mb-[1.2em]"
              >
                {/* Independent GPU-composited shadow + restrained breathing album ambient glow (1:1 spring-locked with cover Z-drop) */}
                <motion.div
                  aria-hidden="true"
                  initial={false}
                  animate={{
                    scale: isPlaying ? 1 : AMLL_PAUSED_COVER_SCALE * 0.955,
                    y: isPlaying ? 0 : -5,
                    opacity: isPlaying ? 1 : 0.46,
                  }}
                  transition={coverTransition}
                  style={{ borderRadius: 'max(14px, 4%)' }}
                  className="pointer-events-none absolute inset-0 will-change-transform"
                >
                  <div
                    style={{
                      borderRadius: 'inherit',
                      boxShadow: `0 30px 68px -10px rgba(2,5,14,0.52), 0 12px 28px -6px color-mix(in srgb, ${ambientGlowColor} 26%, rgba(2,5,14,0.56))`,
                    }}
                    className="absolute inset-0"
                  />
                  <motion.div
                    animate={
                      isPlaying && !prefersReducedMotion
                        ? {
                            opacity: [0.24, 0.38, 0.24],
                            scale: [0.98, 1.035, 0.98],
                          }
                        : {
                            opacity: isPlaying ? 0.3 : 0.14,
                            scale: isPlaying ? 1 : 0.92,
                          }
                    }
                    transition={
                      isPlaying && !prefersReducedMotion
                        ? {
                            duration: 6.8,
                            ease: 'easeInOut',
                            repeat: Infinity,
                          }
                        : coverTransition
                    }
                    style={{
                      backgroundColor: ambientGlowColor,
                      borderRadius: 'inherit',
                    }}
                    className="absolute inset-[6%] blur-[52px] will-change-transform"
                  />
                </motion.div>

                <motion.div
                  initial={false}
                  animate={{
                    scale: isPlaying ? 1 : AMLL_PAUSED_COVER_SCALE,
                  }}
                  transition={coverTransition}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    beginPull(e, {
                      source: 'cover',
                      activatePx: AMLL_COVER_PULL_ACTIVATE_PX,
                      topZoneRatio: AMLL_COVER_TOP_PULL_ZONE_RATIO,
                    });
                  }}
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
                  className="relative z-10 w-full h-full overflow-hidden shadow-[0_12px_28px_rgba(0,0,0,0.3)] [isolation:isolate] [backface-visibility:hidden] cursor-pointer will-change-transform"
                >
                  <StageCoverCrossfade
                    coverUrl={currentSong?.coverUrl}
                    alt={currentSong?.title ?? '专辑封面'}
                    prefersReducedMotion={prefersReducedMotion}
                    fallbackIconClassName="w-16 h-16 text-white/35"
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

              {/* AMLL MusicInfo + Dedicated Artist & Album Rows + Unified Heartbeat & More Menu */}
              <div className="mb-[0.88em] min-w-0">
                <div className="flex items-center justify-between gap-[0.55em] min-w-0">
                  <div className="flex-1 min-w-0">
                    {canOpenCurrentAlbum ? (
                      <button
                        type="button"
                        onClick={handleOpenCurrentAlbum}
                        onDoubleClick={(e) => e.stopPropagation()}
                        aria-label={`前往专辑：${currentSong?.album?.name || currentSong?.title || ''}`}
                        title={
                          currentSong?.album?.name
                            ? `${currentSong?.title} · 前往专辑《${currentSong.album.name}》`
                            : currentSong?.title
                        }
                        className="group/album btn-press inline-flex max-w-full items-center gap-[0.28em] min-w-0 text-left text-white/95 hover:text-white transition-colors"
                      >
                        <TextMarquee
                          resetKey={`${currentSong?.mid || currentSong?.id || 'empty'}:title:${currentSong?.title || ''}`}
                          className="flex-1 basis-auto min-w-0"
                          fadeWidth={18}
                        >
                          <h1
                            style={{ fontSize: 'calc(var(--amll-ui) * 1.24)' }}
                            className="font-semibold leading-snug whitespace-nowrap group-hover/album:underline decoration-white/40 underline-offset-4"
                          >
                            {currentSong?.title ?? '未在播放'}
                          </h1>
                        </TextMarquee>
                        <ChevronRight
                          aria-hidden="true"
                          style={{
                            width: 'calc(var(--amll-ui) * 0.92)',
                            height: 'calc(var(--amll-ui) * 0.92)',
                          }}
                          className="shrink-0 text-white/75 opacity-0 -translate-x-0.5 group-hover/album:opacity-85 group-hover/album:translate-x-0 group-focus-visible/album:opacity-85 group-focus-visible/album:translate-x-0 transition-[opacity,transform] duration-150"
                        />
                      </button>
                    ) : (
                      <TextMarquee
                        resetKey={`${currentSong?.mid || currentSong?.id || 'empty'}:title:${currentSong?.title || ''}`}
                        className="w-full"
                        fadeWidth={18}
                      >
                        <h1
                          title={currentSong?.title}
                          onDoubleClick={(e) => e.stopPropagation()}
                          style={{ fontSize: 'calc(var(--amll-ui) * 1.24)' }}
                          className="font-semibold text-white/95 leading-snug whitespace-nowrap"
                        >
                          {currentSong?.title ?? '未在播放'}
                        </h1>
                      </TextMarquee>
                    )}
                  </div>

                  {/* Unified Heartbeat Like Button + Circular ··· Action Menu */}
                  <div className="flex items-center gap-[0.42em] shrink-0">
                    {currentSong && (
                      <motion.button
                        type="button"
                        onClick={handleLikeClick}
                        whileTap={
                          prefersReducedMotion ? undefined : { scale: 0.9 }
                        }
                        aria-label={isLiked ? '取消喜欢' : '添加到我喜欢'}
                        title={isLiked ? '已喜欢' : '添加到我喜欢'}
                        style={{
                          width: 'calc(var(--amll-ui) * 2.05)',
                          height: 'calc(var(--amll-ui) * 2.05)',
                          color: isLiked ? 'var(--heart-red)' : undefined,
                        }}
                        className="rounded-full bg-white/[0.12] hover:bg-white/[0.22] inline-flex items-center justify-center text-white/80 hover:text-white transition-colors"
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
                            style={{
                              width: 'calc(var(--amll-ui) * 1.0)',
                              height: 'calc(var(--amll-ui) * 1.0)',
                              filter: isLiked
                                ? 'drop-shadow(0 0 8px rgba(251, 113, 133, 0.54))'
                                : 'none',
                            }}
                            fill={isLiked ? 'currentColor' : 'none'}
                          />
                        </motion.span>
                      </motion.button>
                    )}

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
                                ? { opacity: 0, transition: { duration: 0.09 } }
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
                              transformOrigin: 'bottom right',
                              backgroundColor:
                                'var(--glass-popover-bg, rgba(14, 18, 30, 0.72))',
                            }}
                            className="absolute bottom-[calc(100%+10px)] right-0 z-50 w-52 p-1.5 rounded-2xl border border-white/[0.16] backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_18px_48px_rgba(4,7,16,0.5)] text-white"
                          >
                            {currentSong && (
                              <button
                                type="button"
                                onClick={() => {
                                  handleLikeClick();
                                  setMenuOpen(false);
                                }}
                                className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] hover:bg-white/[0.1]"
                              >
                                <span>
                                  {isLiked ? '取消喜欢' : '添加到我喜欢'}
                                </span>
                                <Heart
                                  className="w-3.5 h-3.5"
                                  fill={isLiked ? 'currentColor' : 'none'}
                                  style={{
                                    color: isLiked
                                      ? 'var(--heart-red)'
                                      : 'rgba(255,255,255,0.7)',
                                  }}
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
                                {
                                  id: 'comments',
                                  label: '精彩评论',
                                  icon: MessageCircleHeart,
                                },
                                {
                                  id: 'queue',
                                  label: '播放队列',
                                  icon: ListMusic,
                                },
                                {
                                  id: 'similar',
                                  label: '相似歌曲',
                                  icon: Sparkles,
                                },
                              ] as Array<{
                                id: Exclude<StageTab, 'playing'>;
                                label: string;
                                icon: React.ComponentType<{
                                  className?: string;
                                }>;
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
                              {showTrans && (
                                <Check className="w-3.5 h-3.5 text-white" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={toggleShowRoma}
                              className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] text-white/85 hover:bg-white/[0.1]"
                            >
                              <span>罗马音 / 音译</span>
                              {showRoma && (
                                <Check className="w-3.5 h-3.5 text-white" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={toggleDepthBlur}
                              className="btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] text-white/85 hover:bg-white/[0.1]"
                            >
                              <span>远距景深虚化</span>
                              {depthBlurEnabled && (
                                <span className="inline-flex items-center gap-1.5">
                                  <span className="text-[11px] tabular-nums text-white/55">
                                    {effectiveDepthBlurPct}%
                                  </span>
                                  <Check className="w-3.5 h-3.5 text-white" />
                                </span>
                              )}
                            </button>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                </div>

                {currentSong && (
                  <div className="mt-[0.26em] space-y-[0.22em] min-w-0">
                    {/* Row 1: Dedicated Artist Row (full display for up to 6 artists, +N frosted popover beyond, height-clamped for 720p~800p safety) */}
                    <div
                      style={{ fontSize: 'calc(var(--amll-ui) * 0.94)' }}
                      className="min-w-0 max-h-[2.85em] overflow-y-auto scrollbar-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden leading-[1.38]"
                    >
                      <ArtistLinks
                        artists={currentSong.artists}
                        artistText={currentSong.artistText}
                        platform={resolvePlatform(currentSong.platform)}
                        maxVisible={6}
                        wrapNames
                        popoverPlacement="top"
                        className="font-medium text-white/80 leading-[1.38]"
                        linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
                        separatorClassName="text-white/[0.38]"
                      />
                    </div>

                    {/* Row 2: Dedicated Album Row */}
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
                          className="group/album btn-press inline-flex max-w-full items-center gap-[0.34em] min-w-0 text-left font-normal text-white/[0.52] hover:text-white/[0.92] disabled:cursor-default disabled:hover:text-white/[0.52] transition-colors"
                        >
                          <Disc3
                            aria-hidden="true"
                            style={{
                              width: 'calc(var(--amll-ui) * 0.82)',
                              height: 'calc(var(--amll-ui) * 0.82)',
                            }}
                            className="shrink-0 text-white/[0.42] group-hover/album:text-white/85 transition-colors"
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
                              style={{
                                width: 'calc(var(--amll-ui) * 0.82)',
                                height: 'calc(var(--amll-ui) * 0.82)',
                              }}
                              className="shrink-0 text-white/70 opacity-0 -translate-x-0.5 group-hover/album:opacity-85 group-hover/album:translate-x-0 group-focus-visible/album:opacity-85 group-focus-visible/album:translate-x-0 transition-[opacity,transform] duration-150"
                            />
                          )}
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

              {/* AMLL Five Frameless White Media Buttons */}
              <div className="flex items-center justify-between px-0.5 mb-[0.85em]">
                <button
                  type="button"
                  onClick={() =>
                    setPlayMode(playMode === 'shuffle' ? 'loop' : 'shuffle')
                  }
                  aria-label="随机播放"
                  title={
                    playMode === 'shuffle' ? '随机播放（已开启）' : '随机播放'
                  }
                  style={{
                    width: 'calc(var(--amll-ui) * 2.45)',
                    height: 'calc(var(--amll-ui) * 2.45)',
                  }}
                  className={`btn-press btn-press-icon rounded-full inline-flex items-center justify-center ${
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
                    className={`btn-press btn-press-icon rounded-full inline-flex items-center justify-center ${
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
                            ? { opacity: 0, transition: { duration: 0.09 } }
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
              </div>

              {/* Apple Music / AMLL Horizontal Frosted Pill Volume Bar */}
              <AmllVolumeSlider />
            </div>
          </div>

          {/* Right Column: Full-Width Adaptive AMLL Lyric Frame (NO 780px cap!) */}
          <div className="h-full min-h-0 py-4 pl-[clamp(8px,2vw,44px)] pr-0 overflow-visible">
            <LyricStreamViewport
              align="left"
              anchorRatio={0.44}
              overlayTopOffsetClass="top-12"
              contentClassName="pt-[32vh] pb-[46vh] w-full pr-[clamp(20px,5.5vw,120px)]"
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default AppleAmllStage;
