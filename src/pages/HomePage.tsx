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
  ChevronLeft,
  ChevronRight,
  Compass,
  Disc3,
  Heart,
  ListStart,
  LogIn,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  X,
} from 'lucide-react';
import {
  catalogGetHome,
  catalogGetPlaylist,
  catalogRefreshRecommendPlaylists,
  peekHomeCache,
} from '../services/api';
import { EASE_OUT_CUBIC, useAppReducedMotion } from '../constants/motion';
import { isHomeFeedEqual } from '../services/swrCache';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type AlbumSummary,
  type HomeFeed,
  type MusicPlatform,
  type PlatformFilter,
  type PlaylistSummary,
  type Song,
  type UserProfile,
} from '../types/music';
import { isAlbumCurrentlyPlaying } from '../components/AlbumPlayingIndicator';
import { ArtistLinks } from '../components/ArtistLinks';
import { PlatformBadge, PlatformFilterTabs } from '../components/PlatformBadge';
import { PlayingEqBars } from '../components/PlayingEqBars';
import { TextMarquee } from '../components/TextMarquee';
import { VinylAlbumCard } from '../components/VinylAlbumCard';
import {
  serializeContextPlaylist,
  serializeContextSong,
  TrackQualityBadges,
} from '../components/VirtualTrackList';
import {
  isDisplayImageDecoded,
  markDisplayImageDecoded,
  preheatDisplayImages,
  waitForDisplayImageReady,
} from '../utils/artworkDecodeCache';

const COVER_SHEEN_BG =
  'var(--cover-sheen, linear-gradient(155deg, rgba(255, 255, 255, 0.12) 0%, rgba(255, 255, 255, 0.025) 34%, transparent 60%))';

const COVER_OPTICAL_HAIRLINE_STYLE: React.CSSProperties = {
  backgroundImage: COVER_SHEEN_BG,
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline, rgba(255, 255, 255, 0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.22))',
};

const COVER_ACTIVE_HAIRLINE_STYLE: React.CSSProperties = {
  backgroundImage: COVER_SHEEN_BG,
  boxShadow:
    'inset 0 0 0 1.5px var(--accent), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.28))',
};

const COVER_HOVER_HAIRLINE_STYLE: React.CSSProperties = {
  backgroundImage: COVER_SHEEN_BG,
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline-hover, color-mix(in srgb, var(--cover-hairline) 72%, var(--text-primary) 16%)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.44))',
};

const FM_VINYL_MICRO_GROOVES_STYLE: React.CSSProperties = {
  background:
    'repeating-radial-gradient(circle at center, rgba(255, 255, 255, 0.04) 0px, rgba(255, 255, 255, 0.04) 0.75px, rgba(0, 0, 0, 0.3) 0.75px, rgba(0, 0, 0, 0.3) 2.2px)',
};

const FM_VINYL_DEAD_WAX_STYLE: React.CSSProperties = {
  background:
    'radial-gradient(circle at center, transparent 0% 32%, rgba(11, 12, 16, 0.68) 32.5% 40%, transparent 40.8% 68%, rgba(0, 0, 0, 0.52) 68.5% 69.8%, transparent 70.4% 100%)',
};

const FM_VINYL_GROOVE_MOD_MASK =
  'radial-gradient(circle, transparent 0 33%, #000 35% 98%, transparent 100%)';

const FM_VINYL_GROOVE_MOD_STYLE: React.CSSProperties = {
  background:
    'conic-gradient(from 0deg, rgba(255, 255, 255, 0.06) 0deg, transparent 34deg, rgba(0, 0, 0, 0.24) 78deg, rgba(255, 255, 255, 0.05) 124deg, transparent 160deg, rgba(255, 255, 255, 0.065) 204deg, rgba(0, 0, 0, 0.22) 252deg, rgba(255, 255, 255, 0.045) 308deg, rgba(255, 255, 255, 0.06) 360deg)',
  mixBlendMode: 'overlay',
  maskImage: FM_VINYL_GROOVE_MOD_MASK,
  WebkitMaskImage: FM_VINYL_GROOVE_MOD_MASK,
};

const FM_VINYL_BUTTERFLY_STYLE: React.CSSProperties = {
  background:
    'conic-gradient(from -48deg, transparent 0deg, rgba(196, 215, 255, 0.07) 14deg, rgba(255, 255, 255, 0.28) 26deg, rgba(255, 244, 232, 0.09) 38deg, transparent 54deg, transparent 66deg, rgba(255, 255, 255, 0.045) 78deg, rgba(210, 224, 255, 0.13) 90deg, transparent 106deg, transparent 180deg, rgba(196, 215, 255, 0.05) 196deg, rgba(255, 255, 255, 0.2) 208deg, transparent 234deg)',
  mixBlendMode: 'screen',
  maskImage: FM_VINYL_GROOVE_MOD_MASK,
  WebkitMaskImage: FM_VINYL_GROOVE_MOD_MASK,
};

const FM_VINYL_RIM_BEVEL_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 1px rgba(255, 255, 255, 0.16), inset 0 1px 1px rgba(255, 255, 255, 0.1), inset 0 0 4px 1px rgba(0, 0, 0, 0.88)',
};

const FM_VINYL_LEFT_OCCLUSION_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(90deg, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0.56) 62%, rgba(0, 0, 0, 0.22) 76%, transparent 88%)',
};

function formatFmDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '--:--';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

function formatFmElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

interface FmProgressRailProps {
  song: Song | null;
  isFmCurrent: boolean;
  isFmPlaying: boolean;
  accentColor: string;
  showSourceBadge: boolean;
  onOpenLyrics?: () => void;
}

/**
 * Isolated FM timeline rail & subtle live lyric snippet.
 * Subscribes to playback progress/lyrics ONLY when this FM track is active so
 * HomePage never re-renders on audio clock ticks.
 */
const FmProgressRail: React.FC<FmProgressRailProps> = React.memo(
  ({
    song,
    isFmCurrent,
    isFmPlaying,
    accentColor,
    showSourceBadge,
    onOpenLyrics,
  }) => {
    const storeTimeMs = usePlayerStore((s) =>
      isFmCurrent ? s.currentTimeMs : 0
    );
    const storeDurationMs = usePlayerStore((s) =>
      isFmCurrent ? s.durationMs : 0
    );
    const currentLyrics = usePlayerStore((s) =>
      isFmCurrent ? s.currentLyrics : null
    );
    const lyricOffsetMs = usePlayerStore((s) =>
      isFmCurrent ? s.lyricOffsetMs : 0
    );
    const seekTo = usePlayerStore((s) => s.seekTo);

    const railRef = useRef<HTMLDivElement | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [dragMs, setDragMs] = useState<number | null>(null);

    useEffect(() => {
      if (!isFmCurrent) {
        setIsDragging(false);
        setDragMs(null);
      }
    }, [isFmCurrent, song?.id, song?.mid]);

    const resolvedDurationMs = isFmCurrent
      ? storeDurationMs > 0
        ? storeDurationMs
        : (song?.durationMs ?? 0)
      : (song?.durationMs ?? 0);
    const safeDuration = Math.max(resolvedDurationMs, 1);
    const canSeek = isFmCurrent && resolvedDurationMs > 0;
    const displayMs = isFmCurrent
      ? isDragging && dragMs !== null
        ? dragMs
        : storeTimeMs
      : 0;
    const progressRatio = canSeek
      ? Math.max(0, Math.min(1, displayMs / safeDuration))
      : 0;

    const activeFmLyricSnippet = useMemo(() => {
      if (!isFmCurrent || !currentLyrics || currentLyrics.lines.length === 0) {
        return '';
      }
      const effectiveMs = displayMs + lyricOffsetMs;
      const lines = currentLyrics.lines;
      let lo = 0;
      let hi = lines.length - 1;
      let hit = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lines[mid].startMs <= effectiveMs) {
          hit = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      for (let i = hit; i >= 0; i--) {
        const line = lines[i];
        const trimmed = line.text.trim();
        if (!line.isBackground && trimmed) {
          return trimmed;
        }
      }
      return '';
    }, [isFmCurrent, currentLyrics, displayMs, lyricOffsetMs]);

    const resolveTimeFromClientX = useCallback(
      (clientX: number): number => {
        const el = railRef.current;
        if (!el) return 0;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0) return 0;
        const ratio = Math.max(
          0,
          Math.min(1, (clientX - rect.left) / rect.width)
        );
        return Math.round(ratio * safeDuration);
      },
      [safeDuration]
    );

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!canSeek || e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      const targetMs = resolveTimeFromClientX(e.clientX);
      setIsDragging(true);
      setDragMs(targetMs);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!canSeek || !isDragging) return;
      e.stopPropagation();
      setDragMs(resolveTimeFromClientX(e.clientX));
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!canSeek || !isDragging) return;
      e.stopPropagation();
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const targetMs = resolveTimeFromClientX(e.clientX);
      setIsDragging(false);
      setDragMs(null);
      seekTo(targetMs);
    };

    const handlePointerCancel = () => {
      setIsDragging(false);
      setDragMs(null);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!canSeek) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        seekTo(Math.max(0, displayMs - 5000));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        seekTo(Math.min(safeDuration, displayMs + 5000));
      }
    };

    const idleTagline = showSourceBadge
      ? '红心曲库 × 双源日推智能混排 · 点击即刻漫游'
      : '红心曲库 × 专属日推实时混排 · 点击即刻漫游';

    return (
      <div className="w-full space-y-1.5">
        <div className="flex items-center justify-between gap-3 min-h-[18px]">
          <div className="min-w-0 flex-1 flex items-center gap-1.5">
            {isFmCurrent && activeFmLyricSnippet ? (
              <>
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    isFmPlaying ? 'animate-pulse' : 'opacity-65'
                  }`}
                  style={{
                    backgroundColor: 'var(--accent)',
                    boxShadow: '0 0 8px var(--accent-glow)',
                  }}
                />
                <button
                  type="button"
                  title="打开歌词沉浸舞台"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenLyrics?.();
                  }}
                  className="min-w-0 truncate text-left text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                >
                  {activeFmLyricSnippet}
                </button>
              </>
            ) : isFmCurrent ? (
              <>
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full shrink-0 opacity-75"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
                <span className="min-w-0 truncate text-[11.5px] text-[var(--text-tertiary)]">
                  {isFmPlaying
                    ? '正在实时漫游 · 点击导轨可定位进度'
                    : '漫游已暂停 · 点击继续或拖动定位'}
                </span>
              </>
            ) : (
              <span className="min-w-0 truncate text-[11.5px] text-[var(--text-tertiary)]">
                {idleTagline}
              </span>
            )}
          </div>
          <span className="shrink-0 font-mono tabular-nums text-[11px] leading-none text-[var(--text-tertiary)]">
            {formatFmElapsed(displayMs)} /{' '}
            {formatFmDuration(resolvedDurationMs)}
          </span>
        </div>

        <div
          ref={railRef}
          role={canSeek ? 'slider' : undefined}
          tabIndex={canSeek ? 0 : undefined}
          aria-label={canSeek ? '漫游播放进度' : undefined}
          aria-valuemin={canSeek ? 0 : undefined}
          aria-valuemax={canSeek ? safeDuration : undefined}
          aria-valuenow={canSeek ? Math.round(displayMs) : undefined}
          onClick={(e) => {
            if (canSeek) {
              e.stopPropagation();
            }
          }}
          onPointerDown={canSeek ? handlePointerDown : undefined}
          onPointerMove={canSeek ? handlePointerMove : undefined}
          onPointerUp={canSeek ? handlePointerUp : undefined}
          onPointerCancel={canSeek ? handlePointerCancel : undefined}
          onKeyDown={canSeek ? handleKeyDown : undefined}
          className={`group/rail relative py-1.5 -my-1.5 ${
            canSeek ? 'cursor-pointer touch-none' : 'pointer-events-none'
          }`}
        >
          <div className="relative h-[4px] w-full rounded-full bg-[var(--progress-track)]">
            <div className="absolute inset-0 rounded-full overflow-hidden">
              <div
                className="h-full w-full rounded-full origin-left"
                style={{
                  transform: `scaleX(${progressRatio})`,
                  background: `linear-gradient(90deg, color-mix(in oklab, ${accentColor} 72%, var(--accent)) 0%, var(--accent) 100%)`,
                  boxShadow:
                    isFmCurrent && progressRatio > 0
                      ? '0 0 10px var(--accent-glow)'
                      : 'none',
                  transition: isDragging
                    ? 'none'
                    : 'transform 220ms linear',
                }}
              />
            </div>

            {canSeek && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-white transition-[opacity,transform] duration-150 ${
                  isDragging
                    ? 'opacity-100 scale-110'
                    : 'opacity-0 scale-75 group-hover/rail:opacity-100 group-hover/rail:scale-100 group-focus-visible/rail:opacity-100 group-focus-visible/rail:scale-100'
                }`}
                style={{
                  left: `${progressRatio * 100}%`,
                  boxShadow: 'var(--thumb-porcelain-shadow)',
                }}
              />
            )}
          </div>
        </div>
      </div>
    );
  }
);
FmProgressRail.displayName = 'FmProgressRail';

const skStyle = (idx: number): React.CSSProperties =>
  ({ '--sk-i': idx }) as React.CSSProperties;

interface DecodedCoverImgProps {
  src: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  hoverZoom?: boolean;
  prefersReducedMotion?: boolean;
  fallbackIcon?: 'disc' | 'radio';
}

const DecodedCoverImg: React.FC<DecodedCoverImgProps> = React.memo(
  ({
    src,
    alt,
    className = '',
    loading = 'lazy',
    hoverZoom = false,
    prefersReducedMotion = false,
    fallbackIcon = 'disc',
  }) => {
    const imgRef = useRef<HTMLImageElement | null>(null);
    const [loaded, setLoaded] = useState<boolean>(() =>
      isDisplayImageDecoded(src)
    );
    const [errored, setErrored] = useState<boolean>(false);

    useLayoutEffect(() => {
      setErrored(false);
      if (isDisplayImageDecoded(src)) {
        setLoaded(true);
        return;
      }
      const el = imgRef.current;
      if (el && el.complete && el.naturalWidth > 0) {
        markDisplayImageDecoded(src);
        setLoaded(true);
        return;
      }
      setLoaded(false);
    }, [src]);

    if (errored || !src) {
      return (
        <div className="w-full h-full flex items-center justify-center bg-[var(--glass-bg)] text-[var(--text-tertiary)]">
          {fallbackIcon === 'radio' ? (
            <Radio className="w-7 h-7 opacity-60" strokeWidth={1.75} />
          ) : (
            <Disc3 className="w-7 h-7 opacity-60" strokeWidth={1.75} />
          )}
        </div>
      );
    }

    return (
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        onLoad={() => {
          markDisplayImageDecoded(src);
          setLoaded(true);
        }}
        onError={() => setErrored(true)}
        className={`w-full h-full object-cover ${
          loaded ? 'opacity-100' : 'opacity-0'
        } ${
          hoverZoom && !prefersReducedMotion
            ? '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.04]'
            : ''
        } ${className}`}
        style={{
          transition:
            hoverZoom && !prefersReducedMotion
              ? 'transform 500ms var(--ease-out), opacity 180ms var(--ease-out)'
              : 'opacity 180ms var(--ease-out)',
        }}
      />
    );
  }
);
DecodedCoverImg.displayName = 'DecodedCoverImg';

