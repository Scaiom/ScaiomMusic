import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimatePresence,
  Reorder,
  motion,
  useDragControls,
} from 'framer-motion';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Disc3,
  GripVertical,
  Heart,
  ListMusic,
  ListPlus,
  Loader2,
  MessageCircleHeart,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { EASE_OUT_CUBIC, useAppReducedMotion } from '../constants/motion';
import { catalogGetComments, catalogGetSimilar } from '../services/api';
import {
  persistPlaybackSessionNow,
  usePlayerStore,
} from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type CommentItem,
  type MusicPlatform,
  type Song,
  type StageTab,
} from '../types/music';
import { PlatformBadge } from './PlatformBadge';

export interface StageExtrasProps {
  tab?: Exclude<StageTab, 'playing'>;
}

type ExtrasTabId = Exclude<StageTab, 'playing'>;

const EXTRAS_TAB_ORDER: Record<ExtrasTabId, number> = {
  comments: 0,
  queue: 1,
  similar: 2,
};

const MAX_CACHE_ENTRIES = 60;

interface CommentsCacheEntry {
  items: CommentItem[];
  page: number;
  hasMore: boolean;
}

// Module-level caches survive tab switches, layout switches, and stage open/close cycles
const commentsCacheMap = new Map<string, CommentsCacheEntry>();
const similarCacheMap = new Map<string, Song[]>();
const likedCommentIdsSet = new Set<string>();

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function formatLikes(count: number): string {
  if (count >= 10000) {
    return `${(count / 10000).toFixed(1)}万`;
  }
  return count.toLocaleString('zh-CN');
}

function QualityMicroTag({ song }: { song: Song }) {
  if (song.hasSq || song.hasHiRes) {
    return (
      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold tracking-wide bg-white/[0.1] text-white/80 border border-white/[0.16]">
        SQ
      </span>
    );
  }
  return null;
}

interface ContentSegment {
  type: 'text' | 'timestamp';
  raw: string;
  timeMs?: number;
}

interface ParsedReplyQuote {
  author: string;
  quote: string | null;
}

const COMMENT_COLLAPSE_CHAR_LIMIT = 180;
const COMMENT_COLLAPSE_LINE_LIMIT = 4;
const REPLY_QUOTE_COLLAPSE_CHAR_LIMIT = 88;
const REPLY_QUOTE_COLLAPSE_LINE_LIMIT = 2;
const QUEUE_DRAG_AUTO_SCROLL_EDGE_PX = 52;
const QUEUE_DRAG_AUTO_SCROLL_MIN_SPEED = 2;
const QUEUE_DRAG_AUTO_SCROLL_MAX_SPEED = 11;

/**
 * Strips redundant leading `@` / `回复` prefixes and separates `"昵称：被引用原评"`
 * into a distinct highlighted `@author` header and structured quoted body.
 */
function parseReplyQuote(rawReplyTo: string): ParsedReplyQuote | null {
  const cleaned = rawReplyTo
    .trim()
    .replace(/^(?:回复\s*)?@+/u, '')
    .trim();
  if (!cleaned) return null;

  const colonMatch = cleaned.match(/[:：]/u);
  if (colonMatch && typeof colonMatch.index === 'number' && colonMatch.index > 0) {
    const author = cleaned
      .slice(0, colonMatch.index)
      .trim()
      .replace(/^@+/u, '')
      .trim();
    const quote = cleaned.slice(colonMatch.index + 1).trim();
    if (author) {
      return {
        author,
        quote: quote.length > 0 ? quote : null,
      };
    }
  }

  return {
    author: cleaned.replace(/^@+/u, '').trim() || cleaned,
    quote: null,
  };
}

function shouldCollapseLongComment(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed.length > COMMENT_COLLAPSE_CHAR_LIMIT) return true;
  return trimmed.split(/\r?\n/u).length > COMMENT_COLLAPSE_LINE_LIMIT;
}

function shouldCollapseReplyQuote(quote: string): boolean {
  const trimmed = quote.trim();
  if (trimmed.length > REPLY_QUOTE_COLLAPSE_CHAR_LIMIT) return true;
  return trimmed.split(/\r?\n/u).length > REPLY_QUOTE_COLLAPSE_LINE_LIMIT;
}

/**
 * Splits comment text into plain text segments and clickable `mm:ss` timestamp tokens.
 * Filters out invalid clock strings outside the active track duration.
 */
function parseCommentTimestamps(
  content: string,
  trackDurationMs: number
): ContentSegment[] {
  const regex = /(\d{1,2})[:：]([0-5]\d)/g;
  const segments: ContentSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content)) !== null) {
    const matchIndex = match.index;
    const matchText = match[0];
    const prevChar = matchIndex > 0 ? content[matchIndex - 1] : '';
    const nextChar =
      matchIndex + matchText.length < content.length
        ? content[matchIndex + matchText.length]
        : '';

    // Avoid partial matches inside hh:mm:ss or long numbers
    const adjacentDigitOrColon =
      /[\d:：]/.test(prevChar) || /[\d:：]/.test(nextChar);
    const min = Number.parseInt(match[1], 10);
    const sec = Number.parseInt(match[2], 10);
    const timeMs = (min * 60 + sec) * 1000;
    const withinTrack =
      trackDurationMs > 0 ? timeMs <= trackDurationMs : min <= 59;

    if (adjacentDigitOrColon || !withinTrack) {
      continue;
    }

    if (matchIndex > lastIndex) {
      segments.push({
        type: 'text',
        raw: content.slice(lastIndex, matchIndex),
      });
    }
    segments.push({
      type: 'timestamp',
      raw: `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`,
      timeMs,
    });
    lastIndex = matchIndex + matchText.length;
  }

  if (lastIndex < content.length) {
    segments.push({ type: 'text', raw: content.slice(lastIndex) });
  }
  return segments;
}

const SLIDE_VARIANTS = {
  enter: (direction: number) => ({
    opacity: 0,
    x: direction * 20,
  }),
  center: {
    opacity: 1,
    x: 0,
    transition: {
      duration: 0.19,
      ease: EASE_OUT_CUBIC,
    },
  },
  exit: (direction: number) => ({
    opacity: 0,
    x: direction * -16,
    transition: {
      duration: 0.11,
      ease: EASE_OUT_CUBIC,
    },
  }),
};

const REDUCED_VARIANTS = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: { duration: 0.08 } },
  exit: { opacity: 0, transition: { duration: 0.06 } },
};