interface CommittedFmCover {
  id: string;
  url: string;
  title: string;
  accent: string;
  direction: 1 | -1;
}

function getTimeGreeting(): { title: string; subtitle: string } {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) {
    return {
      title: '早安',
      subtitle: '以清透无损的旋律，温柔唤醒今日灵感',
    };
  }
  if (hour >= 11 && hour < 14) {
    return {
      title: '午安',
      subtitle: '在午间微光里，选一首轻盈节拍片刻小憩',
    };
  }
  if (hour >= 14 && hour < 18) {
    return {
      title: '下午好',
      subtitle: '窗外斜阳正好，让细腻声场陪伴专注时光',
    };
  }
  if (hour >= 18 && hour < 22) {
    return {
      title: '傍晚好',
      subtitle: '卸下白日喧嚣，随城市暮色慢享流光旋律',
    };
  }
  return {
    title: '夜深了',
    subtitle: '关掉顶灯，在流光与逐字歌词之间静静漫游',
  };
}

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`;
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`;
  return `${count}`;
}

function interleaveSongs(first: Song[], second: Song[]): Song[] {
  const out: Song[] = [];
  const maxLen = Math.max(first.length, second.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) out.push(first[i]);
    if (i < second.length) out.push(second[i]);
  }
  return out;
}