function buildVerticalScrollMask(
  fadeTop: boolean,
  fadeBottom: boolean
): React.CSSProperties | undefined {
  if (!fadeTop && !fadeBottom) return undefined;
  const topStop = fadeTop ? 'transparent 0px, #000 16px' : '#000 0px';
  const bottomStop = fadeBottom
    ? '#000 calc(100% - 20px), transparent 100%'
    : '#000 100%';
  const mask = `linear-gradient(to bottom, ${topStop}, ${bottomStop})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

interface QueueReorderRowProps {
  song: Song;
  idx: number;
  isCurrent: boolean;
  isPlaying: boolean;
  hasMixedPlatforms: boolean;
  songPlatform: MusicPlatform;
  locatePulseKey: number;
  prefersReducedMotion: boolean;
  onPlay: (song: Song) => void;
  onRemove: (songId: number, platform: MusicPlatform) => void;
  onRegisterCurrentEl: (el: HTMLElement | null) => void;
  onDragStateChange: (dragging: boolean, initialClientY?: number) => void;
}

const QueueReorderRow = React.memo(function QueueReorderRow({
  song,
  idx,
  isCurrent,
  isPlaying,
  hasMixedPlatforms,
  songPlatform,
  locatePulseKey,
  prefersReducedMotion,
  onPlay,
  onRemove,
  onRegisterCurrentEl,
  onDragStateChange,
}: QueueReorderRowProps) {
  const dragControls = useDragControls();
  const [isDraggingRow, setIsDraggingRow] = useState(false);
  const draggingRef = useRef(false);

  useEffect(() => {
    return () => {
      if (draggingRef.current) {
        draggingRef.current = false;
        onDragStateChange(false);
      }
    };
  }, [onDragStateChange]);

  return (
    <Reorder.Item
      value={song}
      dragListener={false}
      dragControls={dragControls}
      layout="position"
      initial={false}
      animate={{ opacity: 1, scale: 1 }}
      exit={
        prefersReducedMotion
          ? { opacity: 0, transition: { duration: 0.1 } }
          : {
              opacity: 0,
              scale: 0.96,
              transition: { duration: 0.16, ease: [0.23, 1, 0.32, 1] },
            }
      }
      transition={{
        layout: prefersReducedMotion
          ? { duration: 0.01 }
          : { type: 'spring', stiffness: 420, damping: 32, mass: 0.85 },
      }}
      onDragStart={() => {
        if (!draggingRef.current) {
          draggingRef.current = true;
          onDragStateChange(true);
        }
        setIsDraggingRow(true);
      }}
      onDragEnd={() => {
        if (draggingRef.current) {
          draggingRef.current = false;
          onDragStateChange(false);
        }
        setIsDraggingRow(false);
      }}
      className="list-none"
    >
      <div
        ref={(node: HTMLDivElement | null) => {
          if (isCurrent) {
            onRegisterCurrentEl(node);
          }
        }}
        role="button"
        tabIndex={0}
        onClick={() => {
          if (!isDraggingRow) onPlay(song);
        }}
        onDoubleClick={() => {
          if (!isDraggingRow) onPlay(song);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onPlay(song);
          }
        }}
        className={`group relative flex items-center gap-3 px-3 py-2.5 rounded-[16px] border backdrop-blur-xl backdrop-saturate-[175%] transition-[background-color,border-color,box-shadow] duration-150 ease-lyric ${
          isDraggingRow
            ? 'bg-[rgba(22,27,44,0.86)] border-white/[0.34] shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_16px_38px_rgba(2,5,14,0.52)] z-20 cursor-grabbing'
            : isCurrent
              ? 'bg-white/[0.13] border-white/[0.22] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),inset_0_-1px_0_rgba(0,0,0,0.22),0_8px_24px_rgba(2,5,14,0.28)]'
              : 'bg-[#0d111e]/[0.34] hover:bg-[#141a2e]/[0.54] border-white/[0.05] hover:border-white/[0.14] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
        }`}
      >
        {/* Subtle locate highlight pulse ring */}
        {isCurrent && locatePulseKey > 0 && (
          <motion.span
            key={locatePulseKey}
            aria-hidden="true"
            initial={
              prefersReducedMotion
                ? { opacity: 0.85 }
                : { opacity: 0.85, scale: 0.99 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 1.015 }
            }
            transition={{
              duration: prefersReducedMotion ? 0.25 : 0.65,
              ease: [0.23, 1, 0.32, 1],
            }}
            className="pointer-events-none absolute inset-0 rounded-[16px] ring-2 ring-rose-300/75"
          />
        )}

        {/* Drag Reorder Handle */}
        <button
          type="button"
          aria-label={`拖拽调整 ${song.title} 顺序`}
          title="按住拖拽排序"
          onPointerDown={(e) => {
            e.stopPropagation();
            onDragStateChange(true, e.clientY);
            draggingRef.current = true;
            dragControls.start(e);
          }}
          onClick={(e) => e.stopPropagation()}
          className="w-5 h-7 -ml-1 rounded-lg inline-flex items-center justify-center text-white/25 hover:text-white/75 group-hover:text-white/45 cursor-grab active:cursor-grabbing touch-none shrink-0 transition-colors"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </button>

        {/* Index / Live EQ */}
        <div className="w-6 flex items-center justify-center shrink-0">
          {isCurrent ? (
            <div
              className="flex items-end gap-[2.5px] h-3.5"
              aria-label={isPlaying ? '正在播放' : '已暂停'}
            >
              <span
                className={`w-[2.5px] h-full rounded-full bg-white origin-bottom ${
                  isPlaying ? 'animate-eq-1' : 'scale-y-[0.38] opacity-70'
                }`}
              />
              <span
                className={`w-[2.5px] h-full rounded-full bg-white origin-bottom ${
                  isPlaying ? 'animate-eq-2' : 'scale-y-[0.65] opacity-70'
                }`}
              />
              <span
                className={`w-[2.5px] h-full rounded-full bg-white origin-bottom ${
                  isPlaying ? 'animate-eq-3' : 'scale-y-[0.45] opacity-70'
                }`}
              />
            </div>
          ) : (
            <>
              <span className="text-[12px] text-white/40 tabular-nums group-hover:hidden">
                {String(idx + 1).padStart(2, '0')}
              </span>
              <Play className="w-3.5 h-3.5 text-white/90 fill-white/90 hidden group-hover:block" />
            </>
          )}
        </div>

        {/* Cover (concentric: 16px row - 8~10px padding -> 8px cover; wrapper ::after prevents WebView2 <img> from swallowing inset ring) */}
        <div className="relative w-10 h-10 rounded-[8px] overflow-hidden shrink-0 select-none after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16),inset_0_1px_0_rgba(255,255,255,0.22)]">
          <img
            src={song.coverUrl}
            alt={song.title}
            draggable={false}
            className="w-full h-full object-cover"
          />
        </div>

        {/* Title & Artist */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`text-[14px] font-medium truncate ${
                isCurrent ? 'text-white' : 'text-white/90'
              }`}
            >
              {song.title}
            </span>
            {hasMixedPlatforms && (
              <PlatformBadge platform={songPlatform} onDarkStage />
            )}
            <QualityMicroTag song={song} />
          </div>
          <p className="text-[12px] text-white/55 truncate mt-0.5">
            {song.artistText}
            {song.album?.name ? ` · ${song.album.name}` : ''}
          </p>
        </div>

        {/* Duration & Remove */}
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="text-[12px] text-white/45 tabular-nums">
            {formatDuration(song.durationMs)}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(song.id, songPlatform);
            }}
            aria-label={`从队列移除 ${song.title}`}
            title="从播放队列移除"
            className="btn-press btn-press-icon w-7 h-7 rounded-full inline-flex items-center justify-center text-white/40 hover:text-white hover:bg-white/[0.12] opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </Reorder.Item>
  );
});

export function StageExtras({ tab }: StageExtrasProps) {
  const storeTab = usePlayerStore((s) => s.stageTab);
  const activeTab: ExtrasTabId =
    tab ?? (storeTab === 'playing' ? 'comments' : storeTab);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const queue = usePlayerStore((s) => s.queue);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const playNext = usePlayerStore((s) => s.playNext);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const prefersReducedMotion = useAppReducedMotion();

  // Compute direction synchronously when activeTab changes for directional horizontal slide
  const prevTabRef = useRef<ExtrasTabId>(activeTab);
  const directionRef = useRef<number>(1);
  if (prevTabRef.current !== activeTab) {
    directionRef.current =
      EXTRAS_TAB_ORDER[activeTab] >= EXTRAS_TAB_ORDER[prevTabRef.current]
        ? 1
        : -1;
    prevTabRef.current = activeTab;
  }
  const slideDirection = directionRef.current;

  // Comments state (backed by module-level cache + liked Set)
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsPage, setCommentsPage] = useState(1);
  const [commentsHasMore, setCommentsHasMore] = useState(true);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsLoadingMore, setCommentsLoadingMore] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentsLoadMoreError, setCommentsLoadMoreError] = useState<
    string | null
  >(null);
  const [commentsRetryNonce, setCommentsRetryNonce] = useState(0);
  const [expandedCommentIds, setExpandedCommentIds] = useState<
    Record<string, true>
  >({});
  const [expandedReplyIds, setExpandedReplyIds] = useState<
    Record<string, true>
  >({});
  const [likedVersion, setLikedVersion] = useState(0);
  const [commentPulseMap, setCommentPulseMap] = useState<
    Record<string, number>
  >({});
  const [jumpedTimestampKey, setJumpedTimestampKey] = useState<string | null>(
    null
  );
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

  // Similar tracks state (backed by module-level cache)
  const [similarSongs, setSimilarSongs] = useState<Song[]>([]);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [similarError, setSimilarError] = useState<string | null>(null);
  const [similarRetryNonce, setSimilarRetryNonce] = useState(0);
  const [queuedNextKeys, setQueuedNextKeys] = useState<Record<string, true>>(
    {}
  );
  const [addedAllLabel, setAddedAllLabel] = useState<string | null>(null);

  // Centralized feedback timer registry (prevents timer leaks and multi-click collisions)
  const feedbackTimersRef = useRef<Map<string, number>>(new Map());

  const scheduleFeedbackTimer = useCallback(
    (timerKey: string, durationMs: number, onExpire: () => void) => {
      const existing = feedbackTimersRef.current.get(timerKey);
      if (existing !== undefined) {
        window.clearTimeout(existing);
      }
      const id = window.setTimeout(() => {
        feedbackTimersRef.current.delete(timerKey);
        onExpire();
      }, durationMs);
      feedbackTimersRef.current.set(timerKey, id);
    },
    []
  );

  useEffect(() => {
    const timers = feedbackTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  // Queue current-track auto-centering, locate & active drag auto-scroll state
  const currentQueueRowRef = useRef<HTMLElement | null>(null);
  const pendingAutoCenterRef = useRef<boolean>(false);
  const [locatePulseKey, setLocatePulseKey] = useState(0);
  const [isQueueDragging, setIsQueueDragging] = useState(false);
  const activeDragCountRef = useRef(0);
  const dragPointerYRef = useRef<number | null>(null);

  // Scroll edge feathering state (avoid hard clipping on long lists)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollFade, setScrollFade] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });

  const syncScrollFade = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setScrollFade((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
    );
  }, []);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    syncScrollFade();
    const raf = window.requestAnimationFrame(syncScrollFade);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncScrollFade);
      ro.observe(el);
    }
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [
    activeTab,
    comments.length,
    queue.length,
    similarSongs.length,
    commentsLoading,
    similarLoading,
    syncScrollFade,
  ]);

  const scrollToCurrentTrack = useCallback(
    (withPulse = false) => {
      const el = currentQueueRowRef.current;
      if (!el) return;
      el.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });
      if (withPulse) {
        setLocatePulseKey((k) => k + 1);
      }
    },
    [prefersReducedMotion]
  );

  const registerCurrentQueueEl = useCallback(
    (el: HTMLElement | null) => {
      currentQueueRowRef.current = el;
      if (el && pendingAutoCenterRef.current) {
        pendingAutoCenterRef.current = false;
        window.requestAnimationFrame(() => {
          el.scrollIntoView({
            behavior: prefersReducedMotion ? 'auto' : 'smooth',
            block: 'center',
          });
        });
      }
    },
    [prefersReducedMotion]
  );

  const hasCurrentInQueue = useMemo(
    () => Boolean(currentSong && queue.some((s) => isSameTrack(s, currentSong))),
    [currentSong, queue]
  );

  const hasMixedPlatforms = useMemo(() => {
    if (queue.length < 2) return false;
    const first = resolvePlatform(queue[0]?.platform);
    return queue.some((item) => resolvePlatform(item.platform) !== first);
  }, [queue]);

  const hasMixedSimilarPlatforms = useMemo(() => {
    if (similarSongs.length === 0) return false;
    const basePlatform = resolvePlatform(
      currentSong?.platform ?? similarSongs[0]?.platform
    );
    return similarSongs.some(
      (item) => resolvePlatform(item.platform ?? basePlatform) !== basePlatform
    );
  }, [currentSong?.platform, similarSongs]);

  const handleQueueDragStateChange = useCallback(
    (dragging: boolean, initialClientY?: number) => {
      if (typeof initialClientY === 'number') {
        dragPointerYRef.current = initialClientY;
      }
      if (dragging) {
        activeDragCountRef.current = Math.min(
          1,
          activeDragCountRef.current + 1
        );
        setIsQueueDragging(true);
      } else {
        activeDragCountRef.current = 0;
        dragPointerYRef.current = null;
        setIsQueueDragging(false);
      }
    },
    []
  );

  // Edge auto-scroll guard during active queue pointer drag (52px top/bottom hot zones, 2~11px/frame)
  useEffect(() => {
    if (!isQueueDragging || activeTab !== 'queue') return;

    const onPointerMove = (ev: PointerEvent) => {
      dragPointerYRef.current = ev.clientY;
    };
    const onPointerEnd = () => {
      activeDragCountRef.current = 0;
      dragPointerYRef.current = null;
      setIsQueueDragging(false);
    };

    let rafId = 0;
    const stepAutoScroll = () => {
      const el = scrollContainerRef.current;
      const clientY = dragPointerYRef.current;
      if (el && typeof clientY === 'number') {
        const rect = el.getBoundingClientRect();
        const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        if (maxScrollTop > 0 && rect.height > 0) {
          let delta = 0;
          const topZoneEnd = rect.top + QUEUE_DRAG_AUTO_SCROLL_EDGE_PX;
          const bottomZoneStart = rect.bottom - QUEUE_DRAG_AUTO_SCROLL_EDGE_PX;

          if (clientY < topZoneEnd && clientY >= rect.top - 48) {
            const ratio = Math.max(
              0,
              Math.min(
                1,
                (topZoneEnd - clientY) / QUEUE_DRAG_AUTO_SCROLL_EDGE_PX
              )
            );
            delta = -(
              QUEUE_DRAG_AUTO_SCROLL_MIN_SPEED +
              ratio *
                (QUEUE_DRAG_AUTO_SCROLL_MAX_SPEED -
                  QUEUE_DRAG_AUTO_SCROLL_MIN_SPEED)
            );
          } else if (clientY > bottomZoneStart && clientY <= rect.bottom + 48) {
            const ratio = Math.max(
              0,
              Math.min(
                1,
                (clientY - bottomZoneStart) / QUEUE_DRAG_AUTO_SCROLL_EDGE_PX
              )
            );
            delta =
              QUEUE_DRAG_AUTO_SCROLL_MIN_SPEED +
              ratio *
                (QUEUE_DRAG_AUTO_SCROLL_MAX_SPEED -
                  QUEUE_DRAG_AUTO_SCROLL_MIN_SPEED);
          }

          if (delta !== 0) {
            const nextScrollTop = Math.max(
              0,
              Math.min(maxScrollTop, el.scrollTop + delta)
            );
            if (Math.abs(nextScrollTop - el.scrollTop) > 0.2) {
              el.scrollTop = nextScrollTop;
            }
          }
        }
      }
      rafId = window.requestAnimationFrame(stepAutoScroll);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    rafId = window.requestAnimationFrame(stepAutoScroll);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.cancelAnimationFrame(rafId);
    };
  }, [activeTab, isQueueDragging]);

  // Stable unique React keys for queue rows (handles potential duplicates without breaking Reorder)
  const queueRowKeys = useMemo(() => {
    const counts = new Map<string, number>();
    return queue.map((song) => {
      const base = getSongUniqueKey(song);
      const count = (counts.get(base) ?? 0) + 1;
      counts.set(base, count);
      return count === 1 ? base : `${base}#${count}`;
    });
  }, [queue]);

  // Auto-center active track when entering Queue tab (works seamlessly even after AnimatePresence mode="wait" delay) or changing track
  const currentSongKey = currentSong ? getSongUniqueKey(currentSong) : '';
  useEffect(() => {
    if (activeTab !== 'queue' || !currentSongKey) {
      currentQueueRowRef.current = null;
      pendingAutoCenterRef.current = false;
      return;
    }
    pendingAutoCenterRef.current = true;
    const el = currentQueueRowRef.current;
    if (!el || !el.isConnected) return;
    pendingAutoCenterRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      scrollToCurrentTrack(false);
    });
    return () => {
      window.cancelAnimationFrame(raf);
    };
  }, [activeTab, currentSongKey, scrollToCurrentTrack]);

  // Comments initial fetch / cache hydrate
  useEffect(() => {
    if (activeTab !== 'comments' || !currentSong) return;
    const songPlatform = resolvePlatform(currentSong.platform);
    const cacheKey = `${songPlatform}:${currentSong.id}`;
    setCommentsLoadMoreError(null);
    const cached = commentsCacheMap.get(cacheKey);
    if (cached) {
      setComments(cached.items);
      setCommentsPage(cached.page);
      setCommentsHasMore(cached.hasMore);
      setCommentsError(null);
      setCommentsLoading(false);
      return;
    }

    let cancelled = false;
    setCommentsLoading(true);
    setCommentsLoadingMore(false);
    setCommentsError(null);
    catalogGetComments(currentSong.id, 1, songPlatform)
      .then((list) => {
        if (cancelled) return;
        const entry: CommentsCacheEntry = {
          items: list,
          page: 1,
          hasMore: list.length >= 10,
        };
        setBoundedMap(commentsCacheMap, cacheKey, entry);
        setComments(entry.items);
        setCommentsPage(entry.page);
        setCommentsHasMore(entry.hasMore);
        setCommentsError(null);
      })
      .catch(() => {
        if (!cancelled) {
          setComments([]);
          setCommentsError('热门评论加载失败，请检查网络后重试');
        }
      })
      .finally(() => {
        if (!cancelled) setCommentsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, currentSong, commentsRetryNonce]);

  const handleLoadMoreComments = useCallback(() => {
    if (!currentSong || commentsLoadingMore || !commentsHasMore) return;
    const songPlatform = resolvePlatform(currentSong.platform);
    const requestedSongId = currentSong.id;
    const cacheKey = `${songPlatform}:${requestedSongId}`;
    const nextPage = commentsPage + 1;
    setCommentsLoadMoreError(null);
    setCommentsLoadingMore(true);

    catalogGetComments(requestedSongId, nextPage, songPlatform)
      .then((incoming) => {
        const latestCached = commentsCacheMap.get(cacheKey);
        const baseItems = latestCached ? latestCached.items : comments;
        const existingIds = new Set(baseItems.map((c) => c.id));
        const uniqueNew = incoming.filter((c) => !existingIds.has(c.id));
        const merged =
          uniqueNew.length > 0 ? [...baseItems, ...uniqueNew] : baseItems;
        const nextHasMore = uniqueNew.length > 0 && incoming.length >= 8;
        const entry: CommentsCacheEntry = {
          items: merged,
          page: nextPage,
          hasMore: nextHasMore,
        };
        setBoundedMap(commentsCacheMap, cacheKey, entry);

        const activeSong = usePlayerStore.getState().currentSong;
        if (
          activeSong &&
          activeSong.id === requestedSongId &&
          resolvePlatform(activeSong.platform) === songPlatform
        ) {
          setComments(merged);
          setCommentsPage(nextPage);
          setCommentsHasMore(nextHasMore);
          setCommentsLoadMoreError(null);
        }
      })
      .catch(() => {
        // NEVER falsify commentsHasMore on transient network errors — surface retry pill instead
        const activeSong = usePlayerStore.getState().currentSong;
        if (
          activeSong &&
          activeSong.id === requestedSongId &&
          resolvePlatform(activeSong.platform) === songPlatform
        ) {
          setCommentsLoadMoreError('更多评论加载失败，请点击重试');
        }
      })
      .finally(() => {
        setCommentsLoadingMore(false);
      });
  }, [comments, commentsHasMore, commentsLoadingMore, commentsPage, currentSong]);

  // Smooth IntersectionObserver auto-pagination sentinel near bottom of scroll container
  useEffect(() => {
    if (
      activeTab !== 'comments' ||
      !commentsHasMore ||
      commentsLoading ||
      commentsLoadingMore ||
      Boolean(commentsError) ||
      Boolean(commentsLoadMoreError) ||
      comments.length === 0
    ) {
      return;
    }
    const sentinel = loadMoreSentinelRef.current;
    const root = scrollContainerRef.current;
    if (!sentinel || !root || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          handleLoadMoreComments();
        }
      },
      {
        root,
        rootMargin: '0px 0px 140px 0px',
        threshold: 0.01,
      }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activeTab,
    comments.length,
    commentsError,
    commentsHasMore,
    commentsLoadMoreError,
    commentsLoading,
    commentsLoadingMore,
    handleLoadMoreComments,
  ]);

  // Similar tracks fetch / cache hydrate
  useEffect(() => {
    if (activeTab !== 'similar' || !currentSong) return;
    const cacheKey = getSongUniqueKey(currentSong);
    const cached = similarCacheMap.get(cacheKey);
    if (cached) {
      setSimilarSongs(cached);
      setSimilarError(null);
      setSimilarLoading(false);
      return;
    }

    let cancelled = false;
    setSimilarLoading(true);
    setSimilarError(null);
    catalogGetSimilar(currentSong)
      .then((list) => {
        if (cancelled) return;
        setBoundedMap(similarCacheMap, cacheKey, list);
        setSimilarSongs(list);
        setSimilarError(null);
      })
      .catch(() => {
        if (!cancelled) {
          setSimilarSongs([]);
          setSimilarError('相似歌曲加载失败，请检查网络后重试');
        }
      })
      .finally(() => {
        if (!cancelled) setSimilarLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, currentSong, similarRetryNonce]);

  const toggleCommentLike = useCallback((commentId: string) => {
    const willLike = !likedCommentIdsSet.has(commentId);
    if (willLike) {
      likedCommentIdsSet.add(commentId);
      setCommentPulseMap((prev) => ({
        ...prev,
        [commentId]: (prev[commentId] ?? 0) + 1,
      }));
    } else {
      likedCommentIdsSet.delete(commentId);
    }
    setLikedVersion((v) => v + 1);
  }, []);

  const toggleCommentExpanded = useCallback((commentId: string) => {
    setExpandedCommentIds((prev) => {
      if (prev[commentId]) {
        const next = { ...prev };
        delete next[commentId];
        return next;
      }
      return { ...prev, [commentId]: true };
    });
  }, []);

  const toggleReplyExpanded = useCallback((commentId: string) => {
    setExpandedReplyIds((prev) => {
      if (prev[commentId]) {
        const next = { ...prev };
        delete next[commentId];
        return next;
      }
      return { ...prev, [commentId]: true };
    });
  }, []);

  const handleTimestampJump = useCallback(
    (e: React.MouseEvent, tokenKey: string, timeMs: number) => {
      e.stopPropagation();
      seekTo(timeMs);
      setJumpedTimestampKey(tokenKey);
      scheduleFeedbackTimer(`ts:${tokenKey}`, 1200, () => {
        setJumpedTimestampKey((cur) => (cur === tokenKey ? null : cur));
      });
    },
    [scheduleFeedbackTimer, seekTo]
  );

  const handleQueueNext = useCallback(
    (e: React.MouseEvent, song: Song) => {
      e.stopPropagation();
      const key = getSongUniqueKey(song);
      playNext(song);
      setQueuedNextKeys((prev) => ({ ...prev, [key]: true }));
      scheduleFeedbackTimer(`qn:${key}`, 1650, () => {
        setQueuedNextKeys((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      });
    },
    [playNext, scheduleFeedbackTimer]
  );

  const handleAddAllSimilar = useCallback(() => {
    if (!similarSongs.length) return;
    const existingKeys = new Set(queue.map((s) => getSongUniqueKey(s)));
    let added = 0;
    for (const song of similarSongs) {
      const key = getSongUniqueKey(song);
      if (!existingKeys.has(key)) {
        addToQueue(song);
        existingKeys.add(key);
        added += 1;
      }
    }
    setAddedAllLabel(added > 0 ? `已加入 ${added} 首` : '均已在队列');
    scheduleFeedbackTimer('addAll', 1800, () => {
      setAddedAllLabel(null);
    });
  }, [addToQueue, queue, scheduleFeedbackTimer, similarSongs]);

  // Smoothly reorder queue in Zustand store without interrupting active playback
  const handleReorderQueue = useCallback((nextQueue: Song[]) => {
    const state = usePlayerStore.getState();
    const nextCurrentIdx = state.currentSong
      ? nextQueue.findIndex((item) => isSameTrack(item, state.currentSong))
      : state.queueIndex;
    usePlayerStore.setState({
      queue: nextQueue,
      queueIndex: nextCurrentIdx >= 0 ? nextCurrentIdx : state.queueIndex,
    });
    void persistPlaybackSessionNow(false);
  }, []);

  const effectiveDurationMs = durationMs || currentSong?.durationMs || 0;
  // Stage always sits over dark immersive backdrop; consume L3 popover token with top specular sheen & hover bevel lift
  const stageL3SurfaceStyle = useMemo<React.CSSProperties>(
    () =>
      ({
        backgroundColor:
          themeMode === 'dark'
            ? 'color-mix(in srgb, var(--glass-popover-bg, rgba(17, 21, 35, 0.78)) 74%, transparent)'
            : 'rgba(17, 21, 35, 0.56)',
        backgroundImage:
          'linear-gradient(180deg, rgba(255,255,255,0.068) 0%, rgba(255,255,255,0.014) 100%)',
        '--stage-l3-shadow':
          themeMode === 'dark'
            ? 'var(--glass-highlight), var(--glass-shadow-sm)'
            : 'inset 0 1px 0 rgba(255,255,255,0.14), inset 0 -1px 0 rgba(0,0,0,0.22), 0 10px 28px -10px rgba(2,5,14,0.44)',
        '--stage-l3-shadow-hover':
          themeMode === 'dark'
            ? 'inset 0 1px 0 rgba(255,255,255,0.24), inset 0 1px 14px rgba(255,255,255,0.05), inset 0 -1px 0 rgba(0,0,0,0.28), var(--glass-shadow-sm)'
            : 'inset 0 1px 0 rgba(255,255,255,0.24), inset 0 -1px 0 rgba(0,0,0,0.26), 0 12px 30px -10px rgba(2,5,14,0.5)',
      }) as React.CSSProperties,
    [themeMode]
  );
  // Consume likedVersion so React re-renders liked comment states
  void likedVersion;

  return (
    <div className="w-full h-full max-w-[940px] mx-auto px-6 md:px-10 py-3 flex flex-col min-h-0">
      {/* Contextual Frosted Track Header */}
      {currentSong && (
        <div className="shrink-0 flex items-center justify-between gap-4 mb-4 pb-3.5 border-b border-white/[0.09]">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="relative w-11 h-11 rounded-[10px] overflow-hidden shadow-[0_6px_20px_rgba(0,0,0,0.3)] shrink-0 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16),inset_0_1px_0_rgba(255,255,255,0.22)]">
              <img
                src={currentSong.coverUrl}
                alt={currentSong.title}
                draggable={false}
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-[15.5px] font-semibold text-white/95 truncate">
                  {currentSong.title}
                </h2>
                <QualityMicroTag song={currentSong} />
              </div>
              <p className="text-[12.5px] text-white/60 truncate mt-0.5">
                {currentSong.artistText}
                {currentSong.album?.name ? ` · ${currentSong.album.name}` : ''}
              </p>
            </div>
          </div>

          {/* Right Context Meta / Action */}
          {activeTab === 'comments' && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.07] border border-white/[0.1] text-[12px] text-white/75 shrink-0">
              <MessageCircleHeart className="w-3.5 h-3.5 text-rose-300/90" />
              <span className="tabular-nums">
                精彩热评 {comments.length > 0 ? `· ${comments.length}` : ''}
              </span>
            </div>
          )}

          {activeTab === 'queue' && (
            <div className="flex items-center gap-2 shrink-0">
              {hasMixedPlatforms && (
                <span className="px-2 py-0.5 rounded-full bg-white/[0.1] border border-white/[0.18] text-[11px] font-medium text-white/85">
                  双源混播
                </span>
              )}
              <span className="text-[12.5px] text-white/60 tabular-nums">
                共 {queue.length} 首
              </span>
              {hasCurrentInQueue && (
                <button
                  type="button"
                  onClick={() => scrollToCurrentTrack(true)}
                  title="滚动定位到正在播放的歌曲"
                  className="btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.14] text-[12px] text-white/85 hover:text-white"
                >
                  <Crosshair className="w-3.5 h-3.5 text-rose-300" />
                  <span>定位当前</span>
                </button>
              )}
              {queue.length > 1 && (
                <button
                  type="button"
                  onClick={clearQueue}
                  className="btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.11] text-[12px] text-white/80 hover:text-white"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>仅留当前</span>
                </button>
              )}
            </div>
          )}

          {activeTab === 'similar' && (
            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.07] border border-white/[0.1] text-[12px] text-white/75">
                <Sparkles className="w-3.5 h-3.5 text-sky-300/90" />
                <span>相似推荐</span>
              </div>
              {similarSongs.length > 0 && (
                <button
                  type="button"
                  onClick={handleAddAllSimilar}
                  className={`btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[12px] font-medium tabular-nums ${
                    addedAllLabel
                      ? 'bg-emerald-400/20 border-emerald-300/35 text-emerald-200'
                      : 'bg-white/[0.1] hover:bg-white/[0.18] border-white/[0.16] text-white/90 hover:text-white'
                  }`}
                >
                  {addedAllLabel ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <ListPlus className="w-3.5 h-3.5" />
                  )}
                  <span>{addedAllLabel ?? '全部加入队列'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Stage Tab Content with layoutScroll projection & Drag-Safe Edge Feathering */}
      <motion.div
        ref={scrollContainerRef}
        layoutScroll
        onScroll={syncScrollFade}
        data-stage-extras-scroll="true"
        style={
          isQueueDragging
            ? undefined
            : buildVerticalScrollMask(scrollFade.top, scrollFade.bottom)
        }
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pr-1 pt-1 pb-6"
      >
        <AnimatePresence
          mode="popLayout"
          custom={slideDirection}
          initial={false}
        >
          <motion.div
            key={activeTab}
            custom={slideDirection}
            variants={prefersReducedMotion ? REDUCED_VARIANTS : SLIDE_VARIANTS}
            initial="enter"
            animate="center"
            exit="exit"
            className="w-full"
          >
            {/* ================= COMMENTS TAB ================= */}
            {activeTab === 'comments' && (
              <div className="space-y-3.5">
                {commentsLoading ? (
                  Array.from({ length: 4 }).map((_, idx) => (
                    <div
                      key={idx}
                      style={{ '--sk-i': idx } as React.CSSProperties}
                      className="p-5 rounded-[18px] bg-[#0d111e]/[0.38] border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                    >
                      <div className="flex items-center gap-3 mb-3">
                        <div className="w-9 h-9 rounded-full glass-skeleton shrink-0" />
                        <div className="space-y-1.5">
                          <div className="w-28 h-3 rounded-full glass-skeleton" />
                          <div className="w-20 h-2.5 rounded-full glass-skeleton" />
                        </div>
                      </div>
                      <div className="space-y-2">
                        <div className="w-full h-3.5 rounded-full glass-skeleton" />
                        <div className="w-4/5 h-3.5 rounded-full glass-skeleton" />
                      </div>
                    </div>
                  ))
                ) : commentsError ? (
                  <div className="py-16 px-6 rounded-[18px] bg-[#0d111e]/[0.42] border border-rose-300/[0.2] text-center">
                    <AlertCircle className="w-9 h-9 mx-auto mb-2.5 text-rose-300/85" />
                    <p className="text-[13.5px] text-white/80 mb-3.5">
                      {commentsError}
                    </p>
                    <button
                      type="button"
                      onClick={() => setCommentsRetryNonce((n) => n + 1)}
                      className="btn-press inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.2] text-[12.5px] font-medium text-white"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>重新加载</span>
                    </button>
                  </div>
                ) : comments.length === 0 ? (
                  <div className="py-20 text-center text-white/50">
                    <MessageCircleHeart className="w-10 h-10 mx-auto mb-3 opacity-45" />
                    <p className="text-[14px]">此刻很安静，暂时还没有热门评论</p>
                  </div>
                ) : (
                  <>
                    {comments.map((item) => {
                      const liked = likedCommentIdsSet.has(item.id);
                      const pulseKey = commentPulseMap[item.id] ?? 0;
                      const displayLikes = item.likedCount + (liked ? 1 : 0);
                      const segments = parseCommentTimestamps(
                        item.content,
                        effectiveDurationMs
                      );
                      const collapsible = shouldCollapseLongComment(
                        item.content
                      );
                      const isExpanded = Boolean(expandedCommentIds[item.id]);
                      const parsedReply = item.replyTo
                        ? parseReplyQuote(item.replyTo)
                        : null;
                      const replyCollapsible = Boolean(
                        parsedReply?.quote &&
                          shouldCollapseReplyQuote(parsedReply.quote)
                      );
                      const isReplyExpanded = Boolean(
                        expandedReplyIds[item.id]
                      );

                      return (
                        <article
                          key={item.id}
                          style={stageL3SurfaceStyle}
                          className="group p-5 rounded-[18px] border border-white/[0.11] hover:border-white/[0.18] backdrop-blur-2xl backdrop-saturate-[175%] [box-shadow:var(--stage-l3-shadow)] hover:[box-shadow:var(--stage-l3-shadow-hover)] transition-[background-color,border-color,box-shadow] duration-200 ease-lyric"
                        >
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex items-center gap-3 min-w-0">
                              <img
                                src={item.userAvatar}
                                alt={item.userName}
                                className="w-9 h-9 rounded-full object-cover ring-1 ring-white/[0.18] shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[13.5px] font-semibold text-white/95 truncate">
                                    {item.userName}
                                  </span>
                                  {item.isVip && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wider bg-amber-300/[0.16] text-amber-200 border border-amber-200/[0.24]">
                                      VIP
                                    </span>
                                  )}
                                  {item.isHot && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-400/[0.16] text-rose-200 border border-rose-300/[0.22]">
                                      热评
                                    </span>
                                  )}
                                </div>
                                <span className="text-[11.5px] text-white/45 tabular-nums">
                                  {item.createdAt}
                                </span>
                              </div>
                            </div>

                            <motion.button
                              type="button"
                              onClick={() => toggleCommentLike(item.id)}
                              whileTap={
                                prefersReducedMotion
                                  ? undefined
                                  : { scale: 0.92 }
                              }
                              aria-pressed={liked}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] tabular-nums border shrink-0 transition-[background-color,border-color,color] duration-150 ${
                                liked
                                  ? 'bg-rose-400/[0.18] border-rose-300/[0.34] text-rose-200'
                                  : 'bg-white/[0.05] hover:bg-white/[0.11] border-white/[0.09] text-white/60 hover:text-white/90'
                              }`}
                            >
                              <motion.span
                                key={pulseKey}
                                initial={
                                  pulseKey > 0 && !prefersReducedMotion
                                    ? { scale: 0.7 }
                                    : false
                                }
                                animate={
                                  pulseKey > 0 && !prefersReducedMotion
                                    ? { scale: [0.7, 1.38, 0.92, 1] }
                                    : { scale: 1 }
                                }
                                transition={{
                                  duration: 0.36,
                                  ease: [0.22, 1, 0.36, 1],
                                }}
                                className="inline-flex items-center justify-center"
                              >
                                <Heart
                                  className="w-3.5 h-3.5"
                                  fill={liked ? 'currentColor' : 'none'}
                                  style={{
                                    color: liked
                                      ? 'var(--heart-red)'
                                      : undefined,
                                    filter: liked
                                      ? 'drop-shadow(0 0 6px rgba(251, 113, 133, 0.58))'
                                      : 'none',
                                  }}
                                />
                              </motion.span>
                              <span>{formatLikes(displayLikes)}</span>
                            </motion.button>
                          </div>

                          {parsedReply && (
                            <div className="relative mt-3 pl-3.5 pr-3 py-2 rounded-[11px] bg-white/[0.048] border border-white/[0.07]">
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute left-1.5 top-2 bottom-2 w-[2px] rounded-full bg-rose-300/45"
                              />
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12px] text-white/55">
                                  回复{' '}
                                  <span className="font-semibold text-sky-200/92">
                                    @{parsedReply.author}
                                  </span>
                                </span>
                                {replyCollapsible && (
                                  <button
                                    type="button"
                                    onClick={() => toggleReplyExpanded(item.id)}
                                    className="btn-press inline-flex items-center gap-0.5 text-[11px] text-white/50 hover:text-white/88 shrink-0"
                                  >
                                    <span>
                                      {isReplyExpanded ? '收起引用' : '展开引用'}
                                    </span>
                                    {isReplyExpanded ? (
                                      <ChevronUp className="w-3 h-3" />
                                    ) : (
                                      <ChevronDown className="w-3 h-3" />
                                    )}
                                  </button>
                                )}
                              </div>
                              {parsedReply.quote && (
                                <p
                                  className={`mt-1 text-[12.5px] leading-[1.58] text-white/[0.62] whitespace-pre-wrap ${
                                    replyCollapsible && !isReplyExpanded
                                      ? 'line-clamp-2 overflow-hidden'
                                      : ''
                                  }`}
                                >
                                  {parsedReply.quote}
                                </p>
                              )}
                            </div>
                          )}

                          <p
                            className={`mt-3 text-[14.5px] leading-[1.72] text-white/90 font-normal tracking-[0.005em] whitespace-pre-wrap ${
                              collapsible && !isExpanded
                                ? 'line-clamp-4 overflow-hidden'
                                : ''
                            }`}
                          >
                            {segments.map((seg, sIdx) => {
                              if (
                                seg.type === 'timestamp' &&
                                typeof seg.timeMs === 'number'
                              ) {
                                const tokenKey = `${item.id}:${sIdx}:${seg.timeMs}`;
                                const jumped = jumpedTimestampKey === tokenKey;
                                return (
                                  <button
                                    key={tokenKey}
                                    type="button"
                                    onClick={(e) =>
                                      handleTimestampJump(
                                        e,
                                        tokenKey,
                                        seg.timeMs!
                                      )
                                    }
                                    title={`跳转到 ${seg.raw} 播放`}
                                    className={`btn-press inline-flex items-center gap-1 mx-0.5 px-1.5 py-[1px] rounded-md text-[12.5px] font-semibold tabular-nums align-baseline border ${
                                      jumped
                                        ? 'bg-emerald-400/25 border-emerald-300/45 text-emerald-100'
                                        : 'bg-sky-400/[0.15] hover:bg-sky-400/[0.28] border-sky-300/[0.28] text-sky-200 hover:text-white'
                                    }`}
                                  >
                                    <Play className="w-2.5 h-2.5 fill-current shrink-0" />
                                    <span>{seg.raw}</span>
                                  </button>
                                );
                              }
                              return (
                                <React.Fragment key={sIdx}>
                                  {seg.raw}
                                </React.Fragment>
                              );
                            })}
                          </p>

                          {collapsible && (
                            <div className="mt-2">
                              <button
                                type="button"
                                onClick={() => toggleCommentExpanded(item.id)}
                                className="btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.13] border border-white/[0.1] text-[11.5px] font-medium text-white/72 hover:text-white transition-colors"
                              >
                                <span>{isExpanded ? '收起长评' : '展开全文'}</span>
                                {isExpanded ? (
                                  <ChevronUp className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })}

                    {/* Pagination Load More Footer + Auto-Continuation Sentinel */}
                    <div
                      ref={loadMoreSentinelRef}
                      className="pt-2 flex justify-center"
                    >
                      {commentsLoadMoreError ? (
                        <div className="inline-flex items-center gap-2.5 px-4 py-1.5 rounded-full bg-rose-500/[0.14] border border-rose-300/[0.28] text-[12px] text-rose-100">
                          <AlertCircle className="w-3.5 h-3.5 text-rose-300 shrink-0" />
                          <span>{commentsLoadMoreError}</span>
                          <button
                            type="button"
                            onClick={handleLoadMoreComments}
                            disabled={commentsLoadingMore}
                            className="btn-press inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/[0.16] hover:bg-white/[0.26] text-[11.5px] font-semibold text-white"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>重试</span>
                          </button>
                        </div>
                      ) : commentsHasMore ? (
                        <button
                          type="button"
                          onClick={handleLoadMoreComments}
                          disabled={commentsLoadingMore}
                          className="btn-press inline-flex items-center gap-2 px-5 py-2 rounded-full bg-white/[0.08] hover:bg-white/[0.15] disabled:opacity-55 border border-white/[0.14] text-[12.5px] font-medium text-white/85 hover:text-white"
                        >
                          {commentsLoadingMore && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          <span>
                            {commentsLoadingMore
                              ? '正在加载更多评论…'
                              : '加载更多评论'}
                          </span>
                        </button>
                      ) : (
                        <span className="text-[12px] text-white/40 py-2">
                          已展示全部精彩评论
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* ================= QUEUE TAB ================= */}
            {activeTab === 'queue' && (
              <div>
                {queue.length === 0 ? (
                  <div className="py-20 text-center text-white/50">
                    <ListMusic className="w-10 h-10 mx-auto mb-3 opacity-45" />
                    <p className="text-[14px]">当前播放队列为空</p>
                  </div>
                ) : (
                  <Reorder.Group
                    axis="y"
                    layoutScroll
                    values={queue}
                    onReorder={handleReorderQueue}
                    className="space-y-1.5"
                  >
                    <AnimatePresence initial={false}>
                      {queue.map((song, idx) => {
                        const isCurrent = isSameTrack(currentSong, song);
                        const songPlatform = resolvePlatform(song.platform);
                        return (
                          <QueueReorderRow
                            key={queueRowKeys[idx]}
                            song={song}
                            idx={idx}
                            isCurrent={isCurrent}
                            isPlaying={isPlaying}
                            hasMixedPlatforms={hasMixedPlatforms}
                            songPlatform={songPlatform}
                            locatePulseKey={locatePulseKey}
                            prefersReducedMotion={prefersReducedMotion}
                            onPlay={playOrResume}
                            onRemove={removeFromQueue}
                            onRegisterCurrentEl={registerCurrentQueueEl}
                            onDragStateChange={handleQueueDragStateChange}
                          />
                        );
                      })}
                    </AnimatePresence>
                  </Reorder.Group>
                )}
              </div>
            )}

            {/* ================= SIMILAR TAB ================= */}
            {activeTab === 'similar' && (
              <div>
                {similarLoading ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {Array.from({ length: 6 }).map((_, idx) => (
                      <div
                        key={idx}
                        style={{ '--sk-i': idx } as React.CSSProperties}
                        className="flex items-center gap-3.5 p-3 rounded-[18px] bg-[#0d111e]/[0.38] border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      >
                        <div className="w-14 h-14 rounded-[10px] glass-skeleton shrink-0" />
                        <div className="flex-1 space-y-2">
                          <div className="w-3/5 h-3.5 rounded-full glass-skeleton" />
                          <div className="w-2/5 h-2.5 rounded-full glass-skeleton" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : similarError ? (
                  <div className="py-16 px-6 rounded-[18px] bg-[#0d111e]/[0.42] border border-rose-300/[0.2] text-center">
                    <AlertCircle className="w-9 h-9 mx-auto mb-2.5 text-rose-300/85" />
                    <p className="text-[13.5px] text-white/80 mb-3.5">
                      {similarError}
                    </p>
                    <button
                      type="button"
                      onClick={() => setSimilarRetryNonce((n) => n + 1)}
                      className="btn-press inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.2] text-[12.5px] font-medium text-white"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>重新加载</span>
                    </button>
                  </div>
                ) : similarSongs.length === 0 ? (
                  <div className="py-20 text-center text-white/50">
                    <Disc3 className="w-10 h-10 mx-auto mb-3 opacity-45" />
                    <p className="text-[14px]">暂无相似推荐</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {similarSongs.map((song) => {
                      const songKey = getSongUniqueKey(song);
                      const isQueuedNext = Boolean(queuedNextKeys[songKey]);
                      const isActiveSimilar = isSameTrack(currentSong, song);
                      const songPlatform = resolvePlatform(
                        song.platform ?? currentSong?.platform
                      );
                      const showSimilarPlatformBadge =
                        hasMixedSimilarPlatforms ||
                        Boolean(
                          currentSong &&
                            resolvePlatform(currentSong.platform) !==
                              songPlatform
                        );
                      const handleSimilarCardActivate = () => {
                        if (isActiveSimilar) {
                          togglePlay();
                        } else {
                          playOrResume(song);
                        }
                      };
                      return (
                        <div
                          key={songKey}
                          role="button"
                          tabIndex={0}
                          aria-current={isActiveSimilar ? 'true' : undefined}
                          onClick={handleSimilarCardActivate}
                          onDoubleClick={handleSimilarCardActivate}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleSimilarCardActivate();
                            }
                          }}
                          style={stageL3SurfaceStyle}
                          className={`group btn-press btn-press-card flex items-center gap-3.5 p-3 rounded-[18px] border backdrop-blur-2xl backdrop-saturate-[175%] [box-shadow:var(--stage-l3-shadow)] hover:[box-shadow:var(--stage-l3-shadow-hover)] transition-[background-color,border-color,box-shadow] duration-150 ${
                            isActiveSimilar
                              ? 'border-rose-300/[0.38] bg-white/[0.14]'
                              : 'border-white/[0.11] hover:border-white/[0.19]'
                          }`}
                        >
                          <div className="relative w-14 h-14 rounded-[10px] overflow-hidden shrink-0 after:pointer-events-none after:absolute after:inset-0 after:z-10 after:rounded-[inherit] after:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16),inset_0_1px_0_rgba(255,255,255,0.22)]">
                            <img
                              src={song.coverUrl}
                              alt={song.title}
                              className="w-full h-full object-cover transition-transform duration-300 ease-lyric group-hover:scale-105"
                            />
                            {isActiveSimilar ? (
                              <div className="absolute inset-0 bg-black/[0.38] flex items-center justify-center">
                                <div
                                  className="flex items-end gap-[2.5px] h-4 group-hover:hidden"
                                  aria-label={
                                    isPlaying ? '正在播放' : '已暂停'
                                  }
                                >
                                  <span
                                    className={`w-[2.5px] h-full rounded-full bg-rose-200 origin-bottom ${
                                      isPlaying
                                        ? 'animate-eq-1'
                                        : 'scale-y-[0.38] opacity-75'
                                    }`}
                                  />
                                  <span
                                    className={`w-[2.5px] h-full rounded-full bg-white origin-bottom ${
                                      isPlaying
                                        ? 'animate-eq-2'
                                        : 'scale-y-[0.72] opacity-85'
                                    }`}
                                  />
                                  <span
                                    className={`w-[2.5px] h-full rounded-full bg-rose-200 origin-bottom ${
                                      isPlaying
                                        ? 'animate-eq-3'
                                        : 'scale-y-[0.48] opacity-75'
                                    }`}
                                  />
                                </div>
                                <span className="hidden group-hover:flex w-8 h-8 rounded-full bg-white/[0.94] text-[#111524] items-center justify-center shadow-lg">
                                  {isPlaying ? (
                                    <Pause className="w-3.5 h-3.5 fill-current" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                                  )}
                                </span>
                              </div>
                            ) : (
                              <div className="absolute inset-0 bg-black/[0.32] opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center">
                                <span className="w-8 h-8 rounded-full bg-white/[0.92] text-[#111524] flex items-center justify-center shadow-lg">
                                  <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                                </span>
                              </div>
                            )}
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`text-[14.5px] font-semibold truncate ${
                                  isActiveSimilar
                                    ? 'text-rose-100'
                                    : 'text-white/95'
                                }`}
                              >
                                {song.title}
                              </span>
                              {showSimilarPlatformBadge && (
                                <PlatformBadge
                                  platform={songPlatform}
                                  onDarkStage
                                />
                              )}
                              <QualityMicroTag song={song} />
                            </div>
                            <p className="text-[12.5px] text-white/60 truncate mt-0.5">
                              {song.artistText}
                            </p>
                            <p className="text-[11px] text-white/40 truncate mt-0.5 tabular-nums">
                              {song.album?.name
                                ? `${song.album.name} · `
                                : ''}
                              {formatDuration(song.durationMs)}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
<button
                              type="button"
                              onClick={(e) => handleQueueNext(e, song)}
                              title={
                                isQueuedNext
                                  ? '已设为下一首播放'
                                  : '下一首播放'
                              }
                              aria-label={`将 ${song.title} 设为下一首播放`}
                              className={`btn-press h-8 rounded-full inline-flex items-center justify-center gap-1 border shrink-0 transition-[background-color,border-color,color,padding] duration-150 ${
                                isQueuedNext
                                  ? 'px-2.5 bg-emerald-400/20 border-emerald-300/38 text-emerald-200 text-[11px] font-semibold'
                                  : 'w-8 bg-white/[0.06] hover:bg-white/[0.16] border-white/[0.1] text-white/60 hover:text-white'
                              }`}
                            >
                              {isQueuedNext ? (
                                <>
                                  <Check className="w-3 h-3 shrink-0" />
                                  <span>已插播</span>
                                </>
                              ) : (
                                <ListPlus className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </motion.div>
    </div>
  );
}

export default StageExtras;