function interleaveAlbums(
  first: AlbumSummary[],
  second: AlbumSummary[]
): AlbumSummary[] {
  const out: AlbumSummary[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: AlbumSummary, fallback: MusicPlatform) => {
    const p = resolvePlatform(item.platform ?? fallback);
    const key = `${p}:${item.mid?.trim() || item.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item.platform ? item : { ...item, platform: p });
  };
  const maxLen = Math.max(first.length, second.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) pushUnique(first[i], 'qq');
    if (i < second.length) pushUnique(second[i], 'netease');
  }
  return out;
}

function isUserProfileAuthed(profile: UserProfile | null | undefined): boolean {
  if (!profile) return false;
  if (profile.loginType === 'guest') return false;
  return Boolean(profile.uin?.trim() || profile.nickname?.trim());
}

interface HorizontalScrollRailProps {
  title: string;
  subtitle?: string;
  platformBadge?: MusicPlatform | null;
  itemCount: number;
  actionSlot?: React.ReactNode;
  prefersReducedMotion: boolean;
  children: React.ReactNode;
}

const HorizontalScrollRail: React.FC<HorizontalScrollRailProps> = ({
  title,
  subtitle,
  platformBadge,
  itemCount,
  actionSlot,
  prefersReducedMotion,
  children,
}) => {
  const railRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollEdges = useCallback(() => {
    const el = railRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const nextLeft = el.scrollLeft > 2;
    const nextRight = maxScroll - el.scrollLeft > 2;
    setCanScrollLeft((prev) => (prev === nextLeft ? prev : nextLeft));
    setCanScrollRight((prev) => (prev === nextRight ? prev : nextRight));
  }, []);

  useLayoutEffect(() => {
    updateScrollEdges();
    const railEl = railRef.current;
    const trackEl = trackRef.current;
    if (!railEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      updateScrollEdges();
    });
    ro.observe(railEl);
    if (trackEl) ro.observe(trackEl);
    return () => {
      ro.disconnect();
    };
  }, [itemCount, updateScrollEdges]);

  const handlePageScroll = (direction: -1 | 1) => {
    const el = railRef.current;
    if (!el) return;
    const step = Math.max(240, Math.round(el.clientWidth * 0.82));
    el.scrollBy({
      left: direction * step,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  };

  const maskGradient =
    canScrollLeft && canScrollRight
      ? 'linear-gradient(to right, transparent 0px, #000 36px, #000 calc(100% - 36px), transparent 100%)'
      : canScrollRight
        ? 'linear-gradient(to right, #000 0px, #000 calc(100% - 36px), transparent 100%)'
        : canScrollLeft
          ? 'linear-gradient(to right, transparent 0px, #000 36px, #000 100%)'
          : undefined;

  return (
    <section aria-label={title} className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-[20px] sm:text-[22px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)] truncate">
            {title}
          </h2>
          {platformBadge && (
            <PlatformBadge platform={platformBadge} size="sm" />
          )}
          {subtitle && (
            <span className="hidden sm:inline text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
              {subtitle}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {actionSlot}
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              aria-label={`上一页${title}`}
              title="向左翻页"
              disabled={!canScrollLeft}
              onClick={() => handlePageScroll(-1)}
              className="glass-button btn-press w-8 h-8 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 disabled:pointer-events-none"
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              aria-label={`下一页${title}`}
              title="向右翻页"
              disabled={!canScrollRight}
              onClick={() => handlePageScroll(1)}
              className="glass-button btn-press w-8 h-8 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 disabled:pointer-events-none"
            >
              <ChevronRight className="w-4 h-4" strokeWidth={1.8} />
            </button>
          </div>
        </div>
      </div>

      <div
        className="relative -mx-1 px-1"
        style={
          maskGradient
            ? {
                maskImage: maskGradient,
                WebkitMaskImage: maskGradient,
              }
            : undefined
        }
      >
        <div
          ref={railRef}
          onScroll={updateScrollEdges}
          className="overflow-x-auto no-scrollbar snap-x snap-mandatory"
        >
          <div
            ref={trackRef}
            className="flex items-start gap-5 w-max min-w-full pt-1 pb-2 px-0.5"
          >
            {children}
          </div>
        </div>
      </div>
    </section>
  );
};

interface HomeViewState {
  platformFilter?: PlatformFilter;
  fmIndex?: number;
  refreshPages?: Record<MusicPlatform, number>;
}

const VALID_PLATFORM_FILTERS = new Set<PlatformFilter>(['all', 'qq', 'netease']);

const homeRefreshedPlaylistsCache: Partial<
  Record<
    MusicPlatform,
    { items: PlaylistSummary[]; page: number; seenIds: string[] }
  >
> = {};

function mergeHomeFeedWithRefreshed(
  feed: HomeFeed | null | undefined,
  platform: MusicPlatform
): HomeFeed | null {
  if (!feed) return null;
  const refreshed = homeRefreshedPlaylistsCache[platform];
  if (refreshed && refreshed.items.length > 0) {
    return { ...feed, recommendPlaylists: refreshed.items };
  }
  return feed;
}

// Fan cover geometry presets (index 0 = center front, 1 = left-1, 2 = right-1, 3 = left-2, 4 = right-2)
const FAN_CARD_SPECS = [
  {
    idx: 4,
    visibilityClass: 'hidden min-[1900px]:block',
    sizeClass: 'w-[108px] h-[108px]',
    rest: { x: 86, y: 20, rotate: 20, scale: 0.96 },
    cardHover: { x: 98, y: 18, rotate: 24, scale: 0.97 },
    baseZ: 5,
    fallbackAccent: '#8ea8ff',
  },
  {
    idx: 3,
    visibilityClass: 'hidden min-[1900px]:block',
    sizeClass: 'w-[108px] h-[108px]',
    rest: { x: -86, y: 20, rotate: -20, scale: 0.96 },
    cardHover: { x: -98, y: 18, rotate: -24, scale: 0.97 },
    baseZ: 6,
    fallbackAccent: '#e377a6',
  },
  {
    idx: 2,
    visibilityClass: 'block',
    sizeClass:
      'w-[104px] h-[104px] sm:w-[112px] sm:h-[112px] xl:w-[106px] xl:h-[106px] 2xl:w-[128px] 2xl:h-[128px]',
    rest: { x: 38, y: 12, rotate: 11, scale: 0.98 },
    cardHover: { x: 48, y: 10, rotate: 15, scale: 0.99 },
    baseZ: 10,
    fallbackAccent: '#7cb8f7',
  },
  {
    idx: 1,
    visibilityClass: 'block',
    sizeClass:
      'w-[108px] h-[108px] sm:w-[116px] sm:h-[116px] xl:w-[110px] xl:h-[110px] 2xl:w-[132px] 2xl:h-[132px]',
    rest: { x: -38, y: 10, rotate: -11, scale: 0.98 },
    cardHover: { x: -48, y: 8, rotate: -15, scale: 0.99 },
    baseZ: 12,
    fallbackAccent: '#5c75c4',
  },
  {
    idx: 0,
    visibilityClass: 'block',
    sizeClass:
      'w-[122px] h-[122px] sm:w-[132px] sm:h-[132px] xl:w-[124px] xl:h-[124px] 2xl:w-[152px] 2xl:h-[152px]',
    rest: { x: 0, y: 0, rotate: 0, scale: 1 },
    cardHover: { x: 0, y: -4, rotate: 0, scale: 1.03 },
    baseZ: 20,
    fallbackAccent: '#e377a6',
  },
] as const;

interface DailyMixCardProps {
  platform: MusicPlatform;
  songs: Song[];
  isAuthed: boolean;
  showPlatformBadge: boolean;
  currentSong: Song | null;
  isPlaying: boolean;
  prefersReducedMotion: boolean;
  isTrackLiked: (song: Song) => boolean;
  poppedHeartKey: string | null;
  nextQueuedKey: string | null;
  onOpenDaily: (platform: MusicPlatform) => void;
  onConnectAccount: (platform: MusicPlatform) => void;
  onPlayQueue: (songs: Song[], startIdx: number) => void;
  onPlayOrResume: (song: Song, queue: Song[]) => void;
  onTogglePlay: () => void;
  onToggleLike: (e: React.MouseEvent, song: Song, liked: boolean) => void;
  onPlayNext: (e: React.MouseEvent, song: Song) => void;
}

const DailyMixCard: React.FC<DailyMixCardProps> = ({
  platform,
  songs,
  isAuthed,
  showPlatformBadge,
  currentSong,
  isPlaying,
  prefersReducedMotion,
  isTrackLiked,
  poppedHeartKey,
  nextQueuedKey,
  onOpenDaily,
  onConnectAccount,
  onPlayQueue,
  onPlayOrResume,
  onTogglePlay,
  onToggleLike,
  onPlayNext,
}) => {
  const [hoveredFanIdx, setHoveredFanIdx] = useState<number | null>(null);
  const [cardHovered, setCardHovered] = useState(false);

  const fanCovers = useMemo(() => songs.slice(0, 5), [songs]);
  const previewSongs = useMemo(() => songs.slice(0, 3), [songs]);

  useEffect(() => {
    if (fanCovers.length === 0) return;
    preheatDisplayImages(fanCovers.map((s) => s.coverUrl));
  }, [fanCovers]);
  const accent1 =
    fanCovers[0]?.accentColor ??
    (platform === 'netease' ? '#e11d48' : '#e377a6');
  const accent2 =
    fanCovers[1]?.accentColor ??
    (platform === 'netease' ? '#f97316' : '#7cb8f7');

  const isDailyCurrent =
    Boolean(currentSong && songs.length > 0) &&
    songs.some((s) => isSameTrack(s, currentSong));
  const isDailyPlaying = isDailyCurrent && isPlaying;

  const handlePlayDaily = () => {
    if (!songs.length) return;
    if (isDailyCurrent) {
      onTogglePlay();
      return;
    }
    onPlayQueue(songs, 0);
  };

  const handleCardActivate = () => {
    if (songs.length === 0) {
      if (!isAuthed) {
        onConnectAccount(platform);
      }
      return;
    }
    onOpenDaily(platform);
  };

  const platformName = platform === 'netease' ? '网易云音乐' : 'QQ 音乐';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleCardActivate}
      onMouseEnter={() => setCardHovered(true)}
      onMouseLeave={() => {
        setCardHovered(false);
        setHoveredFanIdx(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleCardActivate();
        }
      }}
      aria-label={
        songs.length === 0 && !isAuthed
          ? `连接${platformName}账号解锁每日推荐`
          : `进入${platformName}每日推荐`
      }
      className="group glass-card glass-card-interactive relative rounded-3xl min-h-[244px] 2xl:min-h-[280px] p-7 2xl:p-8 overflow-hidden flex items-stretch justify-between gap-4 2xl:gap-6 cursor-pointer"
    >
      <div
        className="pointer-events-none absolute -left-12 -top-12 w-72 h-72 rounded-full blur-3xl opacity-[0.26] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.38]"
        style={{
          background: `radial-gradient(circle, ${accent1} 0%, transparent 72%)`,
        }}
      />
      <div
        className="pointer-events-none absolute right-4 -bottom-16 w-72 h-72 rounded-full blur-3xl opacity-[0.22] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.34]"
        style={{
          background: `radial-gradient(circle, ${accent2} 0%, transparent 72%)`,
        }}
      />

      {/* Left Editorial Info + Widescreen Track Preview */}
      <div className="relative z-10 flex-1 min-w-0 flex flex-col justify-between">
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: accent1 }}
              />
              Daily Mix
            </span>
            {showPlatformBadge && (
              <PlatformBadge platform={platform} size="sm" />
            )}
          </div>
          <h2 className="text-[26px] 2xl:text-[28px] font-semibold tracking-[-0.02em] leading-snug text-[var(--text-primary)]">
            {showPlatformBadge
              ? platform === 'netease'
                ? '网易云 · 每日推荐'
                : 'QQ 音乐 · 每日推荐'
              : '每日推荐'}
          </h2>
          <p
            className={`text-[13px] leading-relaxed text-[var(--text-secondary)] tabular-nums line-clamp-2 ${
              previewSongs.length > 0 ? '2xl:hidden' : ''
            }`}
          >
            {songs.length > 0
              ? `${songs.length} 首 · ${songs
                  .slice(0, 3)
                  .map((s) => s.title)
                  .join(' / ')}`
              : isAuthed
                ? '今日推荐曲单暂未就绪，稍后将自动同步更新'
                : `连接${platformName}账号，每日清晨解锁专属 30 首私人推荐`}
          </p>

          {/* Widescreen (2xl+): Clickable Daily Track Preview Strip with Heart + Play Next */}
          {previewSongs.length > 0 && (
            <div className="hidden 2xl:grid grid-cols-1 gap-1.5 pt-1 w-full">
              {previewSongs.map((song, idx) => {
                const songKey = getSongUniqueKey(song);
                const isTrackCurrent = isSameTrack(currentSong, song);
                const isTrackPlaying = isTrackCurrent && isPlaying;
                const liked = isTrackLiked(song);
                const isNextAdded = nextQueuedKey === songKey;
                return (
                  <div
                    key={songKey}
                    role="button"
                    tabIndex={0}
                    data-context-song={serializeContextSong(song, platform)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayOrResume(song, songs);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        onPlayOrResume(song, songs);
                      }
                    }}
                    className={`btn-press group/item flex items-center gap-2 rounded-[14px] p-1.5 pr-2.5 text-left border cursor-pointer ${
                      isTrackCurrent
                        ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)]'
                        : 'bg-[var(--glass-bg-inset,rgba(255,255,255,0.05))] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--glass-border-strong)]'
                    }`}
                  >
                    <div className="relative w-7 h-7 rounded-[8px] overflow-hidden shrink-0 bg-[var(--glass-bg)] [isolation:isolate]">
                      <DecodedCoverImg src={song.coverUrl} alt={song.title} />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                        style={COVER_OPTICAL_HAIRLINE_STYLE}
                      />
                    </div>
                    {isTrackPlaying ? (
                      <PlayingEqBars
                        size="xs"
                        className="text-[var(--accent)] shrink-0"
                      />
                    ) : (
                      <span className="text-[11px] tabular-nums text-[var(--text-tertiary)] shrink-0">
                        0{idx + 1}
                      </span>
                    )}
                    <span
                      className={`min-w-0 flex-1 text-[12.5px] font-medium truncate ${
                        isTrackCurrent
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {song.title}
                    </span>
                    <span className="shrink-0 max-w-[32%] text-[11.5px] text-[var(--text-tertiary)] truncate ml-auto">
                      {song.artistText}
                    </span>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        aria-label={liked ? '取消红心' : '加入我喜欢'}
                        title={liked ? '取消红心' : '喜欢'}
                        onClick={(e) => onToggleLike(e, song, liked)}
                        className={`btn-press w-6 h-6 rounded-full flex items-center justify-center ${
                          liked
                            ? 'text-[var(--heart-red)] opacity-100'
                            : 'opacity-0 group-hover/item:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--heart-red)]'
                        }`}
                      >
                        <Heart
                          strokeWidth={1.75}
                          className={`w-3.5 h-3.5 ${liked ? 'fill-current' : ''} ${
                            poppedHeartKey === songKey ? 'heart-pop' : ''
                          }`}
                        />
                      </button>
                      <button
                        type="button"
                        aria-label={`下一首播放 ${song.title}`}
                        title="下一首播放"
                        onClick={(e) => onPlayNext(e, song)}
                        className={`btn-press w-6 h-6 rounded-full flex items-center justify-center ${
                          isNextAdded
                            ? 'opacity-100 text-emerald-400 bg-emerald-400/15'
                            : 'opacity-0 group-hover/item:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                        }`}
                      >
                        {isNextAdded ? (
                          <Check
                            className={`w-3.5 h-3.5 icon-confirm-pop ${
                              prefersReducedMotion
                                ? ''
                                : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                            }`}
                            strokeWidth={1.75}
                          />
                        ) : (
                          <ListStart
                            className="w-3.5 h-3.5"
                            strokeWidth={1.75}
                          />
                        )}
                      </button>
</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 pt-4 min-w-0">
          {songs.length === 0 && !isAuthed ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onConnectAccount(platform);
              }}
              className="btn-press inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium text-white shadow-lg shrink-0"
              style={{
                background: `linear-gradient(135deg, ${accent1}e8 0%, ${accent2}d8 100%)`,
                boxShadow: `0 10px 26px -6px ${accent1}80`,
              }}
            >
              <LogIn className="w-4 h-4" strokeWidth={1.8} />
              <span>连接账号解锁日推</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={songs.length === 0}
              onClick={(e) => {
                e.stopPropagation();
                handlePlayDaily();
              }}
              className="btn-press inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium text-white shadow-lg shrink-0 disabled:opacity-45 disabled:pointer-events-none"
              style={{
                background: `linear-gradient(135deg, ${accent1}e8 0%, ${accent2}d8 100%)`,
                boxShadow: `0 10px 26px -6px ${accent1}80`,
              }}
            >
              {isDailyPlaying ? (
                <>
                  <PlayingEqBars />
                  <span>正在聆听</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                  <span>{isDailyCurrent ? '继续聆听' : '播放全部'}</span>
                </>
              )}
            </button>
          )}
          {songs.length > 0 ? (
            <span className="inline-flex items-center gap-1 min-w-0 text-xs text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)] tabular-nums transition-colors truncate">
              <span className="truncate">{songs.length} 首 · 查看全部</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" />
            </span>
          ) : (
            <span className="text-xs text-[var(--text-tertiary)] truncate">
              {isAuthed ? '暂无曲目' : '扫码即刻同步'}
            </span>
          )}
        </div>
      </div>

      {/* Right: Fanned Overlapping Album Covers with Single-Card Lift & Frosted Track Tag */}
      <div className="relative z-10 flex items-center justify-center shrink-0 w-[168px] sm:w-[196px] xl:w-[184px] 2xl:w-[232px] min-[1900px]:w-[308px] pr-1">
        <div className="relative w-full h-[176px] 2xl:h-[204px] flex items-center justify-center">
          {fanCovers.length === 0
            ? [
                {
                  key: 'left',
                  poseClass:
                    '-translate-x-6 sm:-translate-x-7 translate-y-2.5 -rotate-[11deg] scale-[0.94]',
                  sizeClass:
                    'w-[96px] h-[96px] sm:w-[104px] sm:h-[104px] 2xl:w-[120px] 2xl:h-[120px]',
                  z: 10,
                },
                {
                  key: 'right',
                  poseClass:
                    'translate-x-6 sm:translate-x-7 translate-y-2.5 rotate-[11deg] scale-[0.94]',
                  sizeClass:
                    'w-[96px] h-[96px] sm:w-[104px] sm:h-[104px] 2xl:w-[120px] 2xl:h-[120px]',
                  z: 11,
                },
                {
                  key: 'center',
                  poseClass: 'translate-x-0 translate-y-0 rotate-0 scale-100',
                  sizeClass:
                    'w-[112px] h-[112px] sm:w-[122px] sm:h-[122px] 2xl:w-[138px] 2xl:h-[138px]',
                  z: 20,
                },
              ].map((ghost) => (
                <div
                  key={ghost.key}
                  aria-hidden="true"
                  style={{ zIndex: ghost.z }}
                  className={`pointer-events-none absolute ${ghost.sizeClass} ${ghost.poseClass} rounded-2xl bg-[var(--glass-bg-strong)] border border-[var(--glass-border-strong)] backdrop-blur-xl shadow-[shadow:var(--glass-shadow-sm)] flex items-center justify-center`}
                >
                  <div
                    className="w-[68%] h-[68%] rounded-full border border-[var(--glass-border-strong)] flex items-center justify-center"
                    style={{
                      background: `radial-gradient(circle, ${accent1}22 0%, transparent 72%)`,
                    }}
                  >
                    {ghost.key === 'center' ? (
                      <Disc3
                        className="w-7 h-7 text-[var(--text-tertiary)] opacity-75"
                        strokeWidth={1.6}
                      />
                    ) : (
                      <span className="w-3 h-3 rounded-full border border-[var(--glass-border-strong)] opacity-50" />
                    )}
                  </div>
                </div>
              ))
            : FAN_CARD_SPECS.map((spec) => {
            const song = fanCovers[spec.idx];
            if (!song) return null;
            const isHovered = hoveredFanIdx === spec.idx;
            const isFanCurrent = isSameTrack(currentSong, song);
            const isFanPlaying = isFanCurrent && isPlaying;
            const basePose =
              cardHovered && !prefersReducedMotion ? spec.cardHover : spec.rest;
            const targetPose = isHovered
              ? {
                  x: basePose.x * 0.92,
                  y: prefersReducedMotion ? basePose.y : basePose.y - 16,
                  rotate: 0,
                  scale: prefersReducedMotion ? 1.02 : 1.09,
                }
              : basePose;
            const cardAccent = song.accentColor ?? spec.fallbackAccent;

            const showFanTag =
              isHovered || (isFanCurrent && hoveredFanIdx === null);

            return (
              <motion.button
                key={`${getSongUniqueKey(song)}-fan-${spec.idx}`}
                type="button"
                aria-label={`播放 ${song.title}`}
                data-context-song={serializeContextSong(song, platform)}
                onMouseEnter={(e) => {
                  e.stopPropagation();
                  setHoveredFanIdx(spec.idx);
                }}
                onMouseLeave={(e) => {
                  e.stopPropagation();
                  setHoveredFanIdx((prev) => (prev === spec.idx ? null : prev));
                }}
                onFocus={() => setHoveredFanIdx(spec.idx)}
                onBlur={() =>
                  setHoveredFanIdx((prev) => (prev === spec.idx ? null : prev))
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onPlayOrResume(song, songs);
                }}
                animate={targetPose}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                transition={
                  prefersReducedMotion
                    ? { duration: 0.08 }
                    : {
                        type: 'spring',
                        stiffness: 380,
                        damping: 26,
                        mass: 0.8,
                      }
                }
                className={`${spec.visibilityClass} ${spec.sizeClass} absolute rounded-2xl overflow-hidden bg-[var(--glass-bg)] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)] focus:outline-none`}
                style={{
                  zIndex: isHovered ? 35 : isFanCurrent ? 25 : spec.baseZ,
                  outline: '1px solid transparent',
                  boxShadow: isFanCurrent
                    ? `0 20px 38px -8px ${cardAccent}aa, 0 0 0 1px var(--accent-border, rgba(242, 139, 168, 0.45)), 0 0 22px -2px var(--accent-glow)`
                    : isHovered
                      ? `0 22px 42px -8px ${cardAccent}96, 0 10px 22px rgba(0, 0, 0, 0.32)`
                      : `0 8px 20px -4px rgba(0, 0, 0, 0.28), 0 16px 32px -10px ${cardAccent}66`,
                }}
              >
                <DecodedCoverImg
                  src={song.coverUrl}
                  alt={song.title}
                  loading="eager"
                />

                {/* Lightweight bottom legibility scrim: ONLY fades in when the frosted tag is shown, preserving vivid idle colors */}
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-0 bottom-0 h-[56%] bg-gradient-to-t from-black/[0.42] via-black/[0.12] to-transparent transition-opacity duration-150 ease-lyric ${
                    showFanTag ? 'opacity-100' : 'opacity-0'
                  }`}
                />

                {/* Dual-theme inset optical hairline + top bevel (anti-aliased rotated edge seal) */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                  style={
                    isFanCurrent
                      ? COVER_ACTIVE_HAIRLINE_STYLE
                      : isHovered
                        ? COVER_HOVER_HAIRLINE_STYLE
                        : COVER_OPTICAL_HAIRLINE_STYLE
                  }
                />

                {/* Active playing luminous corner EQ badge */}
                {isFanCurrent && (
                  <span className="pointer-events-none absolute top-2 right-2 z-20 inline-flex items-center justify-center w-6 h-6 rounded-full bg-black/60 backdrop-blur-md border border-white/25 text-[var(--accent)]">
                    <PlayingEqBars isPlaying={isFanPlaying} size="xs" />
                  </span>
                )}

                {/* Frosted mini track label on hover or active front cover (10px + 6px inset = 16px concentric) */}
                <AnimatePresence>
                  {showFanTag && (
                    <motion.span
                      key="fan-tag"
                      initial={
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: 6 }
                      }
                      animate={{ opacity: 1, y: 0 }}
                      exit={
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: 4 }
                      }
                      transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                      className="pointer-events-none absolute inset-x-1.5 bottom-1.5 z-20 rounded-[10px] px-2 py-1 text-left bg-black/[0.62] backdrop-blur-md border border-white/20"
                    >
                      <span className="block text-[10.5px] font-semibold leading-tight text-white truncate">
                        {song.title}
                      </span>
                      <span className="block text-[9.5px] leading-tight text-white/75 truncate mt-0.5">
                        {song.artistText}
                      </span>
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export function HomePage() {
  const prefersReducedMotion = useAppReducedMotion();
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);

  const initialNavRef = useRef<{
    entryId: string;
    viewState?: HomeViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      viewState:
        entry.page === 'home'
          ? (entry.viewState as HomeViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevDualUnifiedRef = useRef<boolean>(dualPlatformUnified);

  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>(() =>
    initialViewState?.platformFilter &&
    VALID_PLATFORM_FILTERS.has(initialViewState.platformFilter)
      ? initialViewState.platformFilter
      : 'all'
  );
  const [qqFeed, setQqFeed] = useState<HomeFeed | null>(() =>
    mergeHomeFeedWithRefreshed(peekHomeCache('qq'), 'qq')
  );
  const [neteaseFeed, setNeteaseFeed] = useState<HomeFeed | null>(() =>
    mergeHomeFeedWithRefreshed(peekHomeCache('netease'), 'netease')
  );
  const [loadingMap, setLoadingMap] = useState<Record<MusicPlatform, boolean>>(
    () => ({
      qq: !peekHomeCache('qq'),
      netease: !peekHomeCache('netease'),
    })
  );

  const [fmIndex, setFmIndex] = useState(() =>
    typeof initialViewState?.fmIndex === 'number' &&
    Number.isFinite(initialViewState.fmIndex)
      ? Math.max(0, Math.floor(initialViewState.fmIndex))
      : 0
  );
  const [fmDirection, setFmDirection] = useState<1 | -1>(1);
  const [loadingTargetId, setLoadingTargetId] = useState<string | null>(null);
  const [playingPlaylistKey, setPlayingPlaylistKey] = useState<string | null>(
    null
  );
  const playingPlaylistSongKeysRef = useRef<Set<string>>(new Set());
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const [nextQueuedKey, setNextQueuedKey] = useState<string | null>(null);
  const heartPopTimerRef = useRef<number | null>(null);
  const nextQueueTimerRef = useRef<number | null>(null);
  const [refreshingMap, setRefreshingMap] = useState<
    Record<MusicPlatform, boolean>
  >({
    qq: false,
    netease: false,
  });
  const [authBannerDismissed, setAuthBannerDismissed] = useState(false);
  const [hasPendingFmCommit, setHasPendingFmCommit] = useState(false);
  const mountedRef = useRef(true);
  const feedReqSeqRef = useRef<Record<MusicPlatform, number>>({
    qq: 0,
    netease: 0,
  });
  const refreshGenRef = useRef<Record<MusicPlatform, number>>({
    qq: 0,
    netease: 0,
  });
  const quickPlayReqSeqRef = useRef(0);
  const fmCommitTimerRef = useRef<number | null>(null);
  const pendingFmTargetKeyRef = useRef<string | null>(null);
  const [refreshPages, setRefreshPages] = useState<
    Record<MusicPlatform, number>
  >(() => ({
    qq:
      initialViewState?.refreshPages?.qq ??
      homeRefreshedPlaylistsCache.qq?.page ??
      0,
    netease:
      initialViewState?.refreshPages?.netease ??
      homeRefreshedPlaylistsCache.netease?.page ??
      0,
  }));
  const seenPlaylistIdsRef = useRef<Record<MusicPlatform, string[]>>({
    qq:
      homeRefreshedPlaylistsCache.qq?.seenIds ??
      (peekHomeCache('qq')?.recommendPlaylists ?? []).map((p) => p.id),
    netease:
      homeRefreshedPlaylistsCache.netease?.seenIds ??
      (peekHomeCache('netease')?.recommendPlaylists ?? []).map((p) => p.id),
  });

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playNext = usePlayerStore((s) => s.playNext);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const openLoginModal = usePlayerStore((s) => s.openLoginModal);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  const isPlatformAuthed = useCallback(
    (p: MusicPlatform): boolean =>
      p === 'netease'
        ? isUserProfileAuthed(neteaseUserProfile)
        : isUserProfileAuthed(userProfile),
    [userProfile, neteaseUserProfile]
  );

  // O(1) liked lookup sets
  const qqLikedSet = useMemo(() => new Set(likedIds), [likedIds]);
  const neteaseLikedSet = useMemo(
    () => new Set(neteaseLikedIds),
    [neteaseLikedIds]
  );

  const isTrackLiked = useCallback(
    (song: Song | null | undefined): boolean => {
      if (!song) return false;
      return resolvePlatform(song.platform) === 'netease'
        ? neteaseLikedSet.has(song.id)
        : qqLikedSet.has(song.id);
    },
    [qqLikedSet, neteaseLikedSet]
  );

  const clearPendingFmCommit = useCallback(() => {
    if (fmCommitTimerRef.current !== null) {
      window.clearTimeout(fmCommitTimerRef.current);
      fmCommitTimerRef.current = null;
    }
    setHasPendingFmCommit(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      feedReqSeqRef.current.qq += 1;
      feedReqSeqRef.current.netease += 1;
      refreshGenRef.current.qq += 1;
      refreshGenRef.current.netease += 1;
      quickPlayReqSeqRef.current += 1;
      if (heartPopTimerRef.current !== null) {
        window.clearTimeout(heartPopTimerRef.current);
      }
      if (nextQueueTimerRef.current !== null) {
        window.clearTimeout(nextQueueTimerRef.current);
      }
      if (fmCommitTimerRef.current !== null) {
        window.clearTimeout(fmCommitTimerRef.current);
        fmCommitTimerRef.current = null;
      }
      pendingFmTargetKeyRef.current = null;
    };
  }, []);

  // Persist local view state into this history entry
  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { platformFilter, fmIndex, refreshPages },
    });
  }, [platformFilter, fmIndex, refreshPages, patchNavEntryById]);

  // Reset fast filter to 'all' ONLY when dual-platform mode is newly enabled
  useEffect(() => {
    if (prevDualUnifiedRef.current !== dualPlatformUnified) {
      prevDualUnifiedRef.current = dualPlatformUnified;
      if (dualPlatformUnified) {
        setPlatformFilter('all');
      }
    }
  }, [dualPlatformUnified]);

  const effectiveView: PlatformFilter = dualPlatformUnified
    ? platformFilter
    : activePlatform;
  const prevEffectiveViewRef = useRef<PlatformFilter>(effectiveView);
  useEffect(() => {
    if (prevEffectiveViewRef.current !== effectiveView) {
      prevEffectiveViewRef.current = effectiveView;
      clearPendingFmCommit();
      pendingFmTargetKeyRef.current = null;
      setFmDirection(1);
      setFmIndex(0);
    }
  }, [effectiveView, clearPendingFmCommit]);

  const loadPlatform = useCallback((p: MusicPlatform, force = false) => {
    const reqSeq = ++feedReqSeqRef.current[p];
    if (force) {
      refreshGenRef.current[p] += 1;
      setRefreshingMap((prev) => (prev[p] ? { ...prev, [p]: false } : prev));
      delete homeRefreshedPlaylistsCache[p];
    }
    const cached = force ? undefined : peekHomeCache(p);
    if (cached) {
      const mergedCached = mergeHomeFeedWithRefreshed(cached, p) ?? cached;
      if (p === 'qq') {
        setQqFeed((prev) =>
          isHomeFeedEqual(prev, mergedCached) ? prev : mergedCached
        );
      } else {
        setNeteaseFeed((prev) =>
          isHomeFeedEqual(prev, mergedCached) ? prev : mergedCached
        );
      }
      if (seenPlaylistIdsRef.current[p].length === 0) {
        seenPlaylistIdsRef.current[p] = (
          mergedCached.recommendPlaylists ?? []
        ).map((item) => item.id);
      }
      setLoadingMap((prev) => (prev[p] ? { ...prev, [p]: false } : prev));
    } else {
      setLoadingMap((prev) => (!prev[p] ? { ...prev, [p]: true } : prev));
    }

    catalogGetHome({ platform: p, force })
      .then((data) => {
        if (!mountedRef.current || reqSeq !== feedReqSeqRef.current[p]) return;
        const mergedData = force
          ? data
          : (mergeHomeFeedWithRefreshed(data, p) ?? data);
        if (p === 'qq') {
          setQqFeed((prev) =>
            isHomeFeedEqual(prev, mergedData) ? prev : mergedData
          );
        } else {
          setNeteaseFeed((prev) =>
            isHomeFeedEqual(prev, mergedData) ? prev : mergedData
          );
        }
        if (force || seenPlaylistIdsRef.current[p].length === 0) {
          setRefreshPages((prev) => ({ ...prev, [p]: 0 }));
          seenPlaylistIdsRef.current[p] = (
            mergedData.recommendPlaylists ?? []
          ).map((item) => item.id);
        }
        setLoadingMap((prev) => ({ ...prev, [p]: false }));
      })
      .catch(() => {
        if (!mountedRef.current || reqSeq !== feedReqSeqRef.current[p]) return;
        setLoadingMap((prev) => ({ ...prev, [p]: false }));
      });
  }, []);

  // Fetch required platform feed(s) with SWR instant paint
  useEffect(() => {
    const targetPlatforms: MusicPlatform[] = dualPlatformUnified
      ? ['qq', 'netease']
      : [activePlatform];

    targetPlatforms.forEach((p) => loadPlatform(p, false));

    const onAuthChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) {
          loadPlatform(evPlatform, true);
        }
      } else {
        targetPlatforms.forEach((p) => loadPlatform(p, true));
      }
    };
    window.addEventListener('scaiom:auth-changed', onAuthChanged);
    return () => {
      window.removeEventListener('scaiom:auth-changed', onAuthChanged);
    };
  }, [activePlatform, dualPlatformUnified, loadPlatform]);

  const greeting = useMemo(() => getTimeGreeting(), []);

  const isUnifiedAll = dualPlatformUnified && platformFilter === 'all';
  const singlePlatform: MusicPlatform =
    effectiveView === 'netease' ? 'netease' : 'qq';
  const singleFeed = singlePlatform === 'netease' ? neteaseFeed : qqFeed;
  const loading = isUnifiedAll
    ? loadingMap.qq && loadingMap.netease && !qqFeed && !neteaseFeed
    : loadingMap[singlePlatform] && !singleFeed;

  const displayNickname = useMemo(() => {
    if (effectiveView === 'netease') {
      return neteaseUserProfile?.nickname ?? userProfile?.nickname;
    }
    return userProfile?.nickname ?? neteaseUserProfile?.nickname;
  }, [effectiveView, userProfile, neteaseUserProfile]);

  const fmSongs = useMemo(() => {
    if (isUnifiedAll) {
      return interleaveSongs(qqFeed?.fmSongs ?? [], neteaseFeed?.fmSongs ?? []);
    }
    return singleFeed?.fmSongs ?? [];
  }, [isUnifiedAll, qqFeed, neteaseFeed, singleFeed]);

  const fmSongsRef = useRef<Song[]>(fmSongs);
  fmSongsRef.current = fmSongs;

  const homeNewAlbums = useMemo(() => {
    if (isUnifiedAll) {
      return interleaveAlbums(
        qqFeed?.newAlbums ?? [],
        neteaseFeed?.newAlbums ?? []
      );
    }
    return singleFeed?.newAlbums ?? [];
  }, [isUnifiedAll, qqFeed, neteaseFeed, singleFeed]);

  const missingAuthPlatforms = useMemo<MusicPlatform[]>(() => {
    const scope: MusicPlatform[] = isUnifiedAll
      ? ['qq', 'netease']
      : [singlePlatform];
    return scope.filter((p) => !isPlatformAuthed(p));
  }, [isUnifiedAll, singlePlatform, isPlatformAuthed]);

  // Bidirectional FM queue sync: when PlayerBar / shortcuts advance or rewind inside the FM queue,
  // automatically synchronize fmIndex and directional slide vector!
  const fmIndexRef = useRef<number>(fmIndex);
  fmIndexRef.current = fmIndex;
  const prevSyncedSongKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentSong || fmSongs.length === 0) return;
    // Shield UI direction & index while 140ms rapid-click debounce window is active
    if (fmCommitTimerRef.current !== null) return;

    const currentKey = getSongUniqueKey(currentSong);
    if (pendingFmTargetKeyRef.current) {
      if (currentKey === pendingFmTargetKeyRef.current) {
        pendingFmTargetKeyRef.current = null;
        prevSyncedSongKeyRef.current = currentKey;
        return;
      }
      pendingFmTargetKeyRef.current = null;
    }

    if (prevSyncedSongKeyRef.current === currentKey) return;
    prevSyncedSongKeyRef.current = currentKey;

    const matchedIdx = fmSongs.findIndex((s) => isSameTrack(s, currentSong));
    if (matchedIdx === -1) return;

    const curNorm = fmIndexRef.current % fmSongs.length;
    if (matchedIdx === curNorm) return;

    const len = fmSongs.length;
    const forwardDist = (matchedIdx - curNorm + len) % len;
    const backwardDist = (curNorm - matchedIdx + len) % len;
    setFmDirection(forwardDist <= backwardDist ? 1 : -1);
    setFmIndex(matchedIdx);
  }, [currentSong, fmSongs]);

  const normalizedFmIndex = fmSongs.length > 0 ? fmIndex % fmSongs.length : 0;
  const activeFmSong: Song | null =
    fmSongs.length > 0 ? fmSongs[normalizedFmIndex] : null;

  const isFmCurrent = useMemo(() => {
    if (!currentSong || !activeFmSong) return false;
    return isSameTrack(currentSong, activeFmSong);
  }, [currentSong, activeFmSong]);

  const isFmPlaying = (isFmCurrent || hasPendingFmCommit) && isPlaying;
  const isFmLiked = isTrackLiked(activeFmSong);

  // Real counts for dual-platform filter tabs
  const platformCounts = useMemo(() => {
    const qqCount =
      (qqFeed?.dailySongs?.length ?? 0) +
      (qqFeed?.recommendPlaylists?.length ?? 0) +
      (qqFeed?.newAlbums?.length ?? 0);
    const neCount =
      (neteaseFeed?.dailySongs?.length ?? 0) +
      (neteaseFeed?.recommendPlaylists?.length ?? 0) +
      (neteaseFeed?.newAlbums?.length ?? 0);
    return {
      all: qqCount + neCount,
      qq: qqCount,
      netease: neCount,
    };
  }, [qqFeed, neteaseFeed]);

  const handleToggleLikeWithPop = useCallback(
    (e: React.MouseEvent, song: Song, liked: boolean) => {
      e.stopPropagation();
      const songKey = getSongUniqueKey(song);
      if (!liked) {
        setPoppedHeartKey(songKey);
        if (heartPopTimerRef.current !== null) {
          window.clearTimeout(heartPopTimerRef.current);
        }
        heartPopTimerRef.current = window.setTimeout(() => {
          setPoppedHeartKey((prev) => (prev === songKey ? null : prev));
          heartPopTimerRef.current = null;
        }, 420);
      }
      void toggleLike(song);
    },
    [toggleLike]
  );

  const handlePlayNextSingle = useCallback(
    (e: React.MouseEvent, song: Song) => {
      e.stopPropagation();
      const songKey = getSongUniqueKey(song);
      playNext(song);
      setNextQueuedKey(songKey);
      if (nextQueueTimerRef.current !== null) {
        window.clearTimeout(nextQueueTimerRef.current);
      }
      nextQueueTimerRef.current = window.setTimeout(() => {
        setNextQueuedKey((prev) => (prev === songKey ? null : prev));
        nextQueueTimerRef.current = null;
      }, 1300);
    },
    [playNext]
  );

  const handleRefreshRecommendPlaylists = async (platform: MusicPlatform) => {
    if (refreshingMap[platform]) return;
    const gen = ++refreshGenRef.current[platform];
    setRefreshingMap((prev) => ({ ...prev, [platform]: true }));
    const nextPage = refreshPages[platform] + 1;
    try {
      const nextItems = await catalogRefreshRecommendPlaylists(
        nextPage,
        seenPlaylistIdsRef.current[platform],
        platform
      );
      if (!mountedRef.current || gen !== refreshGenRef.current[platform]) {
        return;
      }
      if (nextItems.length > 0) {
        setRefreshPages((prev) => ({ ...prev, [platform]: nextPage }));
        const mergedSeen = Array.from(
          new Set([
            ...seenPlaylistIdsRef.current[platform],
            ...nextItems.map((item) => item.id),
          ])
        ).slice(-60);
        seenPlaylistIdsRef.current[platform] = mergedSeen;
        homeRefreshedPlaylistsCache[platform] = {
          items: nextItems,
          page: nextPage,
          seenIds: mergedSeen,
        };
        if (platform === 'qq') {
          setQqFeed((prev) =>
            prev ? { ...prev, recommendPlaylists: nextItems } : prev
          );
        } else {
          setNeteaseFeed((prev) =>
            prev ? { ...prev, recommendPlaylists: nextItems } : prev
          );
        }
      }
    } finally {
      if (mountedRef.current && gen === refreshGenRef.current[platform]) {
        setRefreshingMap((prev) =>
          prev[platform] ? { ...prev, [platform]: false } : prev
        );
      }
    }
  };

  const scheduleFmAudioCommit = (targetIdx: number) => {
    if (fmCommitTimerRef.current !== null) {
      window.clearTimeout(fmCommitTimerRef.current);
    }
    const targetSong = fmSongs[targetIdx];
    pendingFmTargetKeyRef.current = targetSong
      ? getSongUniqueKey(targetSong)
      : null;
    setHasPendingFmCommit(true);
    fmCommitTimerRef.current = window.setTimeout(() => {
      fmCommitTimerRef.current = null;
      if (!mountedRef.current) return;
      setHasPendingFmCommit(false);
      const latestSongs = fmSongsRef.current;
      if (!latestSongs.length) {
        pendingFmTargetKeyRef.current = null;
        return;
      }
      const safeIdx =
        ((targetIdx % latestSongs.length) + latestSongs.length) %
        latestSongs.length;
      const chosen = latestSongs[safeIdx];
      pendingFmTargetKeyRef.current = chosen ? getSongUniqueKey(chosen) : null;
      playQueue(latestSongs, safeIdx);
    }, 140);
  };

  const handlePlayFm = () => {
    if (!fmSongs.length || !activeFmSong) return;
    if (fmCommitTimerRef.current !== null) {
      clearPendingFmCommit();
      pendingFmTargetKeyRef.current = getSongUniqueKey(activeFmSong);
      playQueue(fmSongs, normalizedFmIndex);
      return;
    }
    if (isFmCurrent) {
      togglePlay();
      return;
    }
    pendingFmTargetKeyRef.current = getSongUniqueKey(activeFmSong);
    playQueue(fmSongs, normalizedFmIndex);
  };

  const handlePrevFm = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!fmSongs.length) return;
    const prevIdx = (normalizedFmIndex - 1 + fmSongs.length) % fmSongs.length;
    const shouldSyncAudio = isFmCurrent || fmCommitTimerRef.current !== null;
    setFmDirection(-1);
    setFmIndex(prevIdx);
    if (shouldSyncAudio) {
      scheduleFmAudioCommit(prevIdx);
    }
  };

  const handleNextFm = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!fmSongs.length) return;
    const nextIdx = (normalizedFmIndex + 1) % fmSongs.length;
    const shouldSyncAudio = isFmCurrent || fmCommitTimerRef.current !== null;
    setFmDirection(1);
    setFmIndex(nextIdx);
    if (shouldSyncAudio) {
      scheduleFmAudioCommit(nextIdx);
    }
  };

  const handleShuffleFm = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (fmSongs.length <= 1) return;
    let randomIdx = Math.floor(Math.random() * fmSongs.length);
    if (randomIdx === normalizedFmIndex) {
      randomIdx =
        (normalizedFmIndex +
          1 +
          Math.floor(Math.random() * (fmSongs.length - 1))) %
        fmSongs.length;
    }
    const shouldSyncAudio = isFmCurrent || fmCommitTimerRef.current !== null;
    setFmDirection(1);
    setFmIndex(randomIdx);
    if (shouldSyncAudio) {
      scheduleFmAudioCommit(randomIdx);
    }
  };

  const handleSelectFmTrack = (e: React.MouseEvent, targetIdx: number) => {
    e.stopPropagation();
    if (!fmSongs.length) return;
    clearPendingFmCommit();
    const normalizedIdx =
      ((targetIdx % fmSongs.length) + fmSongs.length) % fmSongs.length;
    const len = fmSongs.length;
    const forwardDist = (normalizedIdx - normalizedFmIndex + len) % len;
    const backwardDist = (normalizedFmIndex - normalizedIdx + len) % len;
    const chosen = fmSongs[normalizedIdx];
    pendingFmTargetKeyRef.current = chosen ? getSongUniqueKey(chosen) : null;
    setFmDirection(forwardDist <= backwardDist ? 1 : -1);
    setFmIndex(normalizedIdx);
    playQueue(fmSongs, normalizedIdx);
  };

  const handleQuickPlayPlaylist = async (
    e: React.MouseEvent,
    playlist: PlaylistSummary,
    fallbackPlatform: MusicPlatform
  ) => {
    e.stopPropagation();
    const plPlatform = resolvePlatform(playlist.platform ?? fallbackPlatform);
    const busyKey = `${plPlatform}:${playlist.id}`;
    const isCurrentFromPlaylist =
      playingPlaylistKey === busyKey &&
      Boolean(
        currentSong &&
          playingPlaylistSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    if (isCurrentFromPlaylist) {
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      togglePlay();
      return;
    }

    const reqSeq = ++quickPlayReqSeqRef.current;
    setLoadingTargetId(busyKey);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: plPlatform,
      });
      if (!mountedRef.current || reqSeq !== quickPlayReqSeqRef.current) return;
      if (detail.songs.length > 0) {
        setPlayingPlaylistKey(busyKey);
        playingPlaylistSongKeysRef.current = new Set(
          detail.songs.map((s) => getSongUniqueKey(s))
        );
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current && reqSeq === quickPlayReqSeqRef.current) {
        setLoadingTargetId((prev) => (prev === busyKey ? null : prev));
      }
    }
  };

  const handleQuickPlayAlbum = async (
    e: React.MouseEvent,
    album: AlbumSummary,
    fallbackPlatform: MusicPlatform
  ) => {
    e.stopPropagation();
    const albPlatform = resolvePlatform(album.platform ?? fallbackPlatform);
    if (isAlbumCurrentlyPlaying(album, currentSong, albPlatform)) {
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      togglePlay();
      return;
    }
    if (album.songs && album.songs.length > 0) {
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      setPlayingPlaylistKey(null);
      playingPlaylistSongKeysRef.current.clear();
      playQueue(album.songs, 0);
      return;
    }
    const targetKey = `album:${album.mid || album.id}`;
    const busyKey = `${albPlatform}:${targetKey}`;
    const reqSeq = ++quickPlayReqSeqRef.current;
    setLoadingTargetId(busyKey);
    try {
      const detail = await catalogGetPlaylist(targetKey, {
        platform: albPlatform,
      });
      if (!mountedRef.current || reqSeq !== quickPlayReqSeqRef.current) return;
      if (detail.songs.length > 0) {
        setPlayingPlaylistKey(null);
        playingPlaylistSongKeysRef.current.clear();
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current && reqSeq === quickPlayReqSeqRef.current) {
        setLoadingTargetId((prev) => (prev === busyKey ? null : prev));
      }
    }
  };

  const upcomingFmTracks = useMemo(() => {
    if (fmSongs.length <= 1) return [];
    const count = Math.min(4, fmSongs.length - 1);
    return Array.from({ length: count }, (_, offset) => {
      const idx = (normalizedFmIndex + offset + 1) % fmSongs.length;
      return { idx, song: fmSongs[idx] };
    });
  }, [fmSongs, normalizedFmIndex]);

  const nextFmPreview = upcomingFmTracks[0] ?? null;
  const fmAccent = activeFmSong?.accentColor ?? '#6859a8';

  // Preheat current + upcoming FM covers via Image.decode() for 0ms flicker-free switching
  useEffect(() => {
    if (fmSongs.length === 0) return;
    const len = fmSongs.length;
    const urls = [
      fmSongs[normalizedFmIndex]?.coverUrl,
      fmSongs[(normalizedFmIndex + 1) % len]?.coverUrl,
      fmSongs[(normalizedFmIndex + 2) % len]?.coverUrl,
      fmSongs[(normalizedFmIndex + 3) % len]?.coverUrl,
      fmSongs[(normalizedFmIndex + 4) % len]?.coverUrl,
      fmSongs[(normalizedFmIndex - 1 + len) % len]?.coverUrl,
    ];
    preheatDisplayImages(urls);
  }, [fmSongs, normalizedFmIndex]);

  // Decode-gated double buffer for FM focal cover: holds previous decoded bitmap
  // until the incoming cover is decoded (260ms max fallback), eliminating gray flashes
  const [committedFm, setCommittedFm] = useState<CommittedFmCover | null>(() =>
    activeFmSong
      ? {
          id: `${getSongUniqueKey(activeFmSong)}-${normalizedFmIndex}`,
          url: activeFmSong.coverUrl,
          title: activeFmSong.title,
          accent: activeFmSong.accentColor ?? '#6859a8',
          direction: fmDirection,
        }
      : null
  );
  const fmDecodeSeqRef = useRef(0);

  useEffect(() => {
    const seq = ++fmDecodeSeqRef.current;
    if (!activeFmSong) {
      setCommittedFm(null);
      return;
    }
    const nextCover: CommittedFmCover = {
      id: `${getSongUniqueKey(activeFmSong)}-${normalizedFmIndex}`,
      url: activeFmSong.coverUrl,
      title: activeFmSong.title,
      accent: activeFmSong.accentColor ?? '#6859a8',
      direction: fmDirection,
    };

    if (isDisplayImageDecoded(nextCover.url)) {
      setCommittedFm((prev) =>
        prev?.id === nextCover.id && prev.url === nextCover.url
          ? prev
          : nextCover
      );
      return;
    }

    let cancelled = false;
    void waitForDisplayImageReady(nextCover.url, 260).then(() => {
      if (cancelled || seq !== fmDecodeSeqRef.current) return;
      setCommittedFm(nextCover);
    });
    return () => {
      cancelled = true;
    };
  }, [activeFmSong, normalizedFmIndex, fmDirection]);

  const fmCoverVariants = useMemo(
    () => ({
      enter: (dir: 1 | -1) =>
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, x: dir * 24, scale: 0.96, filter: 'blur(2px)' },
      center: { opacity: 1, x: 0, scale: 1, filter: 'blur(0px)' },
      exit: (dir: 1 | -1) =>
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, x: -dir * 18, scale: 0.97 },
    }),
    [prefersReducedMotion]
  );

  const fmCoverTransition = prefersReducedMotion
    ? { duration: 0.1 }
    : { duration: 0.22, ease: EASE_OUT_CUBIC };

  const fmMetaVariants = useMemo(
    () => ({
      enter: (dir: 1 | -1) =>
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, x: dir * 18 },
      center: { opacity: 1, x: 0 },
      exit: (dir: 1 | -1) =>
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, x: -dir * 14 },
    }),
    [prefersReducedMotion]
  );

  const fmTransition = prefersReducedMotion
    ? { duration: 0.1 }
    : { type: 'spring' as const, stiffness: 360, damping: 30, mass: 0.85 };

  const renderFmCard = (showSourceBadge: boolean, wideBanner = false) => {
    const activeFmPlatform = activeFmSong
      ? resolvePlatform(
          activeFmSong.platform ?? (isUnifiedAll ? undefined : singlePlatform)
        )
      : singlePlatform;
    const activeFmKey = activeFmSong ? getSongUniqueKey(activeFmSong) : '';
    const isActiveFmNextQueued = activeFmKey && nextQueuedKey === activeFmKey;
    const fmBackdropUrl = committedFm?.url || activeFmSong?.coverUrl || '';
    const visibleUpcomingTracks = wideBanner
      ? upcomingFmTracks.slice(0, 4)
      : upcomingFmTracks.slice(0, 3);
    const hasWideRightDeck = wideBanner && visibleUpcomingTracks.length > 0;
    const queueIndexText =
      fmSongs.length > 0
        ? `${String(normalizedFmIndex + 1).padStart(2, '0')} / ${String(
            fmSongs.length
          ).padStart(2, '0')}`
        : '';
    const playCtaLabel = isFmPlaying
      ? '漫游中'
      : isFmCurrent
        ? '继续漫游'
        : '漫游播放';

    const fmVinylTranslateClass = prefersReducedMotion
      ? 'translate-x-0'
      : isFmPlaying
        ? 'translate-x-[4px] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-[6px]'
        : 'translate-x-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-[4px]';

    const coverBlock = (
      <div
        className={`relative z-10 shrink-0 ${
          wideBanner
            ? 'pl-1.5 pr-[18px] sm:pr-[22px] xl:pr-[20px] 2xl:pr-[24px] py-1'
            : 'pl-1 pr-[14px] sm:pr-[16px] 2xl:pr-[18px] py-1'
        }`}
      >
        <div
          className={`relative ${
            wideBanner
              ? 'w-[124px] h-[124px] sm:w-[140px] sm:h-[140px] xl:w-[132px] xl:h-[132px] 2xl:w-[146px] 2xl:h-[146px]'
              : 'w-[122px] h-[122px] sm:w-[136px] sm:h-[136px] xl:w-[128px] xl:h-[128px] 2xl:w-[156px] 2xl:h-[156px]'
          }`}
        >
          {/* Subtle stacked next-track card tucked behind left edge so it never clashes with right vinyl */}
          {nextFmPreview && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-[18px] overflow-hidden bg-[var(--glass-bg)] opacity-45 -translate-x-1.5 translate-y-1.5 scale-[0.94] -rotate-[3deg] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)]"
              style={{ outline: '1px solid transparent' }}
            >
              <DecodedCoverImg
                src={nextFmPreview.song.coverUrl}
                alt=""
                loading="eager"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                style={COVER_OPTICAL_HAIRLINE_STYLE}
              />
            </div>
          )}

          {/* Peeking Vinyl Disc on right edge of cover sleeve */}
          {activeFmSong && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${
                wideBanner
                  ? '-right-[18px] sm:-right-[21px] xl:-right-[19px] 2xl:-right-[22px] w-[112px] h-[112px] sm:w-[126px] sm:h-[126px] xl:w-[118px] xl:h-[118px] 2xl:w-[132px] 2xl:h-[132px]'
                  : '-right-[14px] sm:-right-[16px] 2xl:-right-[18px] w-[110px] h-[110px] sm:w-[122px] sm:h-[122px] xl:w-[114px] xl:h-[114px] 2xl:w-[140px] 2xl:h-[140px]'
              } rounded-full overflow-hidden [isolation:isolate] [backface-visibility:hidden] transition-transform duration-[460ms] ease-[cubic-bezier(0.19,1,0.22,1)] ${fmVinylTranslateClass}`}
              style={{
                boxShadow: isFmCurrent
                  ? `0 10px 24px rgba(0, 0, 0, 0.44), 0 0 14px -4px var(--accent-glow)`
                  : '0 8px 20px rgba(0, 0, 0, 0.36)',
              }}
            >
              <div
                className={`relative w-full h-full rounded-full ${
                  isFmCurrent && !prefersReducedMotion
                    ? isFmPlaying
                      ? 'album-vinyl-spin'
                      : 'album-vinyl-spin album-vinyl-spin-paused'
                    : ''
                }`}
                style={{
                  background:
                    'radial-gradient(circle, #0b0c10 0%, #111217 44%, #0c0d11 45%, #12141a 100%)',
                }}
              >
                <span
                  className="pointer-events-none absolute inset-0 rounded-full"
                  style={FM_VINYL_MICRO_GROOVES_STYLE}
                />
                <span
                  className="pointer-events-none absolute inset-0 rounded-full"
                  style={FM_VINYL_DEAD_WAX_STYLE}
                />
                <span
                  className="pointer-events-none absolute inset-0 rounded-full"
                  style={FM_VINYL_GROOVE_MOD_STYLE}
                />
                {/* Album-accent center core label */}
                <span
                  className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[34%] h-[34%] rounded-full overflow-hidden flex items-center justify-center"
                  style={{
                    backgroundColor: fmAccent,
                    backgroundImage:
                      'radial-gradient(circle at 36% 32%, rgba(255, 255, 255, 0.24) 0%, transparent 58%, rgba(8, 10, 15, 0.36) 100%)',
                    boxShadow:
                      'inset 0 0 0 2px rgba(0, 0, 0, 0.28), inset 0 0 0 3px rgba(255, 255, 255, 0.16)',
                  }}
                >
                  {fmBackdropUrl && (
                    <img
                      src={fmBackdropUrl}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="pointer-events-none absolute inset-0 w-full h-full object-cover opacity-70 saturate-[0.9]"
                    />
                  )}
                  <span className="relative z-10 w-2 h-2 rounded-full bg-[#090b10] shadow-[0_0_0_1px_rgba(255,255,255,0.3)]" />
                </span>
              </div>
              <span
                className="pointer-events-none absolute inset-0 rounded-full"
                style={FM_VINYL_BUTTERFLY_STYLE}
              />
              <span
                className="pointer-events-none absolute inset-0 rounded-full"
                style={FM_VINYL_RIM_BEVEL_STYLE}
              />
              <span
                className="pointer-events-none absolute inset-0 rounded-full"
                style={FM_VINYL_LEFT_OCCLUSION_STYLE}
              />
            </div>
          )}

          {/* Primary Decode-Gated Square Cover Sleeve */}
          <div
            className="relative z-10 w-full h-full rounded-[18px] overflow-hidden bg-[var(--bg-base)] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)] transition-transform duration-300 ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.025]"
            style={{
              backgroundImage: `radial-gradient(circle at 32% 28%, color-mix(in srgb, ${fmAccent} 28%, transparent), transparent 72%)`,
              boxShadow: `0 18px 36px -10px ${fmAccent}80, 0 8px 18px rgba(0, 0, 0, 0.22)`,
            }}
          >
            <AnimatePresence
              mode="popLayout"
              custom={committedFm?.direction ?? fmDirection}
              initial={false}
            >
              {committedFm ? (
                <motion.div
                  key={committedFm.id}
                  custom={committedFm.direction}
                  variants={fmCoverVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={fmCoverTransition}
                  className="absolute inset-0"
                >
                  <DecodedCoverImg
                    src={committedFm.url}
                    alt={committedFm.title}
                    loading="eager"
                    fallbackIcon="radio"
                  />
                </motion.div>
              ) : (
                <div
                  key="fm-empty"
                  className="w-full h-full flex items-center justify-center bg-[var(--glass-bg)]"
                >
                  <Radio
                    className="w-8 h-8 text-[var(--text-tertiary)]"
                    strokeWidth={1.75}
                  />
                </div>
              )}
            </AnimatePresence>

            {/* Dual-theme inset optical hairline + active accent rim */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
              style={
                isFmCurrent
                  ? COVER_ACTIVE_HAIRLINE_STYLE
                  : COVER_OPTICAL_HAIRLINE_STYLE
              }
            />
          </div>
        </div>
      </div>
    );

    const primaryMetadataAndControls = (
      <div className="relative z-10 flex-1 min-w-0 flex flex-col justify-between self-stretch gap-3 py-0.5">
        {/* Top Bar: Radio Pill + Badges (Left) | Queue Counter Pill (Right) */}
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium tracking-[0.04em] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)] shrink-0">
                <Radio
                  className="w-3 h-3 text-[var(--accent)]"
                  strokeWidth={1.75}
                />
                {showSourceBadge ? '双源私人漫游 FM' : '私人漫游 FM'}
              </span>
              {showSourceBadge && activeFmSong && (
                <PlatformBadge platform={activeFmPlatform} size="sm" />
              )}
              {activeFmSong && <TrackQualityBadges song={activeFmSong} />}
              {isFmPlaying && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] font-medium shrink-0">
                  <PlayingEqBars size="xs" />
                  <span>LIVE</span>
                </span>
              )}
            </div>

            {queueIndexText && (
              <span className="shrink-0 px-2.5 py-0.5 rounded-full bg-[var(--glass-bg-inset)] border border-[var(--glass-border)] font-mono tabular-nums text-[11px] font-medium text-[var(--text-tertiary)]">
                {queueIndexText}
              </span>
            )}
          </div>

          {/* Track Title + Artist / Album */}
          <div className="relative pt-0.5 overflow-hidden">
            <AnimatePresence
              mode="popLayout"
              custom={fmDirection}
              initial={false}
            >
              <motion.div
                key={`${activeFmKey || 'none'}-${normalizedFmIndex}`}
                custom={fmDirection}
                variants={fmMetaVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={fmTransition}
              >
                <h2
                  className={`${
                    wideBanner
                      ? 'text-[21px] sm:text-[23px] 2xl:text-[25px]'
                      : 'text-[20px] sm:text-[22px] 2xl:text-[24px]'
                  } font-semibold tracking-[-0.02em] leading-[1.24] text-[var(--text-primary)] min-w-0`}
                >
                  <TextMarquee
                    resetKey={`${activeFmKey || 'none'}-${normalizedFmIndex}`}
                    fadeWidth={16}
                    speedPxPerSec={24}
                    pauseMs={2400}
                  >
                    <span>{activeFmSong?.title ?? '私人漫游'}</span>
                  </TextMarquee>
                </h2>
                <div className="flex items-center gap-1.5 min-w-0 text-[13px] sm:text-[13.5px] text-[var(--text-secondary)] mt-0.5">
                  {activeFmSong ? (
                    <>
                      <div className="min-w-0 max-w-[58%] truncate shrink">
                        <ArtistLinks
                          artists={activeFmSong.artists}
                          artistText={activeFmSong.artistText}
                          platform={activeFmPlatform}
                          maxVisible={2}
                          overflowBadgeClassName="bg-[var(--glass-bg-hover)] hover:bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          className="text-[13px] sm:text-[13.5px] text-[var(--text-secondary)]"
                        />
                      </div>
                      {activeFmSong.album.name && (
                        <>
                          <span className="opacity-50 shrink-0">·</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (activeFmSong.album.mid) {
                                openPlaylist(
                                  `album:${activeFmSong.album.mid}`,
                                  activeFmPlatform
                                );
                              } else if (activeFmSong.album.id > 0) {
                                openPlaylist(
                                  `album:${activeFmSong.album.id}`,
                                  activeFmPlatform
                                );
                              }
                            }}
                            className="min-w-0 flex-1 truncate text-left hover:text-[var(--text-primary)] hover:underline underline-offset-2 transition-colors"
                          >
                            {activeFmSong.album.name}
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <span className="truncate">
                      {missingAuthPlatforms.length > 0
                        ? '连接音乐账号后，实时漫游贴合你红心口味的私人电台'
                        : '暂未获取到漫游曲目，稍后可刷新重试'}
                    </span>
                  )}
                </div>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        {/* Full-Width Lightweight Roaming Timeline Rail (Both Idle & Active States) */}
        {activeFmSong && (
          <FmProgressRail
            song={activeFmSong}
            isFmCurrent={isFmCurrent}
            isFmPlaying={isFmPlaying}
            accentColor={fmAccent}
            showSourceBadge={showSourceBadge}
            onOpenLyrics={() => setLyricsOpen(true)}
          />
        )}

        {/* Bottom Balanced Action Bar: Primary Playback Group (Left) | Quick Actions (Right) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-1.5 2xl:gap-2 shrink-0">
            <button
              type="button"
              aria-label="上一首漫游歌曲"
              title="上一首漫游"
              onClick={handlePrevFm}
              disabled={fmSongs.length <= 1}
              className="glass-button w-8 h-8 2xl:w-9 2xl:h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 disabled:opacity-35"
            >
              <SkipBack className="w-4 h-4" strokeWidth={1.8} />
            </button>

            <button
              type="button"
              disabled={!activeFmSong}
              aria-label={isFmPlaying ? '暂停私人漫游' : '播放私人漫游'}
              onClick={(e) => {
                e.stopPropagation();
                handlePlayFm();
              }}
              className={`btn-press inline-flex items-center justify-center gap-1.5 ${
                wideBanner
                  ? 'h-8 sm:h-9 2xl:h-10 px-3 sm:px-3.5 2xl:px-4 text-[12.5px] 2xl:text-[13px]'
                  : 'h-8 sm:h-9 2xl:h-10 px-3 sm:px-3.5 text-[12.5px]'
              } rounded-full font-medium text-white shadow-lg shrink-0 disabled:opacity-40 disabled:pointer-events-none`}
              style={{
                background: `linear-gradient(135deg, ${fmAccent}ee 0%, var(--accent) 100%)`,
                boxShadow: `0 10px 26px -6px ${fmAccent}84`,
                textShadow: '0 1px 2px rgba(0, 0, 0, 0.22)',
              }}
            >
              {isFmPlaying ? (
                <Pause className="w-3.5 h-3.5 fill-current shrink-0" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px] shrink-0" />
              )}
              <span>{playCtaLabel}</span>
            </button>

            <button
              type="button"
              aria-label="切换下一首漫游歌曲"
              onClick={handleNextFm}
              disabled={fmSongs.length <= 1}
              className="glass-button w-8 h-8 2xl:w-9 2xl:h-9 rounded-full flex items-center justify-center text-[var(--text-primary)] shrink-0 disabled:opacity-35"
              title="下一首漫游"
            >
              <SkipForward className="w-4 h-4" strokeWidth={1.8} />
            </button>
          </div>

          <div className="flex items-center gap-1 2xl:gap-1.5 shrink-0">
            {activeFmSong ? (
              <>
                <button
                  type="button"
                  aria-label={isFmLiked ? '取消红心' : '加入我喜欢'}
                  onClick={(e) =>
                    handleToggleLikeWithPop(e, activeFmSong, isFmLiked)
                  }
                  className={`glass-button w-8 h-8 2xl:w-9 2xl:h-9 rounded-full flex items-center justify-center shrink-0 ${
                    isFmLiked
                      ? 'text-[var(--heart-red)] border-[var(--tone-err-border)] bg-[var(--tone-err-bg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                  title={isFmLiked ? '已喜欢' : '喜欢这首歌'}
                >
                  <Heart
                    strokeWidth={1.8}
                    className={`w-4 h-4 ${isFmLiked ? 'fill-current' : ''} ${
                      poppedHeartKey === activeFmKey ? 'heart-pop' : ''
                    }`}
                  />
                </button>
                <button
                  type="button"
                  aria-label={`下一首播放 ${activeFmSong.title}`}
                  title="下一首插播"
                  onClick={(e) => handlePlayNextSingle(e, activeFmSong)}
                  className={`glass-button w-8 h-8 2xl:w-9 2xl:h-9 rounded-full flex items-center justify-center shrink-0 ${
                    isActiveFmNextQueued
                      ? 'text-[var(--tone-ok-fg)] border-[var(--tone-ok-border)] bg-[var(--tone-ok-bg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {isActiveFmNextQueued ? (
                    <Check
                      className={`w-4 h-4 icon-confirm-pop ${
                        prefersReducedMotion
                          ? ''
                          : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                      }`}
                      strokeWidth={1.8}
                    />
                  ) : (
                    <ListStart className="w-4 h-4" strokeWidth={1.8} />
                  )}
                </button>
                {fmSongs.length > 2 && (
                  <button
                    type="button"
                    aria-label="随机换一首漫游歌曲"
                    title="随机换曲"
                    onClick={handleShuffleFm}
                    className="glass-button w-8 h-8 2xl:w-9 2xl:h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
                  >
                    <Shuffle className="w-3.5 h-3.5" strokeWidth={1.8} />
                  </button>
                )}
</>
            ) : missingAuthPlatforms.length > 0 ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openLoginModal(missingAuthPlatforms[0]);
                }}
                className="glass-pill btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <LogIn
                  className="w-3.5 h-3.5 text-[var(--accent)]"
                  strokeWidth={1.75}
                />
                <span>连接账号</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );

    return (
      <div
        role="button"
        tabIndex={activeFmSong ? 0 : -1}
        aria-disabled={!activeFmSong}
        data-context-song={
          activeFmSong
            ? serializeContextSong(activeFmSong, activeFmPlatform)
            : undefined
        }
        onClick={activeFmSong ? handlePlayFm : undefined}
        onKeyDown={(e) => {
          if (!activeFmSong || e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handlePlayFm();
          }
        }}
        className={`group glass-card relative rounded-3xl ${
          activeFmSong ? 'glass-card-interactive cursor-pointer' : ''
        } ${
          wideBanner
            ? 'min-h-[212px] p-6 2xl:p-7'
            : 'min-h-[244px] 2xl:min-h-[280px] p-6 2xl:p-7'
        } overflow-hidden flex items-center`}
      >
        {fmBackdropUrl && (
          <img
            src={fmBackdropUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-125 blur-3xl opacity-[0.22] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.31]"
          />
        )}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background: wideBanner
              ? `radial-gradient(circle at 20% 34%, ${fmAccent}2e 0%, transparent 56%), radial-gradient(circle at 86% 24%, ${fmAccent}24 0%, transparent 58%)`
              : `radial-gradient(circle at 82% 24%, ${fmAccent}34 0%, transparent 65%)`,
          }}
        />

        {wideBanner ? (
          <div
            className={`relative z-10 w-full ${
              hasWideRightDeck
                ? 'grid grid-cols-1 xl:grid-cols-2 gap-y-5 xl:gap-y-0 xl:gap-x-0 items-center'
                : 'flex items-center'
            }`}
          >
            {/* Left 50% Cabin: Primary Roaming Radio Deck */}
            <div
              className={`flex items-center gap-4 2xl:gap-5 min-w-0 self-stretch ${
                hasWideRightDeck ? 'xl:pr-6 2xl:pr-7' : 'w-full'
              }`}
            >
              {coverBlock}
              {primaryMetadataAndControls}
            </div>

            {/* Right 50% Cabin: Upcoming 2×2 Four-Track Glass Matrix */}
            {hasWideRightDeck && (
              <div className="flex flex-col justify-between gap-2.5 min-w-0 self-stretch pt-4 xl:pt-0 border-t xl:border-t-0 xl:border-l border-[var(--glass-border)] xl:pl-6 2xl:pl-7">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[12px] font-semibold tracking-[0.02em] text-[var(--text-primary)]">
                      即将漫游
                    </span>
                    <span className="text-[10px] font-mono font-medium tracking-[0.12em] uppercase text-[var(--text-tertiary)]">
                      NEXT UP
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums truncate">
                    点击切歌 · 悬停插播
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 my-auto">
                  {visibleUpcomingTracks.map(({ idx, song }) => {
                    const songKey = getSongUniqueKey(song);
                    const songPlatform = resolvePlatform(
                      song.platform ??
                        (isUnifiedAll ? undefined : singlePlatform)
                    );
                    const liked = isTrackLiked(song);
                    const isNextAdded = nextQueuedKey === songKey;
                    return (
                      <div
                        key={`${songKey}-${idx}`}
                        role="button"
                        tabIndex={0}
                        data-context-song={serializeContextSong(
                          song,
                          songPlatform
                        )}
                        onClick={(e) => handleSelectFmTrack(e, idx)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectFmTrack(
                              e as unknown as React.MouseEvent,
                              idx
                            );
                          }
                        }}
                        className="group/fm btn-press relative w-full flex items-center gap-2.5 p-2.5 rounded-[14px] text-left bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] hover:border-[var(--glass-border-strong)] cursor-pointer min-w-0"
                      >
                        {/* 44×44 Rounded Cover with Hover Play Micro-Icon */}
                        <div className="relative w-11 h-11 rounded-[10px] overflow-hidden shrink-0 bg-[var(--glass-bg-inset)] [isolation:isolate]">
                          <DecodedCoverImg
                            src={song.coverUrl}
                            alt={song.title}
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                            style={COVER_OPTICAL_HAIRLINE_STYLE}
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/45 opacity-0 transition-opacity duration-150 group-hover/fm:opacity-100 group-focus-within/fm:opacity-100"
                          >
                            <Play className="w-3.5 h-3.5 text-white fill-current translate-x-[0.5px]" />
                          </span>
                        </div>

                        {/* Middle Track Metadata */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-[12.5px] font-medium leading-snug text-[var(--text-primary)] truncate">
                              {song.title}
                            </p>
                            {showSourceBadge && (
                              <PlatformBadge platform={songPlatform} />
                            )}
                          </div>
                          <p className="text-[11px] leading-snug text-[var(--text-tertiary)] truncate mt-0.5">
                            {song.artistText}
                          </p>
                        </div>

                        {/* Right Slot: Resting Duration -> Smooth Hover Swap to Quick Actions */}
                        <div className="shrink-0 flex items-center justify-end pl-1">
                          <span
                            className={`inline-flex items-center gap-1 font-mono tabular-nums text-[11px] text-[var(--text-tertiary)] transition-opacity duration-150 ${
                              isNextAdded
                                ? 'opacity-0'
                                : 'opacity-100 group-hover/fm:opacity-0 group-focus-within/fm:opacity-0'
                            }`}
                          >
                            {liked && (
                              <Heart
                                strokeWidth={2}
                                className="w-2.5 h-2.5 fill-current text-[var(--heart-red)] shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            <span>{formatFmDuration(song.durationMs)}</span>
                          </span>
                        </div>

                        {/* Hover/Focus Floating Quick Action Pill (zero layout reflow, no nested backdrop-filter halo) */}
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className={`absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5 p-0.5 rounded-full bg-[var(--glass-popover-bg)] border border-[var(--glass-border-strong)] shadow-sm transition-opacity duration-150 ${
                            isNextAdded
                              ? 'opacity-100 pointer-events-auto'
                              : 'opacity-0 pointer-events-none group-hover/fm:opacity-100 group-hover/fm:pointer-events-auto group-focus-within/fm:opacity-100 group-focus-within/fm:pointer-events-auto'
                          }`}
                        >
                          <button
                            type="button"
                            aria-label={liked ? '取消红心' : '喜欢'}
                            title={liked ? '取消红心' : '喜欢'}
                            onClick={(e) =>
                              handleToggleLikeWithPop(e, song, liked)
                            }
                            className={`btn-press w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                              liked
                                ? 'text-[var(--heart-red)] bg-[var(--tone-err-bg)]'
                                : 'text-[var(--text-secondary)] hover:text-[var(--heart-red)] hover:bg-[var(--glass-bg-hover)]'
                            }`}
                          >
                            <Heart
                              strokeWidth={1.75}
                              className={`w-3.5 h-3.5 ${
                                liked ? 'fill-current' : ''
                              } ${poppedHeartKey === songKey ? 'heart-pop' : ''}`}
                            />
                          </button>
                          <button
                            type="button"
                            aria-label={`下一首播放 ${song.title}`}
                            title="下一首播放"
                            onClick={(e) => handlePlayNextSingle(e, song)}
                            className={`btn-press w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                              isNextAdded
                                ? 'text-[var(--tone-ok-fg)] bg-[var(--tone-ok-bg)]'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]'
                            }`}
                          >
                            {isNextAdded ? (
                              <Check
                                className={`w-3.5 h-3.5 icon-confirm-pop ${
                                  prefersReducedMotion
                                    ? ''
                                    : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                                }`}
                                strokeWidth={1.85}
                              />
                            ) : (
                              <ListStart
                                className="w-3.5 h-3.5"
                                strokeWidth={1.75}
                              />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Single-Platform Compact FM Card */
          <div className="relative z-10 w-full flex items-center gap-4 sm:gap-5 2xl:gap-6">
            {coverBlock}
            {primaryMetadataAndControls}

            {/* Single-Platform Ultrawide 3-Track Upcoming Column */}
            {visibleUpcomingTracks.length > 0 && (
              <div className="relative z-10 hidden min-[1800px]:flex w-[248px] min-[2100px]:w-[288px] flex-col justify-between self-stretch shrink-0 pl-5 border-l border-[var(--glass-border)] py-0.5">
                <span className="text-[11px] font-medium tracking-[0.02em] text-[var(--text-tertiary)]">
                  即将漫游
                </span>
                <div className="space-y-2 my-auto">
                  {visibleUpcomingTracks.map(({ idx, song }) => {
                    const songKey = getSongUniqueKey(song);
                    const songPlatform = resolvePlatform(
                      song.platform ?? singlePlatform
                    );
                    const liked = isTrackLiked(song);
                    const isNextAdded = nextQueuedKey === songKey;
                    return (
                      <div
                        key={`${songKey}-${idx}`}
                        role="button"
                        tabIndex={0}
                        data-context-song={serializeContextSong(
                          song,
                          songPlatform
                        )}
                        onClick={(e) => handleSelectFmTrack(e, idx)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectFmTrack(
                              e as unknown as React.MouseEvent,
                              idx
                            );
                          }
                        }}
                        className="group/fm btn-press w-full flex items-center gap-2 rounded-[14px] p-1.5 pr-2.5 text-left bg-[var(--glass-bg-inset,rgba(255,255,255,0.05))] border border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--glass-border-strong)] cursor-pointer"
                      >
                        <div className="relative w-9 h-9 rounded-[8px] overflow-hidden shrink-0 bg-[var(--glass-bg)] [isolation:isolate]">
                          <DecodedCoverImg
                            src={song.coverUrl}
                            alt={song.title}
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                            style={COVER_OPTICAL_HAIRLINE_STYLE}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                            {song.title}
                          </p>
                          <p className="text-[11px] text-[var(--text-tertiary)] truncate">
                            {song.artistText}
                          </p>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            aria-label={liked ? '取消红心' : '喜欢'}
                            title={liked ? '取消红心' : '喜欢'}
                            onClick={(e) =>
                              handleToggleLikeWithPop(e, song, liked)
                            }
                            className={`btn-press w-6 h-6 rounded-full flex items-center justify-center ${
                              liked
                                ? 'opacity-100 text-[var(--heart-red)]'
                                : 'opacity-0 group-hover/fm:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--heart-red)]'
                            }`}
                          >
                            <Heart
                              strokeWidth={1.75}
                              className={`w-3.5 h-3.5 ${
                                liked ? 'fill-current' : ''
                              } ${poppedHeartKey === songKey ? 'heart-pop' : ''}`}
                            />
                          </button>
                          <button
                            type="button"
                            aria-label={`下一首播放 ${song.title}`}
                            title="下一首播放"
                            onClick={(e) => handlePlayNextSingle(e, song)}
                            className={`btn-press w-6 h-6 rounded-full flex items-center justify-center ${
                              isNextAdded
                                ? 'opacity-100 text-[var(--tone-ok-fg)] bg-[var(--tone-ok-bg)]'
                                : 'opacity-0 group-hover/fm:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                            }`}
                          >
                            {isNextAdded ? (
                              <Check
                                className={`w-3.5 h-3.5 icon-confirm-pop ${
                                  prefersReducedMotion
                                    ? ''
                                    : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                                }`}
                                strokeWidth={1.75}
                              />
                            ) : (
                              <ListStart
                                className="w-3.5 h-3.5"
                                strokeWidth={1.75}
                              />
                            )}
                          </button>
</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderPlaylistSection = (
    platform: MusicPlatform,
    playlists: PlaylistSummary[],
    title: string,
    showSourceBadge: boolean,
    isLoadingPlatform: boolean
  ) => {
    const isRefreshingThis = refreshingMap[platform];
    const batchPage = refreshPages[platform];

    return (
      <section
        key={`recommend-${platform}`}
        aria-label={title}
        className="space-y-4"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <h2 className="text-[20px] sm:text-[22px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
              {title}
            </h2>
            {showSourceBadge && <PlatformBadge platform={platform} size="sm" />}
          </div>

          <button
            type="button"
            aria-label={`换一批${title}`}
            title={`换一批${title}`}
            disabled={
              isLoadingPlatform || isRefreshingThis || playlists.length === 0
            }
            onClick={() => void handleRefreshRecommendPlaylists(platform)}
            className="glass-button btn-press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            <RefreshCw
              strokeWidth={1.75}
              className={`w-3.5 h-3.5 ${isRefreshingThis ? 'animate-spin' : ''}`}
            />
            <span>{isRefreshingThis ? '刷新中' : '换一批'}</span>
          </button>
        </div>

        {!isLoadingPlatform && playlists.length === 0 ? (
          <div className="glass-card rounded-3xl px-6 py-10 flex flex-col items-center justify-center text-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[var(--glass-bg-hover)] border border-[var(--glass-border-strong)] flex items-center justify-center text-[var(--text-tertiary)]">
              <Disc3 className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <div className="space-y-1 max-w-md">
              <p className="text-[14.5px] font-medium text-[var(--text-primary)]">
                暂未获取到{platform === 'netease' ? '网易云音乐' : 'QQ 音乐'}推荐歌单
              </p>
              <p className="text-xs text-[var(--text-tertiary)] leading-relaxed">
                可能是当前网络连接波动或服务响应超时，可随时重新拉取最新精选歌单
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={isLoadingPlatform}
                onClick={() => loadPlatform(platform, true)}
                className="glass-button btn-press inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-xs font-medium text-[var(--text-primary)]"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>重新获取</span>
              </button>
              {!isPlatformAuthed(platform) && (
                <button
                  type="button"
                  onClick={() => openLoginModal(platform)}
                  className="glass-pill btn-press inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <LogIn className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                  <span>连接账号</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <motion.div
            key={`playlist-batch-${platform}-${batchPage}`}
            initial={
              batchPage > 0 && !prefersReducedMotion
                ? { opacity: 0.34, y: 4 }
                : false
            }
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: prefersReducedMotion ? 0 : 0.18,
              ease: EASE_OUT_CUBIC,
            }}
            className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5"
          >
            {isLoadingPlatform && playlists.length === 0
              ? Array.from({ length: 7 }).map((_, i) => (
                  <div key={i} className="space-y-3">
                    <div
                      className="aspect-square rounded-2xl border border-[var(--glass-border)] glass-skeleton"
                      style={skStyle(i)}
                    />
                    <div
                      className="h-4 w-3/4 rounded-lg glass-skeleton"
                      style={skStyle(i + 1)}
                    />
                    <div
                      className="h-3 w-1/2 rounded-lg glass-skeleton"
                      style={skStyle(i + 2)}
                    />
                  </div>
                ))
              : playlists.slice(0, 14).map((playlist) => {
                  const plPlatform = resolvePlatform(
                    playlist.platform ?? platform
                  );
                  const busyKey = `${plPlatform}:${playlist.id}`;
                  const isBusy = loadingTargetId === busyKey;
                  const isCurrentPlaylist =
                    playingPlaylistKey === busyKey &&
                    Boolean(
                      currentSong &&
                        playingPlaylistSongKeysRef.current.has(
                          getSongUniqueKey(currentSong)
                        )
                    );
                  const isThisPlaylistPlaying = isCurrentPlaylist && isPlaying;
                  const playLabel = formatPlayCount(playlist.playCount);
                  return (
                    <article
                      key={busyKey}
                      data-context-playlist={serializeContextPlaylist(
                        playlist,
                        plPlatform
                      )}
                      onClick={() => openPlaylist(playlist.id, plPlatform)}
                      className="group btn-press-card cursor-pointer"
                    >
                      <div className="relative mb-3">
                        <img
                          src={playlist.coverUrl}
                          alt=""
                          aria-hidden="true"
                          loading="lazy"
                          decoding="async"
                          className={`pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl transition-[opacity,transform] duration-300 ease-lyric ${
                            isCurrentPlaylist
                              ? 'opacity-60 translate-y-1'
                              : 'opacity-35 group-hover:opacity-60 group-hover:translate-y-1.5'
                          }`}
                        />
                        <div
                          className={`relative aspect-square rounded-2xl overflow-hidden bg-[var(--glass-bg)] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)] transition-transform duration-300 ease-lyric ${
                            !prefersReducedMotion
                              ? '[@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-1'
                              : ''
                          } ${
                            isCurrentPlaylist
                              ? 'shadow-[0_0_24px_-6px_var(--accent-glow)]'
                              : 'shadow-[shadow:var(--cover-contact-shadow,0_8px_24px_rgba(4,7,15,0.24))]'
                          }`}
                        >
                          <DecodedCoverImg
                            src={playlist.coverUrl}
                            alt={playlist.title}
                            hoverZoom
                            prefersReducedMotion={prefersReducedMotion}
                          />

                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                            style={
                              isCurrentPlaylist
                                ? COVER_ACTIVE_HAIRLINE_STYLE
                                : COVER_OPTICAL_HAIRLINE_STYLE
                            }
                          />

                          {showSourceBadge && (
                            <PlatformBadge
                              platform={plPlatform}
                              overlay
                              className="absolute top-2.5 left-2.5 z-20"
                            />
                          )}

                          {playLabel && (
                            <span className="absolute top-2.5 right-2.5 z-20 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/[0.38] backdrop-blur-md border border-white/15">
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span>{playLabel}</span>
                            </span>
                          )}

                          {isCurrentPlaylist && (
                            <span className="pointer-events-none absolute left-2.5 bottom-2.5 z-20 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium text-white/95 bg-black/[0.62] backdrop-blur-md border border-white/20">
                              <PlayingEqBars
                                isPlaying={isThisPlaylistPlaying}
                                size="xs"
                                className="text-[var(--accent)]"
                              />
                              <span>
                                {isThisPlaylistPlaying ? '在播' : '已暂停'}
                              </span>
                            </span>
                          )}

                          <button
                            type="button"
                            aria-label={
                              isThisPlaylistPlaying
                                ? `暂停歌单 ${playlist.title}`
                                : isCurrentPlaylist
                                  ? `继续播放歌单 ${playlist.title}`
                                  : `播放歌单 ${playlist.title}`
                            }
                            onClick={(e) =>
                              void handleQuickPlayPlaylist(
                                e,
                                playlist,
                                plPlatform
                              )
                            }
                            className={`btn-press absolute right-2.5 bottom-2.5 z-20 w-10 h-10 rounded-full flex items-center justify-center text-white bg-[rgba(18,22,34,0.52)] hover:bg-[rgba(18,22,34,0.68)] backdrop-blur-xl saturate-[180%] border border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.46),0_8px_20px_-4px_rgba(0,0,0,0.45)] transition-[opacity,transform,scale,background-color] duration-200 ease-lyric ${
                              isBusy || isCurrentPlaylist
                                ? 'opacity-100 translate-y-0 scale-100'
                                : `opacity-0 ${
                                    prefersReducedMotion
                                      ? ''
                                      : 'translate-y-1.5 scale-95'
                                  } group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100 focus-visible:opacity-100 focus-visible:translate-y-0 focus-visible:scale-100`
                            }`}
                          >
                            {isBusy ? (
                              <Disc3
                                className="w-4 h-4 animate-spin"
                                strokeWidth={1.8}
                              />
                            ) : isThisPlaylistPlaying ? (
                              <Pause className="w-4 h-4 fill-current" />
                            ) : (
                              <Play className="w-4 h-4 fill-current translate-x-[1px]" />
                            )}
                          </button>
                        </div>
                      </div>

                      <h3
                        className={`text-[14px] font-medium leading-snug line-clamp-2 transition-colors duration-200 ${
                          isCurrentPlaylist
                            ? 'text-[var(--accent)]'
                            : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
                        }`}
                      >
                        {playlist.title}
                      </h3>
                      <p className="mt-1 text-xs text-[var(--text-tertiary)] tabular-nums truncate">
                        {playlist.creator || `${playlist.songCount} 首歌曲`}
                      </p>
                    </article>
                  );
                })}
          </motion.div>
        )}
      </section>
    );
  };

  return (
    <div className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-12">
      {/* Personal Greeting Header */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-tertiary)]">
            <Sparkles
              className="w-3.5 h-3.5 text-[var(--accent)]"
              strokeWidth={1.75}
            />
            <span className="inline-flex items-center gap-1.5">
              <span className="tracking-[0.12em] uppercase">FOR YOU TODAY</span>
              {dualPlatformUnified ? (
                <span className="tracking-[0.02em]">· 双平台</span>
              ) : activePlatform === 'netease' ? (
                <span className="tracking-[0.02em]">· 网易云音乐</span>
              ) : null}
            </span>
          </div>
          <h1 className="text-[30px] sm:text-[34px] font-semibold tracking-[-0.018em] leading-[1.18] text-[var(--text-primary)]">
            {displayNickname
              ? `${greeting.title}，${displayNickname}`
              : greeting.title}
          </h1>
          <p className="text-[14px] text-[var(--text-secondary)]">
            {(!isUnifiedAll && singleFeed?.greeting) || greeting.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
          {dualPlatformUnified && (
            <PlatformFilterTabs
              value={platformFilter}
              onChange={setPlatformFilter}
              layoutId="home-platform-pill"
              counts={platformCounts}
              ariaLabel="首页双平台快筛"
            />
          )}

          {currentSong && (
            <button
              type="button"
              onClick={() => setLyricsOpen(true)}
              className="glass-pill btn-press flex items-center gap-2.5 pl-2 pr-4 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span className="relative w-6 h-6 rounded-full overflow-hidden shrink-0 bg-[var(--glass-bg)]">
                <DecodedCoverImg
                  src={currentSong.coverUrl}
                  alt={currentSong.title}
                  loading="eager"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                  style={COVER_OPTICAL_HAIRLINE_STYLE}
                />
              </span>
              <span className="max-w-[170px] truncate font-medium text-[var(--text-primary)]">
                {currentSong.title}
              </span>
              <span className="text-[var(--text-tertiary)]">歌词沉浸</span>
            </button>
          )}

          <motion.button
            type="button"
            whileHover={prefersReducedMotion ? undefined : { x: 2 }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
            onClick={() => setActivePage('discover')}
            className="group/disc glass-pill inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Compass
              className="w-3.5 h-3.5 text-[var(--accent)] transition-transform duration-300 group-hover/disc:rotate-45"
              strokeWidth={1.75}
            />
            <span>发现广场</span>
            <ChevronRight
              className="w-3.5 h-3.5 opacity-70 translate-y-[0.5px] transition-transform duration-200 group-hover/disc:translate-x-0.5"
              strokeWidth={1.8}
            />
          </motion.button>
        </div>
      </header>

      {/* Account Connection Guidance Banner (Unauthenticated Single / Dual Platform) */}
      {!authBannerDismissed && missingAuthPlatforms.length > 0 && (
        <aside
          aria-label="音乐账号连接引导"
          className="glass-card relative rounded-2xl px-5 py-4 overflow-hidden flex flex-col md:flex-row md:items-center justify-between gap-4"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -left-8 -top-10 w-56 h-56 rounded-full blur-3xl opacity-20"
            style={{
              background:
                'radial-gradient(circle, var(--accent) 0%, transparent 72%)',
            }}
          />
          <div className="relative z-10 flex items-start sm:items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--glass-bg-hover)] border border-[var(--glass-border-strong)] flex items-center justify-center shrink-0 text-[var(--accent)]">
              <Sparkles className="w-4 h-4" strokeWidth={1.8} />
            </div>
            <div className="min-w-0 space-y-0.5">
              <p className="text-[14px] font-semibold text-[var(--text-primary)] leading-snug">
                {missingAuthPlatforms.length === 2
                  ? '连接双平台账号，解锁完整私人日推与跨源红心漫游'
                  : `连接${
                      missingAuthPlatforms[0] === 'netease'
                        ? '网易云音乐'
                        : 'QQ 音乐'
                    }账号，${
                      isUnifiedAll
                        ? '补齐双源每日推荐与私人漫游'
                        : '开启专属每日推荐与红心曲库'
                    }`}
              </p>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                {missingAuthPlatforms.length === 2
                  ? '扫码连接 QQ 音乐与网易云音乐后，每日清晨自动同步 30 首专属日推、私人漫游 FM 与收藏歌单'
                  : '扫码安全连接后即可同步你的红心偏好、专属每日推荐曲单与无损会员曲库'}
              </p>
            </div>
          </div>

          <div className="relative z-10 flex flex-wrap items-center gap-2 shrink-0">
            {missingAuthPlatforms.includes('qq') && (
              <button
                type="button"
                onClick={() => openLoginModal('qq')}
                className="glass-button btn-press inline-flex items-center gap-2 h-8 px-3.5 rounded-full text-xs font-medium text-[var(--text-primary)]"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]" />
                <span>连接 QQ 音乐</span>
              </button>
            )}
            {missingAuthPlatforms.includes('netease') && (
              <button
                type="button"
                onClick={() => openLoginModal('netease')}
                className="glass-button btn-press inline-flex items-center gap-2 h-8 px-3.5 rounded-full text-xs font-medium text-[var(--text-primary)]"
              >
                <span className="w-2 h-2 rounded-full bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.65)]" />
                <span>连接网易云音乐</span>
              </button>
            )}
            <button
              type="button"
              aria-label="本次会话收起登录引导"
              title="本次会话收起"
              onClick={() => setAuthBannerDismissed(true)}
              className="btn-press w-7 h-7 rounded-full inline-flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.8} />
            </button>
          </div>
        </aside>
      )}

      {/* Hero Section */}
      {isUnifiedAll ? (
        <section aria-label="双平台每日推荐与私人漫游" className="space-y-6">
          {loading ? (
            <div className="grid grid-cols-1 xl:grid-cols-2 items-stretch gap-6 2xl:gap-8">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="glass-card rounded-3xl min-h-[244px] 2xl:min-h-[280px] p-7 2xl:p-8 flex items-stretch justify-between gap-6"
                >
                  <div className="flex-1 flex flex-col justify-between">
                    <div className="space-y-3">
                      <div
                        className="h-6 w-24 rounded-full glass-skeleton"
                        style={skStyle(idx * 2)}
                      />
                      <div
                        className="h-8 w-44 rounded-xl glass-skeleton"
                        style={skStyle(idx * 2 + 1)}
                      />
                      <div
                        className="h-4 w-56 rounded-lg glass-skeleton"
                        style={skStyle(idx * 2 + 2)}
                      />
                    </div>
                    <div
                      className="h-10 w-28 rounded-full glass-skeleton"
                      style={skStyle(idx * 2 + 3)}
                    />
                  </div>
                  <div
                    className="w-[144px] h-[144px] 2xl:w-[164px] 2xl:h-[164px] self-center rounded-2xl border border-[var(--glass-border)] glass-skeleton shrink-0"
                    style={skStyle(idx * 2 + 2)}
                  />
                </div>
              ))}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 xl:grid-cols-2 items-stretch gap-6 2xl:gap-8">
                <DailyMixCard
                  platform="qq"
                  songs={qqFeed?.dailySongs ?? []}
                  isAuthed={isPlatformAuthed('qq')}
                  showPlatformBadge
                  currentSong={currentSong}
                  isPlaying={isPlaying}
                  prefersReducedMotion={prefersReducedMotion}
                  isTrackLiked={isTrackLiked}
                  poppedHeartKey={poppedHeartKey}
                  nextQueuedKey={nextQueuedKey}
                  onOpenDaily={(p) => openPlaylist('daily', p)}
                  onConnectAccount={openLoginModal}
                  onPlayQueue={playQueue}
                  onPlayOrResume={playOrResume}
                  onTogglePlay={togglePlay}
                  onToggleLike={handleToggleLikeWithPop}
                  onPlayNext={handlePlayNextSingle}
                />
                <DailyMixCard
                  platform="netease"
                  songs={neteaseFeed?.dailySongs ?? []}
                  isAuthed={isPlatformAuthed('netease')}
                  showPlatformBadge
                  currentSong={currentSong}
                  isPlaying={isPlaying}
                  prefersReducedMotion={prefersReducedMotion}
                  isTrackLiked={isTrackLiked}
                  poppedHeartKey={poppedHeartKey}
                  nextQueuedKey={nextQueuedKey}
                  onOpenDaily={(p) => openPlaylist('daily', p)}
                  onConnectAccount={openLoginModal}
                  onPlayQueue={playQueue}
                  onPlayOrResume={playOrResume}
                  onTogglePlay={togglePlay}
                  onToggleLike={handleToggleLikeWithPop}
                  onPlayNext={handlePlayNextSingle}
                />
              </div>
              {renderFmCard(true, true)}
            </>
          )}
        </section>
      ) : (
        <section
          aria-label="每日推荐与私人漫游"
          className="grid grid-cols-1 xl:grid-cols-2 items-stretch gap-6 2xl:gap-8"
        >
          {loading ? (
            <>
              <div className="glass-card rounded-3xl min-h-[244px] 2xl:min-h-[280px] p-7 2xl:p-8 flex items-stretch justify-between gap-6">
                <div className="flex-1 flex flex-col justify-between">
                  <div className="space-y-3">
                    <div
                      className="h-6 w-24 rounded-full glass-skeleton"
                      style={skStyle(0)}
                    />
                    <div
                      className="h-8 w-36 rounded-xl glass-skeleton"
                      style={skStyle(1)}
                    />
                    <div
                      className="h-4 w-52 rounded-lg glass-skeleton"
                      style={skStyle(2)}
                    />
                  </div>
                  <div
                    className="h-10 w-28 rounded-full glass-skeleton"
                    style={skStyle(3)}
                  />
                </div>
                <div
                  className="w-[144px] h-[144px] 2xl:w-[164px] 2xl:h-[164px] self-center rounded-2xl border border-[var(--glass-border)] glass-skeleton shrink-0"
                  style={skStyle(2)}
                />
              </div>
              <div className="glass-card rounded-3xl min-h-[244px] 2xl:min-h-[280px] p-7 2xl:p-8 flex items-center gap-6">
                <div
                  className="w-[138px] h-[138px] sm:w-[152px] sm:h-[152px] 2xl:w-[176px] 2xl:h-[176px] rounded-2xl border border-[var(--glass-border)] glass-skeleton shrink-0"
                  style={skStyle(1)}
                />
                <div className="flex-1 self-stretch flex flex-col justify-between py-0.5">
                  <div className="space-y-2.5">
                    <div
                      className="h-6 w-28 rounded-full glass-skeleton"
                      style={skStyle(2)}
                    />
                    <div
                      className="h-7 w-4/5 rounded-xl glass-skeleton"
                      style={skStyle(3)}
                    />
                    <div
                      className="h-4 w-1/2 rounded-lg glass-skeleton"
                      style={skStyle(4)}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <div
                      className="w-9 h-9 rounded-full glass-skeleton"
                      style={skStyle(4)}
                    />
                    <div
                      className="w-11 h-11 rounded-full glass-skeleton"
                      style={skStyle(5)}
                    />
                    <div
                      className="w-9 h-9 rounded-full glass-skeleton"
                      style={skStyle(6)}
                    />
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <DailyMixCard
                platform={singlePlatform}
                songs={singleFeed?.dailySongs ?? []}
                isAuthed={isPlatformAuthed(singlePlatform)}
                showPlatformBadge={false}
                currentSong={currentSong}
                isPlaying={isPlaying}
                prefersReducedMotion={prefersReducedMotion}
                isTrackLiked={isTrackLiked}
                poppedHeartKey={poppedHeartKey}
                nextQueuedKey={nextQueuedKey}
                onOpenDaily={(p) => openPlaylist('daily', p)}
                onConnectAccount={openLoginModal}
                onPlayQueue={playQueue}
                onPlayOrResume={playOrResume}
                onTogglePlay={togglePlay}
                onToggleLike={handleToggleLikeWithPop}
                onPlayNext={handlePlayNextSingle}
              />
              {renderFmCard(false, false)}
            </>
          )}
        </section>
      )}

      {/* Personalized Playlists Section(s) */}
      {isUnifiedAll ? (
        <div className="space-y-12">
          {renderPlaylistSection(
            'qq',
            qqFeed?.recommendPlaylists ?? [],
            'QQ 音乐 · 推荐歌单',
            true,
            loadingMap.qq
          )}
          {renderPlaylistSection(
            'netease',
            neteaseFeed?.recommendPlaylists ?? [],
            '网易云音乐 · 推荐歌单',
            true,
            loadingMap.netease
          )}
        </div>
      ) : (
        renderPlaylistSection(
          singlePlatform,
          singleFeed?.recommendPlaylists ?? [],
          '推荐歌单',
          false,
          loadingMap[singlePlatform]
        )
      )}

      {/* New Album Express Horizontal Paginated Gallery Rail */}
      {(loading || homeNewAlbums.length > 0) && (
        <HorizontalScrollRail
          title="新专速递"
          subtitle={
            homeNewAlbums.length > 0
              ? isUnifiedAll
                ? `双源首发 · ${homeNewAlbums.length} 张`
                : `${homeNewAlbums.length} 张`
              : undefined
          }
          itemCount={loading && homeNewAlbums.length === 0 ? 8 : homeNewAlbums.length}
          prefersReducedMotion={prefersReducedMotion}
          actionSlot={
            <button
              type="button"
              onClick={() => setActivePage('discover')}
              className="glass-pill btn-press inline-flex items-center gap-1 h-8 px-3 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>新专广场</span>
              <ChevronRight
                className="w-3.5 h-3.5 opacity-75 translate-y-[0.5px]"
                strokeWidth={1.8}
              />
            </button>
          }
        >
          {loading && homeNewAlbums.length === 0
            ? Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={`album-sk-${i}`}
                  className="w-[164px] sm:w-[180px] 2xl:w-[196px] shrink-0 snap-start space-y-2.5"
                >
                  <div className="pt-3.5">
                    <div
                      className="aspect-square rounded-[20px] border border-[var(--glass-border)] glass-skeleton"
                      style={skStyle(i)}
                    />
                  </div>
                  <div
                    className="h-4 w-3/4 rounded-lg glass-skeleton"
                    style={skStyle(i + 1)}
                  />
                  <div
                    className="h-3 w-1/2 rounded-lg glass-skeleton"
                    style={skStyle(i + 2)}
                  />
                </div>
              ))
            : homeNewAlbums.map((album) => {
                const albPlatform = resolvePlatform(
                  album.platform ?? singlePlatform
                );
                const targetKey = `album:${album.mid || album.id}`;
                const busyKey = `${albPlatform}:${targetKey}`;
                const isBusy = loadingTargetId === busyKey;
                const isCurrentAlbum = isAlbumCurrentlyPlaying(
                  album,
                  currentSong,
                  albPlatform
                );
                const isAlbumPlaying = isCurrentAlbum && isPlaying;
                const badgeText =
                  album.albumType ||
                  album.genre ||
                  (album.releaseDate ? album.releaseDate.slice(5) : '');
                const yearOrDate = album.releaseDate?.slice(0, 4);

                return (
                  <div
                    key={busyKey}
                    className="w-[164px] sm:w-[180px] 2xl:w-[196px] shrink-0 snap-start"
                  >
                    <VinylAlbumCard
                      album={album}
                      platform={albPlatform}
                      isCurrentAlbum={isCurrentAlbum}
                      isAlbumPlaying={isAlbumPlaying}
                      currentSongTitle={currentSong?.title}
                      isBusy={isBusy}
                      showPlatformBadge={isUnifiedAll}
                      cornerBadge={!isUnifiedAll ? badgeText || null : null}
                      topRightBadge={isUnifiedAll ? badgeText || null : null}
                      releaseLabel={yearOrDate}
                      onOpen={() => openPlaylist(targetKey, albPlatform)}
                      onQuickPlay={(e) =>
                        void handleQuickPlayAlbum(e, album, albPlatform)
                      }
                    />
                  </div>
                );
              })}
        </HorizontalScrollRail>
      )}
    </div>
  );
}

export default HomePage;
